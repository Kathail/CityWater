"""Postgres + PostGIS integration tests for the Maintenance Planner Workspace APIs."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta

from flask import g
from flask_migrate import downgrade as flask_migrate_downgrade
from flask_migrate import upgrade as flask_migrate_upgrade
from sqlalchemy import inspect as sa_inspect
from sqlalchemy import select

from app.extensions import db
from app.models import (
    AuditLog,
    Crew,
    CrewMember,
    GisAddress,
    GisServiceLateral,
    Inspection,
    ServiceArea,
    WorkOrder,
    WorkOrderAsset,
)
from app.services.geometry import geojson_to_wkb
from tests.conftest import login_client, make_asset, make_tenant, make_user


def _make_readonly_client(app, tenant):
    make_user(tenant, email="ro@acme.io", role_codes=["readonly"])
    db.session.commit()
    c = app.test_client()
    login_client(c, tenant.slug, "ro@acme.io")
    return c


# ---------------------------------------------------------------------------
# 1 & 2. PM Rule Engine + Regulatory Compliance Dashboard
# ---------------------------------------------------------------------------


def test_pm_rules_crud_and_compliance_dashboard(app, tenant, admin_client, tech_client):
    now = datetime.now(UTC)
    # Create standard watermain (serviced 200 days ago -> compliant on 365d baseline)
    std_main = make_asset(
        tenant,
        class_code="WAT_MAIN",
        asset_uid="WM-STD-01",
        coords=(-81.330, 48.475),
        attrs={"dead_end": False},
    )
    # Create dead-end watermain (serviced 200 days ago -> OVERDUE once 180d dead-end rule added!)
    dead_main = make_asset(
        tenant,
        class_code="WAT_MAIN",
        asset_uid="WM-DEAD-01",
        coords=(-81.331, 48.476),
        attrs={"dead_end": True},
    )
    # Hydrant serviced 320 days ago -> due_this_quarter on 365d AWWA baseline
    hyd = make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-01", coords=(-81.332, 48.477))
    # Never-serviced sanitary manhole -> overdue on 5-year MECP baseline
    make_asset(tenant, class_code="SAN_MH", asset_uid="MH-01", coords=(-81.333, 48.478))

    g.skip_tenant_filter = True
    # Record completed flushing WOs 200 days ago for both watermains
    for idx, asset in enumerate((std_main, dead_main), start=1):
        db.session.add(
            WorkOrder(
                tenant_id=tenant.id,
                wo_number=f"WO-2026-9000{idx}",
                type="planned",
                category="flushing",
                priority="normal",
                status="completed",
                title=f"Flushing {asset.asset_uid}",
                asset_id=asset.id,
                completed_at=now - timedelta(days=200),
            )
        )
    # Record hydrant flow inspection 320 days ago
    db.session.add(
        Inspection(
            tenant_id=tenant.id,
            inspection_number="INS-2026-90001",
            kind="hydrant_flow",
            status="approved",
            asset_id=hyd.id,
            performed_at=now - timedelta(days=320),
            data={"static_psi": 65, "residual_psi": 50, "flow_gpm": 1100},
        )
    )
    db.session.commit()

    # Tech cannot create PM rule (403)
    r_forbid = tech_client.post(
        "/api/v1/planner/pm-rules",
        json={
            "name": "Blocked",
            "class_code": "WAT_MAIN",
            "interval_days": 180,
        },
    )
    assert r_forbid.status_code == 403

    # Admin creates conditional dead-end rule (180 days)
    r_create = admin_client.post(
        "/api/v1/planner/pm-rules",
        json={
            "name": "Dead-end semi-annual flushing",
            "class_code": "WAT_MAIN",
            "attr_match": {"dead_end": True},
            "interval_days": 180,
            "regulatory_framework": "O. Reg. 170/03",
            "work_category": "flushing",
            "priority": "high",
            "estimated_hours": 1.5,
        },
    )
    assert r_create.status_code == 201, r_create.get_json()
    rule = r_create.get_json()
    rule_id = rule["id"]
    assert rule["interval_days"] == 180
    assert rule["attr_match"] == {"dead_end": True}

    # List rules
    r_list = admin_client.get("/api/v1/planner/pm-rules?class_code=WAT_MAIN")
    assert r_list.status_code == 200
    assert r_list.get_json()["total"] == 1

    # Evaluate compliance dashboard
    r_comp = admin_client.get("/api/v1/planner/compliance")
    assert r_comp.status_code == 200
    comp = r_comp.get_json()
    assert comp["total_assets"] == 4
    assert comp["compliant"] == 1  # WM-STD-01 (165d left)
    assert comp["due_this_quarter"] == 1  # HYD-01 (45d left)
    assert comp["overdue"] == 2  # WM-DEAD-01 (-20d via custom 180d rule) + MH-01 (never serviced)
    assert comp["compliance_pct"] == 50.0

    by_uid = {item["asset_uid"]: item for item in comp["items"]}
    assert by_uid["WM-DEAD-01"]["status"] == "overdue"
    assert by_uid["WM-DEAD-01"]["interval_days"] == 180
    assert by_uid["WM-DEAD-01"]["rule_source"] == "custom"
    assert by_uid["WM-STD-01"]["status"] == "compliant"
    assert by_uid["WM-STD-01"]["interval_days"] == 365
    assert by_uid["WM-STD-01"]["rule_source"] == "baseline"
    assert by_uid["HYD-01"]["status"] == "due_this_quarter"
    assert by_uid["MH-01"]["status"] == "overdue"

    frameworks = {f["regulatory_framework"]: f for f in comp["by_framework"]}
    assert {"MECP", "AWWA", "O. Reg. 170/03", "O. Reg. 588/17"}.issubset(frameworks.keys())
    assert frameworks["O. Reg. 170/03"]["total_assets"] == 2
    assert frameworks["O. Reg. 170/03"]["overdue"] == 1

    # PATCH rule to 300d -> dead-end main becomes compliant
    r_patch = admin_client.patch(f"/api/v1/planner/pm-rules/{rule_id}", json={"interval_days": 300})
    assert r_patch.status_code == 200
    assert r_patch.get_json()["interval_days"] == 300

    # DELETE rule -> soft delete + audit
    r_del = admin_client.delete(f"/api/v1/planner/pm-rules/{rule_id}")
    assert r_del.status_code == 200
    assert admin_client.get("/api/v1/planner/pm-rules").get_json()["total"] == 0

    g.skip_tenant_filter = True
    actions = set(
        db.session.scalars(
            select(AuditLog.action).where(AuditLog.tenant_id == tenant.id, AuditLog.entity_type == "PmRule")
        ).all()
    )
    assert "planner.pm_rule_saved" in actions
    assert "planner.pm_rule_deleted" in actions


# ---------------------------------------------------------------------------
# 3. Spatial Batch Route Clustering Preview & Commit
# ---------------------------------------------------------------------------


def test_spatial_cluster_preview_and_commit(app, tenant, admin_client, supervisor_client, tech_client):
    # Cluster 1 (Downtown): 3 overdue hydrants close together
    h1 = make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-DT-1", coords=(-81.330, 48.475))
    h2 = make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-DT-2", coords=(-81.329, 48.475))
    h3 = make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-DT-3", coords=(-81.328, 48.475))
    # Cluster 2 (South Porcupine, ~6km away): 1 overdue hydrant
    h4 = make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-SP-1", coords=(-81.240, 48.485))

    g.skip_tenant_filter = True
    crew = Crew(tenant_id=tenant.id, name="Water Ops A", is_active=True)
    db.session.add(crew)
    db.session.commit()

    # Tech cannot access planner cluster-preview (admin/supervisor/readonly only)
    r_prev_forbid = tech_client.post(
        "/api/v1/planner/cluster-preview",
        json={
            "class_code": "WAT_HYD",
            "status_filter": "overdue",
            "max_stops_per_route": 10,
            "max_radius_m": 1200,
        },
    )
    assert r_prev_forbid.status_code == 403

    # Preview does NOT create any WorkOrders
    r_prev = supervisor_client.post(
        "/api/v1/planner/cluster-preview",
        json={
            "class_code": "WAT_HYD",
            "status_filter": "overdue",
            "max_stops_per_route": 10,
            "max_radius_m": 1200,
        },
    )
    assert r_prev.status_code == 200, r_prev.get_json()
    prev = r_prev.get_json()
    assert prev["total_assets"] == 4
    assert prev["cluster_count"] == 2
    assert sorted(c["stop_count"] for c in prev["clusters"]) == [1, 3]
    assert all(c["polygon"]["type"] == "Polygon" for c in prev["clusters"])

    g.skip_tenant_filter = True
    assert db.session.scalars(select(WorkOrder).where(WorkOrder.tenant_id == tenant.id)).all() == []

    # Tech cannot commit clusters (403)
    r_forbid = tech_client.post(
        "/api/v1/planner/cluster-commit",
        json={"clusters": [{"asset_ids": [h1.id, h2.id]}]},
    )
    assert r_forbid.status_code == 403

    # Supervisor commits both clusters with crew assignment
    r_commit = supervisor_client.post(
        "/api/v1/planner/cluster-commit",
        json={
            "crew_id": crew.id,
            "scheduled_for": "2026-12-20T08:00:00Z",
            "clusters": [
                {
                    "title": "Downtown Hydrant Flow Route",
                    "asset_ids": [h1.id, h2.id, h3.id],
                    "work_category": "inspection",
                    "priority": "normal",
                    "estimated_hours": 2.25,
                },
                {
                    "title": "South Porcupine Hydrant Route",
                    "asset_uids": [h4.asset_uid],
                    "work_category": "inspection",
                    "priority": "high",
                },
            ],
        },
    )
    assert r_commit.status_code == 201, r_commit.get_json()
    wos = r_commit.get_json()["work_orders"]
    assert len(wos) == 2
    assert wos[0]["status"] == "assigned"
    assert wos[0]["crew_id"] == crew.id
    assert wos[0]["stop_count"] == 3
    assert [s["role"] for s in wos[0]["stops"]] == ["primary", "affected", "affected"]
    assert [s["sequence"] for s in wos[0]["stops"]] == [1, 2, 3]

    # Verify DB WorkOrderAsset rows and audit event
    g.skip_tenant_filter = True
    db_stops = list(
        db.session.scalars(
            select(WorkOrderAsset)
            .where(WorkOrderAsset.work_order_id == wos[0]["id"])
            .order_by(WorkOrderAsset.sequence.asc())
        ).all()
    )
    assert len(db_stops) == 3
    assert db_stops[0].role == "primary"

    audit_actions = set(db.session.scalars(select(AuditLog.action).where(AuditLog.tenant_id == tenant.id)).all())
    assert "planner.routes_committed" in audit_actions


# ---------------------------------------------------------------------------
# 4. Closed-Loop Defect Intake, Aging Backlog & Convert to WO
# ---------------------------------------------------------------------------


def test_defect_sync_idempotency_and_backlog_workflow(app, tenant, admin_client, tech_client):
    ro_client = _make_readonly_client(app, tenant)
    now = datetime.now(UTC)

    # 1. Seized valve
    make_asset(
        tenant,
        class_code="WAT_VLV",
        asset_uid="VLV-SEIZED-1",
        status="out_of_service",
        criticality=5,
        attrs={"seized": True},
        notes="Stem broken during exercise",
    )
    # 2. Frozen water service lateral in gis_service_laterals + frozen WAT_SVC asset
    main = make_asset(tenant, class_code="WAT_MAIN", asset_uid="WM-FRZ-1")
    make_asset(
        tenant,
        class_code="WAT_SVC",
        asset_uid="SVC-FRZ-1",
        attrs={"frozen": True},
        notes="Frozen service line reported",
    )
    g.skip_tenant_filter = True
    addr = GisAddress(
        tenant_id=tenant.id,
        loc_guid="LOC-FRZ-1",
        full_address="42 Pine St N",
        addr_norm="42 pine st n",
        geom=geojson_to_wkb({"type": "Point", "coordinates": [-81.33, 48.47]}),
        geom_utm=geojson_to_wkb({"type": "Point", "coordinates": [475600, 5369100]}, srid=26917),
    )
    db.session.add(addr)
    db.session.flush()
    db.session.add(
        GisServiceLateral(
            tenant_id=tenant.id,
            address_id=addr.id,
            service_type="water",
            main_asset_id=main.id,
            geom=geojson_to_wkb({"type": "LineString", "coordinates": [[-81.33, 48.47], [-81.331, 48.47]]}),
            status="frozen",
            tie_notes="Frozen lateral needs thaw",
        )
    )
    # 3. Grade 5 PACP CCTV inspection
    sewer = make_asset(tenant, class_code="SAN_MAIN", asset_uid="SAN-DEF-1")
    db.session.add(
        Inspection(
            tenant_id=tenant.id,
            inspection_number="INS-2026-CCTV5",
            kind="cctv",
            status="submitted",
            asset_id=sewer.id,
            performed_at=now - timedelta(days=40),
            overall_condition=5,
            data={"ratings": {"structural_qr": 5, "om_qr": 3}, "observations": []},
            notes="Collapsed pipe crown at 18m",
        )
    )
    db.session.commit()

    # Tech cannot trigger sync-defects (403)
    assert tech_client.post("/api/v1/planner/backlog/sync-defects").status_code == 403

    # First sync creates all 4 defect backlog items
    r_sync1 = admin_client.post("/api/v1/planner/backlog/sync-defects")
    assert r_sync1.status_code == 200, r_sync1.get_json()
    s1 = r_sync1.get_json()
    assert s1["created"] == 4
    assert s1["existing"] == 0

    # Second sync is strictly idempotent
    r_sync2 = admin_client.post("/api/v1/planner/backlog/sync-defects")
    assert r_sync2.status_code == 200
    s2 = r_sync2.get_json()
    assert s2["created"] == 0
    assert s2["existing"] == 4

    # List & filter backlog (with bounded pagination metadata)
    r_all_paged = admin_client.get("/api/v1/planner/backlog?page=1&page_size=2")
    assert r_all_paged.status_code == 200
    paged_body = r_all_paged.get_json()
    assert paged_body["total"] == 4
    assert paged_body["page"] == 1
    assert paged_body["page_size"] == 2
    assert len(paged_body["items"]) == 2
    assert "aging_summary" in paged_body

    r_list = admin_client.get("/api/v1/planner/backlog?source_type=pacp_defect")
    assert r_list.status_code == 200
    pacp_items = r_list.get_json()["items"]
    assert len(pacp_items) == 1
    assert pacp_items[0]["severity"] == "critical"
    assert pacp_items[0]["age_days"] >= 39
    assert pacp_items[0]["asset_uid"] == "SAN-DEF-1"

    # Readonly cannot create manual backlog item; tech CAN create manual defect item
    assert ro_client.post("/api/v1/planner/backlog", json={"title": "Blocked"}).status_code == 403
    r_manual = tech_client.post(
        "/api/v1/planner/backlog",
        json={
            "source_type": "manual",
            "asset_uid": "WM-FRZ-1",
            "title": "Valve box sunken in roadway",
            "severity": "medium",
            "estimated_hours": 2.5,
        },
    )
    assert r_manual.status_code == 201, r_manual.get_json()
    manual_id = r_manual.get_json()["id"]

    # Tech cannot defer or convert backlog item; admin CAN
    assert tech_client.patch(f"/api/v1/planner/backlog/{manual_id}", json={"status": "deferred"}).status_code == 403
    r_defer = admin_client.patch(
        f"/api/v1/planner/backlog/{manual_id}",
        json={
            "status": "deferred",
            "deferred_until": (date.today() + timedelta(days=21)).isoformat(),
            "deferral_reason": "Awaiting spring asphalt plant opening",
        },
    )
    assert r_defer.status_code == 200
    assert r_defer.get_json()["status"] == "deferred"

    # Convert PACP defect to WorkOrder
    pacp_id = pacp_items[0]["id"]
    assert tech_client.post(f"/api/v1/planner/backlog/{pacp_id}/convert-wo", json={}).status_code == 403
    r_conv = admin_client.post(
        f"/api/v1/planner/backlog/{pacp_id}/convert-wo",
        json={"scheduled_for": "2026-12-22T09:00:00Z"},
    )
    assert r_conv.status_code == 201, r_conv.get_json()
    conv = r_conv.get_json()
    assert conv["backlog_item"]["status"] == "scheduled"
    assert conv["backlog_item"]["work_order_number"] == conv["work_order"]["wo_number"]
    assert conv["work_order"]["priority"] == "emergency"

    # Converting again returns 409 Conflict
    assert admin_client.post(f"/api/v1/planner/backlog/{pacp_id}/convert-wo", json={}).status_code == 409


# ---------------------------------------------------------------------------
# 5. 90-Day Crew Workload Forecast vs. Capacity
# ---------------------------------------------------------------------------


def test_workload_forecast_uses_crew_capacity_and_aging(app, tenant, admin_client):
    now = datetime.now(UTC)
    g.skip_tenant_filter = True
    u1 = make_user(tenant, email="op1@acme.io", role_codes=["tech"])
    u2 = make_user(tenant, email="op2@acme.io", role_codes=["tech"])
    crew = Crew(tenant_id=tenant.id, name="Maintenance Crew", lead_user_id=u1.id, is_active=True)
    db.session.add(crew)
    db.session.flush()
    db.session.add(CrewMember(crew_id=crew.id, user_id=u1.id))
    db.session.add(CrewMember(crew_id=crew.id, user_id=u2.id))
    # Heavy scheduled WO this week -> triggers overload (> 70h)
    db.session.add(
        WorkOrder(
            tenant_id=tenant.id,
            wo_number="WO-2026-99001",
            type="planned",
            category="flushing",
            priority="normal",
            status="assigned",
            title="Major Zone Flush",
            scheduled_for=now + timedelta(hours=2),
            attrs={"estimated_hours": 75.0},
        )
    )
    db.session.commit()

    # Add an old deferred backlog item (> 90 days old)
    r_old = admin_client.post(
        "/api/v1/planner/backlog",
        json={
            "source_type": "deferred_pm",
            "title": "Deferred valve rehab",
            "status": "deferred",
            "estimated_hours": 8.0,
            "detected_at": (now - timedelta(days=110)).isoformat(),
            "deferred_until": (date.today() + timedelta(days=14)).isoformat(),
        },
    )
    assert r_old.status_code == 201

    r_fc = admin_client.get("/api/v1/planner/forecast")
    assert r_fc.status_code == 200
    fc = r_fc.get_json()
    assert fc["horizon_weeks"] == 13
    assert len(fc["weeks"]) == 13
    assert fc["active_crew_members"] == 2
    assert fc["weekly_capacity_hours"] == 70.0
    assert fc["capacity_source"] == "crews"
    assert fc["weeks"][0]["scheduled_hours"] >= 75.0
    assert fc["weeks"][0]["overloaded"] is True
    assert fc["overloaded_weeks"] >= 1
    assert fc["deferred_aging"]["bucket_90_plus"] == 1


# ---------------------------------------------------------------------------
# 6. Multi-Year Inspection Programs + PostGIS ServiceArea Filtering
# ---------------------------------------------------------------------------


def test_inspection_programs_with_live_progress_and_service_area(app, tenant, admin_client, tech_client):
    # Two sanitary mains inside District North, one outside
    s1 = make_asset(tenant, class_code="SAN_MAIN", asset_uid="SAN-N1", coords=(-81.330, 48.475))
    make_asset(tenant, class_code="SAN_MAIN", asset_uid="SAN-N2", coords=(-81.325, 48.476))
    make_asset(tenant, class_code="SAN_MAIN", asset_uid="SAN-OUT", coords=(-80.500, 48.000))

    g.skip_tenant_filter = True
    area = ServiceArea(
        tenant_id=tenant.id,
        code="DIST-N",
        name="District North",
        kind="sewer_system",
        geom=geojson_to_wkb(
            {
                "type": "MultiPolygon",
                "coordinates": [
                    [[[-81.35, 48.45], [-81.30, 48.45], [-81.30, 48.50], [-81.35, 48.50], [-81.35, 48.45]]]
                ],
            }
        ),
    )
    db.session.add(area)
    db.session.flush()

    # Inspect 1 of the 2 mains inside District North in 2026
    db.session.add(
        Inspection(
            tenant_id=tenant.id,
            inspection_number="INS-2026-PROG1",
            kind="cctv",
            status="approved",
            asset_id=s1.id,
            performed_at=datetime(2026, 6, 15, 10, 0, tzinfo=UTC),
            data={"ratings": {"structural_qr": 2, "om_qr": 1}, "observations": []},
        )
    )
    db.session.commit()

    # Tech cannot create program
    assert (
        tech_client.post(
            "/api/v1/planner/programs",
            json={"name": "Nope", "program_type": "pacp_cctv", "start_year": 2026, "end_year": 2030},
        ).status_code
        == 403
    )

    # Admin creates 5-year PACP program scoped to District North
    r_create = admin_client.post(
        "/api/v1/planner/programs",
        json={
            "name": "2026-2030 North PACP CCTV Cycle",
            "program_type": "pacp_cctv",
            "start_year": 2026,
            "end_year": 2030,
            "cycle_years": 5,
            "service_area_ids": [area.id],
            "annual_budget": 125000.0,
        },
    )
    assert r_create.status_code == 201, r_create.get_json()
    prog = r_create.get_json()
    assert prog["target_class_codes"] == ["SAN_MAIN"]
    assert prog["total_target_assets"] == 2
    assert prog["inspected_in_cycle"] == 1
    assert prog["progress_pct"] == 50.0

    # List & update
    r_list = admin_client.get("/api/v1/planner/programs?program_type=pacp_cctv")
    assert r_list.status_code == 200
    assert r_list.get_json()["total"] == 1

    r_patch = admin_client.patch(
        f"/api/v1/planner/programs/{prog['id']}",
        json={"service_area_ids": [], "status": "completed"},
    )
    assert r_patch.status_code == 200
    updated = r_patch.get_json()
    # Without service area filter, all 3 SAN_MAIN assets count -> 1/3 = 33.3%
    assert updated["total_target_assets"] == 3
    assert updated["inspected_in_cycle"] == 1
    assert updated["progress_pct"] == 33.3
    assert updated["status"] == "completed"

    # Soft delete
    r_del = admin_client.delete(f"/api/v1/planner/programs/{prog['id']}")
    assert r_del.status_code == 200
    assert admin_client.get("/api/v1/planner/programs").get_json()["total"] == 0


# ---------------------------------------------------------------------------
# 7. Cross-Tenant Isolation & Auth Gates
# ---------------------------------------------------------------------------


def test_cross_tenant_isolation_and_auth_gates(app, tenant, admin_client):
    # Unauthenticated returns 401
    anon = app.test_client()
    assert anon.get("/api/v1/planner/pm-rules").status_code == 401
    assert anon.get("/api/v1/planner/compliance").status_code == 401
    assert anon.get("/api/v1/planner/forecast").status_code == 401

    # Seed Tenant A resources
    a_asset = make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-T1")
    g.skip_tenant_filter = True
    a_crew = Crew(tenant_id=tenant.id, name="Tenant A Crew", is_active=True)
    a_area = ServiceArea(
        tenant_id=tenant.id,
        code="AREA-A",
        name="Area A",
        kind="water_system",
        geom=geojson_to_wkb(
            {
                "type": "MultiPolygon",
                "coordinates": [[[[-81.4, 48.4], [-81.3, 48.4], [-81.3, 48.5], [-81.4, 48.5], [-81.4, 48.4]]]],
            }
        ),
    )
    db.session.add_all([a_crew, a_area])
    db.session.commit()

    r_rule = admin_client.post(
        "/api/v1/planner/pm-rules",
        json={"name": "Tenant A Rule", "class_code": "WAT_HYD", "interval_days": 180},
    )
    a_rule_id = r_rule.get_json()["id"]

    r_bl = admin_client.post("/api/v1/planner/backlog", json={"title": "Tenant A Defect"})
    a_bl_id = r_bl.get_json()["id"]

    r_prog = admin_client.post(
        "/api/v1/planner/programs",
        json={"name": "Tenant A Program", "program_type": "hydrant_flow", "start_year": 2026, "end_year": 2027},
    )
    a_prog_id = r_prog.get_json()["id"]

    # Create Tenant B admin client
    tenant_b = make_tenant(slug="beta", name="Beta Water")
    make_user(tenant_b, email="admin@beta.io", role_codes=["admin"])
    db.session.commit()
    client_b = app.test_client()
    login_client(client_b, "beta", "admin@beta.io")

    # Tenant B sees empty lists and 404 on Tenant A IDs
    assert client_b.get("/api/v1/planner/pm-rules").get_json()["total"] == 0
    assert client_b.patch(f"/api/v1/planner/pm-rules/{a_rule_id}", json={"interval_days": 90}).status_code == 404
    assert client_b.delete(f"/api/v1/planner/pm-rules/{a_rule_id}").status_code == 404

    assert client_b.get("/api/v1/planner/compliance").get_json()["total_assets"] == 0

    assert client_b.get("/api/v1/planner/backlog").get_json()["total"] == 0
    assert client_b.patch(f"/api/v1/planner/backlog/{a_bl_id}", json={"status": "resolved"}).status_code == 404
    assert client_b.post(f"/api/v1/planner/backlog/{a_bl_id}/convert-wo", json={}).status_code == 404

    assert client_b.get("/api/v1/planner/programs").get_json()["total"] == 0
    assert client_b.patch(f"/api/v1/planner/programs/{a_prog_id}", json={"name": "Hijack"}).status_code == 404
    assert client_b.delete(f"/api/v1/planner/programs/{a_prog_id}").status_code == 404

    # Tenant B cannot reference Tenant A's asset, crew, or service area (422)
    assert (
        client_b.post(
            "/api/v1/planner/cluster-commit",
            json={"clusters": [{"asset_ids": [a_asset.id]}]},
        ).status_code
        == 422
    )
    b_asset = make_asset(tenant_b, class_code="WAT_HYD", asset_uid="HYD-T2")
    db.session.commit()
    assert (
        client_b.post(
            "/api/v1/planner/cluster-commit",
            json={"crew_id": a_crew.id, "clusters": [{"asset_ids": [b_asset.id]}]},
        ).status_code
        == 422
    )
    assert (
        client_b.post(
            "/api/v1/planner/programs",
            json={
                "name": "Cross-tenant area",
                "program_type": "hydrant_flow",
                "start_year": 2026,
                "end_year": 2027,
                "service_area_ids": [a_area.id],
            },
        ).status_code
        == 422
    )


# ---------------------------------------------------------------------------
# 8. Migration 0047 Reversibility
# ---------------------------------------------------------------------------


def test_migration_0047_reversibility(app):
    inspector = sa_inspect(db.engine)
    for tbl in ("pm_rule", "planner_backlog_item", "inspection_program"):
        assert inspector.has_table(tbl), f"expected table {tbl} after upgrade"

    pm_indexes = {idx["name"] for idx in inspector.get_indexes("pm_rule")}
    assert "ix_pm_rule_attr_match_gin" in pm_indexes

    # Downgrade 0047 -> 0046 and verify clean teardown
    db.session.remove()
    try:
        flask_migrate_downgrade(revision="0046_scada_and_bacti")
        inspector = sa_inspect(db.engine)
        for tbl in ("pm_rule", "planner_backlog_item", "inspection_program"):
            assert not inspector.has_table(tbl), f"table {tbl} should be dropped on downgrade"
    finally:
        # Re-upgrade cleanly back to head
        flask_migrate_upgrade(revision="head")
    inspector = sa_inspect(db.engine)
    for tbl in ("pm_rule", "planner_backlog_item", "inspection_program"):
        assert inspector.has_table(tbl), f"table {tbl} should be recreated on re-upgrade"
