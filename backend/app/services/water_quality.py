"""Business logic for hydrant bagging and O. Reg. 170/03 water quality readings."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm.attributes import flag_modified

from app.errors import NotFoundError, ValidationError
from app.extensions import db
from app.models import Asset, WaterQualityReading, WorkOrder
from app.schemas.water_quality import (
    HydrantBagRequest,
    HydrantUnbagRequest,
    OroReviewRequest,
    WaterQualityReadingCreate,
)
from app.services.audit import emit_event

# Ontario Regulation 170/03 minimum distribution free chlorine residual (mg/L).
LOW_FREE_CHLORINE_THRESHOLD_MG_L = Decimal("0.05")


def is_low_free_chlorine(free_chlorine_mg_l: Decimal | None) -> bool:
    """Return True when free chlorine residual is strictly below 0.05 mg/L (O. Reg. 170/03)."""
    return free_chlorine_mg_l is not None and free_chlorine_mg_l < LOW_FREE_CHLORINE_THRESHOLD_MG_L


def _ensure_tz_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def bag_hydrant(
    *,
    asset: Asset,
    tenant_id: int,
    user_id: int,
    payload: HydrantBagRequest,
) -> Asset:
    """Mark a `WAT_HYD` asset out of service (bagged) and log Fire Dept notification."""
    if asset.class_code != "WAT_HYD":
        raise ValidationError(
            "only fire hydrants (WAT_HYD) can be bagged out of service",
            code="not_a_hydrant",
        )

    now = datetime.now(UTC)
    notified_at: datetime | None = None
    if payload.fire_dept_notified_at is not None:
        notified_at = _ensure_tz_utc(payload.fire_dept_notified_at)
    elif payload.fire_dept_notified:
        notified_at = now

    attrs = dict(asset.attrs or {})
    was_bagged = bool(attrs.get("bagged"))
    existing_bag = attrs.get("bag_status") if isinstance(attrs.get("bag_status"), dict) else {}
    prev_status = str(existing_bag.get("previous_status") or asset.status) if was_bagged else asset.status

    attrs["bagged"] = True
    attrs["bag_status"] = {
        "bagged": True,
        "bagged_at": now.isoformat(),
        "bagged_by_user_id": user_id,
        "previous_status": prev_status,
        "reason": payload.reason,
        "fire_dept_notified": payload.fire_dept_notified,
        "fire_dept_notified_at": notified_at.isoformat() if notified_at is not None else None,
        "fire_dept_contact": payload.fire_dept_contact,
        "fire_dept_reference": payload.fire_dept_reference,
        "notes": payload.notes,
        "returned_to_service_at": None,
        "returned_by_user_id": None,
        "fire_dept_return_notified_at": None,
    }
    asset.attrs = attrs
    flag_modified(asset, "attrs")
    asset.status = "out_of_service"

    emit_event(
        action="hydrant.bagged",
        entity_type="Asset",
        entity_id=str(asset.id),
        tenant_id=tenant_id,
        user_id=user_id,
        before={"status": prev_status, "bagged": was_bagged},
        after={
            "asset_uid": asset.asset_uid,
            "status": asset.status,
            "bagged": True,
            "reason": payload.reason,
            "fire_dept_notified": payload.fire_dept_notified,
            "fire_dept_notified_at": notified_at.isoformat() if notified_at is not None else None,
            "fire_dept_contact": payload.fire_dept_contact,
            "fire_dept_reference": payload.fire_dept_reference,
            "notes": payload.notes,
        },
    )
    return asset


def unbag_hydrant(
    *,
    asset: Asset,
    tenant_id: int,
    user_id: int,
    payload: HydrantUnbagRequest,
) -> Asset:
    """Return a bagged `WAT_HYD` asset to active service and log Fire Dept notification."""
    if asset.class_code != "WAT_HYD":
        raise ValidationError(
            "only fire hydrants (WAT_HYD) can be returned to service via unbag",
            code="not_a_hydrant",
        )

    now = datetime.now(UTC)
    return_notified_at: datetime | None = None
    if payload.fire_dept_return_notified_at is not None:
        return_notified_at = _ensure_tz_utc(payload.fire_dept_return_notified_at)
    elif payload.fire_dept_notified:
        return_notified_at = now

    attrs = dict(asset.attrs or {})
    was_bagged = bool(attrs.get("bagged"))
    prev_status = asset.status
    bag_status = dict(attrs.get("bag_status") or {}) if isinstance(attrs.get("bag_status"), dict) else {}

    attrs["bagged"] = False
    bag_status.update(
        {
            "bagged": False,
            "returned_to_service_at": now.isoformat(),
            "returned_by_user_id": user_id,
            "fire_dept_return_notified": payload.fire_dept_notified,
            "fire_dept_return_notified_at": (
                return_notified_at.isoformat() if return_notified_at is not None else None
            ),
            "return_fire_dept_contact": payload.fire_dept_contact,
            "return_fire_dept_reference": payload.fire_dept_reference,
            "return_notes": payload.notes,
        }
    )
    attrs["bag_status"] = bag_status
    asset.attrs = attrs
    flag_modified(asset, "attrs")
    asset.status = "active"

    emit_event(
        action="hydrant.returned_to_service",
        entity_type="Asset",
        entity_id=str(asset.id),
        tenant_id=tenant_id,
        user_id=user_id,
        before={"status": prev_status, "bagged": was_bagged},
        after={
            "asset_uid": asset.asset_uid,
            "status": asset.status,
            "bagged": False,
            "returned_to_service_at": now.isoformat(),
            "fire_dept_return_notified": payload.fire_dept_notified,
            "fire_dept_return_notified_at": (
                return_notified_at.isoformat() if return_notified_at is not None else None
            ),
            "fire_dept_contact": payload.fire_dept_contact,
            "fire_dept_reference": payload.fire_dept_reference,
            "notes": payload.notes,
        },
    )
    return asset


def _resolve_work_order_in_tenant(
    *,
    tenant_id: int,
    work_order_id: int | None,
    wo_number: str | None,
) -> WorkOrder | None:
    if work_order_id is None and not wo_number:
        return None
    if work_order_id is not None:
        wo = db.session.scalar(
            select(WorkOrder).where(
                WorkOrder.id == work_order_id,
                WorkOrder.tenant_id == tenant_id,
            )
        )
        if wo is None:
            raise ValidationError(f"work order {work_order_id} not found", code="unknown_work_order")
        if wo_number and wo.wo_number != wo_number.strip():
            raise ValidationError("work_order_id and wo_number do not match", code="mismatched_work_order")
        return wo
    wo = db.session.scalar(
        select(WorkOrder).where(
            WorkOrder.wo_number == (wo_number or "").strip(),
            WorkOrder.tenant_id == tenant_id,
        )
    )
    if wo is None:
        raise ValidationError(f"work order {wo_number!r} not found", code="unknown_work_order")
    return wo


def create_water_quality_reading(
    *,
    asset: Asset,
    tenant_id: int,
    user_id: int,
    payload: WaterQualityReadingCreate,
) -> WaterQualityReading:
    """Persist a water quality reading, evaluate O. Reg. 170/03 threshold, and emit audit events."""
    wo = _resolve_work_order_in_tenant(
        tenant_id=tenant_id,
        work_order_id=payload.work_order_id,
        wo_number=payload.wo_number,
    )
    sampled_at = _ensure_tz_utc(payload.sampled_at) if payload.sampled_at is not None else datetime.now(UTC)
    low_flag = is_low_free_chlorine(payload.free_chlorine_mg_l)

    reading = WaterQualityReading(
        tenant_id=tenant_id,
        asset_id=asset.id,
        work_order_id=wo.id if wo is not None else None,
        recorded_by=user_id,
        sampled_at=sampled_at,
        free_chlorine_mg_l=payload.free_chlorine_mg_l,
        total_chlorine_mg_l=payload.total_chlorine_mg_l,
        turbidity_ntu=payload.turbidity_ntu,
        temperature_c=payload.temperature_c,
        flush_duration_min=payload.flush_duration_min,
        low_residual_flag=low_flag,
        notes=payload.notes,
    )
    db.session.add(reading)
    db.session.flush()

    event_payload: dict[str, Any] = {
        "reading_id": reading.id,
        "asset_uid": asset.asset_uid,
        "work_order_id": reading.work_order_id,
        "sampled_at": sampled_at.isoformat(),
        "free_chlorine_mg_l": str(reading.free_chlorine_mg_l) if reading.free_chlorine_mg_l is not None else None,
        "total_chlorine_mg_l": str(reading.total_chlorine_mg_l) if reading.total_chlorine_mg_l is not None else None,
        "turbidity_ntu": str(reading.turbidity_ntu) if reading.turbidity_ntu is not None else None,
        "low_residual_flag": low_flag,
    }
    emit_event(
        action="water_quality.logged",
        entity_type="WaterQualityReading",
        entity_id=str(reading.id),
        tenant_id=tenant_id,
        user_id=user_id,
        after=event_payload,
    )
    if low_flag:
        emit_event(
            action="water_quality.low_residual_flagged",
            entity_type="WaterQualityReading",
            entity_id=str(reading.id),
            tenant_id=tenant_id,
            user_id=user_id,
            after={
                **event_payload,
                "threshold_mg_l": str(LOW_FREE_CHLORINE_THRESHOLD_MG_L),
                "regulation": "O. Reg. 170/03",
            },
        )
    return reading


def record_oro_review(
    *,
    reading_id: int,
    tenant_id: int,
    reviewer_id: int,
    payload: OroReviewRequest,
) -> WaterQualityReading:
    """Record ORO / supervisor review on a water quality reading."""
    reading = db.session.scalar(select(WaterQualityReading).where(WaterQualityReading.id == reading_id))
    if reading is None:
        raise NotFoundError(f"water quality reading {reading_id} not found")

    reviewed_at = _ensure_tz_utc(payload.reviewed_at) if payload.reviewed_at is not None else datetime.now(UTC)
    before = {
        "oro_reviewed_at": reading.oro_reviewed_at.isoformat() if reading.oro_reviewed_at else None,
        "oro_reviewed_by": reading.oro_reviewed_by,
        "oro_notes": reading.oro_notes,
    }
    reading.oro_reviewed_at = reviewed_at
    reading.oro_reviewed_by = reviewer_id
    reading.oro_notes = payload.oro_notes

    emit_event(
        action="water_quality.oro_reviewed",
        entity_type="WaterQualityReading",
        entity_id=str(reading.id),
        tenant_id=tenant_id,
        user_id=reviewer_id,
        before=before,
        after={
            "reading_id": reading.id,
            "oro_reviewed_at": reviewed_at.isoformat(),
            "oro_reviewed_by": reviewer_id,
            "oro_notes": payload.oro_notes,
            "low_residual_flag": reading.low_residual_flag,
        },
    )
    return reading


def serialize_reading(reading: WaterQualityReading) -> dict[str, Any]:
    asset = reading.asset_obj
    wo = reading.work_order_obj
    recorder = reading.recorded_by_user
    reviewer = reading.oro_reviewed_by_user
    return {
        "id": reading.id,
        "asset_id": reading.asset_id,
        "asset_uid": asset.asset_uid if asset is not None else None,
        "asset_class_code": asset.class_code if asset is not None else None,
        "asset_address": asset.address_cached if asset is not None else None,
        "work_order_id": reading.work_order_id,
        "wo_number": wo.wo_number if wo is not None else None,
        "recorded_by": reading.recorded_by,
        "recorded_by_name": recorder.full_name if recorder is not None else None,
        "sampled_at": reading.sampled_at.isoformat(),
        "free_chlorine_mg_l": (str(reading.free_chlorine_mg_l) if reading.free_chlorine_mg_l is not None else None),
        "total_chlorine_mg_l": (str(reading.total_chlorine_mg_l) if reading.total_chlorine_mg_l is not None else None),
        "turbidity_ntu": str(reading.turbidity_ntu) if reading.turbidity_ntu is not None else None,
        "temperature_c": str(reading.temperature_c) if reading.temperature_c is not None else None,
        "flush_duration_min": reading.flush_duration_min,
        "low_residual_flag": reading.low_residual_flag,
        "oro_reviewed_at": reading.oro_reviewed_at.isoformat() if reading.oro_reviewed_at else None,
        "oro_reviewed_by": reading.oro_reviewed_by,
        "oro_reviewed_by_name": reviewer.full_name if reviewer is not None else None,
        "oro_notes": reading.oro_notes,
        "notes": reading.notes,
        "created_at": reading.created_at.isoformat(),
        "updated_at": reading.updated_at.isoformat(),
    }
