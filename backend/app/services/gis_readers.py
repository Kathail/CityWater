"""Pure-Python readers for ESRI Shapefile (.zip) and OGC GeoPackage (.gpkg).

Both readers return a uniform list of GeoJSON-like feature dicts:
`[{"geometry": <dict | None>, "properties": <dict[str, Any]>}, ...]`
so they plug directly into `app.services.asset_import`'s validated,
per-row-savepoint ingestion pipeline without requiring GDAL/Fiona binaries.

Security invariants:
- Zip-bomb protection (member count + streaming uncompressed byte cap).
- Path traversal ignored/rejected; macOS `__MACOSX` metadata skipped.
- GeoPackage files opened strictly read-only (`mode=ro`, `PRAGMA query_only = ON`)
  after verifying the SQLite magic header and validating table/column names
  against `gpkg_contents` + `sqlite_master`.
- Projected CRS rejected loudly (`unsupported_crs`) rather than silently
  importing metre coordinates as WGS84 degrees.
"""

from __future__ import annotations

import io
import math
import sqlite3
import struct
import tempfile
import zipfile
from typing import Any, BinaryIO

from shapely import wkb as shapely_wkb
from shapely.errors import ShapelyError

from app.errors import ValidationError

MAX_GIS_FEATURES = 10_000
MAX_ZIP_MEMBERS = 128
MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024  # 50 MiB total uncompressed cap
MAX_GPKG_BYTES = 10 * 1024 * 1024  # 10 MiB matches /assets/import route cap

# GeoPackage envelope byte lengths by flags bits 1..3 (OGC GeoPackage 1.3 §2.1.3).
_GPKG_ENVELOPE_BYTES: dict[int, int] = {
    0: 0,  # no envelope
    1: 32,  # [minx, maxx, miny, maxy] (4 doubles)
    2: 48,  # + [minz, maxz] (6 doubles)
    3: 48,  # + [minm, maxm] (6 doubles)
    4: 64,  # + [minz, maxz, minm, maxm] (8 doubles)
}

# Geographic SRS IDs accepted directly as WGS84 lon/lat (4326 = WGS84,
# 4269 = NAD83 effectively equivalent at municipal map scale, 0/-1 = unspecified
# geographic — still bounds-checked to WGS84 below).
_ALLOWED_GPKG_SRIDS = frozenset({4326, 4269, 0, -1})


def _strip_z_coords(coords: Any) -> Any:
    """Recursively drop Z/M dimensions so GeoJSON geometries are 2D [lon, lat]."""
    if isinstance(coords, list | tuple):
        if coords and isinstance(coords[0], int | float):
            return [float(coords[0]), float(coords[1])]
        return [_strip_z_coords(c) for c in coords]
    return coords


def _assert_wgs84_coords(coords: Any) -> None:
    """Ensure every coordinate pair is finite and inside WGS84 bounds."""
    if isinstance(coords, list | tuple):
        if coords and isinstance(coords[0], int | float):
            if len(coords) < 2:
                raise ValidationError("coordinate pair missing lat/lon", code="bad_geometry")
            lon, lat = float(coords[0]), float(coords[1])
            if not (math.isfinite(lon) and math.isfinite(lat)):
                raise ValidationError("geometry coordinates must be finite numbers", code="bad_geometry")
            if not (-180.0 <= lon <= 180.0 and -90.0 <= lat <= 90.0):
                raise ValidationError(
                    "geometry coordinates are outside WGS84 bounds (-180..180, -90..90); "
                    "reproject the layer to EPSG:4326 before importing",
                    code="unsupported_crs",
                )
            return
        for item in coords:
            _assert_wgs84_coords(item)


def _normalize_geometry(geom: dict[str, Any] | None) -> dict[str, Any] | None:
    if geom is None:
        return None
    gtype = geom.get("type")
    coords = geom.get("coordinates")
    if gtype is None or coords is None:
        return None
    clean_coords = _strip_z_coords(coords)
    _assert_wgs84_coords(clean_coords)
    return {"type": gtype, "coordinates": clean_coords}


# ---------------------------------------------------------------------------
# ESRI Shapefile (.shp + .dbf + optional .prj inside a .zip)
# ---------------------------------------------------------------------------


def _read_zip_member_capped(zf: zipfile.ZipFile, info: zipfile.ZipInfo, remaining: int) -> bytes:
    """Stream-read a zip entry while enforcing the uncompressed byte budget."""
    buf = bytearray()
    with zf.open(info, "r") as member:
        while True:
            chunk = member.read(65_536)
            if not chunk:
                break
            buf.extend(chunk)
            if len(buf) > remaining:
                raise ValidationError(
                    "Shapefile zip exceeds maximum uncompressed size (50 MiB)",
                    code="zip_too_large",
                )
    return bytes(buf)


def _parse_shp(data: bytes, *, max_features: int) -> list[dict[str, Any] | None]:
    """Parse ESRI Shapefile binary (.shp) into a list of 2D GeoJSON geometry dicts."""
    if len(data) < 100:
        raise ValidationError("Shapefile .shp is truncated (< 100 bytes)", code="bad_shapefile")
    file_code = struct.unpack(">i", data[0:4])[0]
    if file_code != 9994:
        raise ValidationError("Invalid ESRI Shapefile header (expected file code 9994)", code="bad_shapefile")

    geoms: list[dict[str, Any] | None] = []
    offset = 100
    total_len = len(data)

    while offset + 8 <= total_len:
        if len(geoms) >= max_features:
            raise ValidationError(
                f"Shapefile exceeds maximum of {max_features} features",
                code="too_many_rows",
            )
        _rec_num, content_words = struct.unpack(">ii", data[offset : offset + 8])
        offset += 8
        content_bytes = content_words * 2
        if content_bytes < 4 or offset + content_bytes > total_len:
            raise ValidationError("Shapefile record is truncated or malformed", code="bad_shapefile")
        rec = data[offset : offset + content_bytes]
        offset += content_bytes

        shape_type = struct.unpack("<i", rec[0:4])[0]
        if shape_type == 0:
            geoms.append(None)
        elif shape_type in (1, 11, 21):  # Point, PointZ, PointM
            if len(rec) < 20:
                raise ValidationError("Malformed Point record in .shp", code="bad_shapefile")
            x, y = struct.unpack("<dd", rec[4:20])
            geoms.append(_normalize_geometry({"type": "Point", "coordinates": [x, y]}))
        elif shape_type in (3, 13, 23, 5, 15, 25):  # PolyLine* / Polygon*
            if len(rec) < 44:
                raise ValidationError("Malformed PolyLine/Polygon record in .shp", code="bad_shapefile")
            num_parts, num_points = struct.unpack("<ii", rec[36:44])
            if num_parts < 0 or num_points < 0:
                raise ValidationError("Invalid part/point count in .shp", code="bad_shapefile")
            parts_end = 44 + num_parts * 4
            points_end = parts_end + num_points * 16
            if points_end > len(rec):
                raise ValidationError("Truncated coordinates in .shp record", code="bad_shapefile")
            part_starts = list(struct.unpack(f"<{num_parts}i", rec[44:parts_end])) if num_parts else []
            pts: list[list[float]] = []
            for i in range(num_points):
                p_off = parts_end + i * 16
                x, y = struct.unpack("<dd", rec[p_off : p_off + 16])
                pts.append([x, y])

            parts: list[list[list[float]]] = []
            for idx, start in enumerate(part_starts):
                end = part_starts[idx + 1] if idx + 1 < num_parts else num_points
                if start < 0 or end < start or end > num_points:
                    raise ValidationError("Invalid part index in .shp record", code="bad_shapefile")
                parts.append(pts[start:end])

            is_polygon = shape_type in (5, 15, 25)
            if not parts:
                geoms.append(None)
            elif is_polygon:
                closed_rings: list[list[list[float]]] = []
                for ring in parts:
                    if len(ring) >= 3 and ring[0] != ring[-1]:
                        ring = [*ring, ring[0]]
                    closed_rings.append(ring)
                geoms.append(_normalize_geometry({"type": "Polygon", "coordinates": closed_rings}))
            elif len(parts) == 1:
                geoms.append(_normalize_geometry({"type": "LineString", "coordinates": parts[0]}))
            else:
                geoms.append(_normalize_geometry({"type": "MultiLineString", "coordinates": parts}))
        else:
            raise ValidationError(
                f"Unsupported Shapefile shape type {shape_type} (supported: Point, PolyLine, Polygon)",
                code="unsupported_shape_type",
            )

    return geoms


def _parse_dbf(data: bytes, *, max_features: int) -> list[dict[str, Any] | None]:
    """Parse dBASE III/IV (.dbf) records. Deleted rows return None so callers skip them."""
    if len(data) < 32:
        raise ValidationError("Shapefile .dbf is truncated", code="bad_shapefile")
    num_records, header_len, record_len = struct.unpack("<IHH", data[4:12])
    if num_records > max_features:
        raise ValidationError(
            f"Shapefile .dbf exceeds maximum of {max_features} records",
            code="too_many_rows",
        )
    if header_len > len(data) or record_len < 1:
        raise ValidationError("Malformed .dbf header", code="bad_shapefile")

    fields: list[tuple[str, str, int, int]] = []
    pos = 32
    while pos + 32 <= header_len:
        if data[pos] == 0x0D:
            break
        desc = data[pos : pos + 32]
        raw_name = desc[0:11].split(b"\x00", 1)[0]
        try:
            name = raw_name.decode("utf-8")
        except UnicodeDecodeError:
            name = raw_name.decode("latin-1")
        ftype = chr(desc[11])
        flen = desc[16]
        fdec = desc[17]
        fields.append((name.strip().lower(), ftype, flen, fdec))
        pos += 32

    records: list[dict[str, Any] | None] = []
    rec_offset = header_len
    for _ in range(num_records):
        if rec_offset + record_len > len(data):
            break
        flag = data[rec_offset]
        if flag == 0x1A:  # EOF marker
            break
        raw_rec = data[rec_offset + 1 : rec_offset + record_len]
        rec_offset += record_len
        if flag == 0x2A:  # deleted record
            records.append(None)
            continue

        row: dict[str, Any] = {}
        f_off = 0
        for name, ftype, flen, fdec in fields:
            chunk = raw_rec[f_off : f_off + flen]
            f_off += flen
            try:
                text = chunk.decode("utf-8").strip()
            except UnicodeDecodeError:
                text = chunk.decode("latin-1").strip()
            if not text:
                continue
            if ftype in ("N", "F"):
                try:
                    row[name] = int(text) if fdec == 0 and "." not in text else float(text)
                except ValueError:
                    row[name] = text
            elif ftype == "D" and len(text) == 8 and text.isdigit():
                row[name] = f"{text[0:4]}-{text[4:6]}-{text[6:8]}"
            elif ftype == "L":
                row[name] = text.upper() in ("T", "Y", "1")
            else:
                row[name] = text
        records.append(row)

    return records


def _check_prj_is_geographic(prj_bytes: bytes) -> None:
    text = prj_bytes.decode("utf-8", errors="ignore").upper()
    if "PROJCS[" in text or "PROJECTION[" in text:
        raise ValidationError(
            "Shapefile uses a projected CRS (.prj contains PROJCS); reproject to WGS84 (EPSG:4326) before importing",
            code="unsupported_crs",
        )


def read_shapefile_zip(
    stream: BinaryIO,
    *,
    max_features: int = MAX_GIS_FEATURES,
) -> list[dict[str, Any]]:
    """Read a zipped ESRI Shapefile into GeoJSON-like feature dicts."""
    raw = stream.read(MAX_GPKG_BYTES + 1)
    if len(raw) > MAX_GPKG_BYTES:
        raise ValidationError("Shapefile archive exceeds 10 MiB limit", code="too_large")

    try:
        zf = zipfile.ZipFile(io.BytesIO(raw))
    except zipfile.BadZipFile as e:
        raise ValidationError("Uploaded .zip is not a valid ZIP archive", code="bad_zip") from e

    with zf:
        infos = [
            info
            for info in zf.infolist()
            if not info.is_dir() and not info.filename.startswith("__MACOSX/") and "/__MACOSX/" not in info.filename
        ]
        if len(infos) > MAX_ZIP_MEMBERS:
            raise ValidationError(
                f"Shapefile zip contains too many files (max {MAX_ZIP_MEMBERS})",
                code="zip_too_large",
            )

        # Map normalized lowercase paths (reject traversal segments).
        by_lower: dict[str, zipfile.ZipInfo] = {}
        for info in infos:
            parts = info.filename.replace("\\", "/").split("/")
            if any(p == ".." for p in parts) or info.filename.startswith("/"):
                raise ValidationError("Zip archive contains unsafe file path", code="bad_zip")
            by_lower[info.filename.lower()] = info

        shp_keys = sorted(k for k in by_lower if k.endswith(".shp"))
        if not shp_keys:
            raise ValidationError(
                "Zip archive does not contain a .shp Shapefile",
                code="missing_shapefile",
            )
        shp_key = shp_keys[0]
        stem = shp_key[:-4]

        remaining_budget = MAX_ZIP_UNCOMPRESSED_BYTES
        shp_bytes = _read_zip_member_capped(zf, by_lower[shp_key], remaining_budget)
        remaining_budget -= len(shp_bytes)

        prj_info = by_lower.get(f"{stem}.prj")
        if prj_info is not None:
            prj_bytes = _read_zip_member_capped(zf, prj_info, min(remaining_budget, 65_536))
            remaining_budget -= len(prj_bytes)
            _check_prj_is_geographic(prj_bytes)

        dbf_info = by_lower.get(f"{stem}.dbf")
        dbf_records: list[dict[str, Any] | None] | None = None
        if dbf_info is not None:
            dbf_bytes = _read_zip_member_capped(zf, dbf_info, remaining_budget)
            dbf_records = _parse_dbf(dbf_bytes, max_features=max_features)

    geoms = _parse_shp(shp_bytes, max_features=max_features)
    features: list[dict[str, Any]] = []
    for idx, geom in enumerate(geoms):
        if dbf_records is not None and idx < len(dbf_records):
            props = dbf_records[idx]
            if props is None:
                continue  # deleted DBF record
        else:
            props = {}
        features.append({"geometry": geom, "properties": props})
    return features


# ---------------------------------------------------------------------------
# OGC GeoPackage (.gpkg)
# ---------------------------------------------------------------------------


def parse_gpkg_geom(blob: bytes | memoryview | None) -> dict[str, Any] | None:
    """Decode an OGC GeoPackage Binary Geometry (GP header + WKB) to a 2D GeoJSON dict."""
    if blob is None:
        return None
    data = bytes(blob)
    if len(data) < 8:
        raise ValidationError("GeoPackage geometry blob is truncated", code="bad_geometry")
    if data[0:2] != b"GP":
        raise ValidationError("Invalid GeoPackage geometry header (expected 'GP')", code="bad_geometry")
    flags = data[3]
    is_empty = bool((flags >> 4) & 0x01)
    if is_empty:
        return None
    env_code = (flags >> 1) & 0x07
    env_len = _GPKG_ENVELOPE_BYTES.get(env_code)
    if env_len is None:
        raise ValidationError(f"Unsupported GeoPackage envelope code {env_code}", code="bad_geometry")
    wkb_start = 8 + env_len
    if wkb_start >= len(data):
        raise ValidationError("GeoPackage geometry blob missing WKB payload", code="bad_geometry")
    try:
        geom = shapely_wkb.loads(data[wkb_start:])
    except (ShapelyError, ValueError, TypeError) as e:
        raise ValidationError(f"Invalid WKB inside GeoPackage: {e}", code="bad_geometry") from e
    if geom.is_empty:
        return None
    return _normalize_geometry(dict(geom.__geo_interface__))


def _quote_sqlite_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def read_geopackage(
    stream: BinaryIO,
    *,
    layer: str | None = None,
    max_features: int = MAX_GIS_FEATURES,
) -> list[dict[str, Any]]:
    """Read an OGC GeoPackage (.gpkg) feature table into GeoJSON-like feature dicts."""
    raw = stream.read(MAX_GPKG_BYTES + 1)
    if len(raw) > MAX_GPKG_BYTES:
        raise ValidationError("GeoPackage exceeds 10 MiB limit", code="too_large")
    if len(raw) < 16 or raw[0:16] != b"SQLite format 3\x00":
        raise ValidationError("Uploaded .gpkg is not a valid GeoPackage file", code="bad_geopackage")

    with tempfile.NamedTemporaryFile(suffix=".gpkg", delete=True) as tmp:
        tmp.write(raw)
        tmp.flush()

        try:
            conn = sqlite3.connect(f"file:{tmp.name}?mode=ro", uri=True)
        except sqlite3.Error as e:
            raise ValidationError(f"Could not open GeoPackage: {e}", code="bad_geopackage") from e

        try:
            conn.execute("PRAGMA query_only = ON")
            cur = conn.cursor()

            try:
                rows = cur.execute(
                    "SELECT c.table_name, g.column_name, g.srs_id "
                    "FROM gpkg_contents c "
                    "JOIN gpkg_geometry_columns g ON g.table_name = c.table_name "
                    "WHERE c.data_type = 'features' "
                    "ORDER BY c.table_name"
                ).fetchall()
            except sqlite3.Error as e:
                raise ValidationError(
                    "GeoPackage is missing required gpkg_contents / gpkg_geometry_columns tables",
                    code="bad_geopackage",
                ) from e

            if not rows:
                raise ValidationError("GeoPackage contains no feature layers", code="empty_file")

            selected = None
            if layer:
                for row in rows:
                    if row[0] == layer:
                        selected = row
                        break
                if selected is None:
                    avail = ", ".join(r[0] for r in rows[:10])
                    raise ValidationError(
                        f"GeoPackage layer {layer!r} not found (available: {avail})",
                        code="layer_not_found",
                    )
            else:
                selected = rows[0]

            table_name, geom_col, srs_id = str(selected[0]), str(selected[1]), int(selected[2] or 0)
            if srs_id not in _ALLOWED_GPKG_SRIDS:
                raise ValidationError(
                    f"GeoPackage layer {table_name!r} uses SRID {srs_id}; reproject to WGS84 (EPSG:4326) first",
                    code="unsupported_crs",
                )

            # Confirm table exists in sqlite_master before quoting into SQL.
            exists = cur.execute(
                "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?",
                (table_name,),
            ).fetchone()
            if not exists:
                raise ValidationError(f"GeoPackage table {table_name!r} does not exist", code="bad_geopackage")

            quoted_table = _quote_sqlite_ident(table_name)
            col_info = cur.execute(f"PRAGMA table_info({quoted_table})").fetchall()
            col_names = [str(c[1]) for c in col_info]
            if geom_col not in col_names:
                raise ValidationError(
                    f"GeoPackage geometry column {geom_col!r} not found in {table_name!r}",
                    code="bad_geopackage",
                )

            prop_cols = [c for c in col_names if c != geom_col]
            select_cols = ", ".join(_quote_sqlite_ident(c) for c in [geom_col, *prop_cols])
            cur.execute(f"SELECT {select_cols} FROM {quoted_table} LIMIT ?", (max_features + 1,))
            fetched = cur.fetchall()
            if len(fetched) > max_features:
                raise ValidationError(
                    f"GeoPackage layer exceeds maximum of {max_features} features",
                    code="too_many_rows",
                )

            features: list[dict[str, Any]] = []
            lower_prop_cols = [c.lower() for c in prop_cols]
            for row in fetched:
                geom_blob = row[0]
                geom = parse_gpkg_geom(geom_blob)
                props: dict[str, Any] = {}
                for k, v in zip(lower_prop_cols, row[1:], strict=True):
                    if v is not None and v != "":
                        props[k] = v
                features.append({"geometry": geom, "properties": props})
            return features
        finally:
            conn.close()
