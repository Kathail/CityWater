from __future__ import annotations

from collections import defaultdict
from typing import Any

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError

from app.api import validate_request as _validate
from app.errors import ConflictError, NotFoundError, ValidationError
from app.extensions import db
from app.models import Crew, CrewMember, User
from app.schemas.work_order import (
    CrewCreate,
    CrewMemberAdd,
    CrewMemberRead,
    CrewMembersReplace,
    CrewRead,
    CrewUpdate,
)
from app.services.geometry import wkb_to_geojson
from app.services.permissions import require_roles

crews_bp = Blueprint("crews", __name__, url_prefix="/api/v1/crews")


def _hydrate_crews(crews: list[Crew]) -> list[dict[str, Any]]:
    if not crews:
        return []
    crew_ids = [c.id for c in crews]
    lead_ids = {c.lead_user_id for c in crews if c.lead_user_id is not None}

    lead_names: dict[int, str] = {}
    if lead_ids:
        lead_rows = db.session.execute(
            select(User.id, User.full_name).where(
                User.id.in_(lead_ids),
                User.tenant_id == current_user.tenant_id,
            )
        ).all()
        lead_names = {uid: name for uid, name in lead_rows}

    member_rows = db.session.execute(
        select(CrewMember.crew_id, User)
        .join(User, CrewMember.user_id == User.id)
        .where(
            CrewMember.crew_id.in_(crew_ids),
            User.tenant_id == current_user.tenant_id,
        )
        .order_by(User.full_name)
    ).all()
    members_by_crew: dict[int, list[CrewMemberRead]] = defaultdict(list)
    for cid, user in member_rows:
        members_by_crew[cid].append(CrewMemberRead.model_validate(user))

    out: list[dict[str, Any]] = []
    for c in crews:
        payload = CrewRead(
            id=c.id,
            name=c.name,
            lead_user_id=c.lead_user_id,
            lead_user_name=lead_names.get(c.lead_user_id) if c.lead_user_id is not None else None,
            is_active=c.is_active,
            dispatch_status=c.dispatch_status,
            equipment_kits=list(c.equipment_kits or []),
            current_location=wkb_to_geojson(c.current_location),
            status_updated_at=c.status_updated_at,
            active_work_order_id=c.active_work_order_id,
            members=members_by_crew.get(c.id, []),
        )
        out.append(payload.model_dump(mode="json"))
    return out


def _payload(c: Crew) -> dict[str, Any]:
    return _hydrate_crews([c])[0]


def _verify_users_in_tenant(user_ids: set[int], *, code: str, label: str) -> None:
    if not user_ids:
        return
    found = set(
        db.session.scalars(
            select(User.id).where(
                User.id.in_(user_ids),
                User.tenant_id == current_user.tenant_id,
            )
        ).all()
    )
    missing = sorted(user_ids - found)
    if missing:
        raise ValidationError(
            f"{label} {missing[0]} not found",
            code=code,
        )


def _get_crew(crew_id: int) -> Crew:
    crew = db.session.scalar(select(Crew).where(Crew.id == crew_id))
    if crew is None:
        raise NotFoundError(f"crew {crew_id} not found")
    return crew


def _check_name_unique(name: str, *, exclude_id: int | None = None) -> None:
    stmt = select(Crew.id).where(func.lower(Crew.name) == name.strip().lower())
    if exclude_id is not None:
        stmt = stmt.where(Crew.id != exclude_id)
    if db.session.scalar(stmt) is not None:
        raise ConflictError(f"crew {name!r} already exists", code="crew_name_taken")


@crews_bp.get("")
@login_required
def list_crews():
    include_inactive = request.args.get("include_inactive", "false").lower() == "true"
    stmt = select(Crew)
    if not include_inactive:
        stmt = stmt.where(Crew.is_active.is_(True))
    items = list(db.session.scalars(stmt.order_by(Crew.is_active.desc(), Crew.name)).all())
    return jsonify(_hydrate_crews(items))


@crews_bp.post("")
@login_required
@require_roles("admin", "supervisor")
def create_crew():
    data = _validate(CrewCreate, request.get_json(silent=True) or {})
    name = data.name.strip()
    if not name:
        raise ValidationError("crew name must not be blank", code="bad_name")

    _check_name_unique(name)

    if data.lead_user_id is not None:
        _verify_users_in_tenant({data.lead_user_id}, code="unknown_lead_user", label="lead_user_id")

    member_ids = set(data.member_user_ids)
    if member_ids:
        _verify_users_in_tenant(member_ids, code="unknown_member_user", label="user_id")

    crew = Crew(
        tenant_id=current_user.tenant_id,
        name=name,
        lead_user_id=data.lead_user_id,
        is_active=True,
    )
    db.session.add(crew)
    try:
        db.session.flush()
        for uid in sorted(member_ids):
            db.session.add(CrewMember(crew_id=crew.id, user_id=uid))
        db.session.commit()
    except IntegrityError as e:
        db.session.rollback()
        raise ConflictError(f"crew {name!r} already exists", code="crew_name_taken") from e
    db.session.refresh(crew)
    return jsonify(_payload(crew)), 201


@crews_bp.patch("/<int:crew_id>")
@login_required
@require_roles("admin", "supervisor")
def update_crew(crew_id: int):
    crew = _get_crew(crew_id)
    data = _validate(CrewUpdate, request.get_json(silent=True) or {})
    fields = data.model_fields_set

    if "name" in fields and data.name is not None:
        name = data.name.strip()
        if not name:
            raise ValidationError("crew name must not be blank", code="bad_name")
        _check_name_unique(name, exclude_id=crew.id)
        crew.name = name

    if "lead_user_id" in fields:
        if data.lead_user_id is not None:
            _verify_users_in_tenant({data.lead_user_id}, code="unknown_lead_user", label="lead_user_id")
        crew.lead_user_id = data.lead_user_id

    if "is_active" in fields and data.is_active is not None:
        crew.is_active = data.is_active

    try:
        db.session.commit()
    except IntegrityError as e:
        db.session.rollback()
        raise ConflictError("crew name already exists", code="crew_name_taken") from e
    db.session.refresh(crew)
    return jsonify(_payload(crew))


@crews_bp.put("/<int:crew_id>/members")
@login_required
@require_roles("admin", "supervisor")
def replace_crew_members(crew_id: int):
    crew = _get_crew(crew_id)
    data = _validate(CrewMembersReplace, request.get_json(silent=True) or {})
    wanted = set(data.user_ids)
    _verify_users_in_tenant(wanted, code="unknown_member_user", label="user_id")

    db.session.execute(delete(CrewMember).where(CrewMember.crew_id == crew.id))
    for uid in sorted(wanted):
        db.session.add(CrewMember(crew_id=crew.id, user_id=uid))
    db.session.commit()
    return jsonify(_payload(crew))


@crews_bp.post("/<int:crew_id>/members")
@login_required
@require_roles("admin", "supervisor")
def add_crew_member(crew_id: int):
    crew = _get_crew(crew_id)
    data = _validate(CrewMemberAdd, request.get_json(silent=True) or {})
    _verify_users_in_tenant({data.user_id}, code="unknown_member_user", label="user_id")

    existing = db.session.scalar(
        select(CrewMember.user_id).where(
            CrewMember.crew_id == crew.id,
            CrewMember.user_id == data.user_id,
        )
    )
    if existing is None:
        db.session.add(CrewMember(crew_id=crew.id, user_id=data.user_id))
        db.session.commit()
    return jsonify(_payload(crew)), 200


@crews_bp.delete("/<int:crew_id>/members/<int:user_id>")
@login_required
@require_roles("admin", "supervisor")
def remove_crew_member(crew_id: int, user_id: int):
    crew = _get_crew(crew_id)
    db.session.execute(
        delete(CrewMember).where(
            CrewMember.crew_id == crew.id,
            CrewMember.user_id == user_id,
        )
    )
    db.session.commit()
    return jsonify(_payload(crew))
