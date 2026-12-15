"""Map overlay GeoJSON for the operations map.

One round-trip returns the active operational layers — open WOs and
active SRs — as GeoJSON FeatureCollections ready to drop into a MapLibre
GeoJSON source. WOs and SRs without a `location` of their own fall back
to the centroid of their linked asset so the pin still shows up.
"""

from __future__ import annotations

import math
from typing import Any

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import case, cast, func, select
from sqlalchemy.dialects.postgresql import JSONB

from app.errors import ValidationError
from app.extensions import db
from app.models import Asset, Inspection, ServiceArea, ServiceRequest, WorkOrder
from app.services.permissions import user_roles

map_overlays_bp = Blueprint("map_overlays", __name__, url_prefix="/api/v1/map")


WO_ACTIVE_STATUSES = ("open", "assigned", "in_progress", "on_hold")
SR_ACTIVE_STATUSES = ("new", "triaged", "dispatched")
_MAX_OVERLAY_FEATURES = 2000


def _parse_bbox(raw: str | None) -> Any | None:
    if not raw:
        return None
    try:
        parts = [float(x) for x in raw.split(",")]
    except (ValueError, AttributeError) as e:
        raise ValidationError("bbox must be 'minLon,minLat,maxLon,maxLat'", code="bad_bbox") from e
    if len(parts) != 4 or not all(math.isfinite(p) for p in parts):
        raise ValidationError("bbox must be 'minLon,minLat,maxLon,maxLat'", code="bad_bbox")
    min_lon, min_lat, max_lon, max_lat = parts
    if not (
        -180.0 <= min_lon <= 180.0
        and -180.0 <= max_lon <= 180.0
        and -90.0 <= min_lat <= 90.0
        and -90.0 <= max_lat <= 90.0
    ):
        raise ValidationError("bbox coordinates out of WGS84 range", code="bad_bbox")
    return func.ST_MakeEnvelope(min_lon, min_lat, max_lon, max_lat, 4326)


@map_overlays_bp.get("/overlays")
@login_required
def get_overlays():
    envelope = _parse_bbox(request.args.get("bbox"))
    return jsonify(
        {
            "open_wos": _wo_features(envelope=envelope),
            "active_srs": _sr_features(envelope=envelope),
            "service_areas": _service_area_features(envelope=envelope),
            "hydrant_flow": _hydrant_flow_features(envelope=envelope),
        }
    )


def _service_area_features(*, envelope: Any | None = None) -> dict[str, Any]:
    # Cast ST_AsGeoJSON's text result to JSONB so psycopg returns a
    # parsed dict and we skip a per-row json.loads in Python. Simplify
    # polygon vertices while preserving topology to keep overlay payloads lean.
    simplified = func.ST_SimplifyPreserveTopology(ServiceArea.geom, 0.0001)
    stmt = select(
        ServiceArea.id,
        ServiceArea.code,
        ServiceArea.name,
        ServiceArea.kind,
        ServiceArea.color,
        cast(func.ST_AsGeoJSON(simplified), JSONB).label("geom_json"),
    ).where(ServiceArea.deleted_at.is_(None))
    if envelope is not None:
        stmt = stmt.where(func.ST_Intersects(ServiceArea.geom, envelope))
    rows = db.session.execute(stmt.limit(_MAX_OVERLAY_FEATURES)).all()

    features: list[dict[str, Any]] = []
    for r in rows:
        if not r.geom_json:
            continue
        features.append(
            {
                "type": "Feature",
                "geometry": r.geom_json,
                "properties": {
                    "kind": "service_area",
                    "id": r.id,
                    "code": r.code,
                    "name": r.name,
                    "area_kind": r.kind,
                    "color": r.color,
                },
            }
        )
    return {"type": "FeatureCollection", "features": features}


def _wo_features(*, envelope: Any | None = None) -> dict[str, Any]:
    # Use ST_AsGeoJSON on a coalesced point: WO.location > asset.location centroid.
    asset_pt = func.ST_AsGeoJSON(func.ST_PointOnSurface(Asset.geom))
    wo_pt = func.ST_AsGeoJSON(WorkOrder.location)
    stmt = (
        select(
            WorkOrder.wo_number,
            WorkOrder.title,
            WorkOrder.category,
            WorkOrder.priority,
            WorkOrder.status,
            WorkOrder.scheduled_for,
            WorkOrder.due_by,
            Asset.asset_uid,
            cast(func.coalesce(wo_pt, asset_pt), JSONB).label("geom_json"),
        )
        .outerjoin(Asset, Asset.id == WorkOrder.asset_id)
        .where(WorkOrder.status.in_(WO_ACTIVE_STATUSES))
        .where(
            # We need either a WO location or a linkable asset geom to
            # show a pin. Anything else gets dropped (would render as 0,0).
            case((WorkOrder.location.is_not(None), True), else_=Asset.id.is_not(None))
        )
    )
    if envelope is not None:
        stmt = stmt.where(func.ST_Intersects(func.coalesce(WorkOrder.location, Asset.geom), envelope))
    if not (user_roles(current_user) & {"admin", "supervisor", "readonly"}):
        stmt = stmt.where(WorkOrder.assigned_to == current_user.id)
    rows = db.session.execute(stmt.order_by(WorkOrder.created_at.desc()).limit(_MAX_OVERLAY_FEATURES)).all()

    features: list[dict[str, Any]] = []
    for r in rows:
        if not r.geom_json:
            continue
        features.append(
            {
                "type": "Feature",
                "geometry": r.geom_json,
                "properties": {
                    "kind": "work_order",
                    "wo_number": r.wo_number,
                    "title": r.title,
                    "category": r.category,
                    "priority": r.priority,
                    "status": r.status,
                    "scheduled_for": r.scheduled_for.isoformat() if r.scheduled_for else None,
                    "due_by": r.due_by.isoformat() if r.due_by else None,
                    "asset_uid": r.asset_uid,
                },
            }
        )
    return {"type": "FeatureCollection", "features": features}


def _sr_features(*, envelope: Any | None = None) -> dict[str, Any]:
    asset_pt = func.ST_AsGeoJSON(func.ST_PointOnSurface(Asset.geom))
    sr_pt = func.ST_AsGeoJSON(ServiceRequest.location)
    stmt = (
        select(
            ServiceRequest.sr_number,
            ServiceRequest.category,
            ServiceRequest.domain,
            ServiceRequest.priority,
            ServiceRequest.status,
            ServiceRequest.reported_at,
            ServiceRequest.reported_address,
            Asset.asset_uid,
            cast(func.coalesce(sr_pt, asset_pt), JSONB).label("geom_json"),
        )
        .outerjoin(Asset, Asset.id == ServiceRequest.asset_id)
        .where(ServiceRequest.status.in_(SR_ACTIVE_STATUSES))
        .where(case((ServiceRequest.location.is_not(None), True), else_=Asset.id.is_not(None)))
    )
    if envelope is not None:
        stmt = stmt.where(func.ST_Intersects(func.coalesce(ServiceRequest.location, Asset.geom), envelope))
    rows = db.session.execute(stmt.order_by(ServiceRequest.reported_at.desc()).limit(_MAX_OVERLAY_FEATURES)).all()

    features: list[dict[str, Any]] = []
    for r in rows:
        if not r.geom_json:
            continue
        features.append(
            {
                "type": "Feature",
                "geometry": r.geom_json,
                "properties": {
                    "kind": "service_request",
                    "sr_number": r.sr_number,
                    "category": r.category,
                    "domain": r.domain,
                    "priority": r.priority,
                    "status": r.status,
                    "reported_at": r.reported_at.isoformat() if r.reported_at else None,
                    "reported_address": r.reported_address,
                    "asset_uid": r.asset_uid,
                },
            }
        )
    return {"type": "FeatureCollection", "features": features}


def _hydrant_flow_features(*, envelope: Any | None = None) -> dict[str, Any]:
    """NFPA 291 color-coded hydrant flow overlay.

    Joins active `WAT_HYD` assets against their latest `hydrant_flow`
    inspection (via Postgres DISTINCT ON) so dispatchers and fire-flow
    planners can toggle an instant NFPA 291 rating layer on the map.
    """
    latest_flow = (
        select(
            Inspection.asset_id.label("asset_id"),
            Inspection.inspection_number.label("inspection_number"),
            Inspection.performed_at.label("performed_at"),
            Inspection.data.label("data"),
        )
        .where(
            Inspection.kind == "hydrant_flow",
            Inspection.asset_id.is_not(None),
        )
        .distinct(Inspection.asset_id)
        .order_by(Inspection.asset_id, Inspection.performed_at.desc(), Inspection.id.desc())
        .subquery()
    )

    stmt = (
        select(
            Asset.asset_uid,
            Asset.status,
            Asset.address_cached,
            cast(func.ST_AsGeoJSON(func.ST_PointOnSurface(Asset.geom)), JSONB).label("geom_json"),
            latest_flow.c.inspection_number,
            latest_flow.c.performed_at,
            latest_flow.c.data,
        )
        .outerjoin(latest_flow, latest_flow.c.asset_id == Asset.id)
        .where(
            Asset.class_code == "WAT_HYD",
            Asset.status == "active",
        )
    )
    if envelope is not None:
        stmt = stmt.where(func.ST_Intersects(Asset.geom, envelope))
    rows = db.session.execute(stmt.order_by(Asset.asset_uid).limit(_MAX_OVERLAY_FEATURES)).all()

    features: list[dict[str, Any]] = []
    for r in rows:
        if not r.geom_json:
            continue
        data = r.data if isinstance(r.data, dict) else {}
        nfpa_class = data.get("color_class")
        if nfpa_class not in {"blue", "green", "orange", "red"}:
            nfpa_class = "untested"
        features.append(
            {
                "type": "Feature",
                "geometry": r.geom_json,
                "properties": {
                    "kind": "hydrant_flow",
                    "asset_uid": r.asset_uid,
                    "class_code": "WAT_HYD",
                    "domain": "water",
                    "status": r.status,
                    "address_cached": r.address_cached,
                    "color_class": nfpa_class,
                    "gpm_at_20psi": data.get("calc_gpm_at_20psi"),
                    "static_psi": data.get("static_psi"),
                    "residual_psi": data.get("residual_psi"),
                    "inspection_number": r.inspection_number,
                    "performed_at": r.performed_at.isoformat() if r.performed_at else None,
                },
            }
        )
    return {"type": "FeatureCollection", "features": features}
