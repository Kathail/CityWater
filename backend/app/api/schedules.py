from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.api import validate_request as _validate
from app.errors import ConflictError, NotFoundError, ValidationError
from app.extensions import db
from app.models import Asset, AssetClass, Crew, Schedule, ServiceArea, User, WoTemplate
from app.schemas.schedule import (
    ScheduleCreate,
    ScheduleListResponse,
    ScheduleRead,
    ScheduleTickResponse,
    ScheduleUpdate,
)
from app.services.audit import emit_event
from app.services.permissions import require_roles
from app.services.schedules import next_occurrence_after, parse_rrule, tick

schedules_bp = Blueprint("schedules", __name__, url_prefix="/api/v1/schedules")


def _resolve_asset(uid: str | None) -> int | None:
    if not uid:
        return None
    asset = db.session.scalar(select(Asset).where(Asset.asset_uid == uid))
    if not asset:
        raise ValidationError(f"asset {uid} not found", code="unknown_asset")
    return asset.id


def _validate_spec_refs(spec: dict[str, Any]) -> None:
    """Ensure any foreign-key IDs embedded in `spec` belong to the caller's tenant."""
    if not spec:
        return
    checks: list[tuple[str, type[Any], str]] = [
        ("template_id", WoTemplate, "unknown_template"),
        ("assigned_to", User, "unknown_user"),
        ("crew_id", Crew, "unknown_crew"),
        ("performed_by", User, "unknown_user"),
        ("service_area_id", ServiceArea, "unknown_service_area"),
    ]
    for key, model, code in checks:
        raw = spec.get(key)
        if raw is None:
            continue
        if isinstance(raw, bool):
            raise ValidationError(f"{key} must be an integer id", code=code)
        try:
            row_id = int(raw)
        except (TypeError, ValueError) as e:
            raise ValidationError(f"{key} must be an integer id", code=code) from e
        exists = db.session.scalar(
            select(model.id).where(
                model.id == row_id,
                model.tenant_id == current_user.tenant_id,
            )
        )
        if exists is None:
            raise ValidationError(f"{key} {row_id} not found", code=code)

    class_code = spec.get("asset_class_code")
    if class_code is not None and class_code != "":
        if not isinstance(class_code, str):
            raise ValidationError("asset_class_code must be a string", code="unknown_asset_class")
        found_cls = db.session.scalar(
            select(AssetClass.code)
            .where(AssetClass.code == class_code)
            # justified: AssetClass is a global shared catalog table with no tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        if found_cls is None:
            raise ValidationError(f"asset_class_code {class_code!r} not found", code="unknown_asset_class")


def _payload(s: Schedule, *, asset_uid_map: dict[int, str] | None = None) -> dict[str, Any]:
    asset_uid = None
    if s.asset_id:
        if asset_uid_map is not None:
            asset_uid = asset_uid_map.get(s.asset_id)
        else:
            a = db.session.scalar(select(Asset).where(Asset.id == s.asset_id))
            asset_uid = a.asset_uid if a else None
    return {
        "id": s.id,
        "name": s.name,
        "description": s.description,
        "kind": s.kind,
        "rrule": s.rrule,
        "spec": s.spec or {},
        "asset_id": s.asset_id,
        "asset_uid": asset_uid,
        "next_run_at": s.next_run_at.isoformat() if s.next_run_at else None,
        "last_run_at": s.last_run_at.isoformat() if s.last_run_at else None,
        "active": s.active,
        "created_by": s.created_by,
        "created_at": s.created_at.isoformat(),
        "updated_at": s.updated_at.isoformat(),
    }


@schedules_bp.get("")
@login_required
def list_schedules():
    rows = db.session.scalars(select(Schedule).order_by(Schedule.next_run_at.asc().nulls_last(), Schedule.name)).all()
    asset_ids = {r.asset_id for r in rows if r.asset_id is not None}
    asset_uid_map: dict[int, str] = {}
    if asset_ids:
        for aid, auid in db.session.execute(select(Asset.id, Asset.asset_uid).where(Asset.id.in_(asset_ids))).all():
            asset_uid_map[aid] = auid
    return jsonify(
        ScheduleListResponse(
            items=[ScheduleRead.model_validate(_payload(r, asset_uid_map=asset_uid_map)) for r in rows]
        ).model_dump(mode="json")
    )


@schedules_bp.post("")
@login_required
@require_roles("admin", "supervisor")
def create_schedule():
    data = _validate(ScheduleCreate, request.get_json(silent=True) or {})
    parse_rrule(data.rrule)  # validates
    _validate_spec_refs(data.spec)

    asset_id = _resolve_asset(data.asset_uid)

    next_run = data.next_run_at
    if next_run is None:
        # First occurrence at-or-after "now". The rrule is anchored to the
        # request time so a daily schedule fires today (if no time-of-day
        # is in the rule) or at the rule's first occurrence after now.
        next_run = next_occurrence_after(data.rrule, datetime.now(UTC))

    s = Schedule(
        tenant_id=current_user.tenant_id,
        name=data.name,
        description=data.description,
        kind=data.kind,
        rrule=data.rrule,
        spec=data.spec,
        asset_id=asset_id,
        next_run_at=next_run,
        active=data.active,
        created_by=current_user.id,
    )
    db.session.add(s)
    try:
        db.session.flush()
    except IntegrityError as e:
        db.session.rollback()
        raise ConflictError(
            "a schedule with that name already exists",
            code="name_taken",
        ) from e

    emit_event(
        action="schedule_create",
        entity_type="Schedule",
        entity_id=str(s.id),
        tenant_id=s.tenant_id,
        after={"name": s.name, "kind": s.kind, "rrule": s.rrule},
    )
    db.session.commit()
    db.session.refresh(s)
    return jsonify(_payload(s)), 201


@schedules_bp.get("/<int:schedule_id>")
@login_required
def get_schedule(schedule_id: int):
    s = db.session.scalar(select(Schedule).where(Schedule.id == schedule_id))
    if not s:
        raise NotFoundError(f"schedule {schedule_id} not found")
    return jsonify(_payload(s))


@schedules_bp.patch("/<int:schedule_id>")
@login_required
@require_roles("admin", "supervisor")
def update_schedule(schedule_id: int):
    s = db.session.scalar(select(Schedule).where(Schedule.id == schedule_id))
    if not s:
        raise NotFoundError(f"schedule {schedule_id} not found")
    data = _validate(ScheduleUpdate, request.get_json(silent=True) or {})

    fields_set = data.model_fields_set
    if data.rrule is not None:
        parse_rrule(data.rrule)
        s.rrule = data.rrule
    if data.name is not None:
        s.name = data.name
    if "description" in fields_set:
        s.description = data.description
    if data.spec is not None:
        # INS-P1: post-merge spec validation against the schedule's
        # actual kind. ScheduleUpdate doesn't carry kind, so the schema
        # can't validate it itself — do it here once we know the row.
        from app.schemas.schedule import _validate_inspection_spec_kind

        try:
            _validate_inspection_spec_kind(s.kind, data.spec)
        except ValueError as e:
            raise ValidationError(str(e), code="bad_spec_kind") from e
        _validate_spec_refs(data.spec)
        s.spec = data.spec
    if "next_run_at" in fields_set:
        s.next_run_at = data.next_run_at
    if data.active is not None:
        s.active = data.active
    if "asset_uid" in fields_set:
        s.asset_id = _resolve_asset(data.asset_uid)

    try:
        db.session.commit()
    except IntegrityError as e:
        db.session.rollback()
        raise ConflictError(
            "a schedule with that name already exists",
            code="name_taken",
        ) from e
    db.session.refresh(s)
    return jsonify(_payload(s))


@schedules_bp.delete("/<int:schedule_id>")
@login_required
@require_roles("admin", "supervisor")
def delete_schedule(schedule_id: int):
    s = db.session.scalar(select(Schedule).where(Schedule.id == schedule_id))
    if not s:
        raise NotFoundError(f"schedule {schedule_id} not found")
    s.deleted_at = datetime.now(UTC)
    s.active = False
    emit_event(
        action="schedule_delete",
        entity_type="Schedule",
        entity_id=str(s.id),
        tenant_id=s.tenant_id,
        before={"name": s.name},
    )
    db.session.commit()
    return "", 204


@schedules_bp.post("/tick")
@login_required
@require_roles("admin", "supervisor")
def tick_endpoint():
    """Manual fire of the cron tick for the caller's tenant — useful for
    testing schedules without waiting for the systemd timer."""
    summary = tick(datetime.now(UTC), tenant_id=current_user.tenant_id)
    emit_event(
        action="schedule_tick",
        entity_type="Schedule",
        entity_id="*",
        tenant_id=current_user.tenant_id,
        after=summary,
    )
    db.session.commit()
    return jsonify(ScheduleTickResponse(**summary).model_dump(mode="json"))
