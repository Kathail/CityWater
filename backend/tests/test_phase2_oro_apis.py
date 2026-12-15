"""API integration tests for Phase 2: ORO valve isolation, sewer trace, hydrant bagging, and water quality logs."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from geoalchemy2.shape import from_shape
from shapely.geometry import LineString, Point
from sqlalchemy import select

from app.extensions import db
from app.models import (
    AssetLink,
    AuditLog,
    Crew,
    GisAddress,
    GisServiceLateral,
    Inspection,
    WorkOrderAsset,
)
from tests.conftest import login_client, make_asset, make_tenant, make_user


def _switch_user(client, slug: str, email: str) -> None:
    client.post("/api/v1/auth/logout")
    login_client(client, slug, email)


def _make_address(
    tenant_id: int,
    *,
    loc_guid: str,
    civic_num: str,
    street_name: str,
    full_address: str,
    occupancy_type: str = "residential",
    unit_count: int = 1,
    estimated_occupants: int = 3,
    critical_facility_tag: str | None = None,
    coords: tuple[float, float] = (-81.3302, 48.4776),
) -> GisAddress:
    addr = GisAddress(
        tenant_id=tenant_id,
        loc_guid=loc_guid,
        civic_num=civic_num,
        street_name=street_name,
        full_address=full_address,
        addr_norm=full_address.lower(),
        occupancy_type=occupancy_type,
        unit_count=unit_count,
        estimated_occupants=estimated_occupants,
        critical_facility_tag=critical_facility_tag,
        geom=from_shape(Point(coords[0], coords[1]), srid=4326),
        geom_utm=from_shape(Point(475600.0, 5369400.0), srid=26917),
    )
    db.session.add(addr)
    db.session.flush()
    return addr


def _make_lateral(
    tenant_id: int,
    *,
    address_id: int,
    service_type: str,
    main_asset_id: int,
    tie_notes: str,
    coords: tuple[tuple[float, float], tuple[float, float]] = ((-81.3302, 48.4776), (-81.3302, 48.4775)),
) -> GisServiceLateral:
    lat = GisServiceLateral(
        tenant_id=tenant_id,
        address_id=address_id,
        service_type=service_type,
        main_asset_id=main_asset_id,
        geom=from_shape(LineString(list(coords)), srid=4326),
        shutoff_geom=from_shape(Point(coords[0][0], coords[0][1]), srid=4326),
        tie_notes=tie_notes,
        status="active",
    )
    db.session.add(lat)
    db.session.flush()
    return lat


def test_oro_isolation_skips_seized_valve_computes_impact_and_dispatches_wo(app, client, tenant, admin_user, tech_user):
    readonly_user = make_user(tenant, email="ro@acme.io", role_codes=["readonly"])
    other_tenant = make_tenant(slug="other-oro", name="Other ORO")
    other_user = make_user(other_tenant, email="admin@other-oro.io", role_codes=["admin"])
    other_crew = Crew(tenant_id=other_tenant.id, name="Other Crew")
    db.session.add(other_crew)
    db.session.flush()

    main_break = make_asset(
        tenant,
        class_code="WAT_MAIN",
        asset_uid="WM-BREAK-1",
        coords=(-81.3310, 48.4775),
        tie_notes="200mm DI under Algonquin",
    )
    vlv_west = make_asset(
        tenant,
        class_code="WAT_VLV",
        asset_uid="VLV-WEST",
        coords=(-81.3315, 48.4775),
        tie_notes="2.4m N of curb at Pine St",
    )
    vlv_seized = make_asset(
        tenant,
        class_code="WAT_VLV",
        asset_uid="VLV-SEIZED",
        coords=(-81.3305, 48.4775),
        status="out_of_service",
        attrs={"seized": True},
        tie_notes="Box frozen / seized",
    )
    main_east = make_asset(tenant, class_code="WAT_MAIN", asset_uid="WM-EAST-2", coords=(-81.3300, 48.4775))
    vlv_outer = make_asset(
        tenant,
        class_code="WAT_VLV",
        asset_uid="VLV-OUTER",
        coords=(-81.3295, 48.4775),
        tie_notes="1.8m W of Cedar St hydrant",
    )
    hyd_1 = make_asset(
        tenant,
        class_code="WAT_HYD",
        asset_uid="HYD-BLK-1",
        coords=(-81.3311, 48.4776),
        tie_notes="Aux valve 1.5m S",
    )
    hyd_2 = make_asset(
        tenant,
        class_code="WAT_HYD",
        asset_uid="HYD-BLK-2",
        coords=(-81.3301, 48.4776),
        tie_notes="Aux valve 2.0m N",
    )

    for src, dst, ltype in (
        (main_break.id, vlv_west.id, "isolates"),
        (main_break.id, vlv_seized.id, "isolates"),
        (main_break.id, hyd_1.id, "feeds"),
        (vlv_seized.id, main_east.id, "connected_to"),
        (main_east.id, vlv_outer.id, "isolates"),
        (main_east.id, hyd_2.id, "feeds"),
    ):
        db.session.add(AssetLink(tenant_id=tenant.id, from_asset_id=src, to_asset_id=dst, link_type=ltype))

    # Addresses on break main (baseline) and expanded east main
    addr_10 = _make_address(
        tenant.id,
        loc_guid="G-10",
        civic_num="10",
        street_name="Algonquin",
        full_address="10 Algonquin Blvd E",
        unit_count=1,
        estimated_occupants=4,
    )
    addr_2 = _make_address(
        tenant.id,
        loc_guid="G-2",
        civic_num="2",
        street_name="Algonquin",
        full_address="2 Algonquin Blvd E",
        unit_count=2,
        estimated_occupants=5,
    )
    addr_crit = _make_address(
        tenant.id,
        loc_guid="G-700",
        civic_num="700",
        street_name="Algonquin",
        full_address="700 Algonquin Blvd E",
        occupancy_type="institutional",
        unit_count=1,
        estimated_occupants=180,
        critical_facility_tag="hospital",
    )
    _make_lateral(
        tenant.id, address_id=addr_10.id, service_type="water", main_asset_id=main_break.id, tie_notes="CS-10"
    )
    _make_lateral(tenant.id, address_id=addr_2.id, service_type="water", main_asset_id=main_break.id, tie_notes="CS-2")
    _make_lateral(
        tenant.id,
        address_id=addr_crit.id,
        service_type="water",
        main_asset_id=main_east.id,
        tie_notes="CS-700 hospital main",
    )
    db.session.commit()

    login_client(client, "acme", "admin@acme.io")
    resp = client.get("/api/v1/assets/WM-BREAK-1/isolation")
    assert resp.status_code == 200, resp.get_json()
    body = resp.get_json()

    assert body["mode"] == "topology"
    assert [v["asset_uid"] for v in body["isolation_valves"]] == ["VLV-OUTER", "VLV-WEST"]
    assert [v["asset_uid"] for v in body["skipped_valves"]] == ["VLV-SEIZED"]
    assert body["isolation_valves"][1]["tie_notes"] == "2.4m N of curb at Pine St"
    assert [h["asset_uid"] for h in body["affected_hydrants"]] == ["HYD-BLK-1", "HYD-BLK-2"]
    assert [m["asset_uid"] for m in body["affected_mains"]] == ["WM-EAST-2"]

    # Sorted numerically: 2, 10, 700
    assert [a["civic_number"] for a in body["affected_addresses"]] == ["2", "10", "700"]
    assert body["affected_addresses"][0]["curb_stop_tie_notes"] == "CS-2"
    assert len(body["critical_facilities"]) == 1
    assert body["critical_facilities"][0]["critical_facility_type"] == "hospital"
    assert "hospital" in body["critical_facilities"][0]["alert"]

    impact = body["impact"]
    assert impact["buildings_affected"] == 3
    assert impact["units_affected"] == 4
    assert impact["estimated_people_affected"] == 189
    assert impact["out_of_service_hydrants"] == 2
    assert impact["critical_facility_count"] == 1
    assert impact["blast_radius_delta"] == {
        "triggered": True,
        "skipped_valve_count": 1,
        "extra_valves_to_close": 0,  # 2 outer valves vs 2 baseline valves
        "extra_mains": 1,
        "extra_hydrants": 1,
        "extra_buildings": 1,
        "extra_units": 1,
        "extra_occupants": 180,
    }

    # Cross-tenant assignee / crew rejected
    assert (
        client.post(
            "/api/v1/assets/WM-BREAK-1/isolation/dispatch",
            json={"assigned_to": other_user.id},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/assets/WM-BREAK-1/isolation/dispatch",
            json={"crew_id": other_crew.id},
        ).status_code
        == 422
    )

    # 1-click isolation dispatch succeeds
    disp = client.post(
        "/api/v1/assets/WM-BREAK-1/isolation/dispatch",
        json={"assigned_to": tech_user.id, "priority": "emergency"},
    )
    assert disp.status_code == 201, disp.get_json()
    dbody = disp.get_json()
    wo = dbody["work_order"]
    assert wo["status"] == "assigned"
    assert wo["category"] == "main_break"
    assert wo["priority"] == "emergency"
    assert wo["assigned_to"] == tech_user.id
    assert [s["asset_uid"] for s in wo["assets"]] == [
        "WM-BREAK-1",
        "VLV-OUTER",
        "VLV-WEST",
        "HYD-BLK-1",
        "HYD-BLK-2",
    ]
    assert "2.4m N of curb at Pine St" in wo["assets"][2]["notes"]

    # Verify DB WorkOrderAsset stops and audit log
    stops = db.session.scalars(
        select(WorkOrderAsset).where(WorkOrderAsset.work_order_id == wo["id"]).order_by(WorkOrderAsset.sequence.asc())
    ).all()
    assert len(stops) == 5
    audit_row = db.session.scalar(
        select(AuditLog).where(AuditLog.action == "isolation.dispatched", AuditLog.entity_id == str(wo["id"]))
    )
    assert audit_row is not None
    assert audit_row.after["wo_number"] == wo["wo_number"]

    # Readonly role cannot dispatch
    _switch_user(client, "acme", readonly_user.email)
    assert client.post("/api/v1/assets/WM-BREAK-1/isolation/dispatch", json={}).status_code == 403

    # Other tenant cannot see or dispatch tenant A's asset
    _switch_user(client, "other-oro", "admin@other-oro.io")
    assert client.get("/api/v1/assets/WM-BREAK-1/isolation").status_code == 404
    assert client.post("/api/v1/assets/WM-BREAK-1/isolation/dispatch", json={}).status_code == 404


def test_sewer_trace_and_vac_truck_dispatch_with_pacp_and_surcharge_homes(app, client, tenant, admin_user, tech_user):
    readonly_user = make_user(tenant, email="ro-sew@acme.io", role_codes=["readonly"])

    mh_up = make_asset(
        tenant,
        class_code="SAN_MH",
        asset_uid="SAN-MH-UP",
        coords=(-81.3315, 48.4770),
        tie_notes="3.1m S of Elm St centerline",
    )
    main_up = make_asset(tenant, class_code="SAN_MAIN", asset_uid="SAN-MAIN-UP", coords=(-81.3318, 48.4770))
    main_target = make_asset(tenant, class_code="SAN_MAIN", asset_uid="SAN-MAIN-BLK", coords=(-81.3310, 48.4770))
    mh_down = make_asset(
        tenant,
        class_code="SAN_MH",
        asset_uid="SAN-MH-DOWN",
        coords=(-81.3305, 48.4770),
        tie_notes="4.0m E of catch basin #12",
    )

    for src, dst in ((main_up.id, mh_up.id), (mh_up.id, main_target.id), (main_target.id, mh_down.id)):
        db.session.add(AssetLink(tenant_id=tenant.id, from_asset_id=src, to_asset_id=dst, link_type="drains_to"))

    home_1 = _make_address(
        tenant.id,
        loc_guid="SEW-H1",
        civic_num="44",
        street_name="Elm",
        full_address="44 Elm St N",
        unit_count=1,
        estimated_occupants=3,
    )
    home_2 = _make_address(
        tenant.id,
        loc_guid="SEW-H2",
        civic_num="12",
        street_name="Elm",
        full_address="12 Elm St N",
        unit_count=4,
        estimated_occupants=9,
        critical_facility_tag="daycare",
    )
    _make_lateral(
        tenant.id,
        address_id=home_1.id,
        service_type="sewer",
        main_asset_id=main_target.id,
        tie_notes="Cleanout 1.2m W of porch",
    )
    _make_lateral(
        tenant.id,
        address_id=home_2.id,
        service_type="sewer",
        main_asset_id=main_up.id,
        tie_notes="Cleanout 2.5m N of driveway",
    )

    cctv = Inspection(
        tenant_id=tenant.id,
        inspection_number="INS-PACP-99",
        kind="cctv",
        status="approved",
        asset_id=main_target.id,
        performed_at=datetime.now(UTC) - timedelta(days=10),
        performed_by=admin_user.id,
        overall_condition=4,
        data={
            "standard": "PACP",
            "ratings": {"structural_qr": 4, "om_qr": 3},
            "observations": [
                {"distance_m": "18.2", "code": "RFJ", "severity": 4, "remarks": "Heavy root intrusion at joint"},
                {"distance_m": "42.0", "code": "CC", "severity": 3, "remarks": "Circumferential crack"},
            ],
        },
    )
    db.session.add(cctv)
    db.session.commit()

    login_client(client, "acme", "admin@acme.io")
    r = client.get("/api/v1/assets/SAN-MAIN-BLK/sewer-trace")
    assert r.status_code == 200, r.get_json()
    body = r.get_json()

    assert body["mode"] == "topology"
    assert body["setup_manhole"]["asset_uid"] == "SAN-MH-DOWN"
    assert body["setup_manhole"]["tie_notes"] == "4.0m E of catch basin #12"
    assert body["check_manhole"]["asset_uid"] == "SAN-MH-UP"
    assert body["check_manhole"]["tie_notes"] == "3.1m S of Elm St centerline"
    assert [m["asset_uid"] for m in body["upstream_mains"]] == ["SAN-MAIN-UP"]
    assert [h["civic_number"] for h in body["upstream_surcharge_risk_homes"]] == ["12", "44"]
    assert body["upstream_surcharge_risk_homes"][0]["cleanout_tie_notes"] == "Cleanout 2.5m N of driveway"
    assert len(body["pacp_defects"]) == 1
    assert body["pacp_defects"][0]["inspection_number"] == "INS-PACP-99"
    assert body["pacp_defects"][0]["structural_rating"] == 4
    assert body["pacp_defects"][0]["defect_count"] == 2
    assert body["summary"] == {
        "has_setup_manhole": True,
        "has_check_manhole": True,
        "upstream_mains_count": 1,
        "surcharge_risk_buildings": 2,
        "surcharge_risk_units": 5,
        "surcharge_risk_occupants": 12,
        "critical_facility_count": 1,
        "pacp_defect_count": 2,
    }

    # 1-click vac/jetter truck dispatch
    disp = client.post("/api/v1/assets/SAN-MAIN-BLK/sewer-trace/dispatch", json={})
    assert disp.status_code == 201, disp.get_json()
    wo = disp.get_json()["work_order"]
    assert wo["status"] == "open"
    assert wo["category"] == "cleaning"
    assert [s["asset_uid"] for s in wo["assets"]] == ["SAN-MH-DOWN", "SAN-MAIN-BLK", "SAN-MH-UP"]
    assert [s["role"] for s in wo["assets"]] == ["affected", "primary", "witness"]

    audit_row = db.session.scalar(
        select(AuditLog).where(AuditLog.action == "sewer_trace.dispatched", AuditLog.entity_id == str(wo["id"]))
    )
    assert audit_row is not None
    assert audit_row.after["setup_manhole_uid"] == "SAN-MH-DOWN"
    assert audit_row.after["check_manhole_uid"] == "SAN-MH-UP"

    # Readonly cannot dispatch
    _switch_user(client, "acme", readonly_user.email)
    assert client.post("/api/v1/assets/SAN-MAIN-BLK/sewer-trace/dispatch", json={}).status_code == 403


def test_hydrant_bag_and_unbag_audit_trail_rbac_and_tenant_isolation(app, client, tenant, admin_user, tech_user):
    readonly_user = make_user(tenant, email="ro-hyd@acme.io", role_codes=["readonly"])
    other_tenant = make_tenant(slug="other-hyd", name="Other Hyd")
    make_user(other_tenant, email="admin@other-hyd.io", role_codes=["admin"])

    hyd = make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-BAG-1", tie_notes="NW corner Pine/Algonquin")
    make_asset(tenant, class_code="WAT_VLV", asset_uid="VLV-NOT-HYD")
    db.session.commit()

    login_client(client, "acme", "tech@acme.io")

    # Non-hydrant rejected with 422
    bad = client.post("/api/v1/assets/VLV-NOT-HYD/bag", json={"reason": "Frozen"})
    assert bad.status_code == 422
    assert bad.get_json()["error"]["code"] == "not_a_hydrant"

    # Bag hydrant out of service
    bag_resp = client.post(
        "/api/v1/assets/HYD-BAG-1/bag",
        json={
            "reason": "Mainline break isolation",
            "fire_dept_notified": True,
            "fire_dept_contact": "Timmins Fire Dispatch",
            "fire_dept_reference": "TFD-2026-441",
            "notes": "Black bag installed",
        },
    )
    assert bag_resp.status_code == 200, bag_resp.get_json()
    bbody = bag_resp.get_json()
    assert bbody["status"] == "out_of_service"
    assert bbody["bagged"] is True
    assert bbody["bag_status"]["previous_status"] == "active"
    assert bbody["bag_status"]["fire_dept_notified_at"] is not None
    assert bbody["bag_status"]["fire_dept_reference"] == "TFD-2026-441"

    bag_audit = db.session.scalar(
        select(AuditLog).where(AuditLog.action == "hydrant.bagged", AuditLog.entity_id == str(hyd.id))
    )
    assert bag_audit is not None
    assert bag_audit.after["fire_dept_contact"] == "Timmins Fire Dispatch"
    assert bag_audit.after["fire_dept_notified_at"] is not None

    # Return hydrant to service
    unbag_resp = client.post(
        "/api/v1/assets/HYD-BAG-1/unbag",
        json={"fire_dept_contact": "Timmins Fire Dispatch", "fire_dept_reference": "TFD-2026-442"},
    )
    assert unbag_resp.status_code == 200, unbag_resp.get_json()
    ubody = unbag_resp.get_json()
    assert ubody["status"] == "active"
    assert ubody["bagged"] is False
    assert ubody["bag_status"]["returned_to_service_at"] is not None
    assert ubody["bag_status"]["fire_dept_return_notified_at"] is not None

    unbag_audit = db.session.scalar(
        select(AuditLog).where(AuditLog.action == "hydrant.returned_to_service", AuditLog.entity_id == str(hyd.id))
    )
    assert unbag_audit is not None
    assert unbag_audit.after["status"] == "active"

    # Readonly rejected on bag & unbag
    _switch_user(client, "acme", readonly_user.email)
    assert client.post("/api/v1/assets/HYD-BAG-1/bag", json={"reason": "test"}).status_code == 403
    assert client.post("/api/v1/assets/HYD-BAG-1/unbag", json={}).status_code == 403

    # Cross-tenant denied (404)
    _switch_user(client, "other-hyd", "admin@other-hyd.io")
    assert client.post("/api/v1/assets/HYD-BAG-1/bag", json={"reason": "test"}).status_code == 404


def test_water_quality_readings_low_residual_flag_oro_review_rbac_and_tenant_isolation(
    app, client, tenant, admin_user, supervisor_user, tech_user
):
    readonly_user = make_user(tenant, email="ro-wq@acme.io", role_codes=["readonly"])
    other_tenant = make_tenant(slug="other-wq", name="Other WQ")
    make_user(other_tenant, email="admin@other-wq.io", role_codes=["admin"])
    other_hyd = make_asset(other_tenant, class_code="WAT_HYD", asset_uid="HYD-OTHER-WQ")

    make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-WQ-1", address_cached="220 Algonquin Blvd E")
    db.session.commit()

    # Tech logs a low residual (< 0.05 mg/L) via POST /api/v1/water-quality/readings
    login_client(client, "acme", "tech@acme.io")
    r_low = client.post(
        "/api/v1/water-quality/readings",
        json={
            "asset_uid": "HYD-WQ-1",
            "free_chlorine_mg_l": "0.049",
            "total_chlorine_mg_l": "0.180",
            "turbidity_ntu": "0.62",
            "temperature_c": "4.5",
            "flush_duration_min": 15,
            "notes": "Dead-end hydrant first flush",
        },
    )
    assert r_low.status_code == 201, r_low.get_json()
    low_body = r_low.get_json()
    assert low_body["low_residual_flag"] is True
    assert low_body["oro_reviewed_at"] is None
    assert low_body["asset_uid"] == "HYD-WQ-1"
    low_id = low_body["id"]

    # Both logged and low_residual_flagged audit events emitted
    actions = {
        a.action
        for a in db.session.scalars(
            select(AuditLog).where(
                AuditLog.entity_type == "WaterQualityReading",
                AuditLog.entity_id == str(low_id),
            )
        ).all()
    }
    assert "water_quality.logged" in actions
    assert "water_quality.low_residual" in actions

    # Tech logs an acceptable reading (0.050 mg/L) via alias POST /api/v1/assets/<uid>/residuals
    r_ok = client.post(
        "/api/v1/assets/HYD-WQ-1/residuals",
        json={
            "free_chlorine_mg_l": "0.050",
            "turbidity_ntu": "0.40",
            "flush_duration_min": 25,
        },
    )
    assert r_ok.status_code == 201, r_ok.get_json()
    ok_body = r_ok.get_json()
    assert ok_body["low_residual_flag"] is False

    # Validation: negative values rejected; cross-tenant asset_uid rejected
    assert (
        client.post(
            "/api/v1/assets/HYD-WQ-1/residuals",
            json={"free_chlorine_mg_l": "-0.1"},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/water-quality/readings",
            json={"asset_uid": other_hyd.asset_uid, "free_chlorine_mg_l": "0.5"},
        ).status_code
        == 422
    )

    # Tech cannot perform ORO review (403)
    assert (
        client.post(
            f"/api/v1/water-quality/readings/{low_id}/oro-review",
            json={"oro_notes": "Attempted by tech"},
        ).status_code
        == 403
    )

    # Readonly can GET list but cannot POST readings or ORO review
    _switch_user(client, "acme", readonly_user.email)
    list_low = client.get(
        "/api/v1/water-quality/readings?asset_uid=HYD-WQ-1&low_residual_only=true&unreviewed_only=true"
    )
    assert list_low.status_code == 200
    assert list_low.get_json()["total"] == 1
    assert list_low.get_json()["items"][0]["id"] == low_id
    assert client.post("/api/v1/assets/HYD-WQ-1/residuals", json={"free_chlorine_mg_l": "0.5"}).status_code == 403
    assert (
        client.post(f"/api/v1/water-quality/readings/{low_id}/oro-review", json={"oro_notes": "no"}).status_code == 403
    )

    # Supervisor performs ORO review
    _switch_user(client, "acme", "sup@acme.io")
    rev = client.post(
        f"/api/v1/water-quality/readings/{low_id}/oro-review",
        json={"oro_notes": "Flushed 25 min; follow-up sample 0.050 mg/L verified per O. Reg. 170/03."},
    )
    assert rev.status_code == 200, rev.get_json()
    rev_body = rev.get_json()
    assert rev_body["oro_reviewed_at"] is not None
    assert rev_body["oro_reviewed_by"] == supervisor_user.id
    assert "O. Reg. 170/03" in rev_body["oro_notes"]

    # Unreviewed filter now returns 0 for low_residual_only
    after_rev = client.get("/api/v1/water-quality/readings?low_residual_only=true&unreviewed_only=true").get_json()
    assert after_rev["total"] == 0

    oro_audit = db.session.scalar(
        select(AuditLog).where(
            AuditLog.action == "water_quality.oro_reviewed",
            AuditLog.entity_id == str(low_id),
        )
    )
    assert oro_audit is not None

    # Tenant isolation: other tenant sees 0 readings and gets 404 on ORO review
    _switch_user(client, "other-wq", "admin@other-wq.io")
    other_list = client.get("/api/v1/water-quality/readings").get_json()
    assert other_list["total"] == 0
    assert (
        client.post(f"/api/v1/water-quality/readings/{low_id}/oro-review", json={"oro_notes": "cross"}).status_code
        == 404
    )


def test_oro_interactive_bypass_turns_bagged_and_address_geometry(app, client, tenant, admin_user, tech_user):
    other_tenant = make_tenant(slug="other-bypass", name="Other Bypass")
    make_user(other_tenant, email="admin@other-bypass.io", role_codes=["admin"])
    other_valve = make_asset(other_tenant, class_code="WAT_VLV", asset_uid="VLV-OTHER-T", coords=(-81.3400, 48.4800))

    main_break = make_asset(
        tenant,
        class_code="WAT_MAIN",
        asset_uid="WM-ALG-1",
        coords=(-81.3310, 48.4775),
        diameter_mm=200,
    )
    vlv_west = make_asset(
        tenant,
        class_code="WAT_VLV",
        asset_uid="VLV-ALG-W",
        coords=(-81.3315, 48.4775),
        diameter_mm=150,
        attrs={"turns_to_close": 18},
        tie_notes="2.1m N of Algonquin curb",
    )
    vlv_east = make_asset(
        tenant,
        class_code="WAT_VLV",
        asset_uid="VLV-ALG-E",
        coords=(-81.3305, 48.4775),
        diameter_mm=150,
        attrs={},
        tie_notes="1.5m S of Pine St",
    )
    main_east = make_asset(
        tenant,
        class_code="WAT_MAIN",
        asset_uid="WM-ALG-2",
        coords=(-81.3300, 48.4775),
        diameter_mm=200,
    )
    vlv_outer_1 = make_asset(
        tenant,
        class_code="WAT_VLV",
        asset_uid="VLV-ALG-O1",
        coords=(-81.3295, 48.4775),
        diameter_mm=200,
        attrs={},
        tie_notes="3.0m E of Cedar pole",
    )
    vlv_outer_2 = make_asset(
        tenant,
        class_code="WAT_VLV",
        asset_uid="VLV-ALG-O2",
        coords=(-81.3295, 48.4780),
        diameter_mm=100,
        attrs={},
        tie_notes="1.2m W of Cedar hyd",
    )
    hyd_bagged = make_asset(
        tenant,
        class_code="WAT_HYD",
        asset_uid="HYD-ALG-1",
        coords=(-81.3311, 48.4776),
        status="out_of_service",
        attrs={"bagged": True},
    )
    hyd_open = make_asset(
        tenant,
        class_code="WAT_HYD",
        asset_uid="HYD-ALG-2",
        coords=(-81.3301, 48.4776),
        status="active",
        attrs={},
    )

    for src, dst, ltype in (
        (main_break.id, vlv_west.id, "isolates"),
        (main_break.id, vlv_east.id, "isolates"),
        (main_break.id, hyd_bagged.id, "feeds"),
        (vlv_east.id, main_east.id, "connected_to"),
        (main_east.id, vlv_outer_1.id, "isolates"),
        (main_east.id, vlv_outer_2.id, "isolates"),
        (main_east.id, hyd_open.id, "feeds"),
    ):
        db.session.add(AssetLink(tenant_id=tenant.id, from_asset_id=src, to_asset_id=dst, link_type=ltype))

    addr_1 = _make_address(
        tenant.id,
        loc_guid="ALG-100",
        civic_num="100",
        street_name="Algonquin",
        full_address="100 Algonquin Blvd E",
        unit_count=2,
        estimated_occupants=6,
        coords=(-81.3311, 48.4777),
    )
    addr_2 = _make_address(
        tenant.id,
        loc_guid="ALG-200",
        civic_num="200",
        street_name="Algonquin",
        full_address="200 Algonquin Blvd E",
        occupancy_type="institutional",
        unit_count=4,
        estimated_occupants=45,
        critical_facility_tag="clinic",
        coords=(-81.3301, 48.4778),
    )
    _make_lateral(
        tenant.id,
        address_id=addr_1.id,
        service_type="water",
        main_asset_id=main_break.id,
        tie_notes="CS-100",
        coords=((-81.3311, 48.4777), (-81.3311, 48.4775)),
    )
    _make_lateral(
        tenant.id,
        address_id=addr_2.id,
        service_type="water",
        main_asset_id=main_east.id,
        tie_notes="CS-200",
        coords=((-81.3301, 48.4778), (-81.3301, 48.4775)),
    )
    db.session.commit()

    login_client(client, "acme", "admin@acme.io")

    # 1. Baseline trace (all valves operable): stops at VLV-ALG-W & VLV-ALG-E
    base_resp = client.get("/api/v1/assets/WM-ALG-1/isolation")
    assert base_resp.status_code == 200, base_resp.get_json()
    base = base_resp.get_json()
    assert [v["asset_uid"] for v in base["isolation_valves"]] == ["VLV-ALG-E", "VLV-ALG-W"]
    assert base["skipped_valves"] == []
    assert base["impact"]["blast_radius_delta"]["triggered"] is False

    # turns_to_close: stored 18 wins on VLV-ALG-W; AWWA estimate (150mm -> 20) on VLV-ALG-E
    valves_by_uid = {v["asset_uid"]: v for v in base["isolation_valves"]}
    assert valves_by_uid["VLV-ALG-W"]["turns_to_close"] == 18
    assert valves_by_uid["VLV-ALG-E"]["turns_to_close"] == 20

    # Hydrant bagging state exposed
    assert len(base["affected_hydrants"]) == 1
    assert base["affected_hydrants"][0]["asset_uid"] == "HYD-ALG-1"
    assert base["affected_hydrants"][0]["bagged"] is True

    # Affected addresses include lat, lng, and GeoJSON LineString lateral_geometry
    assert len(base["affected_addresses"]) == 1
    a1 = base["affected_addresses"][0]
    assert a1["full_address"] == "100 Algonquin Blvd E"
    assert a1["lat"] == 48.4777
    assert a1["lng"] == -81.3311
    assert a1["lateral_geometry"]["type"] == "LineString"
    assert len(a1["lateral_geometry"]["coordinates"]) == 2

    # 2. Interactive bypass of VLV-ALG-E (plus another tenant's valve ID which must be ignored)
    byp_resp = client.get(f"/api/v1/assets/WM-ALG-1/isolation?bypass_valve_ids={vlv_east.id},{other_valve.id}")
    assert byp_resp.status_code == 200, byp_resp.get_json()
    byp = byp_resp.get_json()
    assert [v["asset_uid"] for v in byp["isolation_valves"]] == ["VLV-ALG-O1", "VLV-ALG-O2", "VLV-ALG-W"]
    assert [v["asset_uid"] for v in byp["skipped_valves"]] == ["VLV-ALG-E"]
    assert byp["skipped_valves"][0]["operable"] is False
    assert byp["skipped_valves"][0]["inoperable_reason"] == "seized_override"

    outer_by_uid = {v["asset_uid"]: v for v in byp["isolation_valves"]}
    assert outer_by_uid["VLV-ALG-O1"]["turns_to_close"] == 26  # 200mm AWWA estimate
    assert outer_by_uid["VLV-ALG-O2"]["turns_to_close"] == 14  # 100mm AWWA estimate

    hyds_by_uid = {h["asset_uid"]: h for h in byp["affected_hydrants"]}
    assert hyds_by_uid["HYD-ALG-1"]["bagged"] is True
    assert hyds_by_uid["HYD-ALG-2"]["bagged"] is False

    assert [a["civic_number"] for a in byp["affected_addresses"]] == ["100", "200"]
    a2 = byp["affected_addresses"][1]
    assert a2["lat"] == 48.4778
    assert a2["lng"] == -81.3301
    assert a2["lateral_geometry"]["type"] == "LineString"

    assert byp["impact"]["blast_radius_delta"] == {
        "triggered": True,
        "skipped_valve_count": 1,
        "extra_valves_to_close": 1,
        "extra_mains": 1,
        "extra_hydrants": 1,
        "extra_buildings": 1,
        "extra_units": 4,
        "extra_occupants": 45,
    }

    # 3. Invalid bypass_valve_ids returns 400 cleanly on both isolation & door-hanger.pdf
    assert client.get("/api/v1/assets/WM-ALG-1/isolation?bypass_valve_ids=notanint").status_code == 400
    assert client.get("/api/v1/assets/WM-ALG-1/isolation?bypass_valve_ids=-4").status_code == 400
    assert client.get("/api/v1/assets/WM-ALG-1/door-hanger.pdf?bypass_valve_ids=abc").status_code == 400

    # 4. Door-hanger PDF accepts bypass_valve_ids and renders valid PDF reflecting expanded zone
    pdf_base = client.get("/api/v1/assets/WM-ALG-1/door-hanger.pdf")
    assert pdf_base.status_code == 200
    assert pdf_base.data.startswith(b"%PDF-")

    pdf_byp = client.get(f"/api/v1/assets/WM-ALG-1/door-hanger.pdf?bypass_valve_ids={vlv_east.id}")
    assert pdf_byp.status_code == 200
    assert pdf_byp.data.startswith(b"%PDF-")
    assert len(pdf_byp.data) != len(pdf_base.data)

    # 5. Isolation dispatch accepts bypass_valve_ids and dispatches expanded outer valves + hydrants
    disp = client.post(
        "/api/v1/assets/WM-ALG-1/isolation/dispatch",
        json={
            "assigned_to": tech_user.id,
            "priority": "emergency",
            "bypass_valve_ids": [vlv_east.id],
        },
    )
    assert disp.status_code == 201, disp.get_json()
    dbody = disp.get_json()
    wo = dbody["work_order"]
    assert [s["asset_uid"] for s in wo["assets"]] == [
        "WM-ALG-1",
        "VLV-ALG-O1",
        "VLV-ALG-O2",
        "VLV-ALG-W",
        "HYD-ALG-1",
        "HYD-ALG-2",
    ]
    assert wo["attrs"]["skipped_valve_uids"] == ["VLV-ALG-E"]
    assert wo["attrs"]["bypass_valve_ids"] == [vlv_east.id]
    assert dbody["trace"]["impact"]["buildings_affected"] == 2
    assert dbody["trace"]["impact"]["blast_radius_delta"]["extra_occupants"] == 45

    # WO door-hanger PDF inherits stored bypass_valve_ids cleanly
    wo_pdf = client.get(f"/api/v1/work-orders/{wo['wo_number']}/door-hanger.pdf")
    assert wo_pdf.status_code == 200
    assert wo_pdf.data.startswith(b"%PDF-")
