"""Cross-entity link endpoints.

A link rows are polymorphic — they tie pairs of (work_order, inspection,
service_request) together. The API verifies that the referenced rows exist
*in the caller's tenant* before creating the link, since the DB has no FK
to the underlying tables.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import joinedload

from app.api import validate_request as _validate
from app.errors import ConflictError, ForbiddenError, NotFoundError, ValidationError
from app.extensions import db
from app.models import EntityLink, Inspection, ServiceRequest, WorkOrder
from app.schemas.links import LinkCreate, LinkListResponse, LinkRead
from app.services.audit import emit_event
from app.services.permissions import (
    can_view_inspection,
    can_view_work_order,
    is_supervisor_or_admin,
    require_roles,
    user_roles,
)

links_bp = Blueprint("links", __name__, url_prefix="/api/v1/links")


def _verify_entity(kind: str, entity_id: int) -> str:
    """Return the human-readable reference (wo_number / SR-... / INS-...) so
    the link can render without a join. Raises NotFoundError if the row doesn't
    exist, is in another tenant, or is not visible to `current_user`.

    NB: we use `select(...).where(id == ...)` rather than `db.session.get()`
    so the tenant-filter listener actually applies. `get` can short-circuit
    via the identity map and return a row that wouldn't survive a
    tenant-scoped query.
    """
    if kind == "work_order":
        wo = db.session.scalar(select(WorkOrder).where(WorkOrder.id == entity_id))
        if not wo or not can_view_work_order(current_user, wo):
            raise NotFoundError(f"work_order {entity_id} not found", code="unknown_target")
        return wo.wo_number
    if kind == "inspection":
        ins = db.session.scalar(
            select(Inspection).options(joinedload(Inspection.work_order_obj)).where(Inspection.id == entity_id)
        )
        if not ins or not can_view_inspection(current_user, ins):
            raise NotFoundError(f"inspection {entity_id} not found", code="unknown_target")
        return ins.inspection_number
    if kind == "service_request":
        sr = db.session.scalar(select(ServiceRequest).where(ServiceRequest.id == entity_id))
        if not sr:
            raise NotFoundError(f"service_request {entity_id} not found", code="unknown_target")
        return sr.sr_number
    raise ValidationError(f"unknown entity type {kind!r}", code="bad_type")


def _batch_refs(links: list[EntityLink]) -> dict[tuple[str, int], str]:
    """Batch-resolve (entity_type, entity_id) -> human code for a list of links."""
    by_type: dict[str, set[int]] = {}
    for link in links:
        by_type.setdefault(link.source_type, set()).add(link.source_id)
        by_type.setdefault(link.target_type, set()).add(link.target_id)

    refs: dict[tuple[str, int], str] = {}
    if "work_order" in by_type:
        for wo_id, num in db.session.execute(
            select(WorkOrder.id, WorkOrder.wo_number).where(WorkOrder.id.in_(by_type["work_order"]))
        ).all():
            refs[("work_order", wo_id)] = num
    if "inspection" in by_type:
        for ins_id, num in db.session.execute(
            select(Inspection.id, Inspection.inspection_number).where(Inspection.id.in_(by_type["inspection"]))
        ).all():
            refs[("inspection", ins_id)] = num
    if "service_request" in by_type:
        for sr_id, num in db.session.execute(
            select(ServiceRequest.id, ServiceRequest.sr_number).where(ServiceRequest.id.in_(by_type["service_request"]))
        ).all():
            refs[("service_request", sr_id)] = num
    return refs


def _payload(link: EntityLink, *, refs: dict[tuple[str, int], str] | None = None) -> dict[str, Any]:
    if refs is None:
        refs = _batch_refs([link])
    return {
        "id": link.id,
        "source_type": link.source_type,
        "source_id": link.source_id,
        "target_type": link.target_type,
        "target_id": link.target_id,
        "kind": link.kind,
        "note": link.note,
        "created_by": link.created_by,
        "created_at": link.created_at.isoformat(),
        "source_ref": refs.get((link.source_type, link.source_id)),
        "target_ref": refs.get((link.target_type, link.target_id)),
    }


@links_bp.get("")
@login_required
def list_links():
    """List links touching `(entity_type, entity_id)` (matches either side)."""
    entity_type = request.args.get("entity_type")
    entity_id_raw = request.args.get("entity_id")
    if not entity_type or not entity_id_raw:
        raise ValidationError(
            "entity_type and entity_id are required",
            code="missing_filters",
        )
    try:
        entity_id = int(entity_id_raw)
    except ValueError as e:
        raise ValidationError("entity_id must be an integer", code="bad_id") from e

    _verify_entity(entity_type, entity_id)

    stmt = (
        select(EntityLink)
        .where(
            or_(
                (EntityLink.source_type == entity_type) & (EntityLink.source_id == entity_id),
                (EntityLink.target_type == entity_type) & (EntityLink.target_id == entity_id),
            )
        )
        .order_by(EntityLink.created_at.desc())
    )
    rows = list(db.session.scalars(stmt).all())

    # Restricted roles (tech/intake) must not see links pointing to WOs or
    # inspections they are not permitted to view.
    if rows and not (user_roles(current_user) & {"admin", "supervisor", "readonly"}):
        wo_ids: set[int] = set()
        ins_ids: set[int] = set()
        for link in rows:
            if link.source_type == "work_order":
                wo_ids.add(link.source_id)
            elif link.source_type == "inspection":
                ins_ids.add(link.source_id)
            if link.target_type == "work_order":
                wo_ids.add(link.target_id)
            elif link.target_type == "inspection":
                ins_ids.add(link.target_id)

        visible_wo_ids: set[int] = set()
        if wo_ids:
            visible_wo_ids = set(
                db.session.scalars(
                    select(WorkOrder.id).where(
                        WorkOrder.id.in_(wo_ids),
                        WorkOrder.assigned_to == current_user.id,
                    )
                ).all()
            )

        visible_ins_ids: set[int] = set()
        if ins_ids:
            visible_ins_ids = set(
                db.session.scalars(
                    select(Inspection.id)
                    .outerjoin(WorkOrder, Inspection.work_order_id == WorkOrder.id)
                    .where(
                        Inspection.id.in_(ins_ids),
                        or_(
                            Inspection.performed_by == current_user.id,
                            WorkOrder.assigned_to == current_user.id,
                        ),
                    )
                ).all()
            )

        def _endpoint_visible(kind: str, eid: int) -> bool:
            if kind == "work_order":
                return eid in visible_wo_ids
            if kind == "inspection":
                return eid in visible_ins_ids
            return True

        rows = [
            link
            for link in rows
            if _endpoint_visible(link.source_type, link.source_id)
            and _endpoint_visible(link.target_type, link.target_id)
        ]

    refs = _batch_refs(rows)
    return jsonify(
        LinkListResponse(items=[LinkRead.model_validate(_payload(r, refs=refs)) for r in rows]).model_dump(mode="json")
    )


@links_bp.post("")
@login_required
@require_roles("admin", "supervisor", "tech", "intake")
def create_link():
    data = _validate(LinkCreate, request.get_json(silent=True) or {})
    if data.source_type == data.target_type and data.source_id == data.target_id:
        raise ValidationError("cannot link an entity to itself", code="self_link")

    source_ref = _verify_entity(data.source_type, data.source_id)
    target_ref = _verify_entity(data.target_type, data.target_id)

    # Reject duplicate live links (same source + target + kind).
    existing = db.session.scalar(
        select(EntityLink).where(
            EntityLink.source_type == data.source_type,
            EntityLink.source_id == data.source_id,
            EntityLink.target_type == data.target_type,
            EntityLink.target_id == data.target_id,
            EntityLink.kind == data.kind,
            EntityLink.deleted_at.is_(None),
        )
    )
    if existing:
        raise ConflictError("link already exists", code="duplicate_link")

    link = EntityLink(
        tenant_id=current_user.tenant_id,
        source_type=data.source_type,
        source_id=data.source_id,
        target_type=data.target_type,
        target_id=data.target_id,
        kind=data.kind,
        note=data.note,
        created_by=current_user.id,
    )
    db.session.add(link)
    try:
        db.session.flush()
    except IntegrityError as e:
        db.session.rollback()
        raise ConflictError("link already exists", code="duplicate_link") from e

    emit_event(
        action="link_create",
        entity_type="EntityLink",
        entity_id=str(link.id),
        tenant_id=link.tenant_id,
        after={
            "source": f"{data.source_type}:{data.source_id}",
            "target": f"{data.target_type}:{data.target_id}",
            "kind": data.kind,
        },
    )
    try:
        db.session.commit()
    except IntegrityError as e:
        db.session.rollback()
        raise ConflictError("link already exists", code="duplicate_link") from e
    db.session.refresh(link)
    refs = {
        (link.source_type, link.source_id): source_ref,
        (link.target_type, link.target_id): target_ref,
    }
    return jsonify(_payload(link, refs=refs)), 201


@links_bp.delete("/<int:link_id>")
@login_required
@require_roles("admin", "supervisor", "tech", "intake")
def delete_link(link_id: int):
    # select() routes through the tenant-filter listener; db.session.get()
    # would hit the identity map directly and bypass it.
    link = db.session.scalar(select(EntityLink).where(EntityLink.id == link_id))
    if not link:
        raise NotFoundError(f"link {link_id} not found")
    if not (is_supervisor_or_admin(current_user) or link.created_by == current_user.id):
        raise ForbiddenError("only the link creator or an admin/supervisor can delete this link")
    if link.deleted_at is not None:
        return "", 204
    link.deleted_at = datetime.now(UTC)
    emit_event(
        action="link_delete",
        entity_type="EntityLink",
        entity_id=str(link.id),
        tenant_id=link.tenant_id,
        before={
            "source": f"{link.source_type}:{link.source_id}",
            "target": f"{link.target_type}:{link.target_id}",
            "kind": link.kind,
        },
    )
    db.session.commit()
    return "", 204
