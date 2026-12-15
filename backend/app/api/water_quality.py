"""1-Click Hydrant Bagging and O. Reg. 170/03 Chlorine Residual & Turbidity API."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import func, select
from sqlalchemy.orm import selectinload

from app.api import validate_request as _validate
from app.errors import NotFoundError, ValidationError
from app.extensions import db
from app.models import Asset, WaterQualityReading
from app.schemas.water_quality import (
    HydrantBagRequest,
    HydrantUnbagRequest,
    OroReviewRequest,
    WaterQualityReadingCreate,
)
from app.services.gis import purge_tenant_assets_tile_cache
from app.services.permissions import require_roles
from app.services.water_quality import (
    bag_hydrant,
    create_water_quality_reading,
    record_oro_review,
    serialize_reading,
    unbag_hydrant,
)

water_quality_bp = Blueprint("water_quality", __name__, url_prefix="/api/v1")


def _get_asset(asset_uid: str) -> Asset:
    asset = db.session.scalar(select(Asset).where(Asset.asset_uid == asset_uid))
    if asset is None:
        raise NotFoundError(f"asset {asset_uid} not found")
    return asset


def _parse_iso_datetime(raw: str, *, field_name: str) -> datetime:
    try:
        dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
    except ValueError as e:
        raise ValidationError(f"invalid ISO datetime for {field_name!r}", code="bad_datetime") from e
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _hydrant_bag_response(asset: Asset) -> dict[str, Any]:
    attrs = asset.attrs or {}
    return {
        "asset_uid": asset.asset_uid,
        "class_code": asset.class_code,
        "status": asset.status,
        "bagged": bool(attrs.get("bagged")),
        "bag_status": attrs.get("bag_status"),
        "attrs": attrs,
        "tie_notes": asset.tie_notes,
        "updated_at": asset.updated_at.isoformat(),
    }


@water_quality_bp.post("/assets/<string:asset_uid>/bag")
@login_required
@require_roles("admin", "supervisor", "tech")
def bag_hydrant_route(asset_uid: str):
    asset = _get_asset(asset_uid)
    data = _validate(HydrantBagRequest, request.get_json(silent=True) or {})
    bag_hydrant(
        asset=asset,
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
        payload=data,
    )
    db.session.commit()
    db.session.refresh(asset)
    purge_tenant_assets_tile_cache(current_user.tenant_id)
    return jsonify(_hydrant_bag_response(asset)), 200


@water_quality_bp.post("/assets/<string:asset_uid>/unbag")
@login_required
@require_roles("admin", "supervisor", "tech")
def unbag_hydrant_route(asset_uid: str):
    asset = _get_asset(asset_uid)
    data = _validate(HydrantUnbagRequest, request.get_json(silent=True) or {})
    unbag_hydrant(
        asset=asset,
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
        payload=data,
    )
    db.session.commit()
    db.session.refresh(asset)
    purge_tenant_assets_tile_cache(current_user.tenant_id)
    return jsonify(_hydrant_bag_response(asset)), 200


@water_quality_bp.get("/water-quality/readings")
@login_required
def list_readings():
    page = max(1, request.args.get("page", 1, type=int))
    page_size = min(200, max(1, request.args.get("page_size", 50, type=int)))

    stmt = select(WaterQualityReading)

    asset_uid = (request.args.get("asset_uid") or "").strip()
    if asset_uid:
        asset = db.session.scalar(select(Asset).where(Asset.asset_uid == asset_uid))
        if asset is None:
            return jsonify({"items": [], "page": page, "page_size": page_size, "total": 0})
        stmt = stmt.where(WaterQualityReading.asset_id == asset.id)

    if request.args.get("low_residual_only", "").lower() in ("true", "1", "yes"):
        stmt = stmt.where(WaterQualityReading.low_residual_flag.is_(True))

    if request.args.get("unreviewed_only", "").lower() in ("true", "1", "yes"):
        stmt = stmt.where(WaterQualityReading.oro_reviewed_at.is_(None))

    raw_from = request.args.get("from")
    if raw_from:
        stmt = stmt.where(WaterQualityReading.sampled_at >= _parse_iso_datetime(raw_from, field_name="from"))

    raw_to = request.args.get("to")
    if raw_to:
        stmt = stmt.where(WaterQualityReading.sampled_at <= _parse_iso_datetime(raw_to, field_name="to"))

    total = db.session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.session.scalars(
        stmt.options(
            selectinload(WaterQualityReading.asset_obj),
            selectinload(WaterQualityReading.work_order_obj),
            selectinload(WaterQualityReading.recorded_by_user),
            selectinload(WaterQualityReading.oro_reviewed_by_user),
        )
        .order_by(WaterQualityReading.sampled_at.desc(), WaterQualityReading.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    return jsonify(
        {
            "items": [serialize_reading(r) for r in rows],
            "page": page,
            "page_size": page_size,
            "total": total,
        }
    )


def _create_reading_for_asset(asset: Asset, data: WaterQualityReadingCreate):
    reading = create_water_quality_reading(
        asset=asset,
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
        payload=data,
    )
    db.session.commit()
    loaded = db.session.scalar(
        select(WaterQualityReading)
        .where(WaterQualityReading.id == reading.id)
        .options(
            selectinload(WaterQualityReading.asset_obj),
            selectinload(WaterQualityReading.work_order_obj),
            selectinload(WaterQualityReading.recorded_by_user),
            selectinload(WaterQualityReading.oro_reviewed_by_user),
        )
    )
    assert loaded is not None
    return jsonify(serialize_reading(loaded)), 201


@water_quality_bp.post("/water-quality/readings")
@login_required
@require_roles("admin", "supervisor", "tech")
def create_reading():
    raw = request.get_json(silent=True) or {}
    data = _validate(WaterQualityReadingCreate, raw)
    if not data.asset_uid:
        raise ValidationError("asset_uid is required", code="missing_asset_uid")
    asset = db.session.scalar(select(Asset).where(Asset.asset_uid == data.asset_uid.strip()))
    if asset is None:
        raise ValidationError(f"asset {data.asset_uid!r} not found", code="unknown_asset")
    return _create_reading_for_asset(asset, data)


@water_quality_bp.post("/assets/<string:asset_uid>/residuals")
@login_required
@require_roles("admin", "supervisor", "tech")
def create_asset_residual(asset_uid: str):
    asset = _get_asset(asset_uid)
    raw = dict(request.get_json(silent=True) or {})
    if "asset_uid" in raw and raw["asset_uid"] != asset.asset_uid:
        raise ValidationError("asset_uid in body does not match URL", code="mismatched_asset_uid")
    raw["asset_uid"] = asset.asset_uid
    data = _validate(WaterQualityReadingCreate, raw)
    return _create_reading_for_asset(asset, data)


@water_quality_bp.post("/water-quality/readings/<int:reading_id>/oro-review")
@login_required
@require_roles("admin", "supervisor")
def oro_review_reading(reading_id: int):
    data = _validate(OroReviewRequest, request.get_json(silent=True) or {})
    reading = record_oro_review(
        reading_id=reading_id,
        tenant_id=current_user.tenant_id,
        reviewer_id=current_user.id,
        payload=data,
    )
    db.session.commit()
    loaded = db.session.scalar(
        select(WaterQualityReading)
        .where(WaterQualityReading.id == reading.id)
        .options(
            selectinload(WaterQualityReading.asset_obj),
            selectinload(WaterQualityReading.work_order_obj),
            selectinload(WaterQualityReading.recorded_by_user),
            selectinload(WaterQualityReading.oro_reviewed_by_user),
        )
    )
    assert loaded is not None
    return jsonify(serialize_reading(loaded)), 200
