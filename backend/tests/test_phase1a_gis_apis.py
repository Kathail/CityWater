from __future__ import annotations

import json
from datetime import UTC, datetime

from sqlalchemy import func, select

from app.cli.timmins_gis import (
    _upsert_address_batch,
    _upsert_street_batch,
    link_addresses_to_nearest_streets,
    wipe_tenant_operational_data,
)
from app.extensions import db
from app.models import Asset, GeocodeQueue, User
from app.services.geocode_worker import tick as geocode_tick
from app.services.gis import normalize_gis_text
from tests.conftest import login_client, make_asset, make_tenant, make_user


def _seed_timmins_gis(tenant_id: int) -> None:
    _upsert_street_batch(
        tenant_id,
        [
            {
                "tenant_id": tenant_id,
                "source_id": "ORN-1001",
                "full_name": "Algonquin Blvd E",
                "alt_name": "Highway 101",
                "road_class": "Arterial",
                "l_from_addr": 100,
                "l_to_addr": 300,
                "r_from_addr": 101,
                "r_to_addr": 301,
                "name_norm": normalize_gis_text("Algonquin Blvd E"),
                "geojson": json.dumps(
                    {"type": "MultiLineString", "coordinates": [[[-81.3330, 48.4775], [-81.3270, 48.4777]]]}
                ),
            },
            {
                "tenant_id": tenant_id,
                "source_id": "ORN-1002",
                "full_name": "Thériault Blvd",
                "alt_name": None,
                "road_class": "Collector",
                "l_from_addr": 200,
                "l_to_addr": 400,
                "r_from_addr": 201,
                "r_to_addr": 401,
                "name_norm": normalize_gis_text("Thériault Blvd"),
                "geojson": json.dumps(
                    {"type": "MultiLineString", "coordinates": [[[-81.3450, 48.4835], [-81.3442, 48.4865]]]}
                ),
            },
        ],
    )
    _upsert_address_batch(
        tenant_id,
        [
            {
                "tenant_id": tenant_id,
                "loc_guid": "NAR-TIM-220",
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
                "lat": 48.4776,
                "lng": -81.3302,
            },
            {
                "tenant_id": tenant_id,
                "loc_guid": "NAR-TIM-341",
                "civic_num": "341",
                "street_name": "Thériault",
                "street_type": "Blvd",
                "street_dir": None,
                "unit": None,
                "community": "Timmins",
                "postal_code": "P4N 7C6",
                "full_address": "341 Thériault Blvd",
                "addr_norm": normalize_gis_text("341 Thériault Blvd"),
                "occupancy_type": "institutional",
                "unit_count": 1,
                "estimated_occupants": 650,
                "critical_facility_tag": "school",
                "lat": 48.4848,
                "lng": -81.3446,
            },
        ],
    )
    link_addresses_to_nearest_streets(tenant_id)


def test_gis_autocomplete_reverse_tiles_search_and_tenant_isolation(app, client, tenant, admin_user):
    other = make_tenant(slug="other-gis", name="Other GIS Utility")
    make_user(other, email="admin@other-gis.io", role_codes=["admin"])
    db.session.commit()

    _seed_timmins_gis(tenant.id)
    _upsert_address_batch(
        other.id,
        [
            {
                "tenant_id": other.id,
                "loc_guid": "NAR-OTHER-999",
                "civic_num": "999",
                "street_name": "Secret",
                "street_type": "Rd",
                "street_dir": None,
                "unit": None,
                "community": "Othertown",
                "postal_code": "K1A 0A1",
                "full_address": "999 Secret Rd",
                "addr_norm": normalize_gis_text("999 Secret Rd"),
                "lat": 45.4215,
                "lng": -75.6972,
            }
        ],
    )

    login_client(client, "acme", "admin@acme.io")

    # Accent-folded fuzzy autocomplete: "theriault" matches "Thériault Blvd"
    r_accent = client.get("/api/v1/gis/autocomplete?q=theriault")
    assert r_accent.status_code == 200
    labels = [item["label"] for item in r_accent.get_json()["items"]]
    assert any("Thériault" in lbl for lbl in labels)

    # Multi-token fuzzy autocomplete: "220 algonquin e" matches "220 Algonquin Blvd E"
    r_addr = client.get("/api/v1/gis/autocomplete?q=220+algonquin+e")
    assert r_addr.status_code == 200
    items = r_addr.get_json()["items"]
    assert items[0]["kind"] == "address"
    assert items[0]["label"] == "220 Algonquin Blvd E"
    assert items[0]["community"] == "Timmins"
    assert items[0]["postal_code"] == "P4N 1B3"

    # Cross-tenant isolation: tenant A cannot see tenant B's addresses
    r_leak = client.get("/api/v1/gis/autocomplete?q=999+secret")
    assert r_leak.status_code == 200
    assert r_leak.get_json()["items"] == []

    # Reverse geocode in EPSG:26917 snaps to nearest address + street
    r_rev = client.get("/api/v1/gis/reverse?lat=48.47765&lng=-81.33018")
    assert r_rev.status_code == 200
    match = r_rev.get_json()["match"]
    assert match is not None
    assert match["full_address"] == "220 Algonquin Blvd E"
    assert match["street_name"] == "Algonquin Blvd E"
    assert match["dist_m"] < 25.0

    # Authenticated street MVT tile endpoint (Timmins Algonquin Blvd E at z=14 -> 4490/5662)
    r_tile = client.get("/api/v1/tiles/streets/14/4490/5662.pbf")
    assert r_tile.status_code == 200
    assert r_tile.mimetype == "application/vnd.mapbox-vector-tile"
    assert len(r_tile.data) > 0
    assert client.get("/api/v1/tiles/streets/99/0/0.pbf").status_code == 400

    # Global search includes `locations` group
    r_search = client.get("/api/v1/search?q=algonquin")
    assert r_search.status_code == 200
    locs = r_search.get_json()["locations"]
    assert any(loc["label"] == "220 Algonquin Blvd E" for loc in locs)

    # Public citizen portal GIS endpoints work without login and stay tenant-scoped
    client.post("/api/v1/auth/logout")
    r_pub = client.get("/api/v1/public/acme/gis/autocomplete?q=220+algonquin")
    assert r_pub.status_code == 200
    assert any(it["label"] == "220 Algonquin Blvd E" for it in r_pub.get_json()["items"])

    r_pub_rev = client.get("/api/v1/public/acme/gis/reverse?lat=48.4776&lng=-81.3302")
    assert r_pub_rev.status_code == 200
    assert r_pub_rev.get_json()["match"]["full_address"] == "220 Algonquin Blvd E"

    r_pub_leak = client.get("/api/v1/public/acme/gis/autocomplete?q=999+secret")
    assert r_pub_leak.status_code == 200
    assert r_pub_leak.get_json()["items"] == []


def test_geocode_tick_resolves_local_gis_and_wipe_preserves_admin(app, tenant, admin_user, tech_user):
    _seed_timmins_gis(tenant.id)
    hyd = make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-TIM-1", coords=(-81.33015, 48.47762))
    existing_q = db.session.scalar(
        select(GeocodeQueue).where(GeocodeQueue.asset_id == hyd.id).execution_options(skip_tenant_filter=True)
    )
    if existing_q is None:
        db.session.add(GeocodeQueue(asset_id=hyd.id, enqueued_at=datetime.now(UTC)))
    db.session.commit()

    stats = geocode_tick(batch_size=10)
    assert stats["geocoded"] >= 1
    db.session.expire_all()
    refreshed = db.session.scalar(select(Asset).where(Asset.id == hyd.id).execution_options(skip_tenant_filter=True))
    assert refreshed is not None
    assert refreshed.address_cached == "220 Algonquin Blvd E, Timmins"

    # wipe_tenant_operational_data clears assets + non-admin users while keeping tenant & primary admin
    counts = wipe_tenant_operational_data(tenant)
    assert counts["asset"] >= 1
    assert counts["user"] >= 1

    remaining_users = db.session.scalars(
        select(User).where(User.tenant_id == tenant.id).execution_options(skip_tenant_filter=True)
    ).all()
    assert len(remaining_users) == 1
    assert remaining_users[0].id == admin_user.id

    remaining_assets = db.session.scalar(
        select(func.count(Asset.id)).where(Asset.tenant_id == tenant.id).execution_options(skip_tenant_filter=True)
    )
    assert remaining_assets == 0
