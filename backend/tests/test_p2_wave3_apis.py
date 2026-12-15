"""Postgres integration tests for P2 Wave 3: Shapefile (.zip) & GeoPackage (.gpkg)
asset import endpoints."""

from __future__ import annotations

from shapely.geometry import LineString

from tests.test_p2_wave3_unit import (
    _build_dbf_bytes,
    _build_shp_bytes,
    _encode_gpkg_geom,
    _make_gpkg_bytes,
    _make_shapefile_zip,
    _point_record,
)


def test_import_shapefile_zip_with_default_class_code(admin_client):
    shp = _build_shp_bytes([_point_record(-79.381, 43.652), _point_record(-79.382, 43.653)])
    dbf = _build_dbf_bytes(
        [("ASSET_UID", "C", 16, 0), ("MATERIAL", "C", 12, 0), ("DIAMETER_MM", "N", 6, 0)],
        [
            {"ASSET_UID": "HYD-SHP-01", "MATERIAL": "DI", "DIAMETER_MM": 150},
            {"ASSET_UID": "HYD-SHP-02", "MATERIAL": "CI", "DIAMETER_MM": 150},
        ],
    )
    zip_buf = _make_shapefile_zip(shp, dbf)

    # Dry run validates without persisting.
    dry = admin_client.post(
        "/api/v1/assets/import",
        data={
            "file": (zip_buf, "hydrants.zip"),
            "default_class_code": "WAT_HYD",
            "dry_run": "true",
        },
        content_type="multipart/form-data",
    )
    assert dry.status_code == 200, dry.get_json()
    assert dry.get_json()["summary"]["created"] == 2
    assert admin_client.get("/api/v1/assets/HYD-SHP-01").status_code == 404

    # Real import persists both hydrants.
    zip_buf2 = _make_shapefile_zip(shp, dbf)
    real = admin_client.post(
        "/api/v1/assets/import",
        data={
            "file": (zip_buf2, "hydrants.zip"),
            "default_class_code": "WAT_HYD",
        },
        content_type="multipart/form-data",
    )
    assert real.status_code == 200, real.get_json()
    assert real.get_json()["summary"] == {"created": 2, "updated": 0, "skipped": 0, "failed": 0}

    fetched = admin_client.get("/api/v1/assets/HYD-SHP-01")
    assert fetched.status_code == 200
    assert fetched.get_json()["material"] == "DI"
    assert fetched.get_json()["diameter_mm"] == 150


def test_import_geopackage_linestring_layer(admin_client):
    line = LineString([(-79.40, 43.65), (-79.41, 43.66)])
    gpkg = _make_gpkg_bytes(
        table="water_mains",
        srs_id=4326,
        rows=[(_encode_gpkg_geom(line), "MAIN-GPKG-01", "PVC", 250)],
    )
    resp = admin_client.post(
        "/api/v1/assets/import",
        data={
            "file": (gpkg, "mains.gpkg"),
            "default_class_code": "WAT_MAIN",
            "layer": "water_mains",
        },
        content_type="multipart/form-data",
    )
    assert resp.status_code == 200, resp.get_json()
    assert resp.get_json()["summary"] == {"created": 1, "updated": 0, "skipped": 0, "failed": 0}

    fetched = admin_client.get("/api/v1/assets/MAIN-GPKG-01")
    assert fetched.status_code == 200
    assert fetched.get_json()["geometry"]["type"] == "LineString"
    assert fetched.get_json()["diameter_mm"] == 250


def test_import_rejects_projected_geopackage_with_422(admin_client):
    line = LineString([(-8836000, 5411000), (-8837000, 5412000)])
    gpkg = _make_gpkg_bytes(
        table="projected_mains",
        srs_id=3857,
        rows=[(_encode_gpkg_geom(line, srs_id=3857), "MAIN-BAD-01", "PVC", 200)],
    )
    resp = admin_client.post(
        "/api/v1/assets/import",
        data={"file": (gpkg, "projected.gpkg"), "default_class_code": "WAT_MAIN"},
        content_type="multipart/form-data",
    )
    assert resp.status_code == 422
    assert resp.get_json()["error"]["code"] == "unsupported_crs"
