from __future__ import annotations

from flask import Blueprint, Response, jsonify
from flask_login import current_user, login_required
from sqlalchemy import bindparam, func, select

from app.errors import ValidationError
from app.extensions import db
from app.models import AssetClass, Tenant
from app.services.asset_classes import get_tenant_overrides, merge_asset_class
from app.services.gis import get_services_tile_pbf, get_streets_tile_pbf

tiles_bp = Blueprint("tiles", __name__, url_prefix="/api/v1")


def _layer_id(class_code: str) -> str:
    return f"assets-{class_code.lower().replace('_', '-')}"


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
    if z < 0 or z > 24 or x < 0 or y < 0 or x >= (1 << z) or y >= (1 << z):
        # Tile servers return 400 for invalid coords (XYZ contract); keep
        # parity rather than the typed-error default 422.
        raise ValidationError("tile coords out of range", code="bad_tile", status_code=400)

    stmt = select(
        func.assets_mvt(
            bindparam("tenant_id", current_user.tenant_id),
            bindparam("z", z),
            bindparam("x", x),
            bindparam("y", y),
        )
    )
    row = db.session.execute(stmt).scalar_one()
    body = bytes(row) if row is not None else b""
    return Response(
        body,
        mimetype="application/vnd.mapbox-vector-tile",
        headers={
            # private = browser-only cache; tenant data should never hit a shared CDN
            "Cache-Control": "private, max-age=60",
            "Content-Length": str(len(body)),
        },
    )


@tiles_bp.get("/tiles/streets/<int:z>/<int:x>/<int:y>.pbf")
@login_required
def get_streets_tile(z: int, x: int, y: int):
    if z < 0 or z > 24 or x < 0 or y < 0 or x >= (1 << z) or y >= (1 << z):
        raise ValidationError("tile coords out of range", code="bad_tile", status_code=400)

    body = get_streets_tile_pbf(tenant_id=current_user.tenant_id, z=z, x=x, y=y)
    return Response(
        body,
        mimetype="application/vnd.mapbox-vector-tile",
        headers={
            # private = browser-only cache; tenant data should never hit a shared CDN
            "Cache-Control": "private, max-age=300",
            "Content-Length": str(len(body)),
        },
    )


@tiles_bp.get("/tiles/services/<int:z>/<int:x>/<int:y>.pbf")
@login_required
def get_services_tile(z: int, x: int, y: int):
    if z < 0 or z > 24 or x < 0 or y < 0 or x >= (1 << z) or y >= (1 << z):
        raise ValidationError("tile coords out of range", code="bad_tile", status_code=400)

    body = get_services_tile_pbf(tenant_id=current_user.tenant_id, z=z, x=x, y=y)
    return Response(
        body,
        mimetype="application/vnd.mapbox-vector-tile",
        headers={
            # private = browser-only cache; tenant data should never hit a shared CDN
            "Cache-Control": "private, max-age=300",
            "Content-Length": str(len(body)),
        },
    )
