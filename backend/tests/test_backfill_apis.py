from __future__ import annotations

from app.extensions import db
from app.models import WorkOrder
from app.services.geometry import geojson_to_wkb
from tests.conftest import login_client, make_tenant, make_user

BOX_POLY = {
    "type": "Polygon",
    "coordinates": [
        [
            [-79.50, 43.60],
            [-79.30, 43.60],
            [-79.30, 43.75],
            [-79.50, 43.75],
            [-79.50, 43.60],
        ]
    ],
}


def test_service_areas_crud_spatial_containing_and_cycle_guard(app, tenant, admin_client, tech_client):
    other_tenant = make_tenant(slug="area-other", name="Other Area Water")
    make_user(other_tenant, email="admin@area-other.io", role_codes=["admin"])
    db.session.commit()
    other_client = app.test_client()
    login_client(other_client, "area-other", "admin@area-other.io")

    # Tech cannot create service areas.
    assert (
        tech_client.post(
            "/api/v1/service-areas",
            json={"code": "BLK", "name": "Blocked", "kind": "maintenance", "geometry": BOX_POLY},
        ).status_code
        == 403
    )

    # Create parent and child areas.
    r1 = admin_client.post(
        "/api/v1/service-areas",
        json={
            "code": "NORTH",
            "name": "North District",
            "kind": "maintenance",
            "color": "#fbbf24",
            "geometry": BOX_POLY,
        },
    )
    assert r1.status_code == 201
    parent = r1.get_json()

    r2 = admin_client.post(
        "/api/v1/service-areas",
        json={
            "code": "NORTH_SUB",
            "name": "North Subzone",
            "kind": "water_system",
            "parent_id": parent["id"],
            "geometry": BOX_POLY,
        },
    )
    assert r2.status_code == 201
    child = r2.get_json()

    # Cycle guard rejects setting parent's parent to child.
    cycle = admin_client.patch(f"/api/v1/service-areas/{parent['id']}", json={"parent_id": child["id"]})
    assert cycle.status_code == 422

    # Cross-tenant parent is rejected.
    cross_parent = other_client.post(
        "/api/v1/service-areas",
        json={
            "code": "HIJACK",
            "name": "Hijack",
            "kind": "maintenance",
            "parent_id": parent["id"],
            "geometry": BOX_POLY,
        },
    )
    assert cross_parent.status_code == 422

    # Spatial containment query matches point inside box and misses outside.
    inside = admin_client.get("/api/v1/service-areas/containing?lon=-79.40&lat=43.65")
    assert inside.status_code == 200
    assert {a["code"] for a in inside.get_json()["items"]} == {"NORTH", "NORTH_SUB"}

    outside = admin_client.get("/api/v1/service-areas/containing?lon=-75.0&lat=45.0")
    assert outside.status_code == 200
    assert outside.get_json()["items"] == []

    # Soft delete hides area from list and detail.
    assert admin_client.delete(f"/api/v1/service-areas/{child['id']}").status_code == 204
    assert admin_client.get(f"/api/v1/service-areas/{child['id']}").status_code == 404


def test_map_overlays_and_history_visibility_scoping(app, tenant, admin_user, tech_user, admin_client, tech_client):
    wo_mine = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-OV-1",
        type="reactive",
        category="main_break",
        priority="high",
        status="assigned",
        title="Tech assigned WO",
        assigned_to=tech_user.id,
        location=geojson_to_wkb({"type": "Point", "coordinates": [-79.4, 43.65]}),
    )
    wo_other = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-OV-2",
        type="reactive",
        category="flushing",
        priority="normal",
        status="open",
        title="Admin WO",
        assigned_to=admin_user.id,
        location=geojson_to_wkb({"type": "Point", "coordinates": [-79.41, 43.66]}),
    )
    db.session.add_all([wo_mine, wo_other])
    db.session.commit()

    # Admin sees both WOs on map overlays; tech sees only their assigned WO.
    admin_ov = admin_client.get("/api/v1/map/overlays").get_json()
    assert {f["properties"]["wo_number"] for f in admin_ov["open_wos"]["features"]} == {"WO-OV-1", "WO-OV-2"}

    tech_ov = tech_client.get("/api/v1/map/overlays").get_json()
    assert {f["properties"]["wo_number"] for f in tech_ov["open_wos"]["features"]} == {"WO-OV-1"}

    # History endpoint enforces the same per-user visibility check.
    assert tech_client.get(f"/api/v1/history?entity_type=work_order&entity_id={wo_mine.id}").status_code == 200
    assert tech_client.get(f"/api/v1/history?entity_type=work_order&entity_id={wo_other.id}").status_code == 404
    assert admin_client.get(f"/api/v1/history?entity_type=work_order&entity_id={wo_other.id}").status_code == 200
