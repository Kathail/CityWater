from __future__ import annotations

import json
import zipfile
from datetime import UTC, datetime

from sqlalchemy import func, select

from app.cli import timmins_gis
from app.cli.timmins_gis import (
    _upsert_address_batch,
    _upsert_street_batch,
    import_nar_zip,
    import_orn_streets,
    import_osm_addresses,
    link_addresses_to_nearest_streets,
    wipe_tenant_operational_data,
)
from app.extensions import db
from app.models import Asset, GeocodeQueue, GisAddress, GisStreet, User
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


def test_import_orn_streets_four_quadrants_dynamic_pagination_and_dedup(app, tenant, monkeypatch):
    """Verify 4-quadrant ORN query uses orderByFields=OBJECTID ASC, advances resultOffset dynamically,
    checks properties.exceededTransferLimit, and deduplicates overlapping IDs across quadrants.
    """
    calls: list[dict[str, str]] = []

    def _feat(ogf_id: int, name: str, lon: float, lat: float) -> dict:
        return {
            "type": "Feature",
            "id": ogf_id,
            "properties": {
                "OGF_ID": ogf_id,
                "FULL_STREET_NAME": name,
                "ROAD_CLASS": "Local",
                "L_FIRST_HOUSE_NUMBER": 100,
                "L_LAST_HOUSE_NUMBER": 198,
                "R_FIRST_HOUSE_NUMBER": 101,
                "R_LAST_HOUSE_NUMBER": 199,
            },
            "geometry": {
                "type": "LineString",
                "coordinates": [[lon, lat], [lon + 0.002, lat + 0.0002]],
            },
        }

    # Quadrant 1 (SW) has 3 features delivered in unequal pages (2, then 1, then 0) with
    # server maxRecordCount < page_size signaled via properties.exceededTransferLimit=True.
    # Quadrant 2 (SE) repeats OGF_ID=1002 (boundary overlap) + adds OGF_ID=2001.
    # Quadrant 3 (NW) returns OGF_ID=3001; Quadrant 4 (NE) returns OGF_ID=4001.
    quad_data: list[list[dict]] = [
        [
            _feat(1001, "MOUNTJOY ST S", -81.36, 48.46),
            _feat(1002, "PINE ST S", -81.33, 48.47),
            _feat(1003, "CEDAR ST S", -81.32, 48.47),
        ],
        [
            _feat(1002, "PINE ST S", -81.33, 48.47),  # duplicate OGF_ID across quadrant boundary
            _feat(2001, "BRUCE AVE", -81.20, 48.47),
        ],
        [
            _feat(3001, "RIVERSIDE DR", -81.37, 48.48),
        ],
        [
            _feat(4001, "HIGHWAY 101 E", -80.94, 48.62),
        ],
    ]
    seen_geoms: list[str] = []

    class _FakeResp:
        def __init__(self, payload: dict) -> None:
            self._payload = payload

        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict:
            return self._payload

    class _FakeClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args) -> None:
            return None

        def get(self, url: str, params: dict[str, str]):
            calls.append(dict(params))
            geom = params["geometry"]
            if geom not in seen_geoms:
                seen_geoms.append(geom)
            q_idx = seen_geoms.index(geom)
            offset = int(params["resultOffset"])
            rows = quad_data[q_idx]
            # Simulate ArcGIS server cap of 2 features on quadrant 0 even though page_size=1000
            server_cap = 2 if q_idx == 0 else 1000
            page = rows[offset : offset + server_cap]
            exceeded = (offset + len(page)) < len(rows)
            return _FakeResp(
                {
                    "type": "FeatureCollection",
                    "properties": {"exceededTransferLimit": exceeded},
                    "features": page,
                }
            )

    monkeypatch.setattr(timmins_gis.httpx, "Client", _FakeClient)

    upserted = import_orn_streets(tenant.id, page_size=1000)
    assert upserted == 6
    assert len(seen_geoms) == 4
    assert all(c["orderByFields"] == "OBJECTID ASC" for c in calls)

    # Verify dynamic offset stepping on quadrant 0: 0 -> 2 (never hardcoded 1000!)
    q0_offsets = [int(c["resultOffset"]) for c in calls if c["geometry"] == seen_geoms[0]]
    assert q0_offsets == [0, 2]

    stored = db.session.scalars(
        select(GisStreet).where(GisStreet.tenant_id == tenant.id).execution_options(skip_tenant_filter=True)
    ).all()
    assert len(stored) == 6
    assert {s.source_id for s in stored} == {
        "ORN-1001",
        "ORN-1002",
        "ORN-1003",
        "ORN-2001",
        "ORN-3001",
        "ORN-4001",
    }


def test_import_nar_zip_streams_csv_aggregates_multi_unit_and_cli(app, tenant, tmp_path, monkeypatch):
    """Stream Locations*.csv + Addresses*.csv directly from a .zip without extracting to disk,
    filtering CSD_CODE=3556027, ignoring zip-slip members, and aggregating multi-unit buildings.
    """
    zip_path = tmp_path / "ontario_nar_sample.zip"
    loc_csv = "\n".join(
        [
            "LOC_GUID,CSD_CODE,BG_LATITUDE,BG_LONGITUDE,MAIL_MUN_NAME,POSTAL_CODE",
            "TIM-LOC-1,3556027,48.4776,-81.3302,Timmins,P4N 1B3",
            "TIM-LOC-APT,3556027,48.4757,-81.3295,Timmins,P4N 1C9",
            "TIM-LOC-SCH,3556027,48.4734,-81.2988,Schumacher,P0N 1G0",
            "TOR-LOC-999,3520005,43.6532,-79.3832,Toronto,M5H 2N2",
        ]
    )
    addr_csv = "\n".join(
        [
            "LOC_GUID,CIVIC_NO,OFFICIAL_STREET_NAME,OFFICIAL_STREET_TYPE,OFFICIAL_STREET_DIR,APT_NO_LABEL,POSTAL_CODE,BU_USE",
            "TIM-LOC-1,220,Algonquin,Blvd,E,,P4N 1B3,Institutional",
            "TIM-LOC-APT,210,Third,Ave,,101,P4N 1C9,Residential",
            "TIM-LOC-APT,210,Third,Ave,,102,P4N 1C9,Residential",
            "TIM-LOC-APT,210,Third,Ave,,201,P4N 1C9,Residential",
            "TIM-LOC-APT,210,Third,Ave,,202,P4N 1C9,Residential",
            "TIM-LOC-SCH,48,Father Costello,Dr,,,P0N 1G0,Commercial",
            "TOR-LOC-999,100,Queen,St,W,,M5H 2N2,Commercial",
        ]
    )
    with zipfile.ZipFile(zip_path, "w") as zf:
        zf.writestr("NAR_ON/Locations_35.csv", loc_csv)
        zf.writestr("NAR_ON/Addresses_35.csv", addr_csv)
        # Malicious traversal & macOS metadata entries must be ignored safely
        zf.writestr("../Locations_evil.csv", "LOC_GUID,CSD_CODE,BG_LATITUDE,BG_LONGITUDE\nEVIL,3556027,48.47,-81.33\n")
        zf.writestr("__MACOSX/._Addresses_35.csv", "garbage")

    count = import_nar_zip(tenant.id, str(zip_path))
    assert count == 3

    rows = db.session.scalars(
        select(GisAddress)
        .where(GisAddress.tenant_id == tenant.id)
        .order_by(GisAddress.loc_guid.asc())
        .execution_options(skip_tenant_filter=True)
    ).all()
    by_guid = {r.loc_guid: r for r in rows}
    assert set(by_guid.keys()) == {"TIM-LOC-1", "TIM-LOC-APT", "TIM-LOC-SCH"}
    assert "TOR-LOC-999" not in by_guid
    assert "EVIL" not in by_guid

    apt = by_guid["TIM-LOC-APT"]
    assert apt.full_address == "210 Third Ave"
    assert apt.occupancy_type == "multi_unit"
    assert apt.unit_count == 4
    assert apt.estimated_occupants == 8
    assert by_guid["TIM-LOC-1"].occupancy_type == "institutional"
    assert by_guid["TIM-LOC-SCH"].occupancy_type == "commercial"
    assert by_guid["TIM-LOC-SCH"].community == "Schumacher"

    # Also verify CLI command `--nar-zip` wires cleanly
    monkeypatch.setattr(timmins_gis, "import_orn_streets", lambda tid: 0)
    runner = app.test_cli_runner()
    res = runner.invoke(args=["import-timmins-gis", "--tenant", tenant.slug, "--nar-zip", str(zip_path)])
    assert res.exit_code == 0, res.output
    assert "Upserted 3 civic addresses" in res.output


def test_import_osm_addresses_four_quadrants_and_building_synthesis(app, tenant, monkeypatch):
    """Verify 4-quadrant Overpass queries both addr:housenumber and building=*, skips buildings
    within 12m of explicit addresses or >80m from streets, and synthesizes civic numbers from
    gis_streets address ranges (and block-derived fallback when ranges are null).
    """
    _upsert_street_batch(
        tenant.id,
        [
            {
                "tenant_id": tenant.id,
                "source_id": "ORN-SYN-1",
                "full_name": "Algonquin Blvd E",
                "alt_name": None,
                "road_class": "Arterial",
                "l_from_addr": 100,
                "l_to_addr": 300,
                "r_from_addr": 101,
                "r_to_addr": 301,
                "name_norm": normalize_gis_text("Algonquin Blvd E"),
                "geojson": json.dumps(
                    {"type": "MultiLineString", "coordinates": [[[-81.3340, 48.4775], [-81.3260, 48.4775]]]}
                ),
            },
            {
                "tenant_id": tenant.id,
                "source_id": "ORN-SYN-2",
                "full_name": "Maple St N",
                "alt_name": None,
                "road_class": "Local",
                "l_from_addr": None,
                "l_to_addr": None,
                "r_from_addr": None,
                "r_to_addr": None,
                "name_norm": normalize_gis_text("Maple St N"),
                "geojson": json.dumps(
                    {"type": "MultiLineString", "coordinates": [[[-81.3350, 48.4810], [-81.3310, 48.4810]]]}
                ),
            },
        ],
    )

    post_queries: list[str] = []
    quad_elements: list[list[dict]] = [
        [
            # Explicit tagged address on Algonquin Blvd E
            {
                "type": "node",
                "id": 10,
                "lat": 48.4777,
                "lon": -81.3300,
                "tags": {"addr:housenumber": "220", "addr:street": "Algonquin Blvd E"},
            },
            # Untagged house only ~4 m from explicit node -> must be skipped (< 12 m)
            {
                "type": "way",
                "id": 11,
                "center": {"lat": 48.47772, "lon": -81.33003},
                "tags": {"building": "house"},
            },
            # Untagged house on north (left) side of Algonquin (~25% along line -> ~150 even)
            {
                "type": "way",
                "id": 12,
                "center": {"lat": 48.4777, "lon": -81.3320},
                "tags": {"building": "house"},
            },
            # Untagged apartment on south (right) side of Algonquin (~75% along line -> ~251 odd)
            {
                "type": "way",
                "id": 13,
                "center": {"lat": 48.4773, "lon": -81.3280},
                "tags": {"building": "apartments", "building:flats": "8"},
            },
            # Accessory garage -> skipped
            {
                "type": "way",
                "id": 14,
                "center": {"lat": 48.4777, "lon": -81.3310},
                "tags": {"building": "garage"},
            },
        ],
        [],
        [
            # Untagged building on null-range street Maple St N -> block-derived civic number
            {
                "type": "way",
                "id": 21,
                "center": {"lat": 48.4812, "lon": -81.3330},
                "tags": {"building": "yes"},
            },
            # Remote building > 250 m from any street -> must be skipped (> 80 m)
            {
                "type": "way",
                "id": 22,
                "center": {"lat": 48.4950, "lon": -81.3600},
                "tags": {"building": "house"},
            },
        ],
        [],
    ]

    class _FakeResp:
        def __init__(self, payload: dict) -> None:
            self._payload = payload

        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict:
            return self._payload

    class _FakeClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args) -> None:
            return None

        def post(self, url: str, data: dict[str, str]):
            q_idx = len(post_queries)
            post_queries.append(data["data"])
            return _FakeResp({"elements": quad_elements[q_idx]})

    monkeypatch.setattr(timmins_gis.httpx, "Client", _FakeClient)
    # Disable ORN-range fallback & civic anchors so we assert purely on OSM + synthesized buildings
    monkeypatch.setattr(timmins_gis, "_interpolate_addresses_from_orn_streets", lambda tid: 0)
    monkeypatch.setattr(timmins_gis, "_ensure_timmins_civic_anchors", lambda tid: 0)

    total = import_osm_addresses(tenant.id)
    assert len(post_queries) == 4
    assert all('wr["building"]' in q and 'nwr["addr:housenumber"]["addr:street"]' in q for q in post_queries)
    assert total == 4  # 1 explicit + 3 synthesized

    rows = db.session.scalars(
        select(GisAddress).where(GisAddress.tenant_id == tenant.id).execution_options(skip_tenant_filter=True)
    ).all()
    by_guid = {r.loc_guid: r for r in rows}
    assert set(by_guid.keys()) == {"OSM-N-10", "OSM-BLDG-W-12", "OSM-BLDG-W-13", "OSM-BLDG-W-21"}
    assert "OSM-BLDG-W-11" not in by_guid  # within 12 m of explicit 220 Algonquin
    assert "OSM-BLDG-W-14" not in by_guid  # garage excluded
    assert "OSM-BLDG-W-22" not in by_guid  # > 80 m from any street

    left_house = by_guid["OSM-BLDG-W-12"]
    assert left_house.street_name == "Algonquin"
    assert int(left_house.civic_num or 0) % 2 == 0
    assert 130 <= int(left_house.civic_num or 0) <= 170

    right_apt = by_guid["OSM-BLDG-W-13"]
    assert right_apt.street_name == "Algonquin"
    assert int(right_apt.civic_num or 0) % 2 == 1
    assert 231 <= int(right_apt.civic_num or 0) <= 271
    assert right_apt.occupancy_type == "multi_unit"
    assert right_apt.unit_count == 8

    maple_house = by_guid["OSM-BLDG-W-21"]
    assert maple_house.street_name == "Maple"
    assert maple_house.civic_num is not None and int(maple_house.civic_num) >= 100
