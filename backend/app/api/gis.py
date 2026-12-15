"""Authenticated tenant-scoped GIS autocomplete, reverse-geocoding, and service lateral API."""

from __future__ import annotations

from typing import Any

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import select

from app.api import validate_request as _validate
from app.errors import NotFoundError, ValidationError
from app.extensions import db
from app.models import Asset, GisAddress, GisServiceLateral
from app.schemas.gis import GisServiceLateralUpdate
from app.services.audit import emit_event
from app.services.geometry import wkb_to_geojson
from app.services.gis import (
    autocomplete_gis,
    purge_tenant_services_tile_cache,
    reverse_geocode_gis,
)
from app.services.permissions import require_roles

gis_bp = Blueprint("gis", __name__, url_prefix="/api/v1/gis")


def _lateral_payload(lateral: GisServiceLateral, main_asset_uid: str | None) -> dict[str, Any]:
    return {
        "id": lateral.id,
        "address_id": lateral.address_id,
        "service_type": lateral.service_type,
        "main_asset_id": lateral.main_asset_id,
        "main_asset_uid": main_asset_uid,
        "material": lateral.material,
        "diameter_mm": lateral.diameter_mm,
        "tie_notes": lateral.tie_notes,
        "status": lateral.status,
        "geometry": wkb_to_geojson(lateral.geom),
        "shutoff_geometry": wkb_to_geojson(lateral.shutoff_geom) if lateral.shutoff_geom is not None else None,
        "created_at": lateral.created_at.isoformat(),
        "updated_at": lateral.updated_at.isoformat(),
    }


@gis_bp.get("/autocomplete")
@login_required
def gis_autocomplete():
    q = (request.args.get("q") or "").strip()[:120]
    raw_limit = request.args.get("limit", "8")
    try:
        limit = int(raw_limit)
    except ValueError as err:
        raise ValidationError("limit must be an integer", code="bad_limit") from err
    limit = max(1, min(20, limit))
    items = autocomplete_gis(tenant_id=current_user.tenant_id, query=q, limit=limit)
    return jsonify({"items": items})


@gis_bp.get("/reverse")
@login_required
def gis_reverse():
    raw_lat = request.args.get("lat")
    raw_lng = request.args.get("lng")
    if raw_lat is None or raw_lng is None:
        raise ValidationError("lat and lng query parameters are required", code="missing_coordinates")
    try:
        lat = float(raw_lat)
        lng = float(raw_lng)
    except ValueError as err:
        raise ValidationError("lat and lng must be numbers", code="bad_coordinates") from err

    hit = reverse_geocode_gis(tenant_id=current_user.tenant_id, lat=lat, lng=lng)
    return jsonify({"match": hit})


@gis_bp.get("/addresses/<int:address_id>/services")
@login_required
def get_address_services(address_id: int):
    address = db.session.scalar(select(GisAddress).where(GisAddress.id == address_id))
    if address is None:
        raise NotFoundError(f"address {address_id} not found")

    rows = db.session.execute(
        select(GisServiceLateral, Asset.asset_uid)
        .outerjoin(Asset, Asset.id == GisServiceLateral.main_asset_id)
        .where(GisServiceLateral.address_id == address.id)
        .order_by(GisServiceLateral.service_type.asc(), GisServiceLateral.id.asc())
    ).all()

    return jsonify(
        {
            "address": {
                "id": address.id,
                "loc_guid": address.loc_guid,
                "civic_num": address.civic_num,
                "full_address": address.full_address,
                "community": address.community,
                "postal_code": address.postal_code,
                "occupancy_type": address.occupancy_type,
                "unit_count": address.unit_count,
                "estimated_occupants": address.estimated_occupants,
                "critical_facility_tag": address.critical_facility_tag,
                "geometry": wkb_to_geojson(address.geom),
            },
            "laterals": [_lateral_payload(lat, main_uid) for lat, main_uid in rows],
        }
    )


@gis_bp.patch("/laterals/<int:lateral_id>")
@login_required
@require_roles("admin", "supervisor", "tech")
def update_service_lateral(lateral_id: int):
    lateral = db.session.scalar(select(GisServiceLateral).where(GisServiceLateral.id == lateral_id))
    if lateral is None:
        raise NotFoundError(f"service lateral {lateral_id} not found")

    data = _validate(GisServiceLateralUpdate, request.get_json(silent=True) or {})
    update_data = data.model_dump(exclude_unset=True)
    before = {field: getattr(lateral, field) for field in update_data}
    for field, value in update_data.items():
        setattr(lateral, field, value)
    after = {field: getattr(lateral, field) for field in update_data}

    emit_event(
        action="gis.lateral_updated",
        entity_type="GisServiceLateral",
        entity_id=str(lateral.id),
        tenant_id=current_user.tenant_id,
        before=before,
        after=after,
    )
    db.session.commit()
    db.session.refresh(lateral)
    purge_tenant_services_tile_cache(current_user.tenant_id)

    main_uid: str | None = None
    if lateral.main_asset_id is not None:
        main_uid = db.session.scalar(select(Asset.asset_uid).where(Asset.id == lateral.main_asset_id))

    return jsonify(_lateral_payload(lateral, main_uid))
