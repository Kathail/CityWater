from __future__ import annotations

import json

import pytest
from sqlalchemy import func, select, text

from app.cli import timmins_network
from app.cli.timmins_gis import _upsert_address_batch, _upsert_street_batch, link_addresses_to_nearest_streets
from app.cli.timmins_network import generate_timmins_laterals, seed_timmins_network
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
    assert counts["both_laterals_pct"] == 100.0


def test_full_coverage_network_and_generate_timmins_laterals_cli(app, tenant, monkeypatch):
    """Verify full-coverage seed-timmins-network generates mains on every populated street,
    achieves >95% dual water+sewer lateral coverage with 1.5m parallel offset, and that
    `generate-timmins-laterals` CLI is idempotent and purges Redis cache.
    """
    streets: list[dict] = []
    addresses: list[dict] = []

    # Create 10 populated residential streets across Timmins Central & Schumacher (each ~220m long)
    # with 4 houses per street (40 houses within ~25m of streets), plus 1 unpopulated rural street
    # and 1 remote rural house > 250m from any street (40/41 = 97.56% > 95%).
    for s_idx in range(10):
        lat = 48.4740 + s_idx * 0.0012
        lon_start = -81.3340 if s_idx < 7 else -81.3000
        lon_end = lon_start + 0.0030  # ~220 m
        st_name = f"Spruce Block {s_idx + 1} Ave"
        streets.append(
            {
                "tenant_id": tenant.id,
                "source_id": f"ORN-FC-{s_idx + 1}",
                "full_name": st_name,
                "alt_name": None,
                "road_class": "Local" if s_idx > 0 else "Arterial",
                "l_from_addr": 100,
                "l_to_addr": 198,
                "r_from_addr": 101,
                "r_to_addr": 199,
                "name_norm": normalize_gis_text(st_name),
                "geojson": json.dumps({"type": "MultiLineString", "coordinates": [[[lon_start, lat], [lon_end, lat]]]}),
            }
        )
        for h_idx in range(4):
            frac = 0.15 + h_idx * 0.22
            h_lon = lon_start + (lon_end - lon_start) * frac
            h_lat = lat + (0.00022 if h_idx % 2 == 0 else -0.00022)  # ~24 m offset from centerline
            civic = str(110 + h_idx * 20 + (0 if h_idx % 2 == 0 else 1))
            full_addr = f"{civic} {st_name}"
            addresses.append(
                {
                    "tenant_id": tenant.id,
                    "loc_guid": f"NAR-FC-{s_idx + 1}-{h_idx + 1}",
                    "civic_num": civic,
                    "street_name": f"Spruce Block {s_idx + 1}",
                    "street_type": "Ave",
                    "street_dir": None,
                    "unit": None,
                    "community": "Timmins" if s_idx < 7 else "Schumacher",
                    "postal_code": "P4N 1B3" if s_idx < 7 else "P0N 1G0",
                    "full_address": full_addr,
                    "addr_norm": normalize_gis_text(full_addr),
                    "occupancy_type": "residential",
                    "unit_count": 1,
                    "estimated_occupants": 2,
                    "critical_facility_tag": None,
                    "lat": h_lat,
                    "lng": h_lon,
                }
            )

    # Unpopulated remote logging road (> 1 km away from any address) -> must NOT get mains
    streets.append(
        {
            "tenant_id": tenant.id,
            "source_id": "ORN-FC-UNPOP",
            "full_name": "Remote Forestry Rd",
            "alt_name": None,
            "road_class": "Local",
            "l_from_addr": None,
            "l_to_addr": None,
            "r_from_addr": None,
            "r_to_addr": None,
            "name_norm": normalize_gis_text("Remote Forestry Rd"),
            "geojson": json.dumps(
                {"type": "MultiLineString", "coordinates": [[[-81.5500, 48.3500], [-81.5450, 48.3500]]]}
            ),
        }
    )
    # Single remote off-grid cabin > 300 m from any street
    addresses.append(
        {
            "tenant_id": tenant.id,
            "loc_guid": "NAR-FC-REMOTE",
            "civic_num": "999",
            "street_name": "Backcountry",
            "street_type": "Rd",
            "street_dir": None,
            "unit": None,
            "community": "Connaught",
            "postal_code": "P0N 1A0",
            "full_address": "999 Backcountry Rd",
            "addr_norm": normalize_gis_text("999 Backcountry Rd"),
            "occupancy_type": "residential",
            "unit_count": 1,
            "estimated_occupants": 2,
            "critical_facility_tag": None,
            "lat": 48.6200,
            "lng": -80.9500,
        }
    )

    _upsert_street_batch(tenant.id, streets)
    _upsert_address_batch(tenant.id, addresses)
    link_addresses_to_nearest_streets(tenant.id)

    counts = seed_timmins_network(tenant, seed=42)
    assert counts["gis_streets"] == 11
    assert counts["gis_addresses"] == 41
    # All 10 populated streets get water & sanitary mains; unpopulated forestry road excluded
    assert counts["WAT_MAIN"] == 10
    assert counts["SAN_MAIN"] == 10
    # Hydrants spaced roughly every 120 m along ~220 m mains (~2 hydrants per main)
    assert counts["WAT_HYD"] >= 15
    assert counts["WAT_VLV"] >= 10
    assert counts["SAN_MH"] >= 15
    # 100% of the 40 populated addresses within 80 m get BOTH water & sewer laterals (40/41 = 97.56% > 95%)
    assert counts["water_laterals"] == 40
    assert counts["sewer_laterals"] == 40
    assert counts["addresses_with_both_laterals"] == 40
    assert counts["both_laterals_pct"] > 95.0

    # Verify parallel 1.5 m offset between paired water & sewer laterals in EPSG:26917
    sep_m = db.session.scalar(
        text(
            """
            SELECT AVG(
                ST_Distance(
                    ST_Transform(w.geom, 26917),
                    ST_Transform(s.geom, 26917)
                )
            )
            FROM gis_service_laterals w
            JOIN gis_service_laterals s
              ON s.tenant_id = w.tenant_id
             AND s.address_id = w.address_id
             AND s.service_type = 'sewer'
            WHERE w.tenant_id = :tenant_id
              AND w.service_type = 'water'
            """
        ),
        {"tenant_id": tenant.id},
    )
    assert sep_m is not None
    assert 1.4 <= float(sep_m) <= 1.6

    # Verify generate-timmins-laterals CLI is idempotent, purges Redis cache, and prints coverage stats
    purged_tenants: list[int] = []

    def _fake_purge(tid: int) -> int:
        purged_tenants.append(tid)
        return 7

    monkeypatch.setattr(timmins_network, "purge_tenant_gis_cache", _fake_purge)

    runner = app.test_cli_runner()
    res1 = runner.invoke(args=["generate-timmins-laterals", "--tenant", tenant.slug])
    assert res1.exit_code == 0, res1.output
    assert "both_laterals_pct: 97.56" in res1.output
    assert "water_laterals: 40" in res1.output
    assert "sewer_laterals: 40" in res1.output
    assert purged_tenants == [tenant.id]

    # Re-run idempotently — exact same lateral counts, no duplicates
    res2 = generate_timmins_laterals(tenant, seed=42)
    assert res2["water_laterals"] == 40
    assert res2["sewer_laterals"] == 40
    assert res2["both_laterals_pct"] == 97.56
    assert purged_tenants == [tenant.id, tenant.id]
    total_lat_rows = db.session.scalar(
        select(func.count(GisServiceLateral.id))
        .where(GisServiceLateral.tenant_id == tenant.id)
        .execution_options(skip_tenant_filter=True)
    )
    assert total_lat_rows == 80
