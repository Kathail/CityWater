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


def _switch_user(client, slug: str, email: str) -> None:
    client.post("/api/v1/auth/logout")
    login_client(client, slug, email)


def test_service_areas_crud_spatial_containing_and_cycle_guard(app, client, tenant, admin_user, tech_user):
    other_tenant = make_tenant(slug="area-other", name="Other Area Water")
    make_user(other_tenant, email="admin@area-other.io", role_codes=["admin"])
    db.session.commit()

    # Tech cannot create service areas.
    login_client(client, "acme", "tech@acme.io")
    assert (
        client.post(
            "/api/v1/service-areas",
            json={"code": "BLK", "name": "Blocked", "kind": "maintenance", "geometry": BOX_POLY},
        ).status_code
        == 403
    )

    # Admin creates parent and child areas.
    _switch_user(client, "acme", "admin@acme.io")
    r1 = client.post(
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

    r2 = client.post(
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
    cycle = client.patch(f"/api/v1/service-areas/{parent['id']}", json={"parent_id": child["id"]})
    assert cycle.status_code == 422

    # Spatial containment query matches point inside box and misses outside.
    inside = client.get("/api/v1/service-areas/containing?lon=-79.40&lat=43.65")
    assert inside.status_code == 200
    assert {a["code"] for a in inside.get_json()["items"]} == {"NORTH", "NORTH_SUB"}

    outside = client.get("/api/v1/service-areas/containing?lon=-75.0&lat=45.0")
    assert outside.status_code == 200
    assert outside.get_json()["items"] == []

    # Cross-tenant parent is rejected.
    _switch_user(client, "area-other", "admin@area-other.io")
    cross_parent = client.post(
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

    # Soft delete hides area from list and detail.
    _switch_user(client, "acme", "admin@acme.io")
    assert client.delete(f"/api/v1/service-areas/{child['id']}").status_code == 204
    assert client.get(f"/api/v1/service-areas/{child['id']}").status_code == 404


def test_map_overlays_and_history_visibility_scoping(app, client, tenant, admin_user, tech_user):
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

    # Admin sees both WOs on map overlays and can view both histories.
    login_client(client, "acme", "admin@acme.io")
    admin_ov = client.get("/api/v1/map/overlays").get_json()
    assert {f["properties"]["wo_number"] for f in admin_ov["open_wos"]["features"]} == {"WO-OV-1", "WO-OV-2"}
    assert client.get(f"/api/v1/history?entity_type=work_order&entity_id={wo_other.id}").status_code == 200

    # Tech sees only their assigned WO on overlays and history.
    _switch_user(client, "acme", "tech@acme.io")
    tech_ov = client.get("/api/v1/map/overlays").get_json()
    assert {f["properties"]["wo_number"] for f in tech_ov["open_wos"]["features"]} == {"WO-OV-1"}
    assert client.get(f"/api/v1/history?entity_type=work_order&entity_id={wo_mine.id}").status_code == 200
    assert client.get(f"/api/v1/history?entity_type=work_order&entity_id={wo_other.id}").status_code == 404
