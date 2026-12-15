from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from flask import g
from sqlalchemy import select

from app.extensions import db
from app.models import (
    AuditLog,
    Crew,
    MaterialPreset,
    ServiceArea,
    WorkOrder,
    WorkOrderAsset,
    WorkOrderTimeLog,
)
from app.services.geometry import geojson_to_wkb
from tests.conftest import login_client, make_asset, make_tenant, make_user


def _make_service_area(tenant_id: int, *, code: str, name: str, kind: str = "maintenance") -> ServiceArea:
    """Create a Timmins Central square polygon around (-81.33, 48.475)."""
    g.skip_tenant_filter = True
    poly = {
        "type": "MultiPolygon",
        "coordinates": [
            [
                [
                    [-81.35, 48.46],
                    [-81.31, 48.46],
                    [-81.31, 48.49],
                    [-81.35, 48.49],
                    [-81.35, 48.46],
                ]
            ]
        ],
    }
    area = ServiceArea(
        tenant_id=tenant_id,
        code=code,
        name=name,
        kind=kind,
        geom=geojson_to_wkb(poly),
    )
    db.session.add(area)
    db.session.flush()
    return area


def test_cba_rules_endpoints_and_tenant_isolation(app, admin_client, tech_client, supervisor_client):
    # Any authenticated user can read defaults
    resp = tech_client.get("/api/v1/tenant/cba-rules")
    assert resp.status_code == 200
    body = resp.get_json()
    assert body["call_in_min_hours"] == 3.0
    assert body["ot_multiplier"] == 1.5
    assert body["sunday_holiday_multiplier"] == 2.0
    assert "sewer_premium_per_hr" in body["premiums"]

    # Non-admins cannot patch CBA rules
    assert tech_client.patch("/api/v1/tenant/cba-rules", json={"call_in_min_hours": 4.0}).status_code == 403
    assert supervisor_client.patch("/api/v1/tenant/cba-rules", json={"call_in_min_hours": 4.0}).status_code == 403

    # Admin updates CBA rules -> persisted & audit logged
    upd = admin_client.patch(
        "/api/v1/tenant/cba-rules",
        json={
            "call_in_min_hours": 4.0,
            "standby_flat_hours": 2.5,
            "premiums": {"sewer_premium_per_hr": 2.25, "confined_space_per_hr": 3.0},
        },
    )
    assert upd.status_code == 200
    updated = upd.get_json()
    assert updated["call_in_min_hours"] == 4.0
    assert updated["standby_flat_hours"] == 2.5
    assert updated["premiums"]["sewer_premium_per_hr"] == 2.25

    # General PATCH /api/v1/tenant must preserve cba_rules
    t_upd = admin_client.patch("/api/v1/tenant", json={"settings": {"units": "metric"}})
    assert t_upd.status_code == 200
    after_general = admin_client.get("/api/v1/tenant/cba-rules").get_json()
    assert after_general["call_in_min_hours"] == 4.0

    # Audit log recorded
    g.skip_tenant_filter = True
    audit = db.session.scalar(select(AuditLog).where(AuditLog.action == "cba_rules_update"))
    assert audit is not None

    # Tenant B remains unaffected (default 3.0h)
    tenant_b = make_tenant(slug="beta", name="Beta Water")
    make_user(tenant_b, email="admin@beta.io", role_codes=["admin"])
    db.session.commit()
    client_b = app.test_client()
    login_client(client_b, "beta", "admin@beta.io")
    body_b = client_b.get("/api/v1/tenant/cba-rules").get_json()
    assert body_b["call_in_min_hours"] == 3.0


def test_shift_profiles_self_and_supervisor_and_cross_tenant_guards(
    app, tenant, tech_user, supervisor_client, tech_client
):
    g.skip_tenant_filter = True
    crew_a = Crew(tenant_id=tenant.id, name="Water Distribution Crew A", is_active=True)
    db.session.add(crew_a)
    tenant_b = make_tenant(slug="other", name="Other Utility")
    crew_b = Crew(tenant_id=tenant_b.id, name="Foreign Crew", is_active=True)
    user_b = make_user(tenant_b, email="op@other.io", role_codes=["tech"])
    ro_user = make_user(tenant, email="ro@acme.io", role_codes=["readonly"])
    db.session.add(crew_b)
    db.session.commit()

    # Supervisor sets tech's assigned vehicle, home crew, labor code, shift pattern
    resp = supervisor_client.patch(
        f"/api/v1/users/{tech_user.user_uid}/shift-profile",
        json={
            "assigned_vehicle": "TRK-412",
            "home_crew_id": crew_a.id,
            "default_labor_code": "OPS-WAT",
            "shift_pattern": "day",
        },
    )
    assert resp.status_code == 200
    prof = resp.get_json()
    assert prof["assigned_vehicle"] == "TRK-412"
    assert prof["active_vehicle"] == "TRK-412"
    assert prof["using_spare_vehicle"] is False
    assert prof["home_crew_name"] == "Water Distribution Crew A"

    # Cross-tenant crew_id is rejected
    bad_crew = supervisor_client.patch(
        f"/api/v1/users/{tech_user.user_uid}/shift-profile",
        json={"home_crew_id": crew_b.id},
    )
    assert bad_crew.status_code == 422

    # Cross-tenant user_uid returns 404
    bad_user = supervisor_client.patch(
        f"/api/v1/users/{user_b.user_uid}/shift-profile",
        json={"assigned_vehicle": "TRK-999"},
    )
    assert bad_user.status_code == 404

    # Tech performs 1-tap spare vehicle swap for today
    swap = tech_client.patch("/api/v1/field/me/profile", json={"spare_vehicle": "TRK-905"})
    assert swap.status_code == 200
    swap_body = swap.get_json()
    assert swap_body["active_vehicle"] == "TRK-905"
    assert swap_body["using_spare_vehicle"] is True
    assert swap_body["spare_vehicle_date"] == datetime.now(UTC).date().isoformat()

    # Readonly cannot update /field/me/profile
    ro_client = app.test_client()
    login_client(ro_client, "acme", ro_user.email)
    assert ro_client.patch("/api/v1/field/me/profile", json={"spare_vehicle": "TRK-1"}).status_code == 403


def test_material_presets_crud_and_tenant_isolation(app, supervisor_client, tech_client):
    # Tech cannot create presets
    assert (
        tech_client.post(
            "/api/v1/material-presets",
            json={"code": "CLAMP-150", "description": "150mm Repair Clamp"},
        ).status_code
        == 403
    )

    # Supervisor creates presets
    c1 = supervisor_client.post(
        "/api/v1/material-presets",
        json={
            "code": "CLAMP-150",
            "description": "150mm Stainless Repair Clamp",
            "unit": "ea",
            "default_qty": "1",
            "unit_cost": "185.50",
            "work_categories": ["main_break", "repair"],
        },
    )
    assert c1.status_code == 201
    p1 = c1.get_json()
    assert p1["code"] == "CLAMP-150"

    # Duplicate code -> 409
    dup = supervisor_client.post(
        "/api/v1/material-presets",
        json={"code": "CLAMP-150", "description": "Duplicate"},
    )
    assert dup.status_code == 409

    # Tech lists presets filtered by category
    listed = tech_client.get("/api/v1/material-presets?category=main_break").get_json()
    assert [p["code"] for p in listed["items"]] == ["CLAMP-150"]
    listed_other = tech_client.get("/api/v1/material-presets?category=flushing").get_json()
    assert listed_other["items"] == []

    # Patch & delete
    patched = supervisor_client.patch(f"/api/v1/material-presets/{p1['id']}", json={"unit_cost": "199.00"})
    assert patched.status_code == 200
    assert Decimal(patched.get_json()["unit_cost"]) == Decimal("199.00")

    # Tenant B cannot see or delete Tenant A's preset
    tenant_b = make_tenant(slug="gamma", name="Gamma Water")
    make_user(tenant_b, email="admin@gamma.io", role_codes=["admin"])
    db.session.commit()
    client_b = app.test_client()
    login_client(client_b, "gamma", "admin@gamma.io")
    assert client_b.get("/api/v1/material-presets").get_json()["items"] == []
    assert client_b.delete(f"/api/v1/material-presets/{p1['id']}").status_code == 404

    assert supervisor_client.delete(f"/api/v1/material-presets/{p1['id']}").status_code == 204


def test_gps_context_and_quick_complete_with_material_presets(app, tenant, tech_user, supervisor_client, tech_client):
    _make_service_area(tenant.id, code="TIM-CEN", name="Timmins Central", kind="water_system")

    # Create 10 active assets + 1 abandoned asset near (-81.33, 48.475)
    assets = []
    for i in range(10):
        a = make_asset(
            tenant,
            asset_uid=f"HYD-{i:03d}",
            coords=(-81.33 + i * 0.0005, 48.475),
            address_cached=f"{100 + i} Algonquin Blvd E",
        )
        assets.append(a)
    make_asset(
        tenant,
        asset_uid="HYD-ABANDONED",
        coords=(-81.33, 48.475),
        status="abandoned",
    )

    # Cross-tenant asset at exact same coordinates must NOT appear
    tenant_b = make_tenant(slug="delta", name="Delta Water")
    make_asset(tenant_b, asset_uid="FOREIGN-HYD", coords=(-81.33, 48.475))

    # Material preset
    g.skip_tenant_filter = True
    preset = MaterialPreset(
        tenant_id=tenant.id,
        code="CURB-BOX",
        description="Curb Stop Service Box",
        unit="ea",
        default_qty=Decimal("1"),
        unit_cost=Decimal("95.00"),
        work_categories=["repair"],
        is_active=True,
    )
    db.session.add(preset)

    # Active Daily WO scheduled today assigned to tech_user with 2 route stops
    now = datetime.now(UTC)
    daily_wo = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-5001",
        type="planned",
        category="flushing",
        priority="normal",
        status="in_progress",
        title="Daily Timmins Central Hydrant Route",
        assigned_to=tech_user.id,
        scheduled_for=now,
        asset_id=assets[0].id,
        attrs={"daily_system_wo": True, "domain": "water"},
    )
    db.session.add(daily_wo)
    db.session.flush()
    db.session.add(
        WorkOrderAsset(
            work_order_id=daily_wo.id,
            asset_id=assets[0].id,
            tenant_id=tenant.id,
            role="primary",
            sequence=1,
        )
    )
    db.session.add(
        WorkOrderAsset(
            work_order_id=daily_wo.id,
            asset_id=assets[1].id,
            tenant_id=tenant.id,
            role="affected",
            sequence=2,
        )
    )
    db.session.commit()

    tech_client.patch("/api/v1/field/me/profile", json={"assigned_vehicle": "TRK-412"})

    # Query GPS context at (-81.33, 48.475)
    ctx_resp = tech_client.get("/api/v1/field/me/context?lat=48.475&lng=-81.33")
    assert ctx_resp.status_code == 200
    ctx = ctx_resp.get_json()
    assert [a["code"] for a in ctx["service_areas"]] == ["TIM-CEN"]
    assert len(ctx["nearby_assets"]) == 8
    assert ctx["nearby_assets"][0]["asset_uid"] == "HYD-000"
    assert ctx["nearby_assets"][0]["distance_m"] == 0.0
    assert all(a["asset_uid"] not in {"HYD-ABANDONED", "FOREIGN-HYD"} for a in ctx["nearby_assets"])
    assert ctx["active_vehicle"] == "TRK-412"
    assert len(ctx["daily_work_orders"]) == 1
    assert ctx["daily_work_orders"][0]["wo_number"] == "WO-2026-5001"
    assert ctx["daily_work_orders"][0]["stops_total"] == 2
    assert ctx["daily_work_orders"][0]["stops_completed"] == 0

    # Quick-complete stop 1 with material preset
    qc = tech_client.post(
        f"/api/v1/work-orders/{daily_wo.wo_number}/assets/HYD-000/quick-complete",
        json={
            "notes": "Flushed clear in 6 min, replaced curb box",
            "task_data": {"flush_minutes": 6, "residual_mg_l": 0.85},
            "preset_codes": ["CURB-BOX"],
            "preset_quantities": {"CURB-BOX": "2"},
        },
    )
    assert qc.status_code == 200
    wo_body = qc.get_json()
    stop_0 = next(s for s in wo_body["assets"] if s["asset_uid"] == "HYD-000")
    assert stop_0["completed_at"] is not None
    assert stop_0["completion_notes"] == "Flushed clear in 6 min, replaced curb box"
    assert stop_0["task_data"]["residual_mg_l"] == 0.85
    assert len(wo_body["materials"]) == 1
    assert wo_body["materials"][0]["material_code"] == "CURB-BOX"
    assert Decimal(wo_body["materials"][0]["quantity"]) == Decimal("2")
    assert Decimal(wo_body["materials_total"]) == Decimal("190.00")

    # Unknown preset rejected cleanly
    bad_qc = tech_client.post(
        f"/api/v1/work-orders/{daily_wo.wo_number}/assets/HYD-001/quick-complete",
        json={"preset_codes": ["DOES-NOT-EXIST"]},
    )
    assert bad_qc.status_code == 422


def test_auto_attach_sr_to_daily_wo_and_split_to_standalone(app, tenant, tech_user, supervisor_client, tech_client):
    area = _make_service_area(tenant.id, code="TIM-CEN", name="Timmins Central", kind="water_system")
    hydrant = make_asset(tenant, asset_uid="HYD-SPLIT-1", coords=(-81.33, 48.475))

    g.skip_tenant_filter = True
    daily_wo = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-7001",
        type="planned",
        category="flushing",
        priority="normal",
        status="in_progress",
        title="Daily Water Zone Route",
        assigned_to=tech_user.id,
        scheduled_for=datetime.now(UTC),
        attrs={"daily_system_wo": True, "domain": "water", "service_area_id": area.id},
    )
    db.session.add(daily_wo)
    db.session.commit()

    # Create a water SR inside Timmins Central
    sr_resp = supervisor_client.post(
        "/api/v1/service-requests",
        json={
            "category": "discoloured_water",
            "domain": "water",
            "priority": "high",
            "reported_address": "220 Algonquin Blvd E",
            "location": {"type": "Point", "coordinates": [-81.33, 48.475]},
            "asset_uid": hydrant.asset_uid,
            "description": "Rusty water at tap",
        },
    )
    assert sr_resp.status_code == 201
    sr_number = sr_resp.get_json()["service_request"]["sr_number"]

    # Dispatch with auto_attach_daily=True -> attaches to WO-2026-7001 instead of creating a new WO!
    disp = supervisor_client.post(
        f"/api/v1/service-requests/{sr_number}/dispatch",
        json={
            "auto_attach_daily": True,
            "work_order": {
                "title": "Check discoloured water",
                "category": "flushing",
                "assigned_to": tech_user.id,
            },
        },
    )
    assert disp.status_code == 200
    disp_body = disp.get_json()
    assert disp_body["status"] == "dispatched"
    assert disp_body["work_order_number"] == "WO-2026-7001"

    # Now operator 1-clicks Split to Standalone WO
    split = tech_client.post(f"/api/v1/service-requests/{sr_number}/split-wo", json={})
    assert split.status_code == 201
    split_body = split.get_json()
    assert split_body["previous_wo_number"] == "WO-2026-7001"
    new_wo_num = split_body["work_order"]["wo_number"]
    assert new_wo_num != "WO-2026-7001"
    assert split_body["service_request"]["work_order_number"] == new_wo_num

    # Fallback when domain has NO matching active Daily WO (sewer SR)
    sewer_sr = supervisor_client.post(
        "/api/v1/service-requests",
        json={
            "category": "sewer_backup",
            "domain": "sewer",
            "priority": "emergency",
            "description": "Basement backup",
        },
    ).get_json()["service_request"]["sr_number"]
    sewer_disp = supervisor_client.post(
        f"/api/v1/service-requests/{sewer_sr}/dispatch",
        json={
            "auto_attach_daily": True,
            "work_order": {
                "title": "Respond to sewer backup",
                "category": "cleaning",
                "assigned_to": tech_user.id,
            },
        },
    )
    assert sewer_disp.status_code == 200
    assert sewer_disp.get_json()["work_order_number"] != "WO-2026-7001"

    # Audit trail recorded split
    g.skip_tenant_filter = True
    split_audit = db.session.scalar(select(AuditLog).where(AuditLog.action == "sr_split_wo"))
    assert split_audit is not None


def test_shift_timesheet_json_csv_pdf_and_visibility(app, tenant, tech_user, admin_client, tech_client):
    other_tech = make_user(tenant, email="tech2@acme.io", full_name="=EVIL_TECH", role_codes=["tech"])
    db.session.commit()

    # Set explicit tenant CBA timezone so shift classification is independent of DB host TZ
    tz_resp = admin_client.patch("/api/v1/tenant/cba-rules", json={"timezone": "America/Toronto"})
    assert tz_resp.status_code == 200

    # Configure tech's vehicle + spare override on 2026-06-09
    admin_client.patch(
        f"/api/v1/users/{tech_user.user_uid}/shift-profile",
        json={
            "assigned_vehicle": "TRK-412",
            "spare_vehicle": "TRK-888",
            "spare_vehicle_date": "2026-06-09",
        },
    )

    g.skip_tenant_filter = True
    wo_reg = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-9001",
        type="planned",
        category="flushing",
        priority="normal",
        status="in_progress",
        title="Hydrant flushing",
        assigned_to=tech_user.id,
        attrs={"domain": "water"},
    )
    wo_emerg = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-9002",
        type="reactive",
        category="cleaning",
        priority="emergency",
        status="in_progress",
        title="Emergency sewer call-in",
        assigned_to=tech_user.id,
        attrs={"domain": "sewer", "cba_premiums": ["confined_space_per_hr"]},
    )
    db.session.add_all([wo_reg, wo_emerg])
    db.session.flush()

    local_tz = ZoneInfo("America/Toronto")
    # Shift 1: Mon 2026-06-08 07:00-15:00 local (8h regular on assigned TRK-412)
    db.session.add(
        WorkOrderTimeLog(
            tenant_id=tenant.id,
            work_order_id=wo_reg.id,
            user_id=tech_user.id,
            started_at=datetime(2026, 6, 8, 7, 0, tzinfo=local_tz),
            ended_at=datetime(2026, 6, 8, 15, 0, tzinfo=local_tz),
            hours_decimal=Decimal("8.00"),
            notes="Regular shift",
        )
    )
    # Shift 2: Tue 2026-06-09 22:00-23:00 local (1h emergency sewer call-in on spare TRK-888 -> 2h top-up!)
    db.session.add(
        WorkOrderTimeLog(
            tenant_id=tenant.id,
            work_order_id=wo_emerg.id,
            user_id=tech_user.id,
            started_at=datetime(2026, 6, 9, 22, 0, tzinfo=local_tz),
            ended_at=datetime(2026, 6, 9, 23, 0, tzinfo=local_tz),
            hours_decimal=Decimal("1.00"),
            notes="Emergency call-in confined space",
        )
    )
    # Other tech log (must be hidden from tech_user, visible to admin)
    db.session.add(
        WorkOrderTimeLog(
            tenant_id=tenant.id,
            work_order_id=wo_reg.id,
            user_id=other_tech.id,
            started_at=datetime(2026, 6, 8, 8, 0, tzinfo=local_tz),
            ended_at=datetime(2026, 6, 8, 10, 0, tzinfo=local_tz),
            hours_decimal=Decimal("2.00"),
            notes="Assist",
        )
    )
    db.session.commit()

    # Tech gets ONLY their own 2 shifts
    t_json = tech_client.get("/api/v1/reports/shift-timesheet?from=2026-06-01&to=2026-06-30")
    assert t_json.status_code == 200
    t_rows = t_json.get_json()["rows"]
    assert len(t_rows) == 2
    assert t_rows[0][0] == "2026-06-08"
    assert t_rows[0][3] == "TRK-412"
    assert t_rows[0][6] == 8.0  # regular_hours
    assert t_rows[1][0] == "2026-06-09"
    assert t_rows[1][3] == "TRK-888 (spare)"
    assert t_rows[1][7] == 1.0  # ot_1_5x_hours
    assert t_rows[1][9] == 2.0  # call_in_top_up_hours
    assert t_rows[1][10] == 4.5  # total_payable_hours (3h * 1.5x)
    assert "sewer_premium_per_hr" in t_rows[1][11]
    assert "confined_space_per_hr" in t_rows[1][11]

    # Tech cannot query another operator's user_uid
    forbid = tech_client.get(f"/api/v1/reports/shift-timesheet?user_uid={other_tech.user_uid}")
    assert forbid.status_code == 403

    # Admin sees all 3 shifts and CSV neutralizes '=EVIL_TECH'
    a_csv = admin_client.get("/api/v1/reports/shift-timesheet?format=csv&from=2026-06-01&to=2026-06-30")
    assert a_csv.status_code == 200
    assert a_csv.mimetype == "text/csv"
    csv_body = a_csv.get_data(as_text=True)
    assert "'=EVIL_TECH" in csv_body

    # PDF renders validly
    a_pdf = admin_client.get("/api/v1/reports/shift-timesheet?format=pdf&from=2026-06-01&to=2026-06-30")
    assert a_pdf.status_code == 200
    assert a_pdf.mimetype == "application/pdf"
    assert a_pdf.get_data().startswith(b"%PDF-")

    # Catalog lists shift-timesheet
    catalog = admin_client.get("/api/v1/reports").get_json()
    assert any(item["slug"] == "shift-timesheet" for item in catalog)

    # Tenant isolation: Tenant B sees 0 rows
    tenant_b = make_tenant(slug="omega", name="Omega Water")
    make_user(tenant_b, email="admin@omega.io", role_codes=["admin"])
    db.session.commit()
    client_b = app.test_client()
    login_client(client_b, "omega", "admin@omega.io")
    assert client_b.get("/api/v1/reports/shift-timesheet").get_json()["rows"] == []
