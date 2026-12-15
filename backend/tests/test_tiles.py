from __future__ import annotations

from app.extensions import db
from tests.conftest import login_client, make_asset, make_tenant, make_user


def test_tile_layers_returns_one_per_class(admin_client):
    resp = admin_client.get("/api/v1/tile-layers")
    assert resp.status_code == 200
    body = resp.get_json()
    assert len(body) == 23
    hyd = next(layer for layer in body if layer["class_code"] == "WAT_HYD")
    assert hyd["id"] == "assets-wat-hyd"
    assert hyd["domain"] == "water"
    assert hyd["filter"] == ["==", ["get", "class_code"], "WAT_HYD"]


def test_tile_layers_unauthenticated_401(client):
    resp = client.get("/api/v1/tile-layers")
    assert resp.status_code == 401


def test_assets_tile_returns_mvt(admin_client, tenant):
    make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-MVT", coords=(-76.5, 39.3))
    db.session.commit()
    resp = admin_client.get("/api/v1/tiles/assets/0/0/0.pbf")
    assert resp.status_code == 200
    assert resp.mimetype == "application/vnd.mapbox-vector-tile"
    assert "private" in resp.headers["Cache-Control"]


def test_assets_tile_empty_when_no_assets(admin_client, tenant):
    resp = admin_client.get("/api/v1/tiles/assets/0/0/0.pbf")
    assert resp.status_code == 200
    assert resp.data == b""


def test_assets_tile_unauthenticated_401(client):
    resp = client.get("/api/v1/tiles/assets/0/0/0.pbf")
    assert resp.status_code == 401


def test_assets_tile_invalid_coords_400(admin_client):
    # x out of range for zoom 0 (only one tile at z=0: (0,0))
    resp = admin_client.get("/api/v1/tiles/assets/0/5/0.pbf")
    assert resp.status_code == 400


def test_assets_tile_zoom_too_high_400(admin_client):
    resp = admin_client.get("/api/v1/tiles/assets/30/0/0.pbf")
    assert resp.status_code == 400


def test_assets_tile_isolates_tenants(app, client, admin_user):
    other = make_tenant(slug="globex", name="Globex Inc")
    make_user(other, email="ghost@globex.io", role_codes=["admin"])
    make_asset(other, class_code="WAT_HYD", asset_uid="HYD-OTHER-T", coords=(-76.5, 39.3))
    db.session.commit()

    # Login as acme admin — they should NOT see globex's asset in their tile
    login_client(client, "acme", "admin@acme.io")
    resp = client.get("/api/v1/tiles/assets/0/0/0.pbf")
    assert resp.status_code == 200
    # acme has zero assets → tile is empty
    assert resp.data == b""


def test_assets_tile_excludes_soft_deleted(admin_client, tenant):
    asset = make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-DEL", coords=(-76.5, 39.3))
    from datetime import UTC, datetime

    asset.deleted_at = datetime.now(UTC)
    db.session.commit()

    resp = admin_client.get("/api/v1/tiles/assets/0/0/0.pbf")
    assert resp.data == b""


def _lonlat_to_tile(lon: float, lat: float, z: int) -> tuple[int, int]:
    import math

    n = 1 << z
    x = int((lon + 180.0) / 360.0 * n)
    lat_rad = math.radians(lat)
    y = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)
    return x, y


def test_assets_tile_zoom_cutoffs_and_simplification(admin_client, tenant):
    from app.models import Asset
    from app.services.geometry import geojson_to_wkb
    from app.services.gis import purge_tenant_gis_cache

    # Fine fixture (WAT_MTR) should only appear at z >= 15
    make_asset(tenant, class_code="WAT_MTR", asset_uid="MTR-Z15", coords=(-81.3302, 48.4776))
    db.session.commit()
    purge_tenant_gis_cache(tenant.id)

    x10, y10 = _lonlat_to_tile(-81.3302, 48.4776, 10)
    x13, y13 = _lonlat_to_tile(-81.3302, 48.4776, 13)
    x15, y15 = _lonlat_to_tile(-81.3302, 48.4776, 15)

    assert admin_client.get(f"/api/v1/tiles/assets/10/{x10}/{y10}.pbf").data == b""
    assert admin_client.get(f"/api/v1/tiles/assets/13/{x13}/{y13}.pbf").data == b""
    r_z15 = admin_client.get(f"/api/v1/tiles/assets/15/{x15}/{y15}.pbf")
    assert r_z15.status_code == 200
    assert len(r_z15.data) > 0

    # Hydrant (WAT_HYD) appears at z >= 12 but not at z < 12
    make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-Z12", coords=(-81.3302, 48.4776))
    db.session.commit()
    purge_tenant_gis_cache(tenant.id)

    assert admin_client.get(f"/api/v1/tiles/assets/10/{x10}/{y10}.pbf").data == b""
    r_z13 = admin_client.get(f"/api/v1/tiles/assets/13/{x13}/{y13}.pbf")
    assert r_z13.status_code == 200
    assert len(r_z13.data) > 0

    # Trunk water main (WAT_MAIN) appears even at low zoom z=10 (with low-zoom simplify)
    main = Asset(
        tenant_id=tenant.id,
        asset_uid="WMAIN-Z10",
        class_code="WAT_MAIN",
        geom=geojson_to_wkb(
            {
                "type": "LineString",
                "coordinates": [[-81.3400, 48.4776], [-81.3300, 48.4777], [-81.3200, 48.4776]],
            }
        ),
        status="active",
    )
    db.session.add(main)
    db.session.commit()
    purge_tenant_gis_cache(tenant.id)

    r_z10 = admin_client.get(f"/api/v1/tiles/assets/10/{x10}/{y10}.pbf")
    assert r_z10.status_code == 200
    assert len(r_z10.data) > 0


def test_tiles_etag_304_and_cache_control(admin_client, tenant):
    make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-ETAG", coords=(-81.3302, 48.4776))
    db.session.commit()
    x14, y14 = _lonlat_to_tile(-81.3302, 48.4776, 14)

    for url in (
        f"/api/v1/tiles/assets/14/{x14}/{y14}.pbf",
        f"/api/v1/tiles/streets/14/{x14}/{y14}.pbf",
        "/api/v1/tiles/services/15/9000/11300.pbf",
    ):
        r1 = admin_client.get(url)
        assert r1.status_code == 200
        cc = r1.headers.get("Cache-Control", "")
        assert "private" in cc
        assert "max-age=30" in cc
        assert "stale-while-revalidate=60" in cc
        assert r1.headers.get("Vary") == "Cookie"
        etag = r1.headers.get("ETag")
        assert etag and etag.startswith('"') and etag.endswith('"')

        r2 = admin_client.get(url, headers={"If-None-Match": etag})
        assert r2.status_code == 304
        assert r2.headers.get("ETag") == etag
        assert r2.headers.get("Vary") == "Cookie"
        assert r2.data == b""

        # Weak ETag form also matches per RFC 9110
        r3 = admin_client.get(url, headers={"If-None-Match": f"W/{etag}"})
        assert r3.status_code == 304
        assert r3.headers.get("Vary") == "Cookie"


def test_services_and_streets_tiles_short_circuit_below_minzoom(admin_client, tenant, monkeypatch):
    from sqlalchemy import bindparam, func, select

    import app.api.tiles as tiles_mod

    called = {"services": False, "streets": False}

    def _boom_services(**kwargs):
        called["services"] = True
        raise AssertionError("services_mvt should not be invoked for z < 15")

    def _boom_streets(**kwargs):
        called["streets"] = True
        raise AssertionError("streets_mvt should not be invoked for z < 10")

    monkeypatch.setattr(tiles_mod, "get_services_tile_pbf", _boom_services)
    monkeypatch.setattr(tiles_mod, "get_streets_tile_pbf", _boom_streets)

    for z in (0, 10, 14):
        r = admin_client.get(f"/api/v1/tiles/services/{z}/0/0.pbf")
        assert r.status_code == 200
        assert r.data == b""
        assert r.headers.get("ETag")
    assert called["services"] is False

    for z in (0, 9):
        r = admin_client.get(f"/api/v1/tiles/streets/{z}/0/0.pbf")
        assert r.status_code == 200
        assert r.data == b""
        assert r.headers.get("ETag")
    assert called["streets"] is False

    # SQL function itself also short-circuits at z < 15 / z < 10
    svc_sql = db.session.execute(
        select(
            func.services_mvt(
                bindparam("tenant_id", tenant.id),
                bindparam("z", 14),
                bindparam("x", 0),
                bindparam("y", 0),
            )
        )
    ).scalar_one()
    assert bytes(svc_sql) == b""

    str_sql = db.session.execute(
        select(
            func.streets_mvt(
                bindparam("tenant_id", tenant.id),
                bindparam("z", 9),
                bindparam("x", 0),
                bindparam("y", 0),
            )
        )
    ).scalar_one()
    assert bytes(str_sql) == b""


def test_assets_tile_redis_cache_and_invalidation(admin_client, tenant, monkeypatch):
    import fnmatch

    import app.services.gis as gis_svc

    class _FakeRedis:
        def __init__(self) -> None:
            self.store: dict[str, bytes] = {}

        def get(self, key: str) -> bytes | None:
            return self.store.get(key)

        def setex(self, key: str, _ttl: int, value: bytes) -> bool:
            self.store[key] = value
            return True

        def scan_iter(self, match: str = "*", count: int = 250):
            for k in list(self.store.keys()):
                if fnmatch.fnmatch(k, match):
                    yield k

        def delete(self, *keys: str) -> int:
            removed = 0
            for k in keys:
                if k in self.store:
                    del self.store[k]
                    removed += 1
            return removed

    fake_redis = _FakeRedis()
    monkeypatch.setattr(gis_svc, "_get_redis_client", lambda: fake_redis)

    x14, y14 = _lonlat_to_tile(-81.3302, 48.4776, 14)
    cache_key = f"cw:gis:{tenant.id}:ast:14:{x14}:{y14}"

    # Initial GET populates Redis cache
    r1 = admin_client.get(f"/api/v1/tiles/assets/14/{x14}/{y14}.pbf")
    assert r1.status_code == 200
    assert cache_key in fake_redis.store

    # Creating an asset invalidates tenant assets tile cache
    r_create = admin_client.post(
        "/api/v1/assets",
        json={
            "class_code": "WAT_HYD",
            "geometry": {"type": "Point", "coordinates": [-81.3302, 48.4776]},
        },
    )
    assert r_create.status_code == 201
    uid = r_create.get_json()["asset_uid"]
    assert cache_key not in fake_redis.store

    # Refetch repopulates cache with non-empty tile
    r2 = admin_client.get(f"/api/v1/tiles/assets/14/{x14}/{y14}.pbf")
    assert r2.status_code == 200
    assert len(r2.data) > 0
    assert cache_key in fake_redis.store

    # Bagging hydrant also invalidates assets tile cache
    r_bag = admin_client.post(f"/api/v1/assets/{uid}/bag", json={"reason": "Out of service for test"})
    assert r_bag.status_code == 200
    assert cache_key not in fake_redis.store


def test_migration_0048_reversibility(app):
    from flask_migrate import downgrade as flask_migrate_downgrade
    from flask_migrate import upgrade as flask_migrate_upgrade
    from sqlalchemy import text

    def _fn_src(name: str) -> str:
        sql = text(f"SELECT pg_get_functiondef('{name}(bigint,integer,integer,integer)'::regprocedure)")
        with db.engine.connect() as conn:
            return str(conn.execute(sql).scalar_one())

    with app.app_context():
        assert "ST_Simplify" in _fn_src("assets_mvt")
        assert "IF z < 15 THEN" in _fn_src("services_mvt")
        assert "tie_notes" not in _fn_src("services_mvt")
        assert "IF z < 10 THEN" in _fn_src("streets_mvt")

        db.session.remove()
        try:
            flask_migrate_downgrade(revision="0047_planner_workspace")
            assert "ST_Simplify" not in _fn_src("assets_mvt")
            assert "IF z < 15 THEN" not in _fn_src("services_mvt")
            assert "tie_notes" in _fn_src("services_mvt")
            assert "IF z < 10 THEN" not in _fn_src("streets_mvt")
        finally:
            flask_migrate_upgrade(revision="head")

        assert "ST_Simplify" in _fn_src("assets_mvt")
        assert "IF z < 15 THEN" in _fn_src("services_mvt")
        assert "tie_notes" not in _fn_src("services_mvt")
        assert "IF z < 10 THEN" in _fn_src("streets_mvt")
