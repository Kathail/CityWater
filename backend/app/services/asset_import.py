from __future__ import annotations

import csv
import io
import json
import logging
import math
from typing import Any, BinaryIO, Literal

from flask_login import current_user
from sqlalchemy import select

from app.errors import ValidationError
from app.extensions import db
from app.models import Asset, AssetClass
from app.services.asset_attrs import validate_attrs_against_class
from app.services.asset_uid import next_asset_uid
from app.services.audit import emit_event
from app.services.geometry import geojson_to_wkb
from app.services.gis_readers import read_geopackage, read_shapefile_zip

logger = logging.getLogger(__name__)

OnConflict = Literal["skip", "update"]

MAX_IMPORT_ROWS = 10_000
MAX_ERRORS = 200

# Fields that participate in CSV/GeoJSON imports. The order is also the CSV
# header order on export.
EDITABLE_FIELDS: tuple[str, ...] = (
    "material",
    "diameter_mm",
    "length_m",
    "depth_m",
    "manufacturer",
    "model",
    "serial_number",
    "install_date",
    "decommission_date",
    "warranty_until",
    "condition",
    "criticality",
    "status",
    "notes",
)

INT_FIELDS = {"diameter_mm", "condition", "criticality"}
DECIMAL_FIELDS = {"length_m", "depth_m"}
DATE_FIELDS = {"install_date", "decommission_date", "warranty_until"}
FLUSH_BATCH = 100

# 1-5 scale matches AssetCreate/AssetUpdate Pydantic validators. Without
# this, an importer can stuff `condition=99` into a CSV cell and the row
# is accepted (the DB column is just BIGINT). The single-asset POST/PATCH
# path rejects the same value with a 422 — keep the import path honest.
_RANGED_INT: dict[str, tuple[int, int]] = {
    "condition": (1, 5),
    "criticality": (1, 5),
    "diameter_mm": (0, 10000),
}


def _coerce(field: str, raw: Any) -> Any:
    if raw is None or raw == "":
        return None
    if field in INT_FIELDS:
        v = int(raw)
        bounds = _RANGED_INT.get(field)
        if bounds is not None:
            lo, hi = bounds
            if v < lo or v > hi:
                raise ValidationError(
                    f"{field}={v} out of range (must be between {lo} and {hi})",
                    code=f"{field}_out_of_range",
                )
        return v
    if field in DECIMAL_FIELDS:
        # SQLAlchemy Numeric accepts strings; let it parse
        return str(raw)
    return raw


def _existing_by_uid(asset_uid: str | None) -> Asset | None:
    if not asset_uid:
        return None
    return db.session.scalar(select(Asset).where(Asset.asset_uid == asset_uid).execution_options(include_deleted=True))


def _apply_props(asset: Asset, source: dict[str, Any]) -> None:
    for field in EDITABLE_FIELDS:
        if field in source:
            setattr(asset, field, _coerce(field, source[field]))


def _process(
    *,
    class_code: str,
    geom_dict: dict[str, Any],
    asset_uid: str | None,
    props: dict[str, Any],
    on_conflict: OnConflict,
) -> tuple[Literal["created", "updated", "skipped", "failed"], dict | None]:
    if not class_code:
        return "failed", {"code": "missing_class_code", "message": "class_code is required"}

    asset_class = db.session.get(AssetClass, class_code)
    if not asset_class:
        return "failed", {
            "code": "unknown_class",
            "message": f"unknown class_code: {class_code}",
        }

    if geom_dict.get("type") != asset_class.geometry_type:
        return "failed", {
            "code": "geometry_type_mismatch",
            "message": (f"class {class_code} requires {asset_class.geometry_type}, got {geom_dict.get('type')}"),
        }

    attrs = props.get("attrs") or {}
    if attrs:
        try:
            validate_attrs_against_class(attrs, asset_class)
        except ValidationError as e:
            return "failed", {"code": "attrs_invalid", "message": str(e)}

    existing = _existing_by_uid(asset_uid)

    if existing:
        if on_conflict == "skip":
            return "skipped", {
                "code": "asset_uid_taken",
                "message": f"asset_uid {existing.asset_uid} already exists; skipped",
            }
        if existing.class_code != class_code:
            return "failed", {
                "code": "class_mismatch",
                "message": (
                    f"asset_uid {existing.asset_uid} belongs to class {existing.class_code}, "
                    f"cannot update as {class_code}"
                ),
            }
        existing.deleted_at = None
        existing.geom = geojson_to_wkb(geom_dict)
        _apply_props(existing, props)
        if attrs:
            existing.attrs = {**(existing.attrs or {}), **attrs}
        return "updated", None

    new_uid = asset_uid or next_asset_uid(tenant_id=current_user.tenant_id, class_code=class_code)
    asset = Asset(
        tenant_id=current_user.tenant_id,
        asset_uid=new_uid,
        class_code=class_code,
        geom=geojson_to_wkb(geom_dict),
        status=props.get("status") or "active",
        attrs=attrs,
    )
    _apply_props(asset, props)
    db.session.add(asset)
    return "created", None


def _finalize(summary: dict[str, int], dry_run: bool, format_label: str) -> None:
    if dry_run:
        db.session.rollback()
        return
    db.session.flush()
    emit_event(
        action="bulk_import",
        entity_type="Asset",
        entity_id="batch",
        tenant_id=current_user.tenant_id,
        after={**summary, "format": format_label},
    )
    db.session.commit()


def _append_error(errors: list[dict[str, Any]], entry: dict[str, Any]) -> None:
    if len(errors) < MAX_ERRORS:
        errors.append(entry)


def import_csv(
    stream: BinaryIO,
    *,
    on_conflict: OnConflict = "skip",
    dry_run: bool = False,
    default_class_code: str | None = None,
) -> dict:
    """Import CSV. Point classes only — Lines/Polygons rejected per row."""
    text = io.TextIOWrapper(stream, encoding="utf-8-sig", newline="")
    reader = csv.DictReader(text)
    if reader.fieldnames is None:
        raise ValidationError("empty CSV file", code="empty_file")
    reader.fieldnames = [(f or "").lower().strip() for f in reader.fieldnames]

    summary = {"created": 0, "updated": 0, "skipped": 0, "failed": 0}
    errors: list[dict[str, Any]] = []
    processed = 0
    total_rows = 0

    for row_num, raw in enumerate(reader, start=2):  # row 1 is header
        total_rows += 1
        if total_rows > MAX_IMPORT_ROWS:
            db.session.rollback()
            raise ValidationError(
                f"CSV import exceeds maximum of {MAX_IMPORT_ROWS} rows",
                code="too_many_rows",
            )
        row = {(k or "").lower().strip(): (v if v is not None else "") for k, v in raw.items() if k}

        class_code = (row.get("class_code") or default_class_code or "").strip()
        asset_uid = (row.get("asset_uid") or "").strip() or None

        # CSV is point-only; check class first so users learn quickly
        asset_class = db.session.get(AssetClass, class_code) if class_code else None
        if asset_class and asset_class.geometry_type != "Point":
            _append_error(
                errors,
                {
                    "row": row_num,
                    "code": "geometry_type_unsupported_in_csv",
                    "message": (
                        f"class {class_code} has geometry type {asset_class.geometry_type}; CSV import is Point-only"
                    ),
                    "raw": row,
                },
            )
            summary["failed"] += 1
            continue

        lon = (row.get("lon") or "").strip()
        lat = (row.get("lat") or "").strip()
        if lon == "" or lat == "":
            _append_error(
                errors,
                {
                    "row": row_num,
                    "code": "missing_geometry",
                    "message": "lon and lat are required",
                    "raw": row,
                },
            )
            summary["failed"] += 1
            continue
        try:
            lon_f = float(lon)
            lat_f = float(lat)
        except ValueError:
            _append_error(
                errors,
                {
                    "row": row_num,
                    "code": "bad_lon_lat",
                    "message": f"could not parse lon={lon!r}, lat={lat!r}",
                    "raw": row,
                },
            )
            summary["failed"] += 1
            continue
        if not (math.isfinite(lon_f) and math.isfinite(lat_f)) or not (
            -180.0 <= lon_f <= 180.0 and -90.0 <= lat_f <= 90.0
        ):
            _append_error(
                errors,
                {
                    "row": row_num,
                    "code": "bad_lon_lat",
                    "message": f"lon/lat out of WGS84 bounds: lon={lon!r}, lat={lat!r}",
                    "raw": row,
                },
            )
            summary["failed"] += 1
            continue
        geom_dict = {"type": "Point", "coordinates": [lon_f, lat_f]}

        props = {f: row[f] for f in EDITABLE_FIELDS if f in row and row[f] != ""}

        # Per-row SAVEPOINT. The previous code called db.session.rollback()
        # on row failure, which discarded *every prior row in the batch* —
        # one bad row at line 4000 would silently undo 3999 successful
        # creates. begin_nested() scopes the rollback to this row only, and
        # flushing inside the savepoint ensures DB constraint errors are
        # caught per row.
        savepoint = db.session.begin_nested()
        try:
            outcome, err = _process(
                class_code=class_code,
                geom_dict=geom_dict,
                asset_uid=asset_uid,
                props=props,
                on_conflict=on_conflict,
            )
            db.session.flush()
            savepoint.commit()
        except ValidationError as e:
            savepoint.rollback()
            _append_error(
                errors,
                {"row": row_num, "code": e.code, "message": str(e), "raw": row},
            )
            summary["failed"] += 1
            continue
        except Exception:
            savepoint.rollback()
            logger.exception("CSV asset import row %s failed unexpectedly", row_num)
            _append_error(
                errors,
                {
                    "row": row_num,
                    "code": "row_error",
                    "message": "Row failed to import",
                    "raw": row,
                },
            )
            summary["failed"] += 1
            continue

        summary[outcome] += 1
        if err:
            _append_error(errors, {"row": row_num, "raw": row, **err})

        processed += 1
        if processed % FLUSH_BATCH == 0:
            db.session.flush()

    _finalize(summary, dry_run, "csv")
    return {"summary": summary, "errors": errors}


def _import_feature_list(
    features: list[Any],
    *,
    format_label: str,
    on_conflict: OnConflict = "skip",
    dry_run: bool = False,
    default_class_code: str | None = None,
) -> dict:
    if len(features) > MAX_IMPORT_ROWS:
        raise ValidationError(
            f"{format_label.upper()} import exceeds maximum of {MAX_IMPORT_ROWS} features",
            code="too_many_rows",
        )

    summary = {"created": 0, "updated": 0, "skipped": 0, "failed": 0}
    errors: list[dict[str, Any]] = []
    processed = 0

    for row_num, feature in enumerate(features, start=1):
        if not isinstance(feature, dict):
            _append_error(
                errors,
                {"row": row_num, "code": "bad_feature", "message": "feature is not an object"},
            )
            summary["failed"] += 1
            continue

        geom = feature.get("geometry")
        if not isinstance(geom, dict):
            _append_error(
                errors,
                {"row": row_num, "code": "missing_geometry", "message": "feature missing geometry"},
            )
            summary["failed"] += 1
            continue

        props = feature.get("properties") or {}
        if not isinstance(props, dict):
            _append_error(
                errors,
                {
                    "row": row_num,
                    "code": "bad_properties",
                    "message": "properties must be an object",
                },
            )
            summary["failed"] += 1
            continue

        raw_class = props.get("class_code")
        class_code = (raw_class.strip() if isinstance(raw_class, str) else "") or (default_class_code or "").strip()
        asset_uid = props.get("asset_uid")
        if asset_uid is not None and not isinstance(asset_uid, str):
            asset_uid = str(asset_uid)
        asset_uid = asset_uid.strip() if asset_uid else None

        # Per-row SAVEPOINT — see import_csv for rationale.
        savepoint = db.session.begin_nested()
        try:
            outcome, err = _process(
                class_code=class_code,
                geom_dict=geom,
                asset_uid=asset_uid,
                props=props,
                on_conflict=on_conflict,
            )
            db.session.flush()
            savepoint.commit()
        except ValidationError as e:
            savepoint.rollback()
            _append_error(
                errors,
                {"row": row_num, "code": e.code, "message": str(e)},
            )
            summary["failed"] += 1
            continue
        except Exception:
            savepoint.rollback()
            logger.exception("%s asset import feature %s failed unexpectedly", format_label, row_num)
            _append_error(
                errors,
                {"row": row_num, "code": "row_error", "message": "Row failed to import"},
            )
            summary["failed"] += 1
            continue

        summary[outcome] += 1
        if err:
            _append_error(errors, {"row": row_num, **err})

        processed += 1
        if processed % FLUSH_BATCH == 0:
            db.session.flush()

    _finalize(summary, dry_run, format_label)
    return {"summary": summary, "errors": errors}


def import_geojson(
    stream: BinaryIO,
    *,
    on_conflict: OnConflict = "skip",
    dry_run: bool = False,
    default_class_code: str | None = None,
) -> dict:
    try:
        data = json.load(stream)
    except json.JSONDecodeError as e:
        raise ValidationError(f"invalid JSON: {e.msg}", code="bad_json") from e

    if not isinstance(data, dict) or data.get("type") != "FeatureCollection":
        raise ValidationError("expected GeoJSON FeatureCollection", code="bad_format")

    features = data.get("features") or []
    if not isinstance(features, list):
        raise ValidationError("'features' must be an array", code="bad_format")

    return _import_feature_list(
        features,
        format_label="geojson",
        on_conflict=on_conflict,
        dry_run=dry_run,
        default_class_code=default_class_code,
    )


def import_shapefile(
    stream: BinaryIO,
    *,
    on_conflict: OnConflict = "skip",
    dry_run: bool = False,
    default_class_code: str | None = None,
) -> dict:
    """Import a zipped ESRI Shapefile (.zip containing .shp + .dbf in WGS84)."""
    features = read_shapefile_zip(stream, max_features=MAX_IMPORT_ROWS)
    return _import_feature_list(
        features,
        format_label="shapefile",
        on_conflict=on_conflict,
        dry_run=dry_run,
        default_class_code=default_class_code,
    )


def import_geopackage(
    stream: BinaryIO,
    *,
    on_conflict: OnConflict = "skip",
    dry_run: bool = False,
    default_class_code: str | None = None,
    layer: str | None = None,
) -> dict:
    """Import an OGC GeoPackage (.gpkg) feature layer in WGS84."""
    features = read_geopackage(stream, layer=layer, max_features=MAX_IMPORT_ROWS)
    return _import_feature_list(
        features,
        format_label="geopackage",
        on_conflict=on_conflict,
        dry_run=dry_run,
        default_class_code=default_class_code,
    )
