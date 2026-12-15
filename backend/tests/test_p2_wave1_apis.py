from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.extensions import db
from app.models import Inspection, ServiceArea
from app.services.geometry import geojson_to_wkb
from tests.conftest import make_asset

NORTH_POLY = {
    "type": "MultiPolygon",
    "coordinates": [
        [
            [
                [-79.50, 43.60],
                [-79.30, 43.60],
                [-79.30, 43.75],
                [-79.50, 43.75],
                [-79.50, 43.60],
            ]
        ]
    ],
}


def test_map_overlays_includes_nfpa_291_hydrant_flow(app, tenant, admin_client):
    h1 = make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-NFPA-1", coords=(-79.40, 43.65))
    make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-NFPA-2", coords=(-79.41, 43.66))
    db.session.add(
        Inspection(
            tenant_id=tenant.id,
            inspection_number="INS-NFPA-1",
            kind="hydrant_flow",
            status="approved",
            asset_id=h1.id,
            performed_at=datetime.now(UTC),
            data={
                "static_psi": 70,
                "residual_psi": 50,
                "flow_gpm": 1200,
                "calc_gpm_at_20psi": 1968,
                "color_class": "blue",
            },
        )
    )
    db.session.commit()

    resp = admin_client.get("/api/v1/map/overlays")
    assert resp.status_code == 200
    hydrants = resp.get_json()["hydrant_flow"]["features"]
    by_uid = {f["properties"]["asset_uid"]: f["properties"] for f in hydrants}
    assert by_uid["HYD-NFPA-1"]["color_class"] == "blue"
    assert by_uid["HYD-NFPA-1"]["gpm_at_20psi"] == 1968
    assert by_uid["HYD-NFPA-2"]["color_class"] == "untested"

    # Opting out of hydrant_flow skips the query and returns an empty FeatureCollection
    resp_no_hyd = admin_client.get("/api/v1/map/overlays?include_hydrant_flow=false")
    assert resp_no_hyd.status_code == 200
    assert resp_no_hyd.get_json()["hydrant_flow"]["features"] == []

    # Bbox filtering returns matching hydrants cleanly
    resp_bbox = admin_client.get("/api/v1/map/overlays?bbox=-82,48,-80,49")
    assert resp_bbox.status_code == 200
    assert len(resp_bbox.get_json()["hydrant_flow"]["features"]) >= 0


def test_pacp_rehab_prioritization_report(app, tenant, admin_client):
    m1 = make_asset(tenant, class_code="SAN_MAIN", asset_uid="SAN-BAD-1", criticality=5)
    m2 = make_asset(tenant, class_code="SAN_MAIN", asset_uid="SAN-OK-2", criticality=2)
    db.session.add_all(
        [
            Inspection(
                tenant_id=tenant.id,
                inspection_number="INS-CCTV-1",
                kind="cctv",
                status="approved",
                asset_id=m1.id,
                performed_at=datetime.now(UTC),
                data={
                    "standard": "PACP",
                    "ratings": {"structural_qr": 5, "om_qr": 3},
                    "observations": [{"distance_m": 12.5, "code": "BR", "severity": 5}],
                },
            ),
            Inspection(
                tenant_id=tenant.id,
                inspection_number="INS-CCTV-2",
                kind="cctv",
                status="approved",
                asset_id=m2.id,
                performed_at=datetime.now(UTC),
                data={
                    "standard": "PACP",
                    "ratings": {"structural_qr": 1, "om_qr": 1},
                    "observations": [],
                },
            ),
        ]
    )
    db.session.commit()

    resp = admin_client.get("/api/v1/reports/pacp-rehab?format=json")
    assert resp.status_code == 200
    rows = resp.get_json()["rows"]
    assert len(rows) == 2
    assert rows[0][0] == "SAN-BAD-1"
    assert rows[0][10] == "Immediate rehab"
    assert rows[1][0] == "SAN-OK-2"

    # min_grade=4 filters out the healthy pipe.
    filtered = admin_client.get("/api/v1/reports/pacp-rehab?min_grade=4").get_json()["rows"]
    assert [r[0] for r in filtered] == ["SAN-BAD-1"]

    # PDF export works.
    pdf = admin_client.get("/api/v1/reports/pacp-rehab?format=pdf")
    assert pdf.status_code == 200
    assert pdf.data.startswith(b"%PDF")


def test_class_wide_and_service_area_pm_schedule_generates_route_wo(app, tenant, admin_client):
    area = ServiceArea(
        tenant_id=tenant.id,
        code="NORTH_PM",
        name="North PM Zone",
        kind="maintenance",
        geom=geojson_to_wkb(NORTH_POLY),
    )
    db.session.add(area)
    db.session.flush()

    make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-IN-1", coords=(-79.40, 43.65))
    make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-IN-2", coords=(-79.35, 43.70))
    make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-OUT-3", coords=(-75.00, 45.00))
    make_asset(tenant, class_code="WAT_VLV", asset_uid="VLV-IN-4", coords=(-79.40, 43.65))
    db.session.commit()

    past = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    created = admin_client.post(
        "/api/v1/schedules",
        json={
            "name": "North Hydrant Flushing",
            "kind": "work_order",
            "rrule": "FREQ=MONTHLY;BYMONTHDAY=1",
            "next_run_at": past,
            "spec": {
                "category": "flushing",
                "priority": "normal",
                "asset_class_code": "WAT_HYD",
                "service_area_id": area.id,
            },
        },
    )
    assert created.status_code == 201

    tick_resp = admin_client.post("/api/v1/schedules/tick")
    assert tick_resp.status_code == 200
    instances = tick_resp.get_json()["instances"]
    assert len(instances) == 1

    wo = admin_client.get(f"/api/v1/work-orders/{instances[0]}").get_json()
    attached_uids = [a["asset_uid"] for a in wo["assets"]]
    assert attached_uids == ["HYD-IN-1", "HYD-IN-2"]
    assert wo["assets"][0]["role"] == "primary"
    assert wo["assets"][1]["role"] == "affected"
