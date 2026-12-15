"""Non-DB unit tests for P2 Wave 3: Shapefile/GeoPackage GIS readers and
per-tenant copy-on-customize AssetClass helpers."""

from __future__ import annotations

import io
import sqlite3
import struct
import tempfile
import zipfile
from types import SimpleNamespace
from typing import Any

import pytest
from shapely import wkb as shapely_wkb
from shapely.geometry import LineString, Point, Polygon

from app.errors import ValidationError
from app.services.asset_attrs import validate_attrs_against_class
from app.services.asset_classes import effective_attribute_schema, merge_asset_class
from app.services.gis_readers import parse_gpkg_geom, read_geopackage, read_shapefile_zip


def _build_shp_bytes(records: list[tuple[int, bytes]]) -> bytes:
    body = bytearray()
    for rec_num, (_stype, payload) in enumerate(records, start=1):
        body.extend(struct.pack(">ii", rec_num, len(payload) // 2))
        body.extend(payload)
    total_words = (100 + len(body)) // 2
    header = bytearray(100)
    struct.pack_into(">i", header, 0, 9994)
    struct.pack_into(">i", header, 24, total_words)
    struct.pack_into("<ii", header, 28, 1000, records[0][0] if records else 0)
    return bytes(header) + bytes(body)


def _point_record(lon: float, lat: float) -> tuple[int, bytes]:
    return (1, struct.pack("<idd", 1, lon, lat))


def _polyline_record(coords: list[tuple[float, float]]) -> tuple[int, bytes]:
    xs = [c[0] for c in coords]
    ys = [c[1] for c in coords]
    payload = bytearray(struct.pack("<iddddii", 3, min(xs), min(ys), max(xs), max(ys), 1, len(coords)))
    payload.extend(struct.pack("<i", 0))  # part 0 starts at index 0
    for x, y in coords:
        payload.extend(struct.pack("<dd", x, y))
    return (3, bytes(payload))


def _polygon_record(coords: list[tuple[float, float]]) -> tuple[int, bytes]:
    xs = [c[0] for c in coords]
    ys = [c[1] for c in coords]
    payload = bytearray(struct.pack("<iddddii", 5, min(xs), min(ys), max(xs), max(ys), 1, len(coords)))
    payload.extend(struct.pack("<i", 0))
    for x, y in coords:
        payload.extend(struct.pack("<dd", x, y))
    return (5, bytes(payload))


def _build_dbf_bytes(
    fields: list[tuple[str, str, int, int]],
    rows: list[dict[str, Any] | None],
) -> bytes:
    header_len = 32 + len(fields) * 32 + 1
    record_len = 1 + sum(f[2] for f in fields)
    header = bytearray(32)
    header[0] = 0x03
    struct.pack_into("<IHH", header, 4, len(rows), header_len, record_len)

    fdescs = bytearray()
    for name, ftype, flen, fdec in fields:
        desc = bytearray(32)
        encoded = name.encode("ascii")[:11]
        desc[0 : len(encoded)] = encoded
        desc[11] = ord(ftype)
        desc[16] = flen
        desc[17] = fdec
        fdescs.extend(desc)
    fdescs.append(0x0D)

    body = bytearray()
    for row in rows:
        if row is None:
            body.append(0x2A)  # deleted
            body.extend(b" " * (record_len - 1))
            continue
        body.append(0x20)
        for name, _ftype, flen, _fdec in fields:
            val = str(row.get(name, "")).encode("utf-8")[:flen]
            body.extend(val.ljust(flen, b" "))
    return bytes(header) + bytes(fdescs) + bytes(body)


def _make_shapefile_zip(
    shp_bytes: bytes,
    dbf_bytes: bytes | None = None,
    prj_text: str | None = None,
    stem: str = "hydrants",
) -> io.BytesIO:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(f"{stem}.shp", shp_bytes)
        if dbf_bytes is not None:
            zf.writestr(f"{stem}.dbf", dbf_bytes)
        if prj_text is not None:
            zf.writestr(f"{stem}.prj", prj_text)
    buf.seek(0)
    return buf


def _encode_gpkg_geom(geom: Any, srs_id: int = 4326) -> bytes:
    wkb_bytes = shapely_wkb.dumps(geom)
    # GP magic, version=0, flags=0x01 (little-endian, no envelope), srs_id
    return b"GP\x00\x01" + struct.pack("<i", srs_id) + wkb_bytes


def _make_gpkg_bytes(
    *,
    table: str = "water_mains",
    srs_id: int = 4326,
    rows: list[tuple[bytes | None, str, str, int]],
) -> io.BytesIO:
    with tempfile.NamedTemporaryFile(suffix=".gpkg", delete=True) as tmp:
        conn = sqlite3.connect(tmp.name)
        conn.executescript(
            f"""
            CREATE TABLE gpkg_contents (
                table_name TEXT NOT NULL PRIMARY KEY,
                data_type TEXT NOT NULL,
                srs_id INTEGER
            );
            CREATE TABLE gpkg_geometry_columns (
                table_name TEXT NOT NULL,
                column_name TEXT NOT NULL,
                geometry_type_name TEXT NOT NULL,
                srs_id INTEGER NOT NULL
            );
            CREATE TABLE "{table}" (
                fid INTEGER PRIMARY KEY AUTOINCREMENT,
                geom BLOB,
                asset_uid TEXT,
                material TEXT,
                diameter_mm INTEGER
            );
            """
        )
        conn.execute(
            "INSERT INTO gpkg_contents (table_name, data_type, srs_id) VALUES (?, 'features', ?)",
            (table, srs_id),
        )
        conn.execute(
            "INSERT INTO gpkg_geometry_columns (table_name, column_name, geometry_type_name, srs_id) "
            "VALUES (?, 'geom', 'GEOMETRY', ?)",
            (table, srs_id),
        )
        for geom_blob, uid, mat, diam in rows:
            conn.execute(
                f'INSERT INTO "{table}" (geom, asset_uid, material, diameter_mm) VALUES (?, ?, ?, ?)',
                (geom_blob, uid, mat, diam),
            )
        conn.commit()
        conn.close()
        tmp.seek(0)
        return io.BytesIO(tmp.read())


# ---------- Shapefile tests ----------


def test_read_shapefile_zip_points_and_dbf_types():
    shp = _build_shp_bytes(
        [
            _point_record(-79.38, 43.65),
            _point_record(-79.39, 43.66),  # will be marked deleted in DBF
        ]
    )
    dbf = _build_dbf_bytes(
        [
            ("ASSET_UID", "C", 16, 0),
            ("DIAMETER", "N", 6, 0),
            ("INST_DATE", "D", 8, 0),
            ("ACTIVE", "L", 1, 0),
        ],
        [
            {"ASSET_UID": "HYD-SHP-1", "DIAMETER": 150, "INST_DATE": "20200515", "ACTIVE": "T"},
            None,
        ],
    )
    z = _make_shapefile_zip(
        shp,
        dbf,
        prj_text='GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137,298.257223563]]]',
    )
    features = read_shapefile_zip(z)
    assert len(features) == 1
    assert features[0]["geometry"] == {"type": "Point", "coordinates": [-79.38, 43.65]}
    assert features[0]["properties"] == {
        "asset_uid": "HYD-SHP-1",
        "diameter": 150,
        "inst_date": "2020-05-15",
        "active": True,
    }


def test_read_shapefile_zip_polyline_and_polygon():
    shp_line = _build_shp_bytes([_polyline_record([(-79.4, 43.6), (-79.41, 43.61)])])
    feats = read_shapefile_zip(_make_shapefile_zip(shp_line))
    assert feats[0]["geometry"] == {
        "type": "LineString",
        "coordinates": [[-79.4, 43.6], [-79.41, 43.61]],
    }

    shp_poly = _build_shp_bytes([_polygon_record([(-79.4, 43.6), (-79.39, 43.6), (-79.39, 43.61), (-79.4, 43.61)])])
    pfeats = read_shapefile_zip(_make_shapefile_zip(shp_poly))
    assert pfeats[0]["geometry"]["type"] == "Polygon"
    # Auto-closed ring
    ring = pfeats[0]["geometry"]["coordinates"][0]
    assert ring[0] == ring[-1]


def test_read_shapefile_zip_rejects_projected_crs_and_traversal():
    shp = _build_shp_bytes([_point_record(-79.38, 43.65)])
    z_proj = _make_shapefile_zip(
        shp,
        prj_text='PROJCS["NAD_1983_UTM_Zone_17N",GEOGCS["GCS_North_American_1983"]]',
    )
    with pytest.raises(ValidationError) as exc:
        read_shapefile_zip(z_proj)
    assert exc.value.code == "unsupported_crs"

    # Out-of-bounds UTM coordinates without a .prj file are also caught
    shp_utm = _build_shp_bytes([_point_record(630000.0, 4834000.0)])
    with pytest.raises(ValidationError) as exc2:
        read_shapefile_zip(_make_shapefile_zip(shp_utm))
    assert exc2.value.code == "unsupported_crs"

    # Path traversal rejected
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("../evil.shp", shp)
    buf.seek(0)
    with pytest.raises(ValidationError) as exc3:
        read_shapefile_zip(buf)
    assert exc3.value.code == "bad_zip"


# ---------- GeoPackage tests ----------


def test_read_geopackage_linestring_and_3d_stripping():
    line_3d = LineString([(-79.40, 43.65, 100.0), (-79.41, 43.66, 102.5)])
    gpkg = _make_gpkg_bytes(
        table="mains",
        srs_id=4326,
        rows=[(_encode_gpkg_geom(line_3d), "MAIN-GPKG-1", "DI", 200)],
    )
    features = read_geopackage(gpkg, layer="mains")
    assert len(features) == 1
    assert features[0]["geometry"] == {
        "type": "LineString",
        "coordinates": [[-79.40, 43.65], [-79.41, 43.66]],
    }
    assert features[0]["properties"]["asset_uid"] == "MAIN-GPKG-1"
    assert features[0]["properties"]["material"] == "DI"
    assert features[0]["properties"]["diameter_mm"] == 200


def test_read_geopackage_rejects_projected_srid_and_bad_magic():
    gpkg_proj = _make_gpkg_bytes(
        table="web_merc",
        srs_id=3857,
        rows=[(_encode_gpkg_geom(Point(-8836000, 5411000), srs_id=3857), "P1", "PVC", 150)],
    )
    with pytest.raises(ValidationError) as exc:
        read_geopackage(gpkg_proj)
    assert exc.value.code == "unsupported_crs"

    with pytest.raises(ValidationError) as exc2:
        read_geopackage(io.BytesIO(b"not a sqlite file at all"))
    assert exc2.value.code == "bad_geopackage"

    # Polygon GP blob parses cleanly via parse_gpkg_geom
    poly = Polygon([(-79.4, 43.6), (-79.39, 43.6), (-79.39, 43.61), (-79.4, 43.6)])
    parsed = parse_gpkg_geom(_encode_gpkg_geom(poly))
    assert parsed is not None and parsed["type"] == "Polygon"


# ---------- Per-tenant AssetClass copy-on-customize unit tests ----------


def test_asset_class_override_merge_and_schema_isolation():
    base_class = SimpleNamespace(
        code="WAT_HYD",
        domain="water",
        name="Fire Hydrant",
        geometry_type="Point",
        attribute_schema={"type": "object", "properties": {}},
        default_criticality=3,
        icon="hydrant",
        color="#ef4444",
        is_active=True,
    )
    tenant_a = SimpleNamespace(
        settings={
            "asset_class_overrides": {
                "WAT_HYD": {
                    "name": "Municipal Hydrant",
                    "color": "#22c55e",
                    "attribute_schema": {
                        "type": "object",
                        "properties": {"bonnet_color": {"type": "string", "enum": ["blue", "green"]}},
                        "required": ["bonnet_color"],
                    },
                }
            }
        }
    )
    tenant_b = SimpleNamespace(settings={})

    merged_a = merge_asset_class(base_class, tenant_a.settings["asset_class_overrides"]["WAT_HYD"])  # type: ignore[arg-type]
    assert merged_a["is_customized"] is True
    assert merged_a["name"] == "Municipal Hydrant"
    assert merged_a["color"] == "#22c55e"
    assert merged_a["geometry_type"] == "Point"  # global immutable field preserved

    merged_b = merge_asset_class(base_class, None)  # type: ignore[arg-type]
    assert merged_b["is_customized"] is False
    assert merged_b["name"] == "Fire Hydrant"

    # Tenant A enforces custom schema; Tenant B does not
    assert "bonnet_color" in effective_attribute_schema(base_class, tenant=tenant_a)["properties"]  # type: ignore[arg-type]
    validate_attrs_against_class({"bonnet_color": "blue"}, base_class, tenant=tenant_a)  # type: ignore[arg-type]
    with pytest.raises(ValidationError) as exc:
        validate_attrs_against_class({}, base_class, tenant=tenant_a)  # type: ignore[arg-type]
    assert exc.value.code == "attrs_invalid"
    # Tenant B passes empty attrs cleanly
    validate_attrs_against_class({}, base_class, tenant=tenant_b)  # type: ignore[arg-type]
