"""Field operator profile, GPS context, and truck-stock material preset endpoints."""

from __future__ import annotations

import math
from typing import Any

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from geoalchemy2 import Geography
from sqlalchemy import case, cast, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload

from app.api import validate_request as _validate
from app.errors import ConflictError, NotFoundError, ValidationError
from app.extensions import db
from app.models import Asset, MaterialPreset, ServiceArea, User, WorkOrderAsset
from app.schemas.field_ops import (
    MaterialPresetCreate,
    MaterialPresetRead,
    MaterialPresetUpdate,
    ShiftProfileUpdate,
)
from app.services.audit import emit_event
from app.services.field_ops import (
    active_daily_work_orders_for_user,
    apply_shift_profile_update,
    resolve_shift_profile,
)
from app.services.geometry import wkb_to_geojson
from app.services.permissions import require_roles

field_ops_bp = Blueprint("field_ops", __name__, url_prefix="/api/v1/field")
material_presets_bp = Blueprint("material_presets", __name__, url_prefix="/api/v1/material-presets")


def _get_current_user_row() -> User:
    user = db.session.scalar(select(User).where(User.id == current_user.id))
    if user is None:
        raise NotFoundError("user not found")
    return user


@field_ops_bp.get("/me/profile")
@login_required
def get_my_shift_profile():
    """Return the authenticated operator's shift profile and effective vehicle for today."""
    user = _get_current_user_row()
    return jsonify(resolve_shift_profile(user))


@field_ops_bp.patch("/me/profile")
@login_required
@require_roles("admin", "supervisor", "tech")
def update_my_shift_profile():
    """Allow an operator to update their shift profile / 1-tap spare vehicle override."""
    data = _validate(ShiftProfileUpdate, request.get_json(silent=True) or {})
    user = _get_current_user_row()
    payload = apply_shift_profile_update(user, data, tenant_id=current_user.tenant_id)
    db.session.commit()
    return jsonify(payload)


def _parse_lat_lng() -> tuple[float, float]:
    raw_lat = request.args.get("lat")
    raw_lng = request.args.get("lng")
    if raw_lng is None:
        raw_lng = request.args.get("lon")
    if raw_lat is None or raw_lng is None:
        raise ValidationError("lat and lng query parameters are required", code="missing_coords")
    try:
        lat = float(raw_lat)
        lng = float(raw_lng)
    except ValueError as e:
        raise ValidationError("lat and lng must be valid numbers", code="bad_coords") from e
    if not (math.isfinite(lat) and math.isfinite(lng)) or not (-90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0):
        raise ValidationError("lat and lng must be finite WGS84 coordinates", code="bad_coords")
    return lat, lng


@field_ops_bp.get("/me/context")
@login_required
def get_my_gps_context():
    """Return GPS operational context for the field operator:

    - Active service areas containing `(lat, lng)` via PostGIS `ST_Contains`
    - Top 8 nearest active assets with distance in metres
    - Active shift profile & effective vehicle
    - Active Daily WO(s) scheduled today
    """
    lat, lng = _parse_lat_lng()
    user = _get_current_user_row()
    pt = func.ST_SetSRID(func.ST_MakePoint(lng, lat), 4326)

    # 1. Containing service areas (tenant-scoped via TenantScopedMixin)
    areas = db.session.scalars(
        select(ServiceArea)
        .where(
            ServiceArea.deleted_at.is_(None),
            func.ST_Contains(ServiceArea.geom, pt),
        )
        .order_by(ServiceArea.kind.asc(), ServiceArea.name.asc())
    ).all()
    area_items = [
        {
            "id": a.id,
            "code": a.code,
            "name": a.name,
            "kind": a.kind,
            "color": a.color,
        }
        for a in areas
    ]

    # 2. Top 8 nearest active assets (KNN GiST pre-filter -> exact Geography distance)
    candidate_ids = db.session.scalars(
        select(Asset.id)
        .where(
            Asset.status == "active",
            Asset.deleted_at.is_(None),
            Asset.geom.is_not(None),
        )
        .order_by(Asset.geom.op("<->")(pt))
        .limit(32)
    ).all()
    if candidate_ids:
        dist_expr = func.ST_Distance(cast(Asset.geom, Geography), cast(pt, Geography)).label("distance_m")
        asset_rows = db.session.execute(
            select(Asset, dist_expr)
            .options(selectinload(Asset.asset_class))
            .where(Asset.id.in_(candidate_ids))
            .order_by(dist_expr.asc(), Asset.id.asc())
            .limit(8)
        ).all()
    else:
        asset_rows = []
    nearby_assets: list[dict[str, Any]] = []
    for asset, dist_m in asset_rows:
        nearby_assets.append(
            {
                "asset_uid": asset.asset_uid,
                "class_code": asset.class_code,
                "class_name": asset.asset_class.name if asset.asset_class else None,
                "domain": asset.asset_class.domain if asset.asset_class else None,
                "address_cached": asset.address_cached,
                "status": asset.status,
                "distance_m": round(float(dist_m), 1) if dist_m is not None else None,
                "geometry": wkb_to_geojson(asset.geom),
            }
        )

    # 3. Shift profile & active vehicle
    profile = resolve_shift_profile(user)

    # 4. Active Daily WOs for today + stop counts in one grouped query
    daily_wos = active_daily_work_orders_for_user(current_user.id)
    wo_ids = [wo.id for wo in daily_wos]
    stop_stats: dict[int, tuple[int, int]] = {}
    if wo_ids:
        stat_rows = db.session.execute(
            select(
                WorkOrderAsset.work_order_id,
                func.count(WorkOrderAsset.asset_id),
                func.sum(case((WorkOrderAsset.completed_at.is_not(None), 1), else_=0)),
            )
            .where(WorkOrderAsset.work_order_id.in_(wo_ids))
            .group_by(WorkOrderAsset.work_order_id)
        ).all()
        for wid, total_stops, completed_stops in stat_rows:
            stop_stats[int(wid)] = (int(total_stops or 0), int(completed_stops or 0))

    daily_wo_items = []
    for wo in daily_wos:
        total_stops, completed_stops = stop_stats.get(wo.id, (0, 0))
        daily_wo_items.append(
            {
                "wo_number": wo.wo_number,
                "title": wo.title,
                "category": wo.category,
                "priority": wo.priority,
                "status": wo.status,
                "scheduled_for": wo.scheduled_for.isoformat() if wo.scheduled_for else None,
                "asset_uid": wo.asset_obj.asset_uid if wo.asset_obj else None,
                "stops_total": total_stops,
                "stops_completed": completed_stops,
            }
        )

    return jsonify(
        {
            "location": {"lat": lat, "lng": lng},
            "service_areas": area_items,
            "nearby_assets": nearby_assets,
            "shift_profile": profile,
            "active_vehicle": profile["active_vehicle"],
            "using_spare_vehicle": profile["using_spare_vehicle"],
            "daily_work_orders": daily_wo_items,
        }
    )


def _preset_payload(preset: MaterialPreset) -> dict[str, Any]:
    return MaterialPresetRead.model_validate(preset).model_dump(mode="json")


@material_presets_bp.get("")
@login_required
def list_material_presets():
    """List tenant-scoped truck-stock material presets."""
    include_inactive = (request.args.get("include_inactive") or "false").lower() == "true"
    category = (request.args.get("category") or "").strip()

    stmt = select(MaterialPreset)
    if not include_inactive:
        stmt = stmt.where(MaterialPreset.is_active.is_(True))
    if category:
        stmt = stmt.where(
            or_(
                MaterialPreset.work_categories.contains([category]),
                MaterialPreset.work_categories == [],
            )
        )
    rows = db.session.scalars(stmt.order_by(MaterialPreset.code.asc())).all()
    return jsonify({"items": [_preset_payload(p) for p in rows]})


@material_presets_bp.post("")
@login_required
@require_roles("admin", "supervisor")
def create_material_preset():
    data = _validate(MaterialPresetCreate, request.get_json(silent=True) or {})
    preset = MaterialPreset(
        tenant_id=current_user.tenant_id,
        code=data.code,
        description=data.description,
        unit=data.unit,
        default_qty=data.default_qty,
        unit_cost=data.unit_cost,
        work_categories=data.work_categories,
        is_active=data.is_active,
    )
    db.session.add(preset)
    try:
        db.session.flush()
    except IntegrityError as e:
        db.session.rollback()
        raise ConflictError(
            f"material preset with code {data.code!r} already exists",
            code="preset_code_taken",
        ) from e

    emit_event(
        action="material_preset_create",
        entity_type="MaterialPreset",
        entity_id=str(preset.id),
        tenant_id=current_user.tenant_id,
        after={"code": preset.code, "description": preset.description},
    )
    db.session.commit()
    db.session.refresh(preset)
    return jsonify(_preset_payload(preset)), 201


@material_presets_bp.patch("/<int:preset_id>")
@login_required
@require_roles("admin", "supervisor")
def update_material_preset(preset_id: int):
    data = _validate(MaterialPresetUpdate, request.get_json(silent=True) or {})
    preset = db.session.scalar(select(MaterialPreset).where(MaterialPreset.id == preset_id))
    if preset is None:
        raise NotFoundError(f"material preset {preset_id} not found")

    before = {"code": preset.code, "description": preset.description, "is_active": preset.is_active}
    fields_set = data.model_fields_set
    if "code" in fields_set and data.code is not None:
        preset.code = data.code
    if "description" in fields_set and data.description is not None:
        preset.description = data.description
    if "unit" in fields_set:
        preset.unit = data.unit
    if "default_qty" in fields_set and data.default_qty is not None:
        preset.default_qty = data.default_qty
    if "unit_cost" in fields_set:
        preset.unit_cost = data.unit_cost
    if "work_categories" in fields_set and data.work_categories is not None:
        preset.work_categories = data.work_categories
    if "is_active" in fields_set and data.is_active is not None:
        preset.is_active = data.is_active

    try:
        db.session.flush()
    except IntegrityError as e:
        db.session.rollback()
        raise ConflictError(
            "material preset code already exists",
            code="preset_code_taken",
        ) from e

    emit_event(
        action="material_preset_update",
        entity_type="MaterialPreset",
        entity_id=str(preset.id),
        tenant_id=current_user.tenant_id,
        before=before,
        after={"code": preset.code, "description": preset.description, "is_active": preset.is_active},
    )
    db.session.commit()
    db.session.refresh(preset)
    return jsonify(_preset_payload(preset))


@material_presets_bp.delete("/<int:preset_id>")
@login_required
@require_roles("admin", "supervisor")
def delete_material_preset(preset_id: int):
    preset = db.session.scalar(select(MaterialPreset).where(MaterialPreset.id == preset_id))
    if preset is None:
        raise NotFoundError(f"material preset {preset_id} not found")

    emit_event(
        action="material_preset_delete",
        entity_type="MaterialPreset",
        entity_id=str(preset.id),
        tenant_id=current_user.tenant_id,
        before={"code": preset.code, "description": preset.description},
    )
    db.session.delete(preset)
    db.session.commit()
    return "", 204
