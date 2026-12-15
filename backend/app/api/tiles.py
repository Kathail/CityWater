from __future__ import annotations

import hashlib

from flask import Blueprint, Response, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import select

from app.errors import ValidationError
from app.extensions import db
from app.models import AssetClass, Tenant
from app.services.asset_classes import get_tenant_overrides, merge_asset_class
from app.services.gis import (
    SERVICES_MVT_MIN_ZOOM,
    STREETS_MVT_MIN_ZOOM,
    get_assets_tile_pbf,
    get_services_tile_pbf,
    get_streets_tile_pbf,
)

tiles_bp = Blueprint("tiles", __name__, url_prefix="/api/v1")

# private = browser-only cache; tenant data should never hit a shared CDN
_MVT_CACHE_CONTROL = "private, max-age=30, stale-while-revalidate=60"


def _layer_id(class_code: str) -> str:
    return f"assets-{class_code.lower().replace('_', '-')}"


def _validate_tile_coords(z: int, x: int, y: int) -> None:
    if z < 0 or z > 24 or x < 0 or y < 0 or x >= (1 << z) or y >= (1 << z):
        # Tile servers return 400 for invalid coords (XYZ contract); keep
        # parity rather than the typed-error default 422.
        raise ValidationError("tile coords out of range", code="bad_tile", status_code=400)


def _mvt_response(body: bytes) -> Response:
    etag_token = hashlib.sha256(body).hexdigest()[:24]
    etag_header = f'"{etag_token}"'
    if request.if_none_match.contains(etag_token) or request.if_none_match.contains_weak(etag_token):
        return Response(
            status=304,
            headers={
                "Cache-Control": _MVT_CACHE_CONTROL,
                "ETag": etag_header,
                "Vary": "Cookie",
            },
        )
    return Response(
        body,
        mimetype="application/vnd.mapbox-vector-tile",
        headers={
            "Cache-Control": _MVT_CACHE_CONTROL,
            "ETag": etag_header,
            "Vary": "Cookie",
            "Content-Length": str(len(body)),
        },
    )


@tiles_bp.get("/tile-layers")
@login_required
def list_tile_layers():
    """One MapLibre style-layer per asset class. All layers point at the same
    vector source `/api/v1/tiles/assets/{z}/{x}/{y}.pbf` and use a class_code
    filter, so a single tile fetch populates every layer."""
    classes = db.session.scalars(
        # justified: AssetClass is a globally shared reference taxonomy with no tenant_id
        select(AssetClass).order_by(AssetClass.domain, AssetClass.code).execution_options(skip_tenant_filter=True)
    ).all()
    overrides = get_tenant_overrides(db.session.get(Tenant, current_user.tenant_id))
    layers = []
    for c in classes:
        eff = merge_asset_class(c, overrides.get(c.code))
        layers.append(
            {
                "id": _layer_id(c.code),
                "class_code": c.code,
                "domain": c.domain,
                "name": eff["name"],
                "geometry_type": c.geometry_type,
                "color": eff["color"],
                "icon": eff["icon"],
                "source": "assets",
                "source_layer": "assets",
                "filter": ["==", ["get", "class_code"], c.code],
            }
        )
    return jsonify(layers)


@tiles_bp.get("/tiles/assets/<int:z>/<int:x>/<int:y>.pbf")
@login_required
def get_assets_tile(z: int, x: int, y: int):
    _validate_tile_coords(z, x, y)
    body = get_assets_tile_pbf(tenant_id=current_user.tenant_id, z=z, x=x, y=y)
    return _mvt_response(body)


@tiles_bp.get("/tiles/streets/<int:z>/<int:x>/<int:y>.pbf")
@login_required
def get_streets_tile(z: int, x: int, y: int):
    _validate_tile_coords(z, x, y)
    if z < STREETS_MVT_MIN_ZOOM:
        return _mvt_response(b"")
    body = get_streets_tile_pbf(tenant_id=current_user.tenant_id, z=z, x=x, y=y)
    return _mvt_response(body)


@tiles_bp.get("/tiles/services/<int:z>/<int:x>/<int:y>.pbf")
@login_required
def get_services_tile(z: int, x: int, y: int):
    _validate_tile_coords(z, x, y)
    if z < SERVICES_MVT_MIN_ZOOM:
        return _mvt_response(b"")
    body = get_services_tile_pbf(tenant_id=current_user.tenant_id, z=z, x=x, y=y)
    return _mvt_response(body)
