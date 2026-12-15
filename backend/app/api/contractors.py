"""Tenant-scoped external contractors directory CRUD endpoints."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError

from app.api import validate_request as _validate
from app.errors import ConflictError, NotFoundError, ValidationError
from app.extensions import db
from app.models import Contractor
from app.schemas.contractor import (
    ContractorCreate,
    ContractorListResponse,
    ContractorRead,
    ContractorUpdate,
)
from app.services.permissions import require_roles

contractors_bp = Blueprint("contractors", __name__, url_prefix="/api/v1/contractors")


def _serialize(c: Contractor) -> dict[str, Any]:
    return ContractorRead.model_validate(c).model_dump(mode="json")


def _get_contractor(contractor_id: int) -> Contractor:
    contractor = db.session.scalar(select(Contractor).where(Contractor.id == contractor_id))
    if contractor is None or contractor.deleted_at is not None:
        raise NotFoundError(f"contractor {contractor_id} not found")
    return contractor


def _check_name_unique(name: str, *, exclude_id: int | None = None) -> None:
    stmt = select(Contractor.id).where(func.lower(Contractor.name) == name.strip().lower())
    if exclude_id is not None:
        stmt = stmt.where(Contractor.id != exclude_id)
    if db.session.scalar(stmt) is not None:
        raise ConflictError(f"contractor {name!r} already exists", code="contractor_name_taken")


def _parse_bool_filter(raw: str | None, *, name: str) -> bool | None:
    if raw is None or raw == "":
        return None
    val = raw.strip().lower()
    if val in {"true", "1", "yes"}:
        return True
    if val in {"false", "0", "no"}:
        return False
    raise ValidationError(f"{name} must be 'true' or 'false'", code="bad_boolean")


@contractors_bp.get("")
@login_required
def list_contractors():
    stmt = select(Contractor)

    trade = (request.args.get("trade") or "").strip()
    if trade:
        stmt = stmt.where(Contractor.trade == trade)

    active = _parse_bool_filter(request.args.get("active"), name="active")
    if active is not None:
        stmt = stmt.where(Contractor.is_active.is_(active))

    q = (request.args.get("q") or "").strip()
    if q:
        like = f"%{q}%"
        stmt = stmt.where(
            or_(
                Contractor.name.ilike(like),
                Contractor.trade.ilike(like),
                Contractor.contact_name.ilike(like),
                Contractor.active_po_number.ilike(like),
                Contractor.contract_ref.ilike(like),
            )
        )

    rows = list(db.session.scalars(stmt.order_by(Contractor.is_active.desc(), Contractor.name.asc())).all())
    payload = ContractorListResponse(
        items=[ContractorRead.model_validate(c) for c in rows],
        total=len(rows),
    )
    return jsonify(payload.model_dump(mode="json"))


@contractors_bp.post("")
@login_required
@require_roles("admin", "supervisor")
def create_contractor():
    data = _validate(ContractorCreate, request.get_json(silent=True) or {})
    _check_name_unique(data.name)

    contractor = Contractor(
        tenant_id=current_user.tenant_id,
        name=data.name,
        trade=data.trade,
        contact_name=data.contact_name,
        phone=data.phone,
        email=data.email,
        active_po_number=data.active_po_number,
        contract_ref=data.contract_ref,
        notes=data.notes,
        is_active=data.is_active,
    )
    db.session.add(contractor)
    try:
        db.session.commit()
    except IntegrityError as e:
        db.session.rollback()
        raise ConflictError(f"contractor {data.name!r} already exists", code="contractor_name_taken") from e
    db.session.refresh(contractor)
    return jsonify(_serialize(contractor)), 201


@contractors_bp.get("/<int:contractor_id>")
@login_required
def get_contractor(contractor_id: int):
    contractor = _get_contractor(contractor_id)
    return jsonify(_serialize(contractor))


@contractors_bp.patch("/<int:contractor_id>")
@login_required
@require_roles("admin", "supervisor")
def update_contractor(contractor_id: int):
    contractor = _get_contractor(contractor_id)
    data = _validate(ContractorUpdate, request.get_json(silent=True) or {})
    fields = data.model_fields_set

    if "name" in fields and data.name is not None:
        _check_name_unique(data.name, exclude_id=contractor.id)
        contractor.name = data.name

    for field in (
        "trade",
        "contact_name",
        "phone",
        "email",
        "active_po_number",
        "contract_ref",
        "notes",
    ):
        if field in fields:
            val = getattr(data, field)
            if field == "trade" and val is None:
                raise ValidationError("trade must not be null", code="bad_trade")
            setattr(contractor, field, val)

    if "is_active" in fields and data.is_active is not None:
        contractor.is_active = data.is_active

    try:
        db.session.commit()
    except IntegrityError as e:
        db.session.rollback()
        raise ConflictError("contractor name already exists", code="contractor_name_taken") from e
    db.session.refresh(contractor)
    return jsonify(_serialize(contractor))


@contractors_bp.delete("/<int:contractor_id>")
@login_required
@require_roles("admin")
def delete_contractor(contractor_id: int):
    contractor = _get_contractor(contractor_id)
    contractor.deleted_at = datetime.now(UTC)
    contractor.is_active = False
    db.session.commit()
    return "", 204
