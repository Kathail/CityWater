from __future__ import annotations

import math
from typing import Any

from geoalchemy2 import WKBElement
from geoalchemy2.shape import from_shape, to_shape
from shapely.errors import ShapelyError
from shapely.geometry import shape as shapely_shape

from app.errors import ValidationError


def _check_finite_coords(coords: Any) -> None:
    if isinstance(coords, bool):
        raise ValidationError("geometry coordinates must be finite numbers", code="bad_geometry")
    if isinstance(coords, int | float):
        if not math.isfinite(coords):
            raise ValidationError("geometry coordinates must be finite numbers", code="bad_geometry")
        return
    if isinstance(coords, list | tuple):
        for item in coords:
            _check_finite_coords(item)
        return
    raise ValidationError("geometry coordinates must be numeric arrays", code="bad_geometry")


def _validate_geojson_coords(geojson_dict: dict[str, Any]) -> None:
    if not isinstance(geojson_dict, dict):
        raise ValidationError("geometry must be a GeoJSON object", code="bad_geometry")
    if "geometries" in geojson_dict:
        geoms = geojson_dict["geometries"]
        if not isinstance(geoms, list):
            raise ValidationError("geometries must be a list", code="bad_geometry")
        for g in geoms:
            _validate_geojson_coords(g)
        return
    if "coordinates" in geojson_dict:
        _check_finite_coords(geojson_dict["coordinates"])


def geojson_to_wkb(geojson_dict: dict[str, Any], srid: int = 4326) -> WKBElement:
    _validate_geojson_coords(geojson_dict)
    try:
        geom = shapely_shape(geojson_dict)
    except (TypeError, ValueError, KeyError, AttributeError, IndexError, ShapelyError) as e:
        raise ValidationError(f"invalid GeoJSON geometry: {e}", code="bad_geometry") from e
    if geom.is_empty:
        raise ValidationError("geometry must not be empty", code="bad_geometry")
    try:
        return from_shape(geom, srid=srid)
    except (TypeError, ValueError, ShapelyError) as e:
        raise ValidationError(f"invalid GeoJSON geometry: {e}", code="bad_geometry") from e


def wkb_to_geojson(wkb: WKBElement | None) -> dict[str, Any] | None:
    if wkb is None:
        return None
    geom = to_shape(wkb)
    return geom.__geo_interface__
