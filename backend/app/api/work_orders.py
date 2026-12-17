from __future__ import annotations

import contextlib
import logging
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from io import BytesIO
from typing import Any

from flask import Blueprint, Response, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload
from sqlalchemy.orm.attributes import flag_modified

from app.api import validate_request as _validate
from app.errors import CityWaterError, ConflictError, ForbiddenError, NotFoundError, ValidationError
from app.extensions import db
from app.models import (
    Asset,
    Contractor,
    Crew,
    EntityLink,
    MaterialPreset,
    Tenant,
    User,
    WorkOrder,
    WorkOrderAsset,
    WorkOrderAttachment,
    WorkOrderMaterial,
    WorkOrderTask,
    WorkOrderTimeLog,
    WoTemplate,
)
from app.schemas.field_ops import WoAssetQuickComplete
from app.schemas.work_order import (
    AttachmentRead,
    MaterialCreate,
    MaterialRead,
    TaskCreate,
    TaskRead,
    TaskUpdate,
    TimeLogCreate,
    TimeLogRead,
    WoAssetBulkAdd,
    WoAssetUpdate,
    WorkOrderBulkAction,
    WorkOrderBulkResponse,
    WorkOrderBulkResultRow,
    WorkOrderContractorSignOff,
    WorkOrderCreate,
    WorkOrderListItem,
    WorkOrderListResponse,
    WorkOrderLocateUpdate,
    WorkOrderSpawnRestoration,
    WorkOrderTransition,
    WorkOrderUpdate,
)
from app.services.audit import emit_event
from app.services.exif import extract_metadata, strip_non_gps_exif
from app.services.geometry import geojson_to_wkb, wkb_to_geojson
from app.services.locates import check_locate_clearance, get_locate_info
from app.services.pdf import render_contractor_packet_pdf, safe_pdf_filename
from app.services.permissions import (
    can_view_work_order,
    is_supervisor_or_admin,
    require_roles,
    user_roles,
    visible_work_order_clause,
)
from app.services.resolve import resolve_work_order
from app.services.sse import publish_tenant_event
from app.services.storage import delete_attachment, presigned_download_url, upload_attachment
from app.services.wo_number import next_wo_number
from app.services.wo_state import is_reopen, validate_transition

logger = logging.getLogger(__name__)

work_orders_bp = Blueprint("work_orders", __name__, url_prefix="/api/v1/work-orders")

_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024  # per-file

_TERMINAL_WO_STATUSES = frozenset({"completed", "cancelled"})

# MIME allowlists per attachment kind. Anything outside these is rejected.
# `kind=photo` is intentionally narrower than the wider image/* family —
# we only want camera-roll formats, not SVG (XSS risk in browsers that
# render it inline) or TIFF (no real use case for our flows).
_PHOTO_MIME_ALLOW = frozenset(
    {
        "image/jpeg",
        "image/png",
        "image/webp",
    }
)
_OOXML_MIME_ALLOW = frozenset(
    {
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }
)
_TEXT_MIME_ALLOW = frozenset({"text/plain", "text/csv"})
_DOC_MIME_ALLOW = frozenset(
    {
        "application/pdf",
        # Allow the same image types under "doc" (operators sometimes file
        # screenshots or scans as documentation).
        "image/jpeg",
        "image/png",
        "image/webp",
        *_OOXML_MIME_ALLOW,
        *_TEXT_MIME_ALLOW,
    }
)
_SKETCH_MIME_ALLOW = frozenset(
    {
        "image/jpeg",
        "image/png",
    }
)

_MIME_ALLOWLISTS: dict[str, frozenset[str]] = {
    "photo": _PHOTO_MIME_ALLOW,
    "doc": _DOC_MIME_ALLOW,
    "sketch": _SKETCH_MIME_ALLOW,
}

# Magic-byte sniff for binary MIME types. Maps the first few bytes of a file
# to its actual MIME so a mislabelled upload is caught regardless of client
# Content-Type.
_MAGIC_BYTES: tuple[tuple[bytes, str], ...] = (
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"%PDF-", "application/pdf"),
    (b"GIF87a", "image/gif"),
    (b"GIF89a", "image/gif"),
    (b"\x00\x00\x00\x18ftypheic", "image/heic"),
    (b"\x00\x00\x00\x18ftypheix", "image/heic"),
    (b"\x00\x00\x00\x18ftypmif1", "image/heif"),
    (b"\x00\x00\x00 ftypheic", "image/heic"),
    (b"PK\x03\x04", "application/zip"),  # docx/xlsx are zip-wrapped
)


def _sniff_mime(blob: bytes) -> str | None:
    """Magic-byte detection. Returns None for short blobs or formats without a
    known binary signature (callers must fail closed for non-text MIME types)."""
    if len(blob) < 8:
        return None
    if blob.startswith(b"RIFF") and len(blob) >= 12 and blob[8:12] == b"WEBP":
        return "image/webp"
    for prefix, mime in _MAGIC_BYTES:
        if blob.startswith(prefix):
            return mime
    return None


def _user_roles() -> set[str]:
    return user_roles(current_user)


def _is_supervisor_or_admin() -> bool:
    return is_supervisor_or_admin(current_user)


def _require_user_in_tenant(user_id: int) -> None:
    """Reject a client-supplied user_id that doesn't belong to the
    caller's tenant. Without this, an admin (or a buggy frontend) can
    assign a WO to someone in another tenant — and the notification
    service would email them with the WO number + title + tenant name."""
    found = db.session.scalar(
        select(User.id).where(
            User.id == user_id,
            User.tenant_id == current_user.tenant_id,
        )
    )
    if not found:
        raise ValidationError(f"user {user_id} not found", code="unknown_assignee")


def _require_crew_in_tenant(crew_id: int) -> None:
    """Reject a client-supplied crew_id that doesn't belong to the caller's tenant."""
    found = db.session.scalar(
        select(Crew.id).where(
            Crew.id == crew_id,
            Crew.tenant_id == current_user.tenant_id,
        )
    )
    if not found:
        raise ValidationError(f"crew {crew_id} not found", code="unknown_crew")


def _require_contractor_in_tenant(contractor_id: int) -> Contractor:
    """Reject a client-supplied contractor_id that doesn't belong to the caller's tenant
    (or has been soft-deleted)."""
    contractor = db.session.scalar(
        select(Contractor).where(
            Contractor.id == contractor_id,
            Contractor.tenant_id == current_user.tenant_id,
        )
    )
    if contractor is None or contractor.deleted_at is not None:
        raise ValidationError(f"contractor {contractor_id} not found", code="unknown_contractor")
    return contractor


def _require_mutable_wo(wo: WorkOrder) -> None:
    """Lock terminal WOs (completed/cancelled) against edits until an admin reopens."""
    if wo.status in _TERMINAL_WO_STATUSES:
        raise ConflictError(
            f"work order {wo.wo_number} is {wo.status} and cannot be modified until reopened by an admin",
            code="wo_closed",
        )


def _can_view_wo(wo: WorkOrder) -> bool:
    return can_view_work_order(current_user, wo)


def _serialize_task(t: WorkOrderTask) -> dict[str, Any]:
    return TaskRead.model_validate(t).model_dump(mode="json")


def _serialize_time(tl: WorkOrderTimeLog) -> dict[str, Any]:
    return TimeLogRead.model_validate(tl).model_dump(mode="json")


def _serialize_material(m: WorkOrderMaterial) -> dict[str, Any]:
    return MaterialRead.model_validate(m).model_dump(mode="json")


def _serialize_attachment(a: WorkOrderAttachment) -> dict[str, Any]:
    return AttachmentRead.model_validate(
        {
            "id": a.id,
            "kind": a.kind,
            "s3_key": a.s3_key,
            "content_type": a.content_type,
            "original_filename": a.original_filename,
            "size_bytes": a.size_bytes,
            "taken_at": a.taken_at,
            "geo": wkb_to_geojson(a.geo),
        }
    ).model_dump(mode="json")


def _materials_total(wo: WorkOrder) -> Decimal | None:
    total = Decimal("0")
    have_any = False
    for m in wo.materials:
        if m.unit_cost is not None:
            total += (m.quantity or Decimal("0")) * m.unit_cost
            have_any = True
    return total if have_any else None


def _wo_or_sr_areas(*, location: Any, asset_id: int | None) -> list[dict[str, Any]]:
    """Defer the import to runtime — circular-import safety since
    service_areas.py imports from app.models which imports work_orders."""
    from app.api.service_areas import areas_for_wo_or_sr

    return areas_for_wo_or_sr(location=location, asset_id=asset_id)


def _list_wo_assets(wo_id: int) -> list[dict[str, Any]]:
    """Joined list of (work_order_asset, asset) ordered by sequence then uid."""
    from app.models import WorkOrderAsset

    rows = db.session.execute(
        select(WorkOrderAsset, Asset)
        .join(Asset, Asset.id == WorkOrderAsset.asset_id)
        .where(WorkOrderAsset.work_order_id == wo_id)
        .order_by(
            WorkOrderAsset.sequence.asc().nullslast(),
            Asset.asset_uid.asc(),
        )
    ).all()
    return [
        {
            "asset_uid": a.asset_uid,
            "class_code": a.class_code,
            "address_cached": a.address_cached,
            "role": wa.role,
            "sequence": wa.sequence,
            "completed_at": wa.completed_at.isoformat() if wa.completed_at else None,
            "completion_notes": wa.completion_notes,
            "notes": wa.notes,
            "task_data": wa.task_data or {},
        }
        for wa, a in rows
    ]


def _wo_payload(wo: WorkOrder) -> dict[str, Any]:
    # WorkOrder.asset_obj is lazy="joined" — the parent SELECT already
    # eager-loaded the row, so reading the relationship is free. The
    # earlier `db.session.get(Asset, wo.asset_id)` was an extra
    # round-trip per call (WO-P1-12).
    asset_uid = wo.asset_obj.asset_uid if wo.asset_obj else None
    task_definition_code: str | None = None
    if wo.task_definition_id is not None:
        from app.models import TaskDefinition

        td = db.session.scalar(select(TaskDefinition).where(TaskDefinition.id == wo.task_definition_id))
        task_definition_code = td.code if td else None
    # Resolve the assignee's display name + employee number so the WO
    # detail page can render "Assigned to Tom Fields · 1437" without a
    # follow-up /users/<id> round-trip per page load. Single SELECT,
    # only when assigned_to is set.
    assignee_full_name: str | None = None
    assignee_employee_number: str | None = None
    if wo.assigned_to is not None:
        assignee = db.session.scalar(select(User).where(User.id == wo.assigned_to))
        if assignee is not None:
            assignee_full_name = assignee.full_name
            assignee_employee_number = assignee.employee_number
    contractor_name: str | None = None
    if wo.contractor_id is not None:
        contractor_name = db.session.scalar(
            select(Contractor.name).where(Contractor.id == wo.contractor_id).execution_options(include_deleted=True)
        )
    payload = {
        "id": wo.id,
        "wo_number": wo.wo_number,
        "type": wo.type,
        "category": wo.category,
        "priority": wo.priority,
        "status": wo.status,
        "title": wo.title,
        "description": wo.description,
        "asset_uid": asset_uid,
        "location": wkb_to_geojson(wo.location),
        "template_id": wo.template_id,
        "task_definition_code": task_definition_code,
        "task_data": wo.task_data or {},
        "scheduled_for": wo.scheduled_for.isoformat() if wo.scheduled_for else None,
        "due_by": wo.due_by.isoformat() if wo.due_by else None,
        "started_at": wo.started_at.isoformat() if wo.started_at else None,
        "completed_at": wo.completed_at.isoformat() if wo.completed_at else None,
        "reported_by": wo.reported_by,
        "assigned_to": wo.assigned_to,
        "assignee_full_name": assignee_full_name,
        "assignee_employee_number": assignee_employee_number,
        "crew_id": wo.crew_id,
        "contractor_id": wo.contractor_id,
        "contractor_name": contractor_name,
        "po_number": wo.po_number,
        "quoted_cost": str(wo.quoted_cost) if wo.quoted_cost is not None else None,
        "invoiced_cost": str(wo.invoiced_cost) if wo.invoiced_cost is not None else None,
        "contractor_signed_off_at": wo.contractor_signed_off_at.isoformat() if wo.contractor_signed_off_at else None,
        "contractor_signed_off_by": wo.contractor_signed_off_by,
        "resolution": wo.resolution,
        "attrs": wo.attrs or {},
        "created_at": wo.created_at.isoformat(),
        "updated_at": wo.updated_at.isoformat(),
        "tasks": [_serialize_task(t) for t in sorted(wo.tasks, key=lambda x: (x.sequence, x.id))],
        "time_logs": [_serialize_time(tl) for tl in wo.time_logs],
        "materials": [_serialize_material(m) for m in wo.materials],
        "attachments": [_serialize_attachment(a) for a in wo.attachments],
        "assets": _list_wo_assets(wo.id),
        "areas": _wo_or_sr_areas(location=wo.location, asset_id=wo.asset_id),
    }
    total = _materials_total(wo)
    payload["materials_total"] = str(total) if total is not None else None
    return payload


def _list_item(
    wo: WorkOrder,
    *,
    assigned_to_name: str | None = None,
    contractor_name: str | None = None,
) -> dict[str, Any]:
    # asset_obj is eager-loaded (lazy="joined") so reading it costs zero
    # extra round-trips even on a 50-row page (WO-P1-12).
    asset_uid = wo.asset_obj.asset_uid if wo.asset_obj else None
    return {
        "wo_number": wo.wo_number,
        "type": wo.type,
        "category": wo.category,
        "priority": wo.priority,
        "status": wo.status,
        "title": wo.title,
        "asset_uid": asset_uid,
        "assigned_to": wo.assigned_to,
        "assigned_to_name": assigned_to_name,
        "crew_id": wo.crew_id,
        "contractor_id": wo.contractor_id,
        "contractor_name": contractor_name,
        "po_number": wo.po_number,
        "due_by": wo.due_by.isoformat() if wo.due_by else None,
        "created_at": wo.created_at.isoformat(),
    }


def _get_wo(wo_number: str) -> WorkOrder:
    wo = db.session.scalar(
        select(WorkOrder)
        .options(
            selectinload(WorkOrder.tasks),
            selectinload(WorkOrder.time_logs),
            selectinload(WorkOrder.materials),
            selectinload(WorkOrder.attachments),
        )
        .where(WorkOrder.wo_number == wo_number)
    )
    if not wo:
        raise NotFoundError(f"work order {wo_number} not found")
    if not _can_view_wo(wo):
        raise NotFoundError(f"work order {wo_number} not found")
    return wo


@work_orders_bp.get("")
@login_required
def list_work_orders():
    page = max(1, request.args.get("page", 1, type=int))
    page_size = min(200, max(1, request.args.get("page_size", 50, type=int)))

    stmt = select(WorkOrder)

    status = request.args.get("status")
    if status:
        stmt = stmt.where(WorkOrder.status == status)

    category = request.args.get("category")
    if category:
        stmt = stmt.where(WorkOrder.category == category)

    # `status_in` — comma-separated multi-status filter so the frontend's
    # "Active" tab can ask the backend for {open,assigned,in_progress,on_hold}
    # in one go instead of filtering a paginated page client-side. Without
    # this the dashboard's "X open WOs" KPI and the linked list view
    # disagree when there are more than `page_size` rows in the tenant.
    status_in_raw = request.args.get("status_in")
    if status_in_raw:
        wanted = {s.strip() for s in status_in_raw.split(",") if s.strip()}
        if wanted:
            stmt = stmt.where(WorkOrder.status.in_(wanted))

    # `overdue=1` — server-side overdue filter so the dashboard's Overdue
    # tile lands on a list whose total count matches the KPI. "Overdue"
    # means due_by has passed and the WO is still in an active status.
    if request.args.get("overdue") == "1":
        active_statuses = ("open", "assigned", "in_progress", "on_hold")
        stmt = stmt.where(
            WorkOrder.due_by.isnot(None),
            WorkOrder.due_by < datetime.now(UTC),
            WorkOrder.status.in_(active_statuses),
        )

    # `stale=1` — open/active WOs whose updated_at is older than 30 days.
    if request.args.get("stale") == "1":
        active_statuses = ("open", "assigned", "in_progress", "on_hold")
        stale_cutoff = datetime.now(UTC) - timedelta(days=30)
        stmt = stmt.where(
            WorkOrder.status.in_(active_statuses),
            WorkOrder.updated_at < stale_cutoff,
        )

    # `completed_on=YYYY-MM-DD` — filter to WOs whose completed_at
    # falls on the given calendar day (server's UTC day). Used by the
    # dashboard's throughput sparkline so each bar deep-links to the
    # set of WOs it represents.
    completed_on_raw = request.args.get("completed_on")
    if completed_on_raw:
        try:
            day = datetime.fromisoformat(completed_on_raw).date()
            day_start = datetime(day.year, day.month, day.day, tzinfo=UTC)
            stmt = stmt.where(
                WorkOrder.completed_at.isnot(None),
                WorkOrder.completed_at >= day_start,
                WorkOrder.completed_at < day_start + timedelta(days=1),
            )
        except ValueError:
            # Bad date — silently drop the filter rather than 400.
            # The frontend builds this URL from a known date so a
            # malformed value here is operator URL-tampering, not a
            # legitimate user error.
            pass

    assigned_to = request.args.get("assigned_to")
    if assigned_to == "me":
        stmt = stmt.where(WorkOrder.assigned_to == current_user.id)
    elif assigned_to:
        try:
            assigned_to_id = int(assigned_to)
        except ValueError as e:
            raise ValidationError(
                "assigned_to must be 'me' or an integer user id",
                code="bad_assigned_to",
            ) from e
        stmt = stmt.where(WorkOrder.assigned_to == assigned_to_id)

    crew_id = request.args.get("crew_id", type=int)
    if crew_id:
        stmt = stmt.where(WorkOrder.crew_id == crew_id)

    contractor_id = request.args.get("contractor_id", type=int)
    if contractor_id:
        stmt = stmt.where(WorkOrder.contractor_id == contractor_id)

    asset_uid = request.args.get("asset_uid")
    if asset_uid:
        # Match WOs where the asset is the primary (wo.asset_id) OR a
        # stop on a route-mode WO (work_order_asset row). Previously
        # only the primary path was checked, so the asset detail page's
        # "View work orders" link missed every route-WO touching the
        # asset. WO-P1-2.
        target = db.session.scalar(select(Asset).where(Asset.asset_uid == asset_uid))
        if target is None:
            # Unknown asset_uid → no rows. Avoid issuing the IN(...)
            # against an empty set; let SA short-circuit.
            stmt = stmt.where(False)
        else:
            stmt = stmt.where(
                (WorkOrder.asset_id == target.id)
                | WorkOrder.id.in_(select(WorkOrderAsset.work_order_id).where(WorkOrderAsset.asset_id == target.id))
            )

    q = (request.args.get("q") or "").strip()
    if q:
        like = f"%{q}%"
        stmt = stmt.where((WorkOrder.wo_number.ilike(like)) | (WorkOrder.title.ilike(like)))

    stmt = stmt.where(visible_work_order_clause(current_user))

    total = db.session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    items = db.session.scalars(
        stmt.order_by(WorkOrder.created_at.desc()).offset((page - 1) * page_size).limit(page_size)
    ).all()

    assignee_ids = {w.assigned_to for w in items if w.assigned_to is not None}
    assignee_names: dict[int, str] = {}
    if assignee_ids:
        for uid, full_name in db.session.execute(
            select(User.id, User.full_name).where(User.id.in_(assignee_ids)).execution_options(include_deleted=True)
        ).all():
            assignee_names[uid] = full_name

    contractor_ids = {w.contractor_id for w in items if w.contractor_id is not None}
    contractor_names: dict[int, str] = {}
    if contractor_ids:
        for cid, cname in db.session.execute(
            select(Contractor.id, Contractor.name)
            .where(Contractor.id.in_(contractor_ids))
            .execution_options(include_deleted=True)
        ).all():
            contractor_names[cid] = cname

    return jsonify(
        WorkOrderListResponse(
            items=[
                WorkOrderListItem.model_validate(
                    _list_item(
                        w,
                        assigned_to_name=assignee_names.get(w.assigned_to) if w.assigned_to is not None else None,
                        contractor_name=contractor_names.get(w.contractor_id) if w.contractor_id is not None else None,
                    )
                )
                for w in items
            ],
            page=page,
            page_size=page_size,
            total=total,
        ).model_dump(mode="json")
    )


@work_orders_bp.post("")
@login_required
@require_roles("admin", "supervisor", "tech", "intake")
def create_work_order():
    data = _validate(WorkOrderCreate, request.get_json(silent=True) or {})

    if not _is_supervisor_or_admin():
        forbidden = {
            "assigned_to",
            "crew_id",
            "contractor_id",
            "po_number",
            "quoted_cost",
            "invoiced_cost",
            "priority",
            "due_by",
        }
        offending = sorted(forbidden & data.model_fields_set)
        if offending:
            raise ValidationError(
                f"only admin/supervisor can set on create: {', '.join(offending)}",
                code="forbidden_fields",
            )

    asset_id = None
    location = geojson_to_wkb(data.location.model_dump()) if data.location is not None else None
    if data.asset_uid:
        asset = db.session.scalar(select(Asset).where(Asset.asset_uid == data.asset_uid))
        if not asset:
            raise ValidationError(f"asset {data.asset_uid} not found", code="unknown_asset")
        asset_id = asset.id

    template = None
    if data.from_template_id:
        template = db.session.scalar(select(WoTemplate).where(WoTemplate.id == data.from_template_id))
        if not template:
            raise ValidationError(f"template {data.from_template_id} not found", code="unknown_template")

    category = data.category
    priority = data.priority
    if template:
        category = template.category if data.category == "other" else data.category
        if data.priority == "normal":
            priority = template.default_priority

    # Territory auto-routing — when the caller didn't specify an assignee,
    # default to today's primary operator for the WO's location/asset.
    # `data.assigned_to is None` is the explicit "let the system pick"
    # signal; if the caller passes an id, we validate it belongs to this
    # tenant before honouring (a cross-tenant id would otherwise leak the
    # WO into the assignee's queue and email them about it via the
    # notification service).
    assigned_to = data.assigned_to
    if assigned_to is not None:
        _require_user_in_tenant(assigned_to)
    if data.crew_id is not None:
        _require_crew_in_tenant(data.crew_id)
    if data.contractor_id is not None:
        _require_contractor_in_tenant(data.contractor_id)
    if assigned_to is None:
        from app.services.territory import primary_operator_for

        assigned_to = primary_operator_for(
            tenant_id=current_user.tenant_id,
            location=location,
            asset_id=asset_id,
        )

    wo_number = next_wo_number(current_user.tenant_id)
    last_error: IntegrityError | None = None
    for _attempt in range(3):
        try:
            with db.session.begin_nested():
                wo = WorkOrder(
                    tenant_id=current_user.tenant_id,
                    wo_number=wo_number,
                    type=data.type,
                    category=category,
                    priority=priority,
                    status=data.status,
                    title=data.title,
                    description=data.description,
                    asset_id=asset_id,
                    location=location,
                    template_id=template.id if template else None,
                    scheduled_for=data.scheduled_for,
                    due_by=data.due_by,
                    reported_by=current_user.id,
                    assigned_to=assigned_to,
                    crew_id=data.crew_id,
                    contractor_id=data.contractor_id,
                    po_number=(data.po_number or "").strip() or None if data.po_number is not None else None,
                    quoted_cost=data.quoted_cost,
                    invoiced_cost=data.invoiced_cost,
                    attrs=data.attrs,
                )
                db.session.add(wo)
                db.session.flush()

                if template:
                    for idx, task_def in enumerate(template.task_template or []):
                        title = (task_def or {}).get("title")
                        if not title:
                            continue
                        db.session.add(
                            WorkOrderTask(
                                work_order_id=wo.id,
                                sequence=task_def.get("sequence", idx),
                                title=title,
                                description=task_def.get("description"),
                            )
                        )

                # If a primary asset was supplied, materialise the M:N row so
                # `_list_wo_assets` agrees with `wo.asset_id`. Without this the
                # detail page shows "Asset: HYD-1" while the route view shows
                # "No assets attached". The partial unique index on
                # work_order_asset (one primary per WO) keeps this safe.
                if asset_id is not None:
                    db.session.add(
                        WorkOrderAsset(
                            work_order_id=wo.id,
                            asset_id=asset_id,
                            tenant_id=wo.tenant_id,
                            role="primary",
                            sequence=1,
                            created_at=datetime.now(UTC),
                        )
                    )
                db.session.flush()
        except IntegrityError as e:
            last_error = e
            wo_number = next_wo_number(current_user.tenant_id)
            continue

        db.session.commit()
        db.session.refresh(wo)

        if wo.assigned_to is not None:
            from app.services.notifications import notify_work_order_assigned

            notify_work_order_assigned(work_order=wo, assignee_id=wo.assigned_to)

        return jsonify(_wo_payload(wo)), 201

    raise ConflictError("could not generate unique wo_number after retries", code="wo_number_collision") from last_error


@work_orders_bp.post("/bulk")
@login_required
@require_roles("admin", "supervisor")
def bulk_update_work_orders():
    """Apply assignment, crew, priority, or state transitions across up to 100 WOs.

    Each WO runs inside its own savepoint (`begin_nested()`) so a single invalid
    state transition or closed WO reports a per-row error without rolling back
    the valid rows in the batch.
    """
    data = _validate(WorkOrderBulkAction, request.get_json(silent=True) or {})
    fields_set = data.model_fields_set
    action_fields = fields_set & {"assigned_to", "crew_id", "priority", "transition_to"}
    if not action_fields:
        raise ValidationError(
            "at least one action field (assigned_to, crew_id, priority, transition_to) is required",
            code="empty_bulk_action",
        )

    if data.assigned_to is not None:
        _require_user_in_tenant(data.assigned_to)
    if data.crew_id is not None:
        _require_crew_in_tenant(data.crew_id)

    roles = user_roles(current_user)
    deduped_numbers = list(dict.fromkeys(n.strip() for n in data.wo_numbers if n.strip()))
    if not deduped_numbers:
        raise ValidationError("wo_numbers must contain at least one non-empty number", code="empty_wo_numbers")

    results: list[WorkOrderBulkResultRow] = []
    notify_pairs: list[tuple[WorkOrder, int]] = []
    updated = 0
    failed = 0

    for wo_number in deduped_numbers:
        try:
            with db.session.begin_nested():
                wo = db.session.scalar(select(WorkOrder).where(WorkOrder.wo_number == wo_number))
                if wo is None:
                    raise NotFoundError(f"work order {wo_number} not found")

                modifying_attrs = bool(fields_set & {"assigned_to", "crew_id", "priority"})
                if modifying_attrs:
                    _require_mutable_wo(wo)

                if "transition_to" in fields_set and data.transition_to is not None and wo.status != data.transition_to:
                    validate_transition(wo.status, data.transition_to)
                    if is_reopen(wo.status, data.transition_to) and "admin" not in roles:
                        raise ConflictError(
                            "reopening a closed work order requires the admin role",
                            code="reopen_requires_admin",
                        )
                    if data.transition_to == "in_progress":
                        locate_ok, locate_reason = check_locate_clearance(wo.attrs)
                        if not locate_ok:
                            raise ConflictError(
                                locate_reason or "locate clearance required before starting work",
                                code="locate_clearance_required",
                            )
                    prev_status = wo.status
                    wo.status = data.transition_to
                    if data.transition_to == "in_progress" and wo.started_at is None:
                        wo.started_at = datetime.now(UTC)
                    if data.transition_to == "completed" and wo.completed_at is None:
                        wo.completed_at = datetime.now(UTC)
                    if is_reopen(prev_status, data.transition_to):
                        wo.completed_at = None
                    emit_event(
                        action="wo_transition",
                        entity_type="WorkOrder",
                        entity_id=str(wo.id),
                        tenant_id=wo.tenant_id,
                        before={"status": prev_status},
                        after={"status": data.transition_to, "note": data.note},
                    )

                prev_assigned = wo.assigned_to
                if "assigned_to" in fields_set:
                    wo.assigned_to = data.assigned_to
                if "crew_id" in fields_set:
                    wo.crew_id = data.crew_id
                if "priority" in fields_set and data.priority is not None:
                    wo.priority = data.priority

                db.session.flush()
                if wo.assigned_to is not None and wo.assigned_to != prev_assigned:
                    notify_pairs.append((wo, wo.assigned_to))

                updated += 1
                results.append(WorkOrderBulkResultRow(wo_number=wo_number, ok=True, status=wo.status))
        except CityWaterError as err:
            failed += 1
            results.append(WorkOrderBulkResultRow(wo_number=wo_number, ok=False, error=str(err)))

    db.session.commit()

    if notify_pairs:
        from app.services.notifications import notify_work_order_assigned

        for wo, assignee_id in notify_pairs:
            notify_work_order_assigned(work_order=wo, assignee_id=assignee_id)

    payload = WorkOrderBulkResponse(updated=updated, failed=failed, results=results)
    return jsonify(payload.model_dump(mode="json"))


@work_orders_bp.get("/<string:wo_number>")
@login_required
def get_work_order(wo_number: str):
    return jsonify(_wo_payload(_get_wo(wo_number)))


@work_orders_bp.patch("/<string:wo_number>")
@login_required
@require_roles("admin", "supervisor", "tech")
def update_work_order(wo_number: str):
    data = _validate(WorkOrderUpdate, request.get_json(silent=True) or {})
    wo = _get_wo(wo_number)
    _require_mutable_wo(wo)

    is_supervisor = _is_supervisor_or_admin()
    fields_set = data.model_fields_set
    if not is_supervisor:
        # Tech: can edit description, resolution; cannot reassign or change priority/due/contracting
        forbidden = {
            "assigned_to",
            "crew_id",
            "contractor_id",
            "po_number",
            "quoted_cost",
            "invoiced_cost",
            "priority",
            "due_by",
            "category",
        }
        offending = sorted(forbidden & fields_set)
        if offending:
            raise ValidationError(
                f"only admin/supervisor can edit: {', '.join(offending)}",
                code="forbidden_fields",
            )

    # Capture the prior assignee so we can decide whether to notify *after*
    # the commit lands. We notify only when the assignment actually changes
    # to a different non-null user — re-saving the same value (which the
    # frontend does on any "save" click) must not re-trigger the email.
    prev_assigned_to = wo.assigned_to

    # Reject a cross-tenant assigned_to / crew_id / contractor_id before mutating.
    if data.assigned_to is not None:
        _require_user_in_tenant(data.assigned_to)
    if data.crew_id is not None:
        _require_crew_in_tenant(data.crew_id)
    if data.contractor_id is not None:
        _require_contractor_in_tenant(data.contractor_id)

    for field in (
        "description",
        "scheduled_for",
        "due_by",
        "assigned_to",
        "crew_id",
        "contractor_id",
        "quoted_cost",
        "invoiced_cost",
        "resolution",
    ):
        if field in fields_set:
            setattr(wo, field, getattr(data, field))

    if "po_number" in fields_set:
        wo.po_number = (data.po_number or "").strip() or None if data.po_number is not None else None

    for field in (
        "category",
        "priority",
        "title",
        "attrs",
        "task_data",
    ):
        val = getattr(data, field)
        if val is not None:
            setattr(wo, field, val)

    db.session.commit()
    db.session.refresh(wo)

    if wo.assigned_to is not None and wo.assigned_to != prev_assigned_to:
        from app.services.notifications import notify_work_order_assigned

        notify_work_order_assigned(work_order=wo, assignee_id=wo.assigned_to)

    return jsonify(_wo_payload(wo))


@work_orders_bp.post("/<string:wo_number>/transition")
@login_required
@require_roles("admin", "supervisor", "tech")
def transition_work_order(wo_number: str):
    data = _validate(WorkOrderTransition, request.get_json(silent=True) or {})
    wo = _get_wo(wo_number)
    validate_transition(wo.status, data.to)

    # Reopening from a terminal state (completed/cancelled → open) is
    # admin-only — supervisors/techs can't "un-close" a WO they signed
    # off on; that's a deliberate review step. The state machine permits
    # the edge so the audit log/UI can render it; the role check here is
    # the actual gate.
    if is_reopen(wo.status, data.to):
        roles = {r.code for r in current_user._get_current_object().roles}
        if "admin" not in roles:
            raise ConflictError(
                "reopening a closed work order requires the admin role",
                code="reopen_requires_admin",
            )

    # 811 / Ontario One Call locate clearance gate: block excavation WOs from
    # entering `in_progress` until locates are cleared & unexpired, unless an
    # admin/supervisor logs an explicit emergency override with a reason.
    locate_override_used = False
    if data.to == "in_progress":
        locate_ok, locate_reason = check_locate_clearance(wo.attrs)
        if not locate_ok:
            if data.emergency_locate_override:
                if not _is_supervisor_or_admin():
                    raise ForbiddenError(
                        "emergency locate override requires admin or supervisor role",
                        code="locate_override_forbidden",
                    )
                if not (data.override_reason or "").strip():
                    raise ValidationError(
                        "override_reason is required for an emergency locate override",
                        code="override_reason_required",
                    )
                locate_override_used = True
            else:
                raise ConflictError(
                    locate_reason or "locate clearance required before starting work",
                    code="locate_clearance_required",
                )

    prev_status = wo.status
    wo.status = data.to
    if data.to == "in_progress" and wo.started_at is None:
        wo.started_at = datetime.now(UTC)
    if data.to == "completed" and wo.completed_at is None:
        wo.completed_at = datetime.now(UTC)
    # Reopen path: clear completed_at so future "completed-this-week"
    # KPIs and throughput sparklines don't double-count the WO.
    if is_reopen(prev_status, data.to):
        wo.completed_at = None

    after_payload: dict[str, Any] = {"status": data.to, "note": data.note}
    if locate_override_used:
        after_payload["emergency_locate_override"] = True
        after_payload["override_reason"] = (data.override_reason or "").strip()

    emit_event(
        action="wo_transition",
        entity_type="WorkOrder",
        entity_id=str(wo.id),
        tenant_id=wo.tenant_id,
        before={"status": prev_status},
        after=after_payload,
    )
    db.session.commit()
    db.session.refresh(wo)
    publish_tenant_event(
        wo.tenant_id,
        "wo.transitioned",
        {
            "wo_number": wo.wo_number,
            "from_status": prev_status,
            "status": wo.status,
            "priority": wo.priority,
            "crew_id": wo.crew_id,
        },
    )
    return jsonify(_wo_payload(wo))


@work_orders_bp.patch("/<string:wo_number>/locate")
@login_required
@require_roles("admin", "supervisor", "tech")
def update_work_order_locate(wo_number: str):
    """Record or update 811 / Ontario One Call underground utility locate clearance."""
    data = _validate(WorkOrderLocateUpdate, request.get_json(silent=True) or {})
    wo = _get_wo(wo_number)
    _require_mutable_wo(wo)

    prev_locate = get_locate_info(wo.attrs)
    now_iso = datetime.now(UTC).isoformat()

    requested_at = prev_locate.get("requested_at")
    if data.required and not requested_at:
        requested_at = now_iso

    cleared_at = prev_locate.get("cleared_at")
    if data.status == "cleared" and prev_locate.get("status") != "cleared":
        cleared_at = now_iso
    elif data.status != "cleared":
        cleared_at = None

    next_locate = {
        "required": data.required,
        "ticket_number": (data.ticket_number or "").strip() or None,
        "provider": (data.provider or "").strip() or None,
        "status": data.status,
        "requested_at": requested_at,
        "cleared_at": cleared_at,
        "expires_at": data.expires_at.isoformat() if data.expires_at else None,
        "notes": (data.notes or "").strip() or None,
    }
    attrs = dict(wo.attrs or {})
    attrs["locate"] = next_locate
    wo.attrs = attrs
    flag_modified(wo, "attrs")

    emit_event(
        action="wo_locate_update",
        entity_type="WorkOrder",
        entity_id=str(wo.id),
        tenant_id=wo.tenant_id,
        before=prev_locate,
        after=next_locate,
    )
    db.session.commit()
    db.session.refresh(wo)
    return jsonify(_wo_payload(wo))


@work_orders_bp.post("/<string:wo_number>/sign-off-contractor")
@login_required
@require_roles("admin", "supervisor")
def sign_off_contractor(wo_number: str):
    """Record municipal supervisor/admin sign-off on contracted work and optional final invoice."""
    data = _validate(WorkOrderContractorSignOff, request.get_json(silent=True) or {})
    wo = _get_wo(wo_number)
    _require_mutable_wo(wo)
    if wo.contractor_id is None:
        raise ConflictError(
            f"work order {wo.wo_number} has no contractor assigned",
            code="no_contractor_assigned",
        )

    prev = {
        "contractor_signed_off_at": wo.contractor_signed_off_at.isoformat() if wo.contractor_signed_off_at else None,
        "contractor_signed_off_by": wo.contractor_signed_off_by,
        "invoiced_cost": str(wo.invoiced_cost) if wo.invoiced_cost is not None else None,
    }
    now = datetime.now(UTC)
    wo.contractor_signed_off_at = now
    wo.contractor_signed_off_by = current_user.id
    if "invoiced_cost" in data.model_fields_set and data.invoiced_cost is not None:
        wo.invoiced_cost = data.invoiced_cost

    emit_event(
        action="wo_contractor_sign_off",
        entity_type="WorkOrder",
        entity_id=str(wo.id),
        tenant_id=wo.tenant_id,
        before=prev,
        after={
            "contractor_signed_off_at": now.isoformat(),
            "contractor_signed_off_by": current_user.id,
            "invoiced_cost": str(wo.invoiced_cost) if wo.invoiced_cost is not None else None,
            "note": (data.note or "").strip() or None,
        },
    )
    db.session.commit()
    db.session.refresh(wo)
    return jsonify(_wo_payload(wo))


@work_orders_bp.post("/<string:wo_number>/spawn-restoration")
@login_required
@require_roles("admin", "supervisor")
def spawn_restoration_work_order(wo_number: str):
    """Spawn a linked planned spring restoration WO (asphalt/curb/sod) from a break/repair WO."""
    data = _validate(WorkOrderSpawnRestoration, request.get_json(silent=True) or {})
    parent = _get_wo(wo_number)
    if parent.status == "cancelled":
        raise ConflictError(
            f"cannot spawn restoration from cancelled work order {parent.wo_number}",
            code="wo_cancelled",
        )

    contractor = _require_contractor_in_tenant(data.contractor_id) if data.contractor_id is not None else None
    po_number = data.po_number or (contractor.active_po_number if contractor else None)

    resolved_loc = resolve_work_order(parent)
    surface = data.surface_type
    default_title = (
        f"Restoration ({surface}) — {resolved_loc.address}"
        if resolved_loc.address
        else f"Restoration ({surface}) — {parent.wo_number}"
    )[:200]
    title = (data.title or default_title).strip()
    description = (
        data.description.strip()
        if data.description and data.description.strip()
        else f"Surface restoration ({surface}) spawned from {parent.wo_number}: {parent.title}"
    )

    now = datetime.now(UTC)
    restoration_meta: dict[str, Any] = {
        "parent_wo_number": parent.wo_number,
        "parent_wo_id": parent.id,
        "surface_type": surface,
        "dimensions": data.dimensions,
        "notes": data.notes,
        "address": resolved_loc.address,
        "spawned_at": now.isoformat(),
        "spawned_by": current_user.id,
    }

    new_wo_number = next_wo_number(current_user.tenant_id)
    last_error: IntegrityError | None = None
    for _attempt in range(3):
        try:
            with db.session.begin_nested():
                child = WorkOrder(
                    tenant_id=current_user.tenant_id,
                    wo_number=new_wo_number,
                    type="planned",
                    category="repair",
                    priority=data.priority,
                    status="open",
                    title=title,
                    description=description,
                    asset_id=parent.asset_id,
                    location=parent.location,
                    address_override=parent.address_override,
                    scheduled_for=data.scheduled_for,
                    due_by=data.due_by,
                    reported_by=current_user.id,
                    contractor_id=contractor.id if contractor else None,
                    po_number=po_number,
                    quoted_cost=data.quoted_cost,
                    attrs={"restoration": restoration_meta},
                )
                db.session.add(child)
                db.session.flush()

                if parent.asset_id is not None:
                    db.session.add(
                        WorkOrderAsset(
                            work_order_id=child.id,
                            asset_id=parent.asset_id,
                            tenant_id=child.tenant_id,
                            role="primary",
                            sequence=1,
                            created_at=now,
                        )
                    )

                db.session.add(
                    EntityLink(
                        tenant_id=current_user.tenant_id,
                        source_type="work_order",
                        source_id=parent.id,
                        target_type="work_order",
                        target_id=child.id,
                        kind="parent_of",
                        note=f"Spring restoration ({surface})",
                        created_by=current_user.id,
                    )
                )
                emit_event(
                    action="wo_spawn_restoration",
                    entity_type="WorkOrder",
                    entity_id=str(child.id),
                    tenant_id=child.tenant_id,
                    before=None,
                    after={
                        "parent_wo_number": parent.wo_number,
                        "child_wo_number": child.wo_number,
                        "surface_type": surface,
                        "contractor_id": child.contractor_id,
                        "po_number": child.po_number,
                    },
                )
                db.session.flush()
        except IntegrityError as e:
            last_error = e
            new_wo_number = next_wo_number(current_user.tenant_id)
            continue

        db.session.commit()
        db.session.refresh(child)
        return jsonify(_wo_payload(child)), 201

    raise ConflictError("could not generate unique wo_number after retries", code="wo_number_collision") from last_error


@work_orders_bp.get("/<string:wo_number>/contractor-packet.pdf")
@login_required
@require_roles("admin", "supervisor", "tech", "readonly")
def contractor_work_packet_pdf(wo_number: str):
    """Generate a printable Contractor Work Packet PDF for a work order."""
    wo = _get_wo(wo_number)
    tenant = db.session.get(Tenant, current_user.tenant_id)
    tenant_name = tenant.name if tenant else "(unknown tenant)"
    logo_url = (tenant.settings or {}).get("logo_url") if tenant else None

    loc = resolve_work_order(wo)
    areas = _wo_or_sr_areas(location=wo.location, asset_id=wo.asset_id)
    area_names = [a["name"] for a in areas if a.get("name")]

    contractor_dict: dict[str, Any] | None = None
    if wo.contractor_id is not None:
        contractor = db.session.scalar(
            select(Contractor).where(Contractor.id == wo.contractor_id).execution_options(include_deleted=True)
        )
        if contractor is not None:
            contractor_dict = {
                "name": contractor.name,
                "trade": contractor.trade,
                "contact_name": contractor.contact_name,
                "phone": contractor.phone,
                "email": contractor.email,
                "contract_ref": contractor.contract_ref,
                "active_po_number": contractor.active_po_number,
            }

    signed_off_by_name: str | None = None
    if wo.contractor_signed_off_by is not None:
        signed_off_by_name = db.session.scalar(
            select(User.full_name).where(User.id == wo.contractor_signed_off_by).execution_options(include_deleted=True)
        )

    asset_uid: str | None = None
    asset_summary: str | None = None
    if wo.asset_obj is not None:
        asset_uid = wo.asset_obj.asset_uid
        summary_parts = [
            wo.asset_obj.class_code,
            wo.asset_obj.material,
            f"{wo.asset_obj.diameter_mm}mm" if wo.asset_obj.diameter_mm else None,
        ]
        asset_summary = " · ".join(p for p in summary_parts if p) or None

    tasks_list = [
        {
            "title": t.title,
            "description": t.description,
            "is_complete": t.is_complete,
        }
        for t in sorted(wo.tasks, key=lambda x: (x.sequence, x.id))
    ]

    pdf_bytes = render_contractor_packet_pdf(
        tenant_name=tenant_name,
        wo_number=wo.wo_number,
        title=wo.title,
        status=wo.status,
        priority=wo.priority,
        category=wo.category,
        wo_type=wo.type,
        description=wo.description,
        address=loc.address,
        coords=loc.coords,
        asset_uid=asset_uid,
        asset_summary=asset_summary,
        areas=area_names,
        scheduled_for=wo.scheduled_for,
        due_by=wo.due_by,
        contractor=contractor_dict,
        po_number=wo.po_number,
        quoted_cost=wo.quoted_cost,
        invoiced_cost=wo.invoiced_cost,
        contractor_signed_off_at=wo.contractor_signed_off_at,
        contractor_signed_off_by_name=signed_off_by_name,
        locate=get_locate_info(wo.attrs),
        restoration=(wo.attrs or {}).get("restoration"),
        tasks=tasks_list,
        logo_data_uri=logo_url if isinstance(logo_url, str) else None,
    )
    filename = safe_pdf_filename("contractor-packet", wo.wo_number)
    return Response(
        pdf_bytes,
        mimetype="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "private, no-store",
        },
    )


# ---------- Multi-asset endpoints ----------


@work_orders_bp.post("/<string:wo_number>/assets")
@login_required
@require_roles("admin", "supervisor", "tech")
def add_wo_assets(wo_number: str):
    """Bulk-add assets to a work order by their UIDs. New rows get the
    next-available sequence numbers, appended to whatever's already on
    the WO. Idempotent — assets already attached are skipped silently."""
    data = _validate(WoAssetBulkAdd, request.get_json(silent=True) or {})
    wo = _get_wo(wo_number)
    _require_mutable_wo(wo)

    # Resolve UIDs → assets in one query.
    assets = db.session.execute(select(Asset).where(Asset.asset_uid.in_(data.asset_uids))).scalars().all()
    found_uids = {a.asset_uid: a for a in assets}
    missing = [uid for uid in data.asset_uids if uid not in found_uids]
    if missing:
        raise ValidationError(
            f"unknown asset_uids: {', '.join(missing[:5])}"
            + ("" if len(missing) <= 5 else f" (+{len(missing) - 5} more)"),
            code="unknown_asset",
        )

    # Existing memberships — skip duplicates. Also detect whether a
    # `primary` already exists so we can promote the first new stop
    # to primary on a WO that doesn't have one yet (and keep
    # wo.asset_id in sync — see WO-P0-3).
    existing_rows = db.session.scalars(select(WorkOrderAsset).where(WorkOrderAsset.work_order_id == wo.id)).all()
    existing_ids = {r.asset_id for r in existing_rows}
    has_primary = any(r.role == "primary" for r in existing_rows)
    next_seq = max((r.sequence or 0) for r in existing_rows) if existing_rows else 0

    added = 0
    promoted_to_primary: int | None = None
    for uid in data.asset_uids:  # preserve caller-supplied order
        a = found_uids[uid]
        if a.id in existing_ids:
            continue
        existing_ids.add(a.id)
        next_seq += 1
        # First new asset on a primary-less WO is promoted to primary
        # regardless of the caller's `role` — keeps wo.asset_id meaningful.
        role = data.role
        if not has_primary and promoted_to_primary is None:
            role = "primary"
            promoted_to_primary = a.id
        db.session.add(
            WorkOrderAsset(
                work_order_id=wo.id,
                asset_id=a.id,
                tenant_id=wo.tenant_id,
                role=role,
                sequence=next_seq,
                created_at=datetime.now(UTC),
            )
        )
        added += 1

    if promoted_to_primary is not None and wo.asset_id is None:
        wo.asset_id = promoted_to_primary

    db.session.commit()
    db.session.refresh(wo)
    return jsonify(_wo_payload(wo))


@work_orders_bp.delete("/<string:wo_number>/assets/<string:asset_uid>")
@login_required
@require_roles("admin", "supervisor", "tech")
def remove_wo_asset(wo_number: str, asset_uid: str):
    wo = _get_wo(wo_number)
    _require_mutable_wo(wo)
    asset = db.session.scalar(select(Asset).where(Asset.asset_uid == asset_uid))
    if asset is None:
        raise NotFoundError(f"asset {asset_uid} not found")
    row = db.session.scalar(
        select(WorkOrderAsset).where(
            WorkOrderAsset.work_order_id == wo.id,
            WorkOrderAsset.asset_id == asset.id,
        )
    )
    if row is None:
        raise NotFoundError(f"asset {asset_uid} not on {wo_number}")

    was_primary = row.role == "primary"
    db.session.delete(row)

    # If the removed row was the primary, the wo.asset_id shortcut is
    # now stale. Pick the next-in-sequence stop and promote it (so the
    # detail page still has *something* to display under "asset"); if
    # there are no other stops, clear wo.asset_id so the UI reads
    # "(no asset)" honestly. See WO-P0-3.
    if was_primary:
        successor = db.session.scalar(
            select(WorkOrderAsset)
            .where(WorkOrderAsset.work_order_id == wo.id)
            .order_by(
                WorkOrderAsset.sequence.asc().nullslast(),
                WorkOrderAsset.asset_id.asc(),
            )
            .limit(1)
        )
        if successor is not None:
            successor.role = "primary"
            wo.asset_id = successor.asset_id
        else:
            wo.asset_id = None

    db.session.commit()
    db.session.refresh(wo)
    return jsonify(_wo_payload(wo))


@work_orders_bp.patch("/<string:wo_number>/assets/<string:asset_uid>")
@login_required
@require_roles("admin", "supervisor", "tech")
def update_wo_asset(wo_number: str, asset_uid: str):
    """Per-stop update: change role / sequence / notes / completion. The
    `mark_complete` shortcut is the operator-friendly form: True → stamp
    completed_at = now, False → clear completed_at."""
    data = _validate(WoAssetUpdate, request.get_json(silent=True) or {})
    wo = _get_wo(wo_number)
    _require_mutable_wo(wo)
    asset = db.session.scalar(select(Asset).where(Asset.asset_uid == asset_uid))
    if asset is None:
        raise NotFoundError(f"asset {asset_uid} not found")
    row = db.session.scalar(
        select(WorkOrderAsset).where(
            WorkOrderAsset.work_order_id == wo.id,
            WorkOrderAsset.asset_id == asset.id,
        )
    )
    if row is None:
        raise NotFoundError(f"asset {asset_uid} not on {wo_number}")

    if data.role is not None:
        if data.role == "primary" and row.role != "primary":
            prior_primaries = db.session.scalars(
                select(WorkOrderAsset).where(
                    WorkOrderAsset.work_order_id == wo.id,
                    WorkOrderAsset.role == "primary",
                    WorkOrderAsset.asset_id != row.asset_id,
                )
            ).all()
            for prior in prior_primaries:
                prior.role = "affected"
            if prior_primaries:
                db.session.flush()
            row.role = "primary"
            wo.asset_id = row.asset_id
        elif row.role == "primary" and data.role != "primary":
            row.role = data.role
            db.session.flush()
            successor = db.session.scalar(
                select(WorkOrderAsset)
                .where(
                    WorkOrderAsset.work_order_id == wo.id,
                    WorkOrderAsset.asset_id != row.asset_id,
                )
                .order_by(
                    WorkOrderAsset.sequence.asc().nullslast(),
                    WorkOrderAsset.asset_id.asc(),
                )
                .limit(1)
            )
            if successor is not None:
                successor.role = "primary"
                wo.asset_id = successor.asset_id
            else:
                wo.asset_id = None
        else:
            row.role = data.role
    if data.sequence is not None:
        row.sequence = data.sequence
    if data.completed_at is not None:
        row.completed_at = data.completed_at
    if data.completion_notes is not None:
        row.completion_notes = data.completion_notes
    if data.notes is not None:
        row.notes = data.notes
    if data.task_data is not None:
        row.task_data = data.task_data
    if data.mark_complete is True:
        row.completed_at = datetime.now(UTC)
    elif data.mark_complete is False:
        row.completed_at = None
        row.completion_notes = None

    db.session.commit()
    db.session.refresh(wo)
    return jsonify(_wo_payload(wo))


@work_orders_bp.post("/<string:wo_number>/assets/<string:asset_uid>/quick-complete")
@login_required
@require_roles("admin", "supervisor", "tech")
def quick_complete_wo_asset(wo_number: str, asset_uid: str):
    """1-tap stop completion with optional notes, task_data, and truck-stock material presets."""
    data = _validate(WoAssetQuickComplete, request.get_json(silent=True) or {})
    wo = _get_wo(wo_number)
    _require_mutable_wo(wo)

    asset = db.session.scalar(select(Asset).where(Asset.asset_uid == asset_uid))
    if asset is None:
        raise NotFoundError(f"asset {asset_uid} not found")

    row = db.session.scalar(
        select(WorkOrderAsset).where(
            WorkOrderAsset.work_order_id == wo.id,
            WorkOrderAsset.asset_id == asset.id,
        )
    )
    if row is None:
        raise NotFoundError(f"asset {asset_uid} not on {wo_number}")

    row.completed_at = datetime.now(UTC)
    if data.notes is not None:
        row.completion_notes = data.notes
    if data.task_data is not None:
        merged_td = dict(row.task_data or {})
        merged_td.update(data.task_data)
        row.task_data = merged_td
        flag_modified(row, "task_data")

    materials_added: list[str] = []
    if data.preset_codes:
        unique_codes = list(dict.fromkeys(c.strip() for c in data.preset_codes if c.strip()))
        presets = db.session.scalars(
            select(MaterialPreset).where(
                MaterialPreset.code.in_(unique_codes),
                MaterialPreset.is_active.is_(True),
            )
        ).all()
        by_code = {p.code: p for p in presets}
        missing = [c for c in unique_codes if c not in by_code]
        if missing:
            raise ValidationError(
                f"unknown or inactive material preset codes: {', '.join(missing)}",
                code="unknown_material_preset",
            )
        for raw_code in data.preset_codes:
            code = raw_code.strip()
            if not code:
                continue
            preset = by_code[code]
            qty = data.preset_quantities.get(code, preset.default_qty)
            db.session.add(
                WorkOrderMaterial(
                    work_order_id=wo.id,
                    material_code=preset.code,
                    description=preset.description,
                    quantity=qty,
                    unit=preset.unit,
                    unit_cost=preset.unit_cost,
                )
            )
            materials_added.append(preset.code)

    emit_event(
        action="wo_asset_quick_complete",
        entity_type="WorkOrder",
        entity_id=str(wo.id),
        tenant_id=wo.tenant_id,
        after={
            "asset_uid": asset_uid,
            "preset_codes": materials_added,
        },
    )

    db.session.commit()
    db.session.refresh(wo)
    return jsonify(_wo_payload(wo))


@work_orders_bp.post("/<string:wo_number>/tasks")
@login_required
@require_roles("admin", "supervisor", "tech")
def add_task(wo_number: str):
    data = _validate(TaskCreate, request.get_json(silent=True) or {})
    wo = _get_wo(wo_number)
    _require_mutable_wo(wo)
    next_seq = max((t.sequence for t in wo.tasks), default=-1) + 1 if data.sequence is None else data.sequence
    task = WorkOrderTask(
        work_order_id=wo.id,
        sequence=next_seq,
        title=data.title,
        description=data.description,
    )
    db.session.add(task)
    db.session.commit()
    db.session.refresh(task)
    return jsonify(_serialize_task(task)), 201


@work_orders_bp.patch("/<string:wo_number>/tasks/<int:task_id>")
@login_required
@require_roles("admin", "supervisor", "tech")
def update_task(wo_number: str, task_id: int):
    data = _validate(TaskUpdate, request.get_json(silent=True) or {})
    wo = _get_wo(wo_number)
    _require_mutable_wo(wo)
    task = db.session.scalar(
        select(WorkOrderTask).where(
            WorkOrderTask.id == task_id,
            WorkOrderTask.work_order_id == wo.id,
        )
    )
    if not task:
        raise NotFoundError(f"task {task_id} not found")

    if data.title is not None:
        task.title = data.title
    if data.description is not None:
        task.description = data.description
    if data.sequence is not None:
        task.sequence = data.sequence
    if data.is_complete is not None and data.is_complete != task.is_complete:
        task.is_complete = data.is_complete
        if data.is_complete:
            task.completed_at = datetime.now(UTC)
            task.completed_by = current_user.id
        else:
            task.completed_at = None
            task.completed_by = None

    db.session.commit()
    db.session.refresh(task)
    return jsonify(_serialize_task(task))


@work_orders_bp.post("/<string:wo_number>/time")
@login_required
@require_roles("admin", "supervisor", "tech")
def log_time(wo_number: str):
    data = _validate(TimeLogCreate, request.get_json(silent=True) or {})
    wo = _get_wo(wo_number)
    _require_mutable_wo(wo)
    if data.ended_at < data.started_at:
        raise ValidationError("ended_at must be >= started_at", code="bad_time_range")

    delta = (data.ended_at - data.started_at).total_seconds() / 3600
    if delta > 10000:
        raise ValidationError("time log duration cannot exceed 10000 hours", code="bad_time_range")
    hours = Decimal(str(round(delta, 2)))
    entry = WorkOrderTimeLog(
        work_order_id=wo.id,
        tenant_id=wo.tenant_id,
        user_id=current_user.id,
        started_at=data.started_at,
        ended_at=data.ended_at,
        hours_decimal=hours,
        notes=data.notes,
    )
    db.session.add(entry)
    db.session.commit()
    db.session.refresh(entry)
    return jsonify(_serialize_time(entry)), 201


@work_orders_bp.post("/<string:wo_number>/materials")
@login_required
@require_roles("admin", "supervisor", "tech")
def log_material(wo_number: str):
    data = _validate(MaterialCreate, request.get_json(silent=True) or {})
    wo = _get_wo(wo_number)
    _require_mutable_wo(wo)
    entry = WorkOrderMaterial(
        work_order_id=wo.id,
        material_code=data.material_code,
        description=data.description,
        quantity=data.quantity,
        unit=data.unit,
        unit_cost=data.unit_cost,
    )
    db.session.add(entry)
    db.session.commit()
    db.session.refresh(entry)
    return jsonify(_serialize_material(entry)), 201


@work_orders_bp.post("/<string:wo_number>/attachments")
@login_required
@require_roles("admin", "supervisor", "tech")
def upload_attachment_endpoint(wo_number: str):
    file = request.files.get("file")
    if not file:
        raise ValidationError("missing 'file' field", code="missing_file")
    kind = (request.form.get("kind") or "").strip() or "doc"
    if kind not in ("photo", "doc", "sketch"):
        raise ValidationError("kind must be photo, doc, or sketch", code="bad_kind")

    wo = _get_wo(wo_number)
    _require_mutable_wo(wo)

    blob = file.stream.read(_ATTACHMENT_MAX_BYTES + 1)
    if len(blob) > _ATTACHMENT_MAX_BYTES:
        raise ValidationError(
            f"file exceeds {_ATTACHMENT_MAX_BYTES // (1024 * 1024)} MB",
            code="too_large",
        )

    # Reject by client-supplied MIME first, then sniff actual bytes
    # to catch mislabelled uploads (`evil.html` posing as image/png).
    # Fail closed on unrecognized binary bytes. See WO-P0-5.
    client_mime = (file.mimetype or "application/octet-stream").lower()
    allow = _MIME_ALLOWLISTS[kind]
    if client_mime not in allow:
        raise ValidationError(
            f"content_type {client_mime!r} not allowed for kind={kind!r} (allowed: {sorted(allow)})",
            code="bad_content_type",
        )
    sniffed_mime = _sniff_mime(blob)
    if client_mime in _TEXT_MIME_ALLOW:
        if sniffed_mime is not None:
            raise ValidationError(
                f"file contents (sniffed as {sniffed_mime}) don't match declared content_type {client_mime}",
                code="mime_mismatch",
            )
        if b"\x00" in blob:
            raise ValidationError("text upload contains binary NUL bytes", code="mime_mismatch")
        try:
            blob.decode("utf-8")
        except UnicodeDecodeError as e:
            raise ValidationError("text upload must be valid UTF-8", code="mime_mismatch") from e
    else:
        if sniffed_mime is None:
            raise ValidationError(
                f"could not verify binary signature for content_type {client_mime!r}",
                code="mime_mismatch",
            )
        if sniffed_mime == "application/zip":
            if client_mime not in _OOXML_MIME_ALLOW:
                raise ValidationError(
                    f"file contents (sniffed as {sniffed_mime}) don't match declared content_type {client_mime}",
                    code="mime_mismatch",
                )
        elif sniffed_mime != client_mime:
            raise ValidationError(
                f"file contents (sniffed as {sniffed_mime}) don't match declared content_type {client_mime}",
                code="mime_mismatch",
            )
    content_type = client_mime

    coords = None
    taken_at = None
    upload_blob = blob
    if content_type.startswith("image/"):
        if kind == "photo":
            coords, taken_at = extract_metadata(BytesIO(blob))
        try:
            upload_blob = strip_non_gps_exif(BytesIO(blob))
        except Exception as e:
            raise ValidationError(
                "uploaded image could not be decoded or sanitized",
                code="invalid_image",
            ) from e

    s3_key = upload_attachment(
        BytesIO(upload_blob),
        tenant_id=current_user.tenant_id,
        work_order_id=wo.id,
        filename=file.filename or "file",
        content_type=content_type,
    )

    geo = None
    if coords:
        geo = geojson_to_wkb({"type": "Point", "coordinates": list(coords)})

    attachment = WorkOrderAttachment(
        work_order_id=wo.id,
        kind=kind,
        s3_key=s3_key,
        content_type=content_type,
        original_filename=file.filename or "file",
        size_bytes=len(upload_blob),
        taken_at=taken_at,
        geo=geo,
        uploaded_by=current_user.id,
    )
    try:
        db.session.add(attachment)
        db.session.commit()
    except Exception:
        db.session.rollback()
        with contextlib.suppress(Exception):
            delete_attachment(s3_key)
        raise
    db.session.refresh(attachment)
    return jsonify(_serialize_attachment(attachment)), 201


@work_orders_bp.get("/<string:wo_number>/attachments/<int:att_id>/download")
@login_required
def download_attachment_endpoint(wo_number: str, att_id: int):
    wo = _get_wo(wo_number)
    att = db.session.scalar(
        select(WorkOrderAttachment).where(
            WorkOrderAttachment.id == att_id,
            WorkOrderAttachment.work_order_id == wo.id,
        )
    )
    if att is None:
        raise NotFoundError(f"attachment {att_id} not found")
    url = presigned_download_url(att.s3_key, download_filename=att.original_filename)
    return jsonify(
        {
            "url": url,
            "filename": att.original_filename,
            "content_type": att.content_type,
        }
    )


@work_orders_bp.delete("/<string:wo_number>/attachments/<int:att_id>")
@login_required
@require_roles("admin", "supervisor", "tech")
def delete_attachment_endpoint(wo_number: str, att_id: int):
    wo = _get_wo(wo_number)
    _require_mutable_wo(wo)
    att = db.session.scalar(
        select(WorkOrderAttachment).where(
            WorkOrderAttachment.id == att_id,
            WorkOrderAttachment.work_order_id == wo.id,
        )
    )
    if att is None:
        raise NotFoundError(f"attachment {att_id} not found")
    s3_key = att.s3_key
    db.session.delete(att)
    db.session.commit()
    try:
        delete_attachment(s3_key)
    except Exception:
        logger.warning("best-effort S3 delete failed for key=%s", s3_key, exc_info=True)
    return "", 204
