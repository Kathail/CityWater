"""Integration tests for Phase 6 Timmins year simulation & FK-safe operational wipe."""

from __future__ import annotations

import json
from datetime import UTC, datetime

import pytest
from sqlalchemy import func, select

from app.cli.timmins_gis import (
    _upsert_address_batch,
    _upsert_street_batch,
    link_addresses_to_nearest_streets,
    wipe_tenant_operational_data,
)
from app.cli.timmins_network import seed_timmins_network
from app.cli.timmins_simulation import simulate_timmins_year
from app.extensions import db
from app.models import (
    Asset,
    AuditLog,
    Contractor,
    Crew,
    GisAddress,
    GisStreet,
    IncidentReport,
    Inspection,
    MaterialPreset,
    Role,
    Schedule,
    ServiceRequest,
    Tenant,
    User,
    WaterQualityReading,
    WorkOrder,
    WorkOrderMaterial,
    WorkOrderTimeLog,
)
from app.services.cctv_validation import validate_cctv
from app.services.gis import normalize_gis_text
from tests.conftest import login_client, make_asset, make_tenant, make_user


def _seed_timmins_gis_fixture(tenant_id: int) -> None:
    _upsert_street_batch(
        tenant_id,
        [
            {
                "tenant_id": tenant_id,
                "source_id": "ORN-6001",
                "full_name": "Algonquin Blvd E",
                "alt_name": "Highway 101",
                "road_class": "Arterial",
                "l_from_addr": 100,
                "l_to_addr": 300,
                "r_from_addr": 101,
                "r_to_addr": 301,
                "name_norm": normalize_gis_text("Algonquin Blvd E"),
                "geojson": json.dumps(
                    {"type": "MultiLineString", "coordinates": [[[-81.3340, 48.4775], [-81.3260, 48.4777]]]}
                ),
            },
            {
                "tenant_id": tenant_id,
                "source_id": "ORN-6002",
                "full_name": "Pine St S",
                "alt_name": None,
                "road_class": "Collector",
                "l_from_addr": 100,
                "l_to_addr": 220,
                "r_from_addr": 101,
                "r_to_addr": 221,
                "name_norm": normalize_gis_text("Pine St S"),
                "geojson": json.dumps(
                    {"type": "MultiLineString", "coordinates": [[[-81.3302, 48.4776], [-81.3302, 48.4725]]]}
                ),
            },
            {
                "tenant_id": tenant_id,
                "source_id": "ORN-6003",
                "full_name": "Third Ave",
                "alt_name": None,
                "road_class": "Collector",
                "l_from_addr": 100,
                "l_to_addr": 280,
                "r_from_addr": 101,
                "r_to_addr": 281,
                "name_norm": normalize_gis_text("Third Ave"),
                "geojson": json.dumps(
                    {"type": "MultiLineString", "coordinates": [[[-81.3340, 48.4755], [-81.3260, 48.4755]]]}
                ),
            },
            {
                "tenant_id": tenant_id,
                "source_id": "ORN-6004",
                "full_name": "Ross Ave E",
                "alt_name": None,
                "road_class": "Collector",
                "l_from_addr": 600,
                "l_to_addr": 760,
                "r_from_addr": 601,
                "r_to_addr": 761,
                "name_norm": normalize_gis_text("Ross Ave E"),
                "geojson": json.dumps(
                    {"type": "MultiLineString", "coordinates": [[[-81.3240, 48.4858], [-81.3180, 48.4859]]]}
                ),
            },
        ],
    )
    _upsert_address_batch(
        tenant_id,
        [
            {
                "tenant_id": tenant_id,
                "loc_guid": "NAR-6-220-ALG",
                "civic_num": "220",
                "street_name": "Algonquin",
                "street_type": "Blvd",
                "street_dir": "E",
                "unit": None,
                "community": "Timmins",
                "postal_code": "P4N 1B3",
                "full_address": "220 Algonquin Blvd E",
                "addr_norm": normalize_gis_text("220 Algonquin Blvd E"),
                "occupancy_type": "institutional",
                "unit_count": 1,
                "estimated_occupants": 110,
                "critical_facility_tag": "city_hall",
                "lat": 48.47782,
                "lng": -81.3302,
            },
            {
                "tenant_id": tenant_id,
                "loc_guid": "NAR-6-155-PINE",
                "civic_num": "155",
                "street_name": "Pine",
                "street_type": "St",
                "street_dir": "S",
                "unit": None,
                "community": "Timmins",
                "postal_code": "P4N 2K3",
                "full_address": "155 Pine St S",
                "addr_norm": normalize_gis_text("155 Pine St S"),
                "occupancy_type": "commercial",
                "unit_count": 4,
                "estimated_occupants": 24,
                "critical_facility_tag": None,
                "lat": 48.4748,
                "lng": -81.3300,
            },
            {
                "tenant_id": tenant_id,
                "loc_guid": "NAR-6-210-THIRD",
                "civic_num": "210",
                "street_name": "Third",
                "street_type": "Ave",
                "street_dir": None,
                "unit": None,
                "community": "Timmins",
                "postal_code": "P4N 1C9",
                "full_address": "210 Third Ave",
                "addr_norm": normalize_gis_text("210 Third Ave"),
                "occupancy_type": "multi_unit",
                "unit_count": 12,
                "estimated_occupants": 28,
                "critical_facility_tag": None,
                "lat": 48.4757,
                "lng": -81.3295,
            },
            {
                "tenant_id": tenant_id,
                "loc_guid": "NAR-6-700-ROSS",
                "civic_num": "700",
                "street_name": "Ross",
                "street_type": "Ave",
                "street_dir": "E",
                "unit": None,
                "community": "Timmins",
                "postal_code": "P4N 8P2",
                "full_address": "700 Ross Ave E",
                "addr_norm": normalize_gis_text("700 Ross Ave E"),
                "occupancy_type": "institutional",
                "unit_count": 1,
                "estimated_occupants": 320,
                "critical_facility_tag": "hospital",
                "lat": 48.48605,
                "lng": -81.3198,
            },
        ],
    )
    link_addresses_to_nearest_streets(tenant_id)


def test_simulate_timmins_year_requires_network_prereqs(app, tenant):
    with pytest.raises(ValueError, match="requires"):
        simulate_timmins_year(tenant, seed=42, months=12, scale=0.15)


def test_simulate_timmins_year_end_to_end_and_repeatable_wipe(app, client, tenant, admin_user):
    _seed_timmins_gis_fixture(tenant.id)
    small_targets = {
        "water_mains": 10,
        "hydrants": 12,
        "valves": 14,
        "sanitary_mains": 8,
        "manholes": 12,
        "lift_stations": 3,
        "storm_mains": 8,
        "catch_basins": 12,
    }
    seed_timmins_network(tenant, seed=42, targets=small_targets)

    fixed_now = datetime(2026, 12, 15, 16, 0, tzinfo=UTC)
    counts = simulate_timmins_year(tenant, seed=42, months=12, scale=0.15, now=fixed_now)

    assert counts["crews"] == 6
    assert counts["operators"] == 20
    assert counts["contractors"] == 6
    assert counts["material_presets"] == 12
    assert counts["seized_valves"] >= 2
    assert counts["bagged_hydrants"] >= 2
    assert counts["watermain_break_wos"] >= 4
    assert counts["restoration_wos"] >= 1
    assert counts["sewer_backup_wos"] >= 4
    assert counts["cctv_followup_wos"] >= 1
    assert counts["daily_wos"] >= 6
    assert counts["watermain_break_reports"] >= 3
    assert counts["sewer_backup_reports"] >= 3
    assert counts["locate_request_reports"] >= 2
    assert counts["water_quality_readings"] >= 13
    assert counts["low_residual_readings"] >= 3
    assert counts["unreviewed_low_residual"] >= 1
    assert counts["service_requests"] >= 12
    assert counts["time_logs"] >= 10
    assert counts["materials"] >= 4
    assert counts["schedules"] == 6
    assert counts["audit_logs"] >= 10

    # Verify tenant CBA rules configured
    db.session.refresh(tenant)
    assert tenant.settings["cba_rules"]["timezone"] == "America/Toronto"
    assert tenant.settings["cba_rules"]["call_in_min_hours"] == 3.0

    # Verify all 6 inspection kinds were seeded
    insp_kinds = set(
        db.session.scalars(
            select(Inspection.kind).where(Inspection.tenant_id == tenant.id).execution_options(skip_tenant_filter=True)
        ).all()
    )
    assert insp_kinds == {
        "hydrant_flow",
        "valve_exercise",
        "manhole",
        "catch_basin",
        "lift_station_round",
        "cctv",
    }

    # Verify seized valves and bagged hydrants + Fire Dept audit log
    seized_vlvs = db.session.scalars(
        select(Asset)
        .where(
            Asset.tenant_id == tenant.id,
            Asset.class_code == "WAT_VLV",
            Asset.status == "out_of_service",
        )
        .execution_options(skip_tenant_filter=True)
    ).all()
    assert len(seized_vlvs) >= 2
    assert all(v.attrs.get("seized") is True and v.attrs.get("valve_status") == "seized" for v in seized_vlvs)

    bagged_hyds = db.session.scalars(
        select(Asset)
        .where(
            Asset.tenant_id == tenant.id,
            Asset.class_code == "WAT_HYD",
            Asset.status == "out_of_service",
        )
        .execution_options(skip_tenant_filter=True)
    ).all()
    assert len(bagged_hyds) >= 2
    assert all(h.attrs.get("bagged") is True for h in bagged_hyds)

    bag_audit = db.session.scalars(
        select(AuditLog)
        .where(AuditLog.tenant_id == tenant.id, AuditLog.action == "hydrant.bagged")
        .execution_options(skip_tenant_filter=True)
    ).all()
    assert len(bag_audit) >= 2
    assert all(row.after and row.after.get("fire_dept_notified_at") for row in bag_audit)

    # Verify both municipal_main and private_lateral sewer backup reports exist
    sbk_reports = db.session.scalars(
        select(IncidentReport)
        .where(IncidentReport.tenant_id == tenant.id, IncidentReport.report_type == "sewer_backup")
        .execution_options(skip_tenant_filter=True)
    ).all()
    responsibilities = {r.report_snapshot["sewer_backup"]["responsibility"] for r in sbk_reports}
    assert {"municipal_main", "private_lateral"}.issubset(responsibilities)

    # Verify shift timesheet & maintenance summary APIs work cleanly on simulated data
    login_client(client, tenant.slug, admin_user.email)
    r_ts = client.get("/api/v1/reports/shift-timesheet?format=json")
    assert r_ts.status_code == 200
    assert len(r_ts.get_json()["rows"]) >= 5

    r_ms = client.get("/api/v1/reports/maintenance-summary?format=json")
    assert r_ms.status_code == 200
    assert len(r_ms.get_json()["rows"]) >= 1

    r_pacp = client.get("/api/v1/reports/pacp-rehab?format=json")
    assert r_pacp.status_code == 200
    assert len(r_pacp.get_json()["rows"]) >= 1

    # Verify FK-safe wipe clears all operational tables (including 0041-0044) while preserving GIS & admin
    wipe_counts = wipe_tenant_operational_data(tenant, keep_email=admin_user.email)
    assert wipe_counts["incident_report"] == counts["incident_reports"]
    assert wipe_counts["water_quality_reading"] == counts["water_quality_readings"]
    assert wipe_counts["contractor"] == 6
    assert wipe_counts["material_presets"] == 12
    assert wipe_counts["work_order"] == counts["work_orders_total"]
    assert wipe_counts["work_order_material"] == counts["materials"]

    for model in (
        IncidentReport,
        WaterQualityReading,
        Contractor,
        MaterialPreset,
        WorkOrder,
        WorkOrderTimeLog,
        ServiceRequest,
        Inspection,
        Schedule,
        Crew,
        Asset,
    ):
        rem = db.session.scalar(
            select(func.count(model.id)).where(model.tenant_id == tenant.id).execution_options(skip_tenant_filter=True)
        )
        assert rem == 0, f"{model.__tablename__} had {rem} rows remaining after wipe"
    assert db.session.scalar(select(func.count(WorkOrderMaterial.id))) == 0

    # Preserved tables intact
    assert db.session.scalar(select(func.count(Tenant.id)).where(Tenant.id == tenant.id)) == 1
    assert (
        db.session.scalar(
            select(func.count(Role.id)).where(Role.tenant_id == tenant.id).execution_options(skip_tenant_filter=True)
        )
        >= 5
    )
    assert (
        db.session.scalar(
            select(func.count(User.id)).where(User.tenant_id == tenant.id).execution_options(skip_tenant_filter=True)
        )
        == 1
    )
    assert (
        db.session.scalar(
            select(func.count(GisStreet.id))
            .where(GisStreet.tenant_id == tenant.id)
            .execution_options(skip_tenant_filter=True)
        )
        == 4
    )
    assert (
        db.session.scalar(
            select(func.count(GisAddress.id))
            .where(GisAddress.tenant_id == tenant.id)
            .execution_options(skip_tenant_filter=True)
        )
        == 4
    )

    # Repeatability: wipe -> seed-timmins-network -> simulate-timmins-year succeeds cleanly a second time
    seed_timmins_network(tenant, seed=42, targets=small_targets)
    counts2 = simulate_timmins_year(tenant, seed=42, months=12, scale=0.15, now=fixed_now)
    assert counts2["operators"] == 20
    assert counts2["incident_reports"] == counts["incident_reports"]


def test_quick_tour_featured_sewer_main_has_pacp_defects_and_manholes(app, client, tenant, admin_user):
    _seed_timmins_gis_fixture(tenant.id)
    small_targets = {
        "water_mains": 10,
        "hydrants": 12,
        "valves": 14,
        "sanitary_mains": 8,
        "manholes": 12,
        "lift_stations": 3,
        "storm_mains": 8,
        "catch_basins": 12,
    }
    seed_timmins_network(tenant, seed=42, targets=small_targets)
    fixed_now = datetime(2026, 12, 15, 16, 0, tzinfo=UTC)
    simulate_timmins_year(tenant, seed=42, months=12, scale=0.15, now=fixed_now)

    login_client(client, tenant.slug, admin_user.email)

    # Exact lookup used by DemoGuideStrip ("Try: Find Sewer Jetting Manholes")
    r_list = client.get("/api/v1/assets?class=SAN_MAIN&page_size=1")
    assert r_list.status_code == 200
    items = r_list.get_json()["items"]
    assert len(items) == 1
    featured_uid = items[0]["asset_uid"]

    r_trace = client.get(f"/api/v1/assets/{featured_uid}/sewer-trace")
    assert r_trace.status_code == 200
    trace = r_trace.get_json()

    assert trace["mode"] == "topology"
    assert trace["setup_manhole"] is not None
    assert trace["check_manhole"] is not None
    assert trace["setup_manhole"]["class_code"] == "SAN_MH"
    assert trace["check_manhole"]["class_code"] == "SAN_MH"
    assert trace["setup_manhole"]["asset_uid"] != trace["check_manhole"]["asset_uid"]

    assert trace["summary"]["pacp_defect_count"] >= 2
    assert len(trace["pacp_defects"]) >= 1
    target_pacp = next(p for p in trace["pacp_defects"] if p["asset_uid"] == featured_uid)
    assert target_pacp["defect_count"] == 2
    assert [d["code"] for d in target_pacp["defects"]] == ["RMJ", "FM"]
    assert target_pacp["structural_rating"] == 4
    assert target_pacp["om_rating"] == 4

    # Confirm the stored CCTV Inspection.data passes full PACP codebook validation.
    stored_insp = db.session.scalar(
        select(Inspection)
        .where(
            Inspection.tenant_id == tenant.id,
            Inspection.inspection_number == target_pacp["inspection_number"],
        )
        .execution_options(skip_tenant_filter=True)
    )
    assert stored_insp is not None
    validate_cctv(stored_insp.data)


def test_wipe_demo_data_cli_safeguards_non_demo_tenants(app, tenant, admin_user):
    make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-KEEP-1", coords=(-81.33015, 48.47762))
    db.session.commit()

    runner = app.test_cli_runner()

    # Refuses non-demo tenant without --allow-non-demo
    res_blocked = runner.invoke(args=["wipe-demo-data", "--tenant", tenant.slug, "--yes"])
    assert res_blocked.exit_code != 0
    assert "Refusing to wipe non-demo tenant" in res_blocked.output

    # Assets on non-demo tenant remain untouched
    rem_after_block = db.session.scalar(
        select(func.count(Asset.id)).where(Asset.tenant_id == tenant.id).execution_options(skip_tenant_filter=True)
    )
    assert rem_after_block == 1

    # Service-level safeguard also blocks explicit allow_non_demo=False
    with pytest.raises(ValueError, match="Refusing to wipe non-demo tenant"):
        wipe_tenant_operational_data(tenant, allow_non_demo=False)

    # Explicit --allow-non-demo permits wiping non-demo tenant
    res_allowed = runner.invoke(args=["wipe-demo-data", "--tenant", tenant.slug, "--yes", "--allow-non-demo"])
    assert res_allowed.exit_code == 0, res_allowed.output
    rem_after_allow = db.session.scalar(
        select(func.count(Asset.id)).where(Asset.tenant_id == tenant.id).execution_options(skip_tenant_filter=True)
    )
    assert rem_after_allow == 0

    # Dedicated 'demo' tenant wipes cleanly via default --tenant demo without --allow-non-demo
    demo_tenant = make_tenant(slug="demo", name="Timmins Demo")
    make_user(demo_tenant, email="admin@demo.citywater.io", role_codes=["admin"])
    make_asset(demo_tenant, class_code="WAT_HYD", asset_uid="HYD-DEMO-1", coords=(-81.33015, 48.47762))
    db.session.commit()

    res_demo = runner.invoke(args=["wipe-demo-data", "--yes"])
    assert res_demo.exit_code == 0, res_demo.output
    rem_demo = db.session.scalar(
        select(func.count(Asset.id)).where(Asset.tenant_id == demo_tenant.id).execution_options(skip_tenant_filter=True)
    )
    assert rem_demo == 0
