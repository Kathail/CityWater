from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

from flask_migrate import downgrade as flask_migrate_downgrade
from flask_migrate import upgrade as flask_migrate_upgrade
from sqlalchemy import inspect, select

from app.extensions import db
from app.models import (
    AuditLog,
    CallerNotificationLog,
    Crew,
    CrewMember,
    DispatchHandoffLog,
    ServiceRequest,
    WorkOrder,
)
from app.services.geometry import geojson_to_wkb
from app.services.sse import subscribe_tenant
from tests.conftest import login_client, make_tenant, make_user


def _make_crew(
    tenant_id: int,
    name: str,
    *,
    lead_user_id: int | None = None,
    dispatch_status: str = "available",
    coords: tuple[float, float] | None = None,
    equipment_kits: list[str] | None = None,
) -> Crew:
    crew = Crew(
        tenant_id=tenant_id,
        name=name,
        lead_user_id=lead_user_id,
        is_active=True,
        dispatch_status=dispatch_status,
        equipment_kits=equipment_kits or [],
        current_location=geojson_to_wkb({"type": "Point", "coordinates": list(coords)}) if coords else None,
    )
    db.session.add(crew)
    db.session.flush()
    return crew


def _make_sr(
    tenant_id: int,
    sr_number: str,
    *,
    priority: str = "normal",
    category: str = "no_water",
    domain: str = "water",
    status: str = "new",
    reported_at: datetime | None = None,
    coords: tuple[float, float] | None = (-81.3304, 48.4758),
    caller_name: str = "Alex Resident",
    caller_phone: str = "705-555-0101",
    caller_email: str = "alex@example.com",
    reported_address: str = "100 Algonquin Blvd W",
) -> ServiceRequest:
    sr = ServiceRequest(
        tenant_id=tenant_id,
        sr_number=sr_number,
        category=category,
        domain=domain,
        status=status,
        priority=priority,
        reported_at=reported_at or datetime.now(UTC),
        caller_name=caller_name,
        caller_phone=caller_phone,
        caller_email=caller_email,
        reported_address=reported_address,
        location=geojson_to_wkb({"type": "Point", "coordinates": list(coords)}) if coords else None,
    )
    db.session.add(sr)
    db.session.flush()
    return sr


def test_dispatch_board_sorting_sla_and_rbac(app, tenant, admin_user, tech_user, admin_client, tech_client):
    now = datetime.now(UTC)
    readonly_user = make_user(tenant, email="ro@acme.io", role_codes=["readonly"])
    db.session.commit()
    ro_client = app.test_client()
    login_client(ro_client, "acme", "ro@acme.io")

    # Crews
    c_far = _make_crew(
        tenant.id,
        "Crew Far",
        dispatch_status="available",
        coords=(-81.2000, 48.4758),
        equipment_kits=["Vac Truck"],
    )
    c_near = _make_crew(
        tenant.id,
        "Crew Near",
        lead_user_id=tech_user.id,
        dispatch_status="available",
        coords=(-81.3250, 48.4758),
        equipment_kits=["Valve Turner", "Main Break Clamp Kit"],
    )
    _make_crew(
        tenant.id,
        "Crew Busy",
        dispatch_status="on_site",
        coords=(-81.3304, 48.4758),
    )

    # SRs: normal ok, emergency ok, emergency breached, high at_risk
    _make_sr(tenant.id, "SR-2026-00001", priority="normal", reported_at=now - timedelta(minutes=10))
    _make_sr(tenant.id, "SR-2026-00002", priority="emergency", reported_at=now - timedelta(minutes=5))
    _make_sr(tenant.id, "SR-2026-00003", priority="emergency", reported_at=now - timedelta(minutes=45))
    _make_sr(tenant.id, "SR-2026-00004", priority="high", reported_at=now - timedelta(minutes=100))

    # Work orders: one assigned to tech_user, one assigned to admin_user
    wo_tech = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-00010",
        type="reactive",
        category="repair",
        priority="high",
        status="assigned",
        title="Tech WO",
        assigned_to=tech_user.id,
        crew_id=c_near.id,
    )
    wo_other = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-00011",
        type="reactive",
        category="repair",
        priority="normal",
        status="open",
        title="Admin WO",
        assigned_to=admin_user.id,
        crew_id=c_far.id,
    )
    db.session.add_all([wo_tech, wo_other])
    db.session.commit()

    resp = admin_client.get("/api/v1/dispatch/board")
    assert resp.status_code == 200
    body = resp.get_json()

    assert [q["sr_number"] for q in body["incoming_queue"]] == [
        "SR-2026-00003",  # emergency breached
        "SR-2026-00002",  # emergency ok
        "SR-2026-00004",  # high at_risk
        "SR-2026-00001",  # normal ok
    ]
    assert body["incoming_queue"][0]["sla"]["sla_state"] == "breached"
    assert body["incoming_queue"][2]["sla"]["sla_state"] == "at_risk"
    assert body["incoming_queue"][0]["nearest_crews"][0]["crew_id"] == c_near.id

    assert body["summary"]["crews_total"] == 3
    assert body["summary"]["crews_available"] == 2
    assert body["summary"]["crews_on_site"] == 1
    assert body["summary"]["queue_total"] == 4
    assert body["summary"]["queue_emergency"] == 2
    assert body["summary"]["sla_breached"] == 1
    assert body["summary"]["sla_at_risk"] == 1
    assert body["summary"]["active_work_orders_total"] == 2

    # Tech only sees own assigned active WO on board
    tech_resp = tech_client.get("/api/v1/dispatch/board")
    assert tech_resp.status_code == 200
    assert [w["wo_number"] for w in tech_resp.get_json()["active_work_orders"]] == ["WO-2026-00010"]

    # Readonly can read board, but is forbidden from all mutations
    ro_resp = ro_client.get("/api/v1/dispatch/board")
    assert ro_resp.status_code == 200
    assert (
        ro_client.patch(f"/api/v1/dispatch/crews/{c_near.id}/status", json={"dispatch_status": "on_site"}).status_code
        == 403
    )
    assert ro_client.post("/api/v1/dispatch/queue/SR-2026-00001/assign-nearest", json={}).status_code == 403
    assert (
        ro_client.post(
            "/api/v1/dispatch/service-requests/SR-2026-00001/notify-caller",
            json={"channel": "sms", "template_code": "received"},
        ).status_code
        == 403
    )
    assert (
        ro_client.post(
            "/api/v1/dispatch/handoffs",
            json={"entry_type": "shift_handoff", "summary": "Should be blocked"},
        ).status_code
        == 403
    )
    assert readonly_user.id is not None


def test_crew_status_update_audit_sse_and_tenant_fk_isolation(
    app, tenant, admin_user, tech_user, admin_client, tech_client
):
    other_tenant = make_tenant(slug="beta", name="Beta Water")
    other_wo = WorkOrder(
        tenant_id=other_tenant.id,
        wo_number="WO-2026-99999",
        type="reactive",
        category="repair",
        priority="normal",
        status="open",
        title="Other Tenant WO",
    )
    crew = _make_crew(tenant.id, "Crew 1")
    other_crew = _make_crew(tenant.id, "Crew 2")
    wo = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-00020",
        type="reactive",
        category="flushing",
        priority="normal",
        status="open",
        title="Own Tenant WO",
        crew_id=crew.id,
    )
    hidden_wo = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-00021",
        type="reactive",
        category="repair",
        priority="normal",
        status="open",
        title="Admin Only WO",
        assigned_to=admin_user.id,
    )
    db.session.add_all([other_wo, wo, hidden_wo, CrewMember(crew_id=crew.id, user_id=tech_user.id)])
    db.session.commit()

    # Cross-tenant active_work_order_id rejected
    bad_resp = admin_client.patch(
        f"/api/v1/dispatch/crews/{crew.id}/status",
        json={"active_work_order_id": other_wo.id},
    )
    assert bad_resp.status_code == 422

    # Tech forbidden from mutating a crew they do not belong to
    forbid_crew_resp = tech_client.patch(
        f"/api/v1/dispatch/crews/{other_crew.id}/status",
        json={"dispatch_status": "on_site"},
    )
    assert forbid_crew_resp.status_code == 403
    assert forbid_crew_resp.get_json()["error"]["code"] == "crew_forbidden"

    # Tech forbidden from binding an active_work_order_id they cannot view
    forbid_wo_resp = tech_client.patch(
        f"/api/v1/dispatch/crews/{crew.id}/status",
        json={"active_work_order_id": hidden_wo.id},
    )
    assert forbid_wo_resp.status_code == 403
    assert forbid_wo_resp.get_json()["error"]["code"] == "work_order_forbidden"

    with subscribe_tenant(tenant.id) as q_own, subscribe_tenant(other_tenant.id) as q_other:
        resp = tech_client.patch(
            f"/api/v1/dispatch/crews/{crew.id}/status",
            json={
                "dispatch_status": "on_site",
                "equipment_kits": ["Jetter", "Gas Monitor", "jetter"],
                "location": {"type": "Point", "coordinates": [-81.331, 48.476]},
                "active_work_order_id": wo.id,
            },
        )
        assert resp.status_code == 200
        payload = resp.get_json()
        assert payload["dispatch_status"] == "on_site"
        assert payload["equipment_kits"] == ["Jetter", "Gas Monitor"]
        assert payload["active_work_order_id"] == wo.id
        assert payload["active_work_order_number"] == "WO-2026-00020"
        assert payload["current_location"]["coordinates"] == [-81.331, 48.476]
        assert payload["status_updated_at"] is not None

        sse_msg = json.loads(q_own.get(timeout=1.0))
        assert sse_msg["type"] == "crew.status_updated"
        assert sse_msg["payload"]["id"] == crew.id
        assert q_other.empty()

    audit_row = db.session.scalar(
        select(AuditLog)
        .where(AuditLog.action == "crew.status_updated", AuditLog.entity_id == str(crew.id))
        .order_by(AuditLog.id.desc())
    )
    assert audit_row is not None


def test_one_click_assign_nearest_crew(app, tenant, tech_user, supervisor_client, tech_client):
    other_tenant = make_tenant(slug="gamma", name="Gamma Water")
    other_crew = _make_crew(other_tenant.id, "Other Crew", coords=(-81.3304, 48.4758))

    _make_crew(tenant.id, "Busy Closest", dispatch_status="on_site", coords=(-81.3304, 48.4758))
    _make_crew(tenant.id, "Far Available", dispatch_status="available", coords=(-81.1000, 48.4758))
    nearest = _make_crew(
        tenant.id,
        "Nearest Available",
        lead_user_id=tech_user.id,
        dispatch_status="available",
        coords=(-81.3280, 48.4758),
    )
    sr = _make_sr(tenant.id, "SR-2026-00100", priority="emergency", category="no_water")
    db.session.commit()

    # Tech forbidden
    assert tech_client.post(f"/api/v1/dispatch/queue/{sr.sr_number}/assign-nearest", json={}).status_code == 403

    # Cross-tenant crew_id rejected
    assert (
        supervisor_client.post(
            f"/api/v1/dispatch/queue/{sr.sr_number}/assign-nearest",
            json={"crew_id": other_crew.id},
        ).status_code
        == 422
    )

    with subscribe_tenant(tenant.id) as q_own:
        resp = supervisor_client.post(f"/api/v1/dispatch/queue/{sr.sr_number}/assign-nearest", json={})
        assert resp.status_code == 201
        data = resp.get_json()
        assert data["crew"]["id"] == nearest.id
        assert data["crew"]["dispatch_status"] == "en_route"
        assert data["crew"]["active_work_order_id"] == data["work_order"]["id"]
        assert data["work_order"]["status"] == "assigned"
        assert data["work_order"]["assigned_to"] == tech_user.id
        assert data["work_order"]["crew_id"] == nearest.id
        assert data["work_order"]["service_request_id"] == sr.id
        assert data["service_request"]["status"] == "dispatched"
        assert data["service_request"]["work_order_id"] == data["work_order"]["id"]

        sse_msg = json.loads(q_own.get(timeout=1.0))
        assert sse_msg["type"] == "dispatch.assigned"
        assert sse_msg["payload"]["sr_number"] == sr.sr_number

    # Re-assigning an already dispatched SR returns 409
    dup = supervisor_client.post(f"/api/v1/dispatch/queue/{sr.sr_number}/assign-nearest", json={})
    assert dup.status_code == 409

    audit_row = db.session.scalar(
        select(AuditLog).where(AuditLog.action == "dispatch.assigned", AuditLog.entity_id == str(sr.id))
    )
    assert audit_row is not None


def test_caller_templates_notify_and_history(app, tenant, supervisor_client, tech_client):
    sr = _make_sr(
        tenant.id,
        "SR-2026-00200",
        caller_name="Sam Caller",
        caller_phone="705-555-0199",
        caller_email="sam@example.com",
    )
    db.session.commit()

    tmpl_resp = tech_client.get("/api/v1/dispatch/caller-templates")
    assert tmpl_resp.status_code == 200
    codes = {t["code"] for t in tmpl_resp.get_json()["items"]}
    assert codes == {"received", "crew_en_route", "crew_on_site", "water_shutoff_notice", "resolved"}

    # Tech cannot notify caller
    assert (
        tech_client.post(
            f"/api/v1/dispatch/service-requests/{sr.sr_number}/notify-caller",
            json={"channel": "sms", "template_code": "received"},
        ).status_code
        == 403
    )

    sms_resp = supervisor_client.post(
        f"/api/v1/dispatch/service-requests/{sr.sr_number}/notify-caller",
        json={"channel": "sms", "template_code": "crew_en_route", "eta_minutes": 20, "crew_name": "Truck 4"},
    )
    assert sms_resp.status_code == 201
    sms_data = sms_resp.get_json()
    assert sms_data["recipient"] == "705-555-0199"
    assert sms_data["status"] == "sent"
    assert "Truck 4" in sms_data["body"]
    assert "20 minutes" in sms_data["body"]

    email_resp = supervisor_client.post(
        f"/api/v1/dispatch/service-requests/{sr.sr_number}/notify-caller",
        json={"channel": "email", "template_code": "water_shutoff_notice", "eta_minutes": 90},
    )
    assert email_resp.status_code == 201
    email_data = email_resp.get_json()
    assert email_data["recipient"] == "sam@example.com"
    assert email_data["subject"] == "Temporary Water Shutoff Notice (SR-2026-00200)"
    assert email_data["status"] == "sent"

    hist_resp = tech_client.get(f"/api/v1/dispatch/service-requests/{sr.sr_number}/notifications")
    assert hist_resp.status_code == 200
    items = hist_resp.get_json()["items"]
    assert len(items) == 2
    assert items[0]["channel"] == "email"
    assert items[1]["channel"] == "sms"

    audit_row = db.session.scalar(
        select(AuditLog).where(AuditLog.action == "dispatch.caller_notified", AuditLog.entity_id == str(sr.id))
    )
    assert audit_row is not None


def test_notify_caller_sms_rejected_in_prod_when_unconfigured(
    monkeypatch, app, tenant, supervisor_client
):
    assert tenant.slug != "demo"
    monkeypatch.setattr(app.config["SETTINGS"], "environment", "production")
    monkeypatch.setattr(app.config["SETTINGS"], "sms_provider", "auto")

    sr = _make_sr(
        tenant.id,
        "SR-2026-00201",
        caller_name="Prod Caller",
        caller_phone="705-555-0144",
    )
    db.session.commit()

    tmpl_resp = supervisor_client.get("/api/v1/dispatch/caller-templates")
    assert tmpl_resp.status_code == 200
    assert tmpl_resp.get_json()["sms_enabled"] is False

    sms_resp = supervisor_client.post(
        f"/api/v1/dispatch/service-requests/{sr.sr_number}/notify-caller",
        json={"channel": "sms", "template_code": "received"},
    )
    assert sms_resp.status_code == 422
    assert sms_resp.get_json()["error"]["code"] == "sms_not_configured"

    rows = db.session.scalars(
        select(CallerNotificationLog).where(CallerNotificationLog.service_request_id == sr.id)
    ).all()
    assert rows == []


def test_handoff_logs_escalation_ack_and_tenant_checks(
    app, tenant, admin_user, tech_user, supervisor_client, tech_client
):
    other_tenant = make_tenant(slug="delta", name="Delta Water")
    other_user = make_user(other_tenant, email="other@delta.io", role_codes=["supervisor"])
    sr = _make_sr(tenant.id, "SR-2026-00300")
    wo = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-00300",
        type="reactive",
        category="main_break",
        priority="emergency",
        status="in_progress",
        title="Main break on Cedar St",
        assigned_to=tech_user.id,
    )
    db.session.add(wo)
    db.session.commit()

    # Cross-tenant on_call_user_id rejected
    assert (
        supervisor_client.post(
            "/api/v1/dispatch/handoffs",
            json={
                "entry_type": "on_call_escalation",
                "severity": "urgent",
                "summary": "Escalated to wrong tenant user",
                "on_call_user_id": other_user.id,
            },
        ).status_code
        == 422
    )

    # Tech can create shift handoff
    create_resp = tech_client.post(
        "/api/v1/dispatch/handoffs",
        json={
            "entry_type": "on_call_escalation",
            "shift_label": "Night Shift -> Day Shift",
            "severity": "urgent",
            "summary": "Pressure drop in Zone 2 — on-call supervisor notified.",
            "on_call_user_id": admin_user.id,
            "sr_number": sr.sr_number,
            "wo_number": wo.wo_number,
            "meta": {"zone": "Zone 2"},
        },
    )
    assert create_resp.status_code == 201
    created = create_resp.get_json()
    assert created["sr_number"] == sr.sr_number
    assert created["wo_number"] == wo.wo_number
    assert created["on_call_user_id"] == admin_user.id
    assert created["acknowledged_at"] is None

    # List filter
    list_resp = supervisor_client.get("/api/v1/dispatch/handoffs?unacknowledged=1&entry_type=on_call_escalation")
    assert list_resp.status_code == 200
    assert len(list_resp.get_json()["items"]) == 1

    # Tech cannot ack
    assert tech_client.post(f"/api/v1/dispatch/handoffs/{created['id']}/ack").status_code == 403

    # Supervisor can ack
    ack_resp = supervisor_client.post(f"/api/v1/dispatch/handoffs/{created['id']}/ack")
    assert ack_resp.status_code == 200
    acked = ack_resp.get_json()
    assert acked["acknowledged_at"] is not None
    assert acked["acknowledged_by"] is not None

    # Unacknowledged list now empty
    after_list = supervisor_client.get("/api/v1/dispatch/handoffs?unacknowledged=1")
    assert after_list.get_json()["items"] == []

    # Verify audit records exist
    assert db.session.scalar(select(AuditLog).where(AuditLog.action == "dispatch.handoff")) is not None
    assert db.session.scalar(select(AuditLog).where(AuditLog.action == "dispatch.handoff_ack")) is not None


def test_sse_stream_endpoint_headers_and_tenant_scoping(app, tenant, admin_client, client):
    # Unauthenticated returns 401
    assert client.get("/api/v1/events/stream?once=1").status_code == 401

    # Query ?tenant_id=... MUST be ignored; stream always scopes to current_user.tenant_id
    resp = admin_client.get("/api/v1/events/stream?once=1&tenant_id=999999")
    assert resp.status_code == 200
    assert resp.headers["Content-Type"].startswith("text/event-stream")
    assert "no-cache" in resp.headers["Cache-Control"]
    assert "no-store" in resp.headers["Cache-Control"]
    assert resp.headers["X-Accel-Buffering"] == "no"

    raw = resp.get_data(as_text=True)
    assert "event: connected\n" in raw
    data_line = next(line for line in raw.splitlines() if line.startswith("data: "))
    event_obj = json.loads(data_line[len("data: ") :])
    assert event_obj["type"] == "connected"
    assert event_obj["payload"]["tenant_slug"] == tenant.slug
    assert "tenant_id" not in event_obj["payload"]


def test_migration_0045_downgrade_and_upgrade_reversible(app):
    inspector = inspect(db.engine)
    assert "dispatch_handoff_log" in inspector.get_table_names()
    assert "caller_notification_log" in inspector.get_table_names()
    crew_cols = {c["name"] for c in inspector.get_columns("crew")}
    assert {
        "dispatch_status",
        "equipment_kits",
        "current_location",
        "status_updated_at",
        "active_work_order_id",
    } <= crew_cols

    # Downgrade to 0044 and verify clean removal
    db.session.remove()
    try:
        flask_migrate_downgrade(revision="0044_incident_reports")
        inspector = inspect(db.engine)
        assert "dispatch_handoff_log" not in inspector.get_table_names()
        assert "caller_notification_log" not in inspector.get_table_names()
        crew_cols_after_down = {c["name"] for c in inspector.get_columns("crew")}
        assert not (
            {"dispatch_status", "equipment_kits", "current_location", "status_updated_at", "active_work_order_id"}
            & crew_cols_after_down
        )
    finally:
        # Upgrade back to head and verify clean restoration
        flask_migrate_upgrade(revision="head")
    inspector = inspect(db.engine)
    assert "dispatch_handoff_log" in inspector.get_table_names()
    assert "caller_notification_log" in inspector.get_table_names()
    crew_cols_after_up = {c["name"] for c in inspector.get_columns("crew")}
    assert {
        "dispatch_status",
        "equipment_kits",
        "current_location",
        "status_updated_at",
        "active_work_order_id",
    } <= crew_cols_after_up


def test_dispatch_board_redacts_hidden_work_orders_for_tech(
    app, tenant, admin_user, tech_user, admin_client, tech_client
):
    crew_mine = _make_crew(tenant.id, "Crew Mine", dispatch_status="on_site")
    crew_other = _make_crew(tenant.id, "Crew Other", dispatch_status="on_site")

    wo_visible = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-VIS-1",
        type="reactive",
        category="repair",
        priority="high",
        status="in_progress",
        title="Visible Crew Repair",
        assigned_to=admin_user.id,
        crew_id=crew_mine.id,
    )
    wo_hidden = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-HID-1",
        type="reactive",
        category="repair",
        priority="emergency",
        status="in_progress",
        title="Confidential Admin Repair",
        assigned_to=admin_user.id,
        crew_id=crew_other.id,
    )
    db.session.add_all([wo_visible, wo_hidden, CrewMember(crew_id=crew_mine.id, user_id=tech_user.id)])
    db.session.flush()

    crew_mine.active_work_order_id = wo_visible.id
    crew_other.active_work_order_id = wo_hidden.id

    h_visible = DispatchHandoffLog(
        tenant_id=tenant.id,
        entry_type="shift_handoff",
        severity="info",
        summary="Crew mine handoff",
        work_order_id=wo_visible.id,
        created_by=admin_user.id,
    )
    h_hidden = DispatchHandoffLog(
        tenant_id=tenant.id,
        entry_type="shift_handoff",
        severity="urgent",
        summary="Other crew handoff",
        work_order_id=wo_hidden.id,
        created_by=admin_user.id,
    )
    db.session.add_all([h_visible, h_hidden])
    db.session.commit()

    # Admin sees full active WO metadata on both crews and both handoffs
    admin_board = admin_client.get("/api/v1/dispatch/board").get_json()
    admin_crews = {c["id"]: c for c in admin_board["crews"]}
    assert admin_crews[crew_mine.id]["active_work_order_number"] == "WO-2026-VIS-1"
    assert admin_crews[crew_other.id]["active_work_order_number"] == "WO-2026-HID-1"
    assert admin_crews[crew_other.id]["active_work_order_title"] == "Confidential Admin Repair"
    admin_handoffs = {h["id"]: h for h in admin_board["handoff_logs"]}
    assert admin_handoffs[h_visible.id]["wo_number"] == "WO-2026-VIS-1"
    assert admin_handoffs[h_hidden.id]["wo_number"] == "WO-2026-HID-1"

    # Tech sees crew_mine WO (non-lead CrewMember) but hidden WO is redacted on crew_other and handoffs
    tech_board = tech_client.get("/api/v1/dispatch/board").get_json()
    tech_crews = {c["id"]: c for c in tech_board["crews"]}
    assert tech_crews[crew_mine.id]["active_work_order_id"] == wo_visible.id
    assert tech_crews[crew_mine.id]["active_work_order_number"] == "WO-2026-VIS-1"
    assert tech_crews[crew_mine.id]["active_work_order_title"] == "Visible Crew Repair"

    assert tech_crews[crew_other.id]["active_work_order_id"] is None
    assert tech_crews[crew_other.id]["active_work_order_number"] is None
    assert tech_crews[crew_other.id]["active_work_order_title"] is None

    tech_handoffs = {h["id"]: h for h in tech_board["handoff_logs"]}
    assert tech_handoffs[h_visible.id]["work_order_id"] == wo_visible.id
    assert tech_handoffs[h_visible.id]["wo_number"] == "WO-2026-VIS-1"
    assert tech_handoffs[h_hidden.id]["work_order_id"] is None
    assert tech_handoffs[h_hidden.id]["wo_number"] is None

    # Active work orders list includes crew_mine WO and excludes hidden WO
    assert [w["wo_number"] for w in tech_board["active_work_orders"]] == ["WO-2026-VIS-1"]

    # Standalone handoffs list also redacts hidden WO for tech
    list_handoffs = {h["id"]: h for h in tech_client.get("/api/v1/dispatch/handoffs").get_json()["items"]}
    assert list_handoffs[h_hidden.id]["work_order_id"] is None
    assert list_handoffs[h_hidden.id]["wo_number"] is None


def test_planner_cluster_preview_rbac(app, tenant, admin_client, supervisor_client, tech_client):
    make_user(tenant, email="ro-planner@acme.io", role_codes=["readonly"])
    make_user(tenant, email="intake-planner@acme.io", role_codes=["intake"])
    db.session.commit()

    ro_client = app.test_client()
    login_client(ro_client, "acme", "ro-planner@acme.io")
    intake_client = app.test_client()
    login_client(intake_client, "acme", "intake-planner@acme.io")

    payload = {"class_code": "WAT_HYD", "status_filter": "overdue"}
    assert admin_client.post("/api/v1/planner/cluster-preview", json=payload).status_code == 200
    assert supervisor_client.post("/api/v1/planner/cluster-preview", json=payload).status_code == 200
    assert ro_client.post("/api/v1/planner/cluster-preview", json=payload).status_code == 200
    assert tech_client.post("/api/v1/planner/cluster-preview", json=payload).status_code == 403
    assert intake_client.post("/api/v1/planner/cluster-preview", json=payload).status_code == 403
