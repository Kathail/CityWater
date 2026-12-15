from __future__ import annotations

import json

import pytest
from sqlalchemy import func, select

from app.cli.timmins_gis import _upsert_address_batch, _upsert_street_batch, link_addresses_to_nearest_streets
from app.cli.timmins_network import seed_timmins_network
from app.extensions import db
from app.models import Asset, AssetLink, AuditLog, GisAddress, GisServiceLateral, ServiceArea
from app.services.gis import normalize_gis_text
from tests.conftest import login_client, make_tenant, make_user


def _seed_sample_timmins_gis(tenant_id: int) -> None:
    _upsert_street_batch(
        tenant_id,
        [
            {
                "tenant_id": tenant_id,
                "source_id": "ORN-2001",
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
                "source_id": "ORN-2002",
                "full_name": "Cedar St S",
                "alt_name": None,
                "road_class": "Collector",
                "l_from_addr": 100,
                "l_to_addr": 200,
                "r_from_addr": 101,
                "r_to_addr": 201,
                "name_norm": normalize_gis_text("Cedar St S"),
                "geojson": json.dumps(
                    {"type": "MultiLineString", "coordinates": [[[-81.3315, 48.4776], [-81.3315, 48.4730]]]}
                ),
            },
            {
                "tenant_id": tenant_id,
                "source_id": "ORN-2003",
                "full_name": "Ross Ave E",
                "alt_name": None,
                "road_class": "Collector",
                "l_from_addr": 600,
                "l_to_addr": 750,
                "r_from_addr": 601,
                "r_to_addr": 751,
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
                "loc_guid": "NAR-220-ALG",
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
                "loc_guid": "NAR-133-CED",
                "civic_num": "133",
                "street_name": "Cedar",
                "street_type": "St",
                "street_dir": "S",
                "unit": None,
                "community": "Timmins",
                "postal_code": "P4N 2G9",
                "full_address": "133 Cedar St S",
                "addr_norm": normalize_gis_text("133 Cedar St S"),
                "occupancy_type": "institutional",
                "unit_count": 1,
                "estimated_occupants": 24,
                "critical_facility_tag": "fire_station",
                "lat": 48.4750,
                "lng": -81.3313,
            },
            {
                "tenant_id": tenant_id,
                "loc_guid": "NAR-700-ROSS",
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


def test_seed_timmins_network_requires_gis_prereqs(app, tenant):
    with pytest.raises(ValueError, match="requires gis_streets and gis_addresses"):
        seed_timmins_network(tenant, seed=42)


def test_asset_tie_notes_crud(app, admin_client):
    r_create = admin_client.post(
        "/api/v1/assets",
        json={
            "class_code": "WAT_VLV",
            "geometry": {"type": "Point", "coordinates": [-81.3302, 48.4776]},
            "tie_notes": "2.4m N of curb on Algonquin Blvd E",
        },
    )
    assert r_create.status_code == 201, r_create.get_json()
    body = r_create.get_json()
    uid = body["asset_uid"]
    assert body["tie_notes"] == "2.4m N of curb on Algonquin Blvd E"

    r_get = admin_client.get(f"/api/v1/assets/{uid}")
    assert r_get.status_code == 200
    assert r_get.get_json()["tie_notes"] == "2.4m N of curb on Algonquin Blvd E"

    r_patch = admin_client.patch(
        f"/api/v1/assets/{uid}",
        json={"tie_notes": "3.1m N of curb, 1.2m E of pole #104"},
    )
    assert r_patch.status_code == 200
    assert r_patch.get_json()["tie_notes"] == "3.1m N of curb, 1.2m E of pole #104"


def test_seed_timmins_network_laterals_tiles_rbac_and_tenant_isolation(app, client, tenant, admin_user, tech_user):
    readonly_user = make_user(tenant, email="readonly@acme.io", role_codes=["readonly"])
    other_tenant = make_tenant(slug="other-net", name="Other Network Utility")
    make_user(other_tenant, email="admin@other-net.io", role_codes=["admin"])
    db.session.commit()
    assert readonly_user is not None

    _seed_sample_timmins_gis(tenant.id)
    counts = seed_timmins_network(tenant, seed=42)

    assert counts["service_areas"] == 24
    assert counts["WAT_MAIN"] >= 3
    assert counts["WAT_VLV"] >= 3
    assert counts["WAT_HYD"] >= 3
    assert counts["SAN_MAIN"] >= 3
    assert counts["SAN_MH"] >= 4
    assert counts["SAN_LFT"] >= 1
    assert counts["STM_MAIN"] >= 3
    assert counts["STM_CB"] >= 3
    assert counts["asset_links"] >= 10
    assert counts["water_laterals"] == 3
    assert counts["sewer_laterals"] == 3

    # Verify service areas cover all 4 kinds
    area_kinds = set(
        db.session.scalars(
            select(ServiceArea.kind)
            .where(ServiceArea.tenant_id == tenant.id)
            .execution_options(skip_tenant_filter=True)
        ).all()
    )
    assert area_kinds == {"maintenance", "water_system", "sewer_system", "storm_system"}

    # Verify valves, hydrants, and manholes have tie_notes and address_cached populated
    valves = db.session.scalars(
        select(Asset)
        .where(Asset.tenant_id == tenant.id, Asset.class_code == "WAT_VLV")
        .execution_options(skip_tenant_filter=True)
    ).all()
    assert all(v.tie_notes for v in valves)
    assert any(v.address_cached for v in valves)

    # Verify directed gravity sanitary links (`drains_to`) exist
    drains_count = db.session.scalar(
        select(func.count(AssetLink.id))
        .where(AssetLink.tenant_id == tenant.id, AssetLink.link_type == "drains_to")
        .execution_options(skip_tenant_filter=True)
    )
    assert drains_count and drains_count >= 6

    # Pick a seeded water main and verify BFS isolation trace works out of the box in topology mode!
    wat_main = db.session.scalar(
        select(Asset)
        .where(Asset.tenant_id == tenant.id, Asset.class_code == "WAT_MAIN")
        .order_by(Asset.id.asc())
        .execution_options(skip_tenant_filter=True)
    )
    assert wat_main is not None

    login_client(client, "acme", "admin@acme.io")
    r_iso = client.get(f"/api/v1/assets/{wat_main.asset_uid}/isolation?spatial_fallback=false")
    assert r_iso.status_code == 200
    iso = r_iso.get_json()
    assert iso["mode"] == "topology"
    assert iso["summary"]["valves_to_close"] >= 1

    # Services MVT tile at z16 covering 220 Algonquin Blvd E (-81.3302, 48.47782)
    # Slippy-map tile math: z=16 -> x=17962, y=22650
    r_tile = client.get("/api/v1/tiles/services/16/17962/22650.pbf")
    assert r_tile.status_code == 200
    assert r_tile.mimetype == "application/vnd.mapbox-vector-tile"
    assert len(r_tile.data) > 0
    assert client.get("/api/v1/tiles/services/99/0/0.pbf").status_code == 400

    # GET /api/v1/gis/addresses/<id>/services returns occupancy metadata + parallel laterals
    addr = db.session.scalar(
        select(GisAddress)
        .where(GisAddress.tenant_id == tenant.id, GisAddress.loc_guid == "NAR-220-ALG")
        .execution_options(skip_tenant_filter=True)
    )
    assert addr is not None
    r_svc = client.get(f"/api/v1/gis/addresses/{addr.id}/services")
    assert r_svc.status_code == 200
    svc_data = r_svc.get_json()
    assert svc_data["address"]["full_address"] == "220 Algonquin Blvd E"
    assert svc_data["address"]["critical_facility_tag"] == "city_hall"
    assert svc_data["address"]["estimated_occupants"] == 110
    assert len(svc_data["laterals"]) == 2
    by_type = {lat["service_type"]: lat for lat in svc_data["laterals"]}
    assert set(by_type.keys()) == {"water", "sewer"}
    assert by_type["water"]["main_asset_uid"].startswith("WMAIN-")
    assert by_type["sewer"]["main_asset_uid"].startswith("SMAIN-")
    assert by_type["water"]["shutoff_geometry"]["type"] == "Point"
    assert by_type["water"]["tie_notes"]

    water_lateral_id = by_type["water"]["id"]

    # Tech can PATCH lateral tie_notes / material / diameter_mm and change is audit-logged
    client.post("/api/v1/auth/logout")
    login_client(client, "acme", "tech@acme.io")
    r_patch = client.patch(
        f"/api/v1/gis/laterals/{water_lateral_id}",
        json={
            "tie_notes": "2.4m N of driveway edge, 1.1m E of curb (verified)",
            "material": "copper",
            "diameter_mm": 25,
        },
    )
    assert r_patch.status_code == 200
    patched = r_patch.get_json()
    assert patched["tie_notes"] == "2.4m N of driveway edge, 1.1m E of curb (verified)"
    assert patched["material"] == "copper"
    assert patched["diameter_mm"] == 25

    audit_row = db.session.scalar(
        select(AuditLog)
        .where(
            AuditLog.tenant_id == tenant.id,
            AuditLog.entity_type == "GisServiceLateral",
            AuditLog.entity_id == str(water_lateral_id),
            AuditLog.action == "update",
        )
        .execution_options(skip_tenant_filter=True)
    )
    assert audit_row is not None
    assert audit_row.after["tie_notes"] == "2.4m N of driveway edge, 1.1m E of curb (verified)"

    # Readonly user cannot PATCH service lateral (403)
    client.post("/api/v1/auth/logout")
    login_client(client, "acme", "readonly@acme.io")
    r_ro = client.patch(f"/api/v1/gis/laterals/{water_lateral_id}", json={"tie_notes": "nope"})
    assert r_ro.status_code == 403

    # Tenant isolation: other tenant cannot read address services, patch laterals, or see MVT tiles
    client.post("/api/v1/auth/logout")
    login_client(client, "other-net", "admin@other-net.io")
    assert client.get(f"/api/v1/gis/addresses/{addr.id}/services").status_code == 404
    assert client.patch(f"/api/v1/gis/laterals/{water_lateral_id}", json={"tie_notes": "leak"}).status_code == 404
    r_other_tile = client.get("/api/v1/tiles/services/16/17962/22650.pbf")
    assert r_other_tile.status_code == 200
    assert r_other_tile.data == b""

    # Verify lateral row count in DB for tenant
    lat_count = db.session.scalar(
        select(func.count(GisServiceLateral.id))
        .where(GisServiceLateral.tenant_id == tenant.id)
        .execution_options(skip_tenant_filter=True)
    )
    assert lat_count == 6
