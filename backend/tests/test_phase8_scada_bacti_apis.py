"""Postgres API integration tests for Phase 8 Read-Only SCADA/AMI telemetry & O. Reg. 170/03 2-step bacti checklists."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from geoalchemy2.shape import from_shape
from shapely.geometry import MultiPolygon, Polygon
from sqlalchemy import select

from app.extensions import db
from app.models import (
    AuditLog,
    IncidentReport,
    ScadaAlarm,
    ServiceArea,
    ServiceRequest,
    WorkOrder,
)
from app.services.scada_bacti import compute_scada_signature
from tests.conftest import login_client, make_asset, make_tenant, make_user


def _switch_user(client, slug: str, email: str) -> None:
    client.post("/api/v1/auth/logout")
    login_client(client, slug, email)


def _post_signed(client, slug: str, payload: dict, secret: str, *, header_override: str | None = None):
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    sig = header_override if header_override is not None else compute_scada_signature(secret, raw)
    headers = {"Content-Type": "application/json"}
    if sig != "":
        headers["X-CityWater-Signature"] = sig
    return client.post(f"/api/v1/scada/ingest/{slug}", data=raw, headers=headers)


def _make_service_area(tenant_id: int, code: str, name: str) -> ServiceArea:
    poly = MultiPolygon([Polygon([(-81.4, 48.4), (-81.2, 48.4), (-81.2, 48.6), (-81.4, 48.6), (-81.4, 48.4)])])
    area = ServiceArea(
        tenant_id=tenant_id,
        code=code,
        name=name,
        kind="water_system",
        geom=from_shape(poly, srid=4326),
    )
    db.session.add(area)
    db.session.flush()
    return area


def test_scada_webhook_hmac_dedup_auto_sr_context_ack_and_isolation(app, client, tenant, admin_user, tech_user):
    supervisor_user = make_user(tenant, email="sup-scada@acme.io", role_codes=["supervisor"])
    readonly_user = make_user(tenant, email="ro-scada@acme.io", role_codes=["readonly"])

    other_tenant = make_tenant(slug="other-scada", name="Other Utility")
    other_admin = make_user(other_tenant, email="admin@other-scada.io", role_codes=["admin"])
    other_asset = make_asset(other_tenant, class_code="WAT_MAIN", asset_uid="WM-OTHER-1", coords=(-81.33, 48.48))

    prv_asset = make_asset(tenant, class_code="WAT_VLV", asset_uid="PRV-NORTH-1", coords=(-81.3302, 48.4776))
    area_north = _make_service_area(tenant.id, "NORTH-ZONE", "North Pressure Zone")
    db.session.commit()

    # 1. Fail closed when webhook secret is not yet configured or tenant slug is unknown
    unconfigured = _post_signed(
        client,
        "acme",
        {
            "point_key": "ZN-P1",
            "label": "North Pressure",
            "point_type": "zone_pressure",
            "value": 55.0,
            "unit": "psi",
        },
        "a" * 64,
    )
    assert unconfigured.status_code == 401

    unknown_tenant = _post_signed(
        client,
        "does-not-exist",
        {
            "point_key": "ZN-P1",
            "label": "North Pressure",
            "point_type": "zone_pressure",
            "value": 55.0,
            "unit": "psi",
        },
        "a" * 64,
    )
    assert unknown_tenant.status_code == 401

    # 2. Only admin may rotate SCADA webhook secret
    login_client(client, "acme", tech_user.email)
    assert client.post("/api/v1/scada/webhook-secret", json={}).status_code == 403
    _switch_user(client, "acme", supervisor_user.email)
    assert client.post("/api/v1/scada/webhook-secret", json={}).status_code == 403
    _switch_user(client, "acme", readonly_user.email)
    assert client.post("/api/v1/scada/webhook-secret", json={}).status_code == 403

    # Admin generates secret with auto-intake disabled first
    _switch_user(client, "acme", admin_user.email)
    rot_resp = client.post("/api/v1/scada/webhook-secret", json={"scada_auto_intake": False})
    assert rot_resp.status_code == 200, rot_resp.get_json()
    rot_body = rot_resp.get_json()
    secret = rot_body["secret"]
    assert len(secret) == 64
    assert rot_body["scada_auto_intake"] is False
    assert rot_body["webhook_url"] == "/api/v1/scada/ingest/acme"

    # Audit log records scada.secret_rotated without leaking plaintext secret
    rot_audit = db.session.scalar(
        select(AuditLog).where(
            AuditLog.tenant_id == tenant.id,
            AuditLog.action == "scada.secret_rotated",
        )
    )
    assert rot_audit is not None
    assert secret not in json.dumps(rot_audit.after or {})

    # TenantRead on /tenant, /auth/me, and /auth/login must NEVER leak plaintext HMAC secret
    for check_email in (admin_user.email, tech_user.email, readonly_user.email):
        _switch_user(client, "acme", check_email)
        t_body = client.get("/api/v1/tenant").get_json()
        me_body = client.get("/api/v1/auth/me").get_json()
        assert t_body["settings"]["scada_webhook_configured"] is True
        assert "scada_webhook_secret" not in t_body["settings"]
        assert secret not in json.dumps(t_body)
        assert me_body["tenant"]["settings"]["scada_webhook_configured"] is True
        assert "scada_webhook_secret" not in me_body["tenant"]["settings"]
        assert secret not in json.dumps(me_body)

    # Saving general tenant settings must preserve the SCADA webhook secret and auto-intake flag
    _switch_user(client, "acme", admin_user.email)
    assert client.patch("/api/v1/tenant", json={"settings": {"scada_webhook_secret": "x" * 64}}).status_code == 422
    assert client.patch("/api/v1/tenant", json={"settings": {"scada_auto_intake": True}}).status_code == 422
    patch_general = client.patch(
        "/api/v1/tenant",
        json={"settings": {"units": "metric", "citizen_portal_enabled": True}},
    )
    assert patch_general.status_code == 200
    assert patch_general.get_json()["settings"]["scada_webhook_configured"] is True
    assert "scada_webhook_secret" not in patch_general.get_json()["settings"]

    # 3. Missing or bad signature rejected with 401
    sample_payload = {
        "point_key": "ZN-PRESS-01",
        "label": "North Zone PRV Pressure",
        "point_type": "zone_pressure",
        "value": 28.4,
        "unit": "psi",
        "status": "alarm",
        "asset_uid": prv_asset.asset_uid,
        "service_area_id": area_north.id,
        "lat": 48.4776,
        "lng": -81.3302,
        "observed_at": "2026-12-15T16:00:00Z",
        "alarm": {
            "dedup_key": "ZN-PRESS-01:LOW",
            "severity": "critical",
            "message": "North zone pressure below 30 psi threshold",
        },
    }
    assert _post_signed(client, "acme", sample_payload, secret, header_override="").status_code == 401
    assert _post_signed(client, "acme", sample_payload, secret, header_override="sha256=" + "0" * 64).status_code == 401
    assert _post_signed(client, "acme", sample_payload, "b" * 64).status_code == 401

    # Cross-tenant asset reference in signed payload rejected with 422
    cross_asset_payload = {**sample_payload, "asset_uid": other_asset.asset_uid}
    assert _post_signed(client, "acme", cross_asset_payload, secret).status_code == 422

    # 4. Valid signed ingest creates point + active alarm (no auto-SR while scada_auto_intake=False)
    ing1 = _post_signed(client, "acme", sample_payload, secret)
    assert ing1.status_code == 200, ing1.get_json()
    ing1_body = ing1.get_json()
    assert ing1_body["ingested"] == 1
    assert ing1_body["alarms_created"] == 1
    assert ing1_body["alarms_deduplicated"] == 0
    assert ing1_body["service_requests_created"] == []
    alarm_id = ing1_body["alarms"][0]["id"]
    assert ing1_body["alarms"][0]["occurrences"] == 1

    # 5. Repeat identical alarm dedup_key -> deduplicates (occurrences incremented, no second row)
    repeat_payload = {
        **sample_payload,
        "value": 27.1,
        "observed_at": "2026-12-15T16:05:00Z",
    }
    ing2 = _post_signed(client, "acme", repeat_payload, secret)
    assert ing2.status_code == 200, ing2.get_json()
    ing2_body = ing2.get_json()
    assert ing2_body["alarms_created"] == 0
    assert ing2_body["alarms_deduplicated"] == 1
    assert ing2_body["alarms"][0]["id"] == alarm_id
    assert ing2_body["alarms"][0]["occurrences"] == 2
    assert Decimal(ing2_body["points"][0]["value"]) == Decimal("27.1")

    # Also ingest a distant lift-station wet-well point (~5 km away) to verify spatial filter
    far_payload = {
        "points": [
            {
                "point_key": "LS-SOUTH-WW",
                "label": "South Lift Station Wet Well",
                "point_type": "lift_station_wet_well",
                "value": 1.85,
                "unit": "m",
                "status": "normal",
                "lat": 48.4300,
                "lng": -81.3302,
                "observed_at": "2026-12-15T16:06:00Z",
            }
        ]
    }
    ing_far = _post_signed(client, "acme", far_payload, secret)
    assert ing_far.status_code == 200, ing_far.get_json()

    # 6. GET /api/v1/scada/context filters & readonly access (never leaks secret)
    _switch_user(client, "acme", readonly_user.email)
    ctx_all = client.get("/api/v1/scada/context")
    assert ctx_all.status_code == 200
    ctx_body = ctx_all.get_json()
    assert ctx_body["read_only"] is True
    assert ctx_body["webhook_configured"] is True
    assert secret not in json.dumps(ctx_body)
    assert len(ctx_body["points"]) == 2
    assert len(ctx_body["alarms"]) == 1
    assert ctx_body["summary"]["active_alarms"] == 1

    ctx_by_asset = client.get(f"/api/v1/scada/context?asset_uid={prv_asset.asset_uid}").get_json()
    assert [p["point_key"] for p in ctx_by_asset["points"]] == ["ZN-PRESS-01"]
    assert len(ctx_by_asset["alarms"]) == 1

    ctx_by_area = client.get(f"/api/v1/scada/context?service_area_id={area_north.id}").get_json()
    assert [p["point_key"] for p in ctx_by_area["points"]] == ["ZN-PRESS-01"]

    ctx_by_radius = client.get("/api/v1/scada/context?lat=48.4776&lng=-81.3302&radius_m=500").get_json()
    assert [p["point_key"] for p in ctx_by_radius["points"]] == ["ZN-PRESS-01"]

    # Readonly cannot acknowledge alarm (403)
    assert client.post(f"/api/v1/scada/alarms/{alarm_id}/ack").status_code == 403

    # 7. Tech acknowledges alarm -> status='acknowledged' + audit scada.alarm_acked
    _switch_user(client, "acme", tech_user.email)
    ack_resp = client.post(f"/api/v1/scada/alarms/{alarm_id}/ack")
    assert ack_resp.status_code == 200, ack_resp.get_json()
    ack_body = ack_resp.get_json()
    assert ack_body["status"] == "acknowledged"
    assert ack_body["acknowledged_by"] == tech_user.id
    assert ack_body["acknowledged_at"] is not None

    ack_audit = db.session.scalar(
        select(AuditLog).where(
            AuditLog.tenant_id == tenant.id,
            AuditLog.action == "scada.alarm_acked",
            AuditLog.entity_id == str(alarm_id),
        )
    )
    assert ack_audit is not None

    # 8. Telemetry returns to 'normal' -> clears open alarm; acking cleared alarm returns 409
    normal_payload = {
        "point_key": "ZN-PRESS-01",
        "label": "North Zone PRV Pressure",
        "point_type": "zone_pressure",
        "value": 58.2,
        "unit": "psi",
        "status": "normal",
        "observed_at": "2026-12-15T16:20:00Z",
    }
    ing_clear = _post_signed(client, "acme", normal_payload, secret)
    assert ing_clear.status_code == 200
    assert ing_clear.get_json()["alarms_cleared"] == 1
    assert ing_clear.get_json()["alarms"][0]["status"] == "cleared"

    assert client.post(f"/api/v1/scada/alarms/{alarm_id}/ack").status_code == 409

    # Context now shows 0 active/acknowledged alarms
    assert client.get("/api/v1/scada/context").get_json()["alarms"] == []

    # 9. Enable scada_auto_intake=True -> brand-new alarm auto-creates ServiceRequest, dedup repeat does NOT
    _switch_user(client, "acme", admin_user.email)
    rot2 = client.post("/api/v1/scada/webhook-secret", json={"scada_auto_intake": True})
    assert rot2.status_code == 200
    secret2 = rot2.get_json()["secret"]
    assert secret2 != secret

    # Old secret must immediately fail closed!
    assert _post_signed(client, "acme", normal_payload, secret).status_code == 401

    auto_alarm_payload = {
        "point_key": "LS-SOUTH-WW",
        "label": "South Lift Station Wet Well",
        "point_type": "lift_station_wet_well",
        "value": 4.95,
        "unit": "m",
        "status": "alarm",
        "lat": 48.4300,
        "lng": -81.3302,
        "observed_at": "2026-12-15T16:30:00Z",
        "alarm": {
            "dedup_key": "LS-SOUTH-HIGH-LEVEL",
            "severity": "critical",
            "message": "Wet well high-high level alarm (4.95 m)",
        },
    }
    auto1 = _post_signed(client, "acme", auto_alarm_payload, secret2)
    assert auto1.status_code == 200, auto1.get_json()
    auto1_body = auto1.get_json()
    assert auto1_body["alarms_created"] == 1
    assert len(auto1_body["service_requests_created"]) == 1
    created_sr_num = auto1_body["service_requests_created"][0]
    alarm2_id = auto1_body["alarms"][0]["id"]
    assert auto1_body["alarms"][0]["sr_number"] == created_sr_num

    sr_row = db.session.scalar(
        select(ServiceRequest).where(
            ServiceRequest.tenant_id == tenant.id,
            ServiceRequest.sr_number == created_sr_num,
        )
    )
    assert sr_row is not None
    assert sr_row.domain == "sewer"
    assert sr_row.priority == "emergency"

    # Repeat same dedup_key -> deduplicates and does NOT create another SR
    auto2 = _post_signed(client, "acme", auto_alarm_payload, secret2)
    assert auto2.status_code == 200
    assert auto2.get_json()["alarms_deduplicated"] == 1
    assert auto2.get_json()["service_requests_created"] == []

    all_tenant_alarms = db.session.scalars(
        select(ScadaAlarm).where(
            ScadaAlarm.tenant_id == tenant.id,
            ScadaAlarm.dedup_key == "LS-SOUTH-HIGH-LEVEL",
        )
    ).all()
    assert len(all_tenant_alarms) == 1
    assert all_tenant_alarms[0].occurrences == 2

    # 10. Strict cross-tenant isolation
    _switch_user(client, "other-scada", other_admin.email)
    other_ctx = client.get("/api/v1/scada/context").get_json()
    assert other_ctx["points"] == []
    assert other_ctx["alarms"] == []
    assert client.post(f"/api/v1/scada/alarms/{alarm2_id}/ack").status_code == 404


def test_bacti_checklist_lifecycle_oro_gate_rbac_and_isolation(app, client, tenant, admin_user, tech_user):
    supervisor_user = make_user(tenant, email="sup-bacti@acme.io", role_codes=["supervisor"])
    readonly_user = make_user(tenant, email="ro-bacti@acme.io", role_codes=["readonly"])

    other_tenant = make_tenant(slug="other-bacti", name="Other Bacti Utility")
    other_admin = make_user(other_tenant, email="admin@other-bacti.io", role_codes=["admin"])
    other_asset = make_asset(other_tenant, class_code="WAT_MAIN", asset_uid="WM-OTHER-BACTI")

    main_asset = make_asset(tenant, class_code="WAT_MAIN", asset_uid="WM-CAT2-100", coords=(-81.331, 48.478))
    wo = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-08001",
        type="reactive",
        category="main_break",
        priority="emergency",
        status="in_progress",
        title="Cat 2 break repair on Pine St",
        asset_id=main_asset.id,
        reported_by=tech_user.id,
        assigned_to=tech_user.id,
    )
    db.session.add(wo)
    db.session.flush()

    ir = IncidentReport(
        tenant_id=tenant.id,
        report_number="IR-2026-00010",
        report_type="watermain_break",
        status="draft",
        work_order_id=wo.id,
        asset_id=main_asset.id,
        created_by=tech_user.id,
        report_snapshot={"category": "cat_2"},
    )
    db.session.add(ir)
    db.session.commit()

    # Readonly cannot create checklist
    login_client(client, "acme", readonly_user.email)
    assert client.post("/api/v1/water-quality/bacti", json={"wo_number": wo.wo_number}).status_code == 403

    # Tech creates Cat 2 bacti checklist; cross-tenant FK rejected with 422
    _switch_user(client, "acme", tech_user.email)
    assert client.post("/api/v1/water-quality/bacti", json={"asset_uid": other_asset.asset_uid}).status_code == 422

    repaired_at = datetime(2026, 12, 15, 14, 0, 0, tzinfo=UTC)
    create_resp = client.post(
        "/api/v1/water-quality/bacti",
        json={
            "wo_number": wo.wo_number,
            "report_number": ir.report_number,
            "asset_uid": main_asset.asset_uid,
            "break_repaired_at": repaired_at.isoformat(),
        },
    )
    assert create_resp.status_code == 201, create_resp.get_json()
    created = create_resp.get_json()
    checklist_id = created["id"]
    assert created["category"] == "cat_2"
    assert created["status"] == "awaiting_1st_sample"
    assert created["ready_for_oro_clear"] is False
    assert created["wo_number"] == wo.wo_number
    assert created["report_number"] == ir.report_number
    assert created["asset_uid"] == main_asset.asset_uid
    assert datetime.fromisoformat(created["sample_1_due_at"]) == repaired_at + timedelta(hours=24)
    assert datetime.fromisoformat(created["sample_2_due_at"]) == repaired_at + timedelta(hours=48)

    created_audit = db.session.scalar(
        select(AuditLog).where(
            AuditLog.tenant_id == tenant.id,
            AuditLog.action == "bacti.created",
            AuditLog.entity_id == str(checklist_id),
        )
    )
    assert created_audit is not None

    # Sample 1 clear -> auto-transitions to awaiting_2nd_clear_sample
    patch1 = client.patch(
        f"/api/v1/water-quality/bacti/{checklist_id}",
        json={
            "sample_1_result": "clear",
            "sample_1_lab_ref": "LAB-2026-101A",
        },
    )
    assert patch1.status_code == 200, patch1.get_json()
    p1 = patch1.get_json()
    assert p1["status"] == "awaiting_2nd_clear_sample"
    assert p1["sample_1_collected_at"] is not None
    assert p1["sample_1_lab_ref"] == "LAB-2026-101A"
    assert p1["ready_for_oro_clear"] is False

    # ORO clear rejected (422) while Sample 2 is still pending
    _switch_user(client, "acme", supervisor_user.email)
    premature_clear = client.post(
        f"/api/v1/water-quality/bacti/{checklist_id}/oro-clear",
        json={"oro_notes": "Premature attempt"},
    )
    assert premature_clear.status_code == 422

    # Sample 2 positive -> auto-transitions to failed_resample_required
    _switch_user(client, "acme", tech_user.email)
    patch_pos = client.patch(
        f"/api/v1/water-quality/bacti/{checklist_id}",
        json={"sample_2_result": "positive", "sample_2_lab_ref": "LAB-2026-102P"},
    )
    assert patch_pos.status_code == 200
    assert patch_pos.get_json()["status"] == "failed_resample_required"

    # ORO clear rejected (422) when sample 2 is positive
    _switch_user(client, "acme", supervisor_user.email)
    assert (
        client.post(
            f"/api/v1/water-quality/bacti/{checklist_id}/oro-clear", json={"oro_notes": "Still failed"}
        ).status_code
        == 422
    )

    # Resample 2 comes back clear -> NEVER auto-clears without ORO sign-off!
    _switch_user(client, "acme", tech_user.email)
    patch2 = client.patch(
        f"/api/v1/water-quality/bacti/{checklist_id}",
        json={"sample_2_result": "clear", "sample_2_lab_ref": "LAB-2026-102B"},
    )
    assert patch2.status_code == 200
    p2 = patch2.get_json()
    assert p2["status"] == "awaiting_2nd_clear_sample"
    assert p2["ready_for_oro_clear"] is True

    # Tech cannot perform ORO clear (403)
    assert client.post(f"/api/v1/water-quality/bacti/{checklist_id}/oro-clear", json={}).status_code == 403

    # Readonly can GET list + summary, cannot PATCH or ORO clear
    _switch_user(client, "acme", readonly_user.email)
    list_before = client.get(f"/api/v1/water-quality/bacti?wo_number={wo.wo_number}&asset_uid={main_asset.asset_uid}")
    assert list_before.status_code == 200
    lb = list_before.get_json()
    assert lb["total"] == 1
    assert lb["summary"] == {
        "awaiting_1st_sample": 0,
        "awaiting_2nd_clear_sample": 1,
        "failed_resample_required": 0,
        "cleared": 0,
        "active_total": 1,
    }
    assert (
        client.patch(f"/api/v1/water-quality/bacti/{checklist_id}", json={"sample_1_lab_ref": "NO"}).status_code == 403
    )
    assert client.post(f"/api/v1/water-quality/bacti/{checklist_id}/oro-clear", json={}).status_code == 403

    # Supervisor (ORO) signs off -> status='cleared' + audit bacti.oro_cleared
    _switch_user(client, "acme", supervisor_user.email)
    clear_resp = client.post(
        f"/api/v1/water-quality/bacti/{checklist_id}/oro-clear",
        json={"oro_notes": "Both 24h & 48h samples absent total coliform / E. coli per O. Reg. 170/03."},
    )
    assert clear_resp.status_code == 200, clear_resp.get_json()
    cleared = clear_resp.get_json()
    assert cleared["status"] == "cleared"
    assert cleared["oro_cleared_by"] == supervisor_user.id
    assert cleared["oro_cleared_at"] is not None
    assert cleared["ready_for_oro_clear"] is False

    # Post-clear edits and double-clear blocked with 409 Conflict
    assert (
        client.patch(
            f"/api/v1/water-quality/bacti/{checklist_id}",
            json={"sample_2_lab_ref": "MUTATE-AFTER-CLEAR"},
        ).status_code
        == 409
    )
    assert client.post(f"/api/v1/water-quality/bacti/{checklist_id}/oro-clear", json={}).status_code == 409

    # Dashboard summary reflects cleared state
    list_after = client.get("/api/v1/water-quality/bacti?status=cleared").get_json()
    assert list_after["total"] == 1
    assert list_after["summary"]["cleared"] == 1
    assert list_after["summary"]["active_total"] == 0

    oro_audit = db.session.scalar(
        select(AuditLog).where(
            AuditLog.tenant_id == tenant.id,
            AuditLog.action == "bacti.oro_cleared",
            AuditLog.entity_id == str(checklist_id),
        )
    )
    assert oro_audit is not None

    # Strict cross-tenant isolation
    _switch_user(client, "other-bacti", other_admin.email)
    other_list = client.get("/api/v1/water-quality/bacti").get_json()
    assert other_list["total"] == 0
    assert other_list["summary"]["active_total"] == 0
    assert (
        client.patch(f"/api/v1/water-quality/bacti/{checklist_id}", json={"sample_1_lab_ref": "CROSS"}).status_code
        == 404
    )
    assert client.post(f"/api/v1/water-quality/bacti/{checklist_id}/oro-clear", json={}).status_code == 404


def test_migration_0046_reversible(app):
    from flask_migrate import downgrade as flask_migrate_downgrade
    from flask_migrate import upgrade as flask_migrate_upgrade
    from sqlalchemy import inspect as sa_inspect

    expected_tables = {"scada_telemetry_point", "scada_alarm", "bacti_sample_checklist"}

    with app.app_context():
        tables_before = set(sa_inspect(db.engine).get_table_names())
        assert expected_tables <= tables_before

        try:
            flask_migrate_downgrade(revision="0045_dispatcher_ops")
            tables_after_down = set(sa_inspect(db.engine).get_table_names())
            assert expected_tables.isdisjoint(tables_after_down)
        finally:
            flask_migrate_upgrade(revision="head")
        tables_after_up = set(sa_inspect(db.engine).get_table_names())
        assert expected_tables <= tables_after_up
