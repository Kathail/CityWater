from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.attributes import flag_modified

from app.api import validate_request as _validate
from app.errors import ConflictError, ForbiddenError, NotFoundError, ValidationError
from app.extensions import db
from app.models import Asset, Crew, ServiceRequest, WorkOrder, WorkOrderAsset
from app.schemas.service_request import (
    BulkDispatchResultRow,
    DuplicateCandidate,
    ServiceRequestBulkDispatch,
    ServiceRequestBulkDispatchResponse,
    ServiceRequestCreate,
    ServiceRequestCreateResponse,
    ServiceRequestDispatch,
    ServiceRequestListItem,
    ServiceRequestListResponse,
    ServiceRequestRead,
    ServiceRequestSplitWo,
    ServiceRequestUpdate,
)
from app.services.audit import emit_event
from app.services.field_ops import auto_attach_sr_to_daily_wo
from app.services.geocode import reverse_geocode
from app.services.geometry import geojson_to_wkb, wkb_to_geojson
from app.services.permissions import can_view_work_order, require_roles, user_roles
from app.services.sr_duplicates import find_duplicates
from app.services.sr_number import next_sr_number
from app.services.sse import publish_tenant_event
from app.services.tasks.match import find_matching_task
from app.services.wo_number import next_wo_number

service_requests_bp = Blueprint("service_requests", __name__, url_prefix="/api/v1/service-requests")


def _user_roles() -> set[str]:
    return user_roles(current_user)


def _require_crew_in_tenant(crew_id: int) -> None:
    found = db.session.scalar(
        select(Crew.id).where(
            Crew.id == crew_id,
            Crew.tenant_id == current_user.tenant_id,
        )
    )
    if not found:
        raise ValidationError(f"crew {crew_id} not found", code="unknown_crew")


def _can_dispatch() -> bool:
    return bool(_user_roles() & {"admin", "supervisor"})


def _can_triage() -> bool:
    return bool(_user_roles() & {"admin", "supervisor"})


# SR-P0-3: state machine. `dispatched` is reachable only via the
# dispatch endpoint, never via PATCH. Reopen flow takes a closed/
# duplicate SR back to "new" or "triaged" — admin-only by the gate
# in update_service_request.
_SR_TRANSITIONS: dict[str, set[str]] = {
    "new": {"triaged", "closed", "duplicate"},
    "triaged": {"new", "closed", "duplicate"},
    "dispatched": {"closed", "duplicate"},
    "closed": {"new", "triaged"},  # admin-only reopen
    "duplicate": {"new", "triaged"},  # admin-only reopen
}


def _is_valid_sr_transition(from_status: str, to_status: str) -> bool:
    if from_status == to_status:
        return True  # idempotent
    return to_status in _SR_TRANSITIONS.get(from_status, set())


def _payload(sr: ServiceRequest) -> dict[str, Any]:
    # All cross-row lookups go through select() so the session-level
    # tenant-filter listener applies. db.session.get() hits the identity
    # map and bypasses the listener — same anti-pattern fixed across
    # the rest of the codebase. SR-P0-1.
    wo_number = None
    if sr.work_order_id:
        wo = db.session.scalar(select(WorkOrder).where(WorkOrder.id == sr.work_order_id))
        wo_number = wo.wo_number if wo else None
    dup_sr_number = None
    if sr.duplicate_of_id:
        parent = db.session.scalar(select(ServiceRequest).where(ServiceRequest.id == sr.duplicate_of_id))
        dup_sr_number = parent.sr_number if parent else None
    asset_uid = sr.asset_obj.asset_uid if sr.asset_obj else None
    task_definition_code: str | None = None
    if sr.task_definition_id is not None:
        from app.models import TaskDefinition

        td = db.session.scalar(select(TaskDefinition).where(TaskDefinition.id == sr.task_definition_id))
        task_definition_code = td.code if td else None
    return {
        "id": sr.id,
        "sr_number": sr.sr_number,
        "category": sr.category,
        "domain": sr.domain,
        "status": sr.status,
        "priority": sr.priority,
        "reported_at": sr.reported_at.isoformat(),
        "caller_name": sr.caller_name,
        "caller_phone": sr.caller_phone,
        "caller_email": sr.caller_email,
        "reported_address": sr.reported_address,
        "address_override": sr.address_override,
        "asset_id": sr.asset_id,
        "asset_uid": asset_uid,
        "location": wkb_to_geojson(sr.location),
        "description": sr.description,
        "intake_user_id": sr.intake_user_id,
        "work_order_id": sr.work_order_id,
        "work_order_number": wo_number,
        "closed_at": sr.closed_at.isoformat() if sr.closed_at else None,
        "closure_notes": sr.closure_notes,
        "closure_reason": sr.closure_reason,
        "duplicate_of_sr_number": dup_sr_number,
        "attrs": sr.attrs or {},
        "task_definition_code": task_definition_code,
        "task_data": sr.task_data or {},
        "areas": _sr_areas(location=sr.location, asset_id=sr.asset_id),
        "created_at": sr.created_at.isoformat(),
        "updated_at": sr.updated_at.isoformat(),
    }


def _sr_areas(*, location: Any, asset_id: int | None) -> list[dict[str, Any]]:
    from app.api.service_areas import areas_for_wo_or_sr

    return areas_for_wo_or_sr(location=location, asset_id=asset_id)


def _list_item(sr: ServiceRequest, *, wo_number: str | None = None) -> dict[str, Any]:
    return {
        "sr_number": sr.sr_number,
        "category": sr.category,
        "domain": sr.domain,
        "status": sr.status,
        "priority": sr.priority,
        "reported_at": sr.reported_at.isoformat(),
        "caller_name": sr.caller_name,
        "reported_address": sr.reported_address,
        "work_order_number": wo_number,
        "created_at": sr.created_at.isoformat(),
    }


def _wo_numbers_for(srs: list[ServiceRequest]) -> dict[int, str]:
    """Batch the work_order_id → wo_number lookup so the list endpoint
    doesn't hit Postgres once per dispatched SR (N+1)."""
    wo_ids = {s.work_order_id for s in srs if s.work_order_id}
    if not wo_ids:
        return {}
    rows = db.session.execute(select(WorkOrder.id, WorkOrder.wo_number).where(WorkOrder.id.in_(wo_ids))).all()
    return {row[0]: row[1] for row in rows}


def _get_sr(sr_number: str, *, for_update: bool = False) -> ServiceRequest:
    stmt = select(ServiceRequest).where(ServiceRequest.sr_number == sr_number)
    if for_update:
        stmt = stmt.with_for_update(of=ServiceRequest)
    sr = db.session.scalar(stmt)
    if not sr:
        raise NotFoundError(f"service request {sr_number} not found")
    return sr


def _location_wkb(loc_dict: dict[str, Any] | None):
    if not loc_dict:
        return None
    return geojson_to_wkb(loc_dict)


@service_requests_bp.get("")
@login_required
def list_service_requests():
    page = max(1, request.args.get("page", 1, type=int))
    page_size = min(200, max(1, request.args.get("page_size", 50, type=int)))

    stmt = select(ServiceRequest)

    status = request.args.get("status")
    if status:
        stmt = stmt.where(ServiceRequest.status == status)

    status_in_raw = request.args.get("status_in")
    if status_in_raw:
        wanted = {s.strip() for s in status_in_raw.split(",") if s.strip()}
        if wanted:
            stmt = stmt.where(ServiceRequest.status.in_(wanted))

    priority = request.args.get("priority")
    if priority:
        stmt = stmt.where(ServiceRequest.priority == priority)

    category = request.args.get("category")
    if category:
        stmt = stmt.where(ServiceRequest.category == category)

    domain = request.args.get("domain")
    if domain:
        stmt = stmt.where(ServiceRequest.domain == domain)

    asset_uid = request.args.get("asset_uid")
    if asset_uid:
        target = db.session.scalar(select(Asset).where(Asset.asset_uid == asset_uid))
        if target is None:
            stmt = stmt.where(ServiceRequest.id == -1)
        else:
            stmt = stmt.where(ServiceRequest.asset_id == target.id)

    since = request.args.get("since")
    if since:
        try:
            since_dt = datetime.fromisoformat(since)
        except ValueError as e:
            raise ValidationError("`since` must be ISO-8601", code="bad_since") from e
        # SR-P1: reported_at is TIMESTAMPTZ, comparison against a naive
        # datetime makes Postgres assume UTC silently — but that "silent"
        # behavior actually depends on session timezone. Coerce to UTC
        # before the compare so a `?since=2026-05-01T00:00:00` filter
        # means the same thing for every client regardless of how their
        # browser formats the iso string.
        if since_dt.tzinfo is None:
            since_dt = since_dt.replace(tzinfo=UTC)
        stmt = stmt.where(ServiceRequest.reported_at >= since_dt)

    q = (request.args.get("q") or "").strip()
    if q:
        like = f"%{q}%"
        stmt = stmt.where(
            or_(
                ServiceRequest.sr_number.ilike(like),
                ServiceRequest.caller_name.ilike(like),
                ServiceRequest.reported_address.ilike(like),
                ServiceRequest.description.ilike(like),
            )
        )

    total = db.session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    items = db.session.scalars(
        stmt.order_by(ServiceRequest.reported_at.desc()).offset((page - 1) * page_size).limit(page_size)
    ).all()
    wo_numbers = _wo_numbers_for(list(items))

    return jsonify(
        ServiceRequestListResponse(
            items=[
                ServiceRequestListItem.model_validate(
                    _list_item(s, wo_number=wo_numbers.get(s.work_order_id) if s.work_order_id else None)
                )
                for s in items
            ],
            page=page,
            page_size=page_size,
            total=total,
        ).model_dump(mode="json")
    )


@service_requests_bp.post("")
@login_required
@require_roles("admin", "supervisor", "tech", "intake")
def create_service_request():
    data = _validate(ServiceRequestCreate, request.get_json(silent=True) or {})

    location_dict: dict[str, Any] | None = None
    if data.location is not None:
        location_dict = data.location.model_dump()
    elif data.reported_address:
        coords = reverse_geocode(data.reported_address)
        if coords is not None:
            lon, lat = coords
            location_dict = {"type": "Point", "coordinates": [lon, lat]}

    location_wkb = _location_wkb(location_dict)
    reported_at = data.reported_at or datetime.now(UTC)

    asset_id = None
    if data.asset_uid:
        asset = db.session.scalar(select(Asset).where(Asset.asset_uid == data.asset_uid))
        if not asset:
            raise ValidationError(f"asset {data.asset_uid} not found", code="unknown_asset")
        asset_id = asset.id

    duplicates: list[tuple[ServiceRequest, float]] = []
    if location_wkb is not None:
        duplicates = find_duplicates(
            tenant_id=current_user.tenant_id,
            location=location_wkb,
            reported_at=reported_at,
        )

    # Match the SR to its citizen-issue task definition (if any). Done
    # up-front so the new row carries `task_definition_id` from creation
    # — operators landing on the detail page see the form / procedure /
    # smart-comment chips immediately, no second round-trip.
    matched_task = find_matching_task(
        tenant_id=current_user.tenant_id,
        source="service_request",
        payload={"category": data.category, "domain": data.domain},
    )

    sr_number = next_sr_number(current_user.tenant_id)
    last_error: IntegrityError | None = None
    sr: ServiceRequest | None = None
    for _attempt in range(3):
        try:
            with db.session.begin_nested():
                sr = ServiceRequest(
                    tenant_id=current_user.tenant_id,
                    sr_number=sr_number,
                    category=data.category,
                    domain=data.domain,
                    priority=data.priority,
                    status="new",
                    reported_at=reported_at,
                    caller_name=data.caller_name,
                    caller_phone=data.caller_phone,
                    caller_email=data.caller_email,
                    reported_address=data.reported_address,
                    asset_id=asset_id,
                    location=location_wkb,
                    description=data.description,
                    intake_user_id=current_user.id,
                    attrs=data.attrs,
                    task_definition_id=matched_task.id if matched_task else None,
                )
                db.session.add(sr)
                db.session.flush()
            break
        except IntegrityError as e:
            last_error = e
            sr_number = next_sr_number(current_user.tenant_id)
            sr = None
            continue

    if sr is None:
        raise ConflictError(
            "could not generate unique sr_number after retries",
            code="sr_number_collision",
        ) from last_error

    db.session.commit()
    db.session.refresh(sr)

    publish_tenant_event(
        sr.tenant_id,
        "sr.created",
        {
            "sr_number": sr.sr_number,
            "priority": sr.priority,
            "category": sr.category,
            "domain": sr.domain,
            "status": sr.status,
            "reported_address": sr.reported_address,
        },
    )

    duplicate_payload = [
        DuplicateCandidate(
            sr_number=other.sr_number,
            reported_at=other.reported_at,
            distance_m=round(distance, 2),
            status=other.status,
            category=other.category,
            description=other.description,
        )
        for other, distance in duplicates
    ]

    response = ServiceRequestCreateResponse(
        service_request=ServiceRequestRead.model_validate(_payload(sr)),
        duplicates=duplicate_payload,
    )
    return jsonify(response.model_dump(mode="json")), 201


@service_requests_bp.get("/<string:sr_number>")
@login_required
def get_service_request(sr_number: str):
    return jsonify(_payload(_get_sr(sr_number)))


@service_requests_bp.patch("/<string:sr_number>")
@login_required
@require_roles("admin", "supervisor", "tech", "intake")
def update_service_request(sr_number: str):
    data = _validate(ServiceRequestUpdate, request.get_json(silent=True) or {})
    sr = _get_sr(sr_number)

    is_supervisor = _can_triage()

    # SR-P0-4: closed/duplicate SRs are terminal — no edits except an
    # explicit admin reopen (which today goes through the same PATCH
    # with status set to "new" or "triaged"). Block every other field
    # so a tech/intake user can't quietly mutate caller info or task_data
    # on a row that's been closed out.
    if sr.status in {"closed", "duplicate"}:
        # Only admin can touch closed/duplicate, and even then only via
        # status to reopen.
        if not (_user_roles() & {"admin"}):
            raise ConflictError(
                f"service request is {sr.status} and cannot be edited",
                code="terminal_status",
            )
        # Even admin: refuse anything except a status flip back to a
        # working state.
        non_status_changes = [
            f
            for f in (
                "category",
                "domain",
                "priority",
                "caller_name",
                "caller_phone",
                "caller_email",
                "reported_address",
                "address_override",
                "asset_uid",
                "location",
                "description",
                "closure_notes",
                "closure_reason",
                "attrs",
                "task_data",
                "duplicate_of_sr_number",
            )
            if getattr(data, f, None) is not None
        ]
        if non_status_changes:
            raise ConflictError(
                f"closed/duplicate SR can only be reopened (status change), not edit: {', '.join(non_status_changes)}",
                code="terminal_status",
            )

    # Tech/intake can update caller info or description on their own intakes
    # but cannot retriage (status, priority, category/domain) or close.
    if not is_supervisor:
        forbidden = {"status", "priority", "category", "domain", "closure_reason", "closure_notes"}
        offending = [f for f in forbidden if getattr(data, f, None) is not None]
        if offending:
            raise ValidationError(
                f"only admin/supervisor can edit: {', '.join(offending)}",
                code="forbidden_fields",
            )
        if sr.intake_user_id != current_user.id:
            raise ForbiddenError("only the intake user or a supervisor/admin can edit this service request")

    prev_status = sr.status
    prev_priority = sr.priority

    if data.status is not None:
        if data.status not in {"new", "triaged", "closed", "duplicate"}:
            # `dispatched` is only set via the dispatch endpoint
            raise ValidationError(
                "status must be new, triaged, closed, or duplicate",
                code="bad_status",
            )
        # SR-P0-3: enforce a state machine. Without this any status can
        # transition to any other status (closed→new, dispatched→triaged,
        # etc.) — auditable but operationally wrong.
        if not _is_valid_sr_transition(sr.status, data.status):
            raise ConflictError(
                f"cannot transition service request from {sr.status} to {data.status}",
                code="invalid_transition",
            )
        sr.status = data.status
        if prev_status in {"closed", "duplicate"} and data.status in {"new", "triaged"}:
            sr.closed_at = None
            sr.closure_reason = None
            sr.closure_notes = None
            sr.duplicate_of_id = None
        if data.status == "closed" and sr.closed_at is None:
            sr.closed_at = datetime.now(UTC)
        if data.status == "duplicate" and data.duplicate_of_sr_number:
            parent = db.session.scalar(
                select(ServiceRequest).where(ServiceRequest.sr_number == data.duplicate_of_sr_number)
            )
            if not parent:
                raise ValidationError(
                    f"duplicate parent {data.duplicate_of_sr_number} not found",
                    code="unknown_parent",
                )
            if parent.id == sr.id:
                raise ValidationError(
                    "a service request cannot be marked as a duplicate of itself",
                    code="self_duplicate",
                )
            sr.duplicate_of_id = parent.id

    if data.asset_uid is not None:
        if data.asset_uid == "":
            sr.asset_id = None
        else:
            asset = db.session.scalar(select(Asset).where(Asset.asset_uid == data.asset_uid))
            if not asset:
                raise ValidationError(f"asset {data.asset_uid} not found", code="unknown_asset")
            sr.asset_id = asset.id

    for field in (
        "category",
        "domain",
        "priority",
        "caller_name",
        "caller_phone",
        "caller_email",
        "reported_address",
        "address_override",
        "description",
        "closure_notes",
        "closure_reason",
        "attrs",
        "task_data",
    ):
        val = getattr(data, field)
        if val is not None:
            setattr(sr, field, val)

    if data.location is not None:
        sr.location = geojson_to_wkb(data.location.model_dump())
    elif data.reported_address is not None and data.reported_address != "" and sr.location is None:
        # SR-P1: parity with create_service_request — if the caller updated
        # the address but never gave us coordinates and the SR has no
        # location yet, attempt the same reverse-geocode pass create does.
        # Without this, a triage user fixing a missing address never
        # populates the map pin, even though the new address would resolve.
        coords = reverse_geocode(data.reported_address)
        if coords is not None:
            lon, lat = coords
            sr.location = geojson_to_wkb({"type": "Point", "coordinates": [lon, lat]})

    if data.status is not None and data.status != prev_status:
        emit_event(
            action="sr_transition",
            entity_type="ServiceRequest",
            entity_id=str(sr.id),
            tenant_id=sr.tenant_id,
            before={"status": prev_status, "priority": prev_priority},
            after={"status": sr.status, "priority": sr.priority},
        )

    db.session.commit()
    db.session.refresh(sr)
    return jsonify(_payload(sr))


@service_requests_bp.post("/<string:sr_number>/dispatch")
@login_required
@require_roles("admin", "supervisor")
def dispatch_service_request(sr_number: str):
    if not _can_dispatch():
        raise ValidationError("only admin/supervisor can dispatch", code="forbidden_role")

    data = _validate(ServiceRequestDispatch, request.get_json(silent=True) or {})
    sr = _get_sr(sr_number, for_update=True)

    if sr.status in {"closed", "duplicate"}:
        raise ConflictError(
            f"cannot dispatch a {sr.status} service request",
            code="bad_status_for_dispatch",
        )
    # Idempotency guard. Without it, a double-clicked Dispatch button
    # creates a second WO, sr.work_order_id flips to the new id, and
    # the original WO is orphaned (still has service_request_id back-
    # reference but the SR no longer points to it). SR-P0-2.
    if sr.status == "dispatched":
        raise ConflictError(
            f"service request already dispatched (work order {sr.work_order_id})",
            code="already_dispatched",
        )

    wo_payload = data.work_order

    asset_id = sr.asset_id
    if wo_payload.asset_uid:
        asset = db.session.scalar(select(Asset).where(Asset.asset_uid == wo_payload.asset_uid))
        if not asset:
            raise ValidationError(f"asset {wo_payload.asset_uid} not found", code="unknown_asset")
        asset_id = asset.id

    if wo_payload.crew_id is not None:
        _require_crew_in_tenant(wo_payload.crew_id)

    priority = wo_payload.priority or sr.priority

    # Territory auto-routing — same fallback as the create-WO endpoint.
    # When the dispatcher hasn't picked an operator, look up today's
    # primary for the SR's location (or its asset's geom). The
    # dispatcher always wins if they specified one.
    assigned_to = wo_payload.assigned_to
    if assigned_to is not None:
        # Tenant guard — same reason as create_work_order: a cross-tenant
        # assigned_to would leak the WO into another tenant's queue and
        # email the recipient via the notification service.
        from app.models import User as _User

        found = db.session.scalar(
            select(_User.id).where(
                _User.id == assigned_to,
                _User.tenant_id == current_user.tenant_id,
            )
        )
        if not found:
            raise ValidationError(f"user {assigned_to} not found", code="unknown_assignee")
    if assigned_to is None:
        from app.services.territory import primary_operator_for

        assigned_to = primary_operator_for(
            tenant_id=current_user.tenant_id,
            location=sr.location,
            asset_id=asset_id,
        )

    prev_status = sr.status
    attached_to_daily = False

    if data.auto_attach_daily:
        wo, attached_to_daily = auto_attach_sr_to_daily_wo(
            sr,
            assigned_to,
            wo_category=wo_payload.category,
            wo_title=wo_payload.title,
            wo_description=wo_payload.description,
            wo_priority=priority,
            asset_id=asset_id,
            crew_id=wo_payload.crew_id,
            scheduled_for=wo_payload.scheduled_for,
            due_by=wo_payload.due_by,
            reported_by=current_user.id,
        )
    else:
        wo_number = next_wo_number(current_user.tenant_id)
        last_error: IntegrityError | None = None
        wo = None
        for _attempt in range(3):
            try:
                with db.session.begin_nested():
                    wo = WorkOrder(
                        tenant_id=current_user.tenant_id,
                        wo_number=wo_number,
                        type="reactive",
                        category=wo_payload.category,
                        priority=priority,
                        status="open",
                        title=wo_payload.title,
                        description=wo_payload.description,
                        asset_id=asset_id,
                        location=sr.location,
                        scheduled_for=wo_payload.scheduled_for,
                        due_by=wo_payload.due_by,
                        reported_by=current_user.id,
                        assigned_to=assigned_to,
                        crew_id=wo_payload.crew_id,
                        service_request_id=sr.id,
                    )
                    db.session.add(wo)
                    db.session.flush()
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
                break
            except IntegrityError as e:
                last_error = e
                wo_number = next_wo_number(current_user.tenant_id)
                wo = None
                continue

        if wo is None:
            raise ConflictError(
                "could not generate unique wo_number after retries",
                code="wo_number_collision",
            ) from last_error

        sr.status = "dispatched"
        sr.work_order_id = wo.id

    emit_event(
        action="sr_dispatch",
        entity_type="ServiceRequest",
        entity_id=str(sr.id),
        tenant_id=sr.tenant_id,
        before={"status": prev_status},
        after={
            "status": "dispatched",
            "wo_number": wo.wo_number,
            "attached_to_daily": attached_to_daily,
        },
    )

    db.session.commit()
    db.session.refresh(sr)

    if wo.assigned_to is not None:
        from app.services.notifications import notify_work_order_assigned

        notify_work_order_assigned(work_order=wo, assignee_id=wo.assigned_to)

    publish_tenant_event(
        sr.tenant_id,
        "sr.dispatched",
        {
            "sr_number": sr.sr_number,
            "wo_number": wo.wo_number,
            "crew_id": wo.crew_id,
            "priority": wo.priority,
        },
    )

    return jsonify(_payload(sr))


@service_requests_bp.post("/<string:sr_number>/split-wo")
@login_required
@require_roles("admin", "supervisor", "tech")
def split_service_request_to_standalone_wo(sr_number: str):
    """1-click split of an attached/dispatched SR into its own standalone reactive WO."""
    data = _validate(ServiceRequestSplitWo, request.get_json(silent=True) or {})
    sr = _get_sr(sr_number, for_update=True)

    if sr.status != "dispatched" or sr.work_order_id is None:
        raise ConflictError(
            "service request is not attached to a work order",
            code="not_attached_to_wo",
        )

    old_wo = db.session.scalar(select(WorkOrder).where(WorkOrder.id == sr.work_order_id))
    if old_wo is not None and not can_view_work_order(current_user, old_wo):
        raise ForbiddenError("cannot split a service request from a work order you cannot view")

    assigned_to = data.assigned_to
    if assigned_to is not None:
        from app.models import User as _User

        found = db.session.scalar(
            select(_User.id).where(
                _User.id == assigned_to,
                _User.tenant_id == current_user.tenant_id,
            )
        )
        if not found:
            raise ValidationError(f"user {assigned_to} not found", code="unknown_assignee")
    elif old_wo is not None and old_wo.assigned_to is not None:
        assigned_to = old_wo.assigned_to
    else:
        assigned_to = current_user.id

    crew_id = data.crew_id
    if crew_id is not None:
        _require_crew_in_tenant(crew_id)
    elif old_wo is not None:
        crew_id = old_wo.crew_id

    category = data.category or (old_wo.category if old_wo else "other")
    priority = data.priority or sr.priority
    title = data.title or _autogen_wo_title(sr)
    description = data.description if data.description is not None else sr.description

    wo_number = next_wo_number(current_user.tenant_id)
    last_error: IntegrityError | None = None
    new_wo: WorkOrder | None = None
    for _attempt in range(3):
        try:
            with db.session.begin_nested():
                new_wo = WorkOrder(
                    tenant_id=current_user.tenant_id,
                    wo_number=wo_number,
                    type="reactive",
                    category=category,
                    priority=priority,
                    status="open",
                    title=title,
                    description=description,
                    asset_id=sr.asset_id,
                    location=sr.location,
                    scheduled_for=data.scheduled_for,
                    due_by=data.due_by,
                    reported_by=current_user.id,
                    assigned_to=assigned_to,
                    crew_id=crew_id,
                    service_request_id=sr.id,
                    attrs={"split_from_wo": old_wo.wo_number} if old_wo else {},
                )
                db.session.add(new_wo)
                db.session.flush()
                if sr.asset_id is not None:
                    db.session.add(
                        WorkOrderAsset(
                            work_order_id=new_wo.id,
                            asset_id=sr.asset_id,
                            tenant_id=new_wo.tenant_id,
                            role="primary",
                            sequence=1,
                            created_at=datetime.now(UTC),
                        )
                    )
                    db.session.flush()
            break
        except IntegrityError as e:
            last_error = e
            wo_number = next_wo_number(current_user.tenant_id)
            new_wo = None
            continue

    if new_wo is None:
        raise ConflictError(
            "could not generate unique wo_number after retries",
            code="wo_number_collision",
        ) from last_error

    previous_wo_id = old_wo.id if old_wo else sr.work_order_id
    previous_wo_number = old_wo.wo_number if old_wo else None

    sr.work_order_id = new_wo.id
    if old_wo is not None:
        if old_wo.service_request_id == sr.id:
            old_wo.service_request_id = None
        old_attrs = dict(old_wo.attrs or {})
        attached = list(old_attrs.get("attached_sr_numbers") or [])
        if sr.sr_number in attached:
            attached = [n for n in attached if n != sr.sr_number]
            old_attrs["attached_sr_numbers"] = attached
            old_wo.attrs = old_attrs
            flag_modified(old_wo, "attrs")

    emit_event(
        action="sr_split_wo",
        entity_type="ServiceRequest",
        entity_id=str(sr.id),
        tenant_id=sr.tenant_id,
        before={"work_order_id": previous_wo_id, "wo_number": previous_wo_number},
        after={"work_order_id": new_wo.id, "wo_number": new_wo.wo_number},
    )

    db.session.commit()
    db.session.refresh(sr)

    return (
        jsonify(
            {
                "service_request": _payload(sr),
                "work_order": {
                    "id": new_wo.id,
                    "wo_number": new_wo.wo_number,
                    "title": new_wo.title,
                    "category": new_wo.category,
                    "priority": new_wo.priority,
                    "status": new_wo.status,
                    "assigned_to": new_wo.assigned_to,
                    "crew_id": new_wo.crew_id,
                },
                "previous_wo_number": previous_wo_number,
            }
        ),
        201,
    )


_PRIORITY_RANK = {"low": 0, "normal": 1, "high": 2, "emergency": 3}


def _max_priority(a: str, b: str) -> str:
    """Pick the higher-rank priority. Used so a bulk dispatch with
    priority='normal' never downgrades an SR that came in as
    'emergency' — the bulk default sets a *floor*, not a ceiling."""
    return a if _PRIORITY_RANK.get(a, 0) >= _PRIORITY_RANK.get(b, 0) else b


def _autogen_wo_title(sr: ServiceRequest) -> str:
    """Bulk-dispatch title: SR number + a short fragment of the SR
    description (or category/category-default fallback) so each WO is
    individually identifiable in lists."""
    desc = (sr.description or "").strip()
    fragment = desc[:60].rstrip()
    if fragment:
        return f"{sr.sr_number}: {fragment}"
    # No description — fall back to the SR's category as a short label.
    return f"{sr.sr_number}: {sr.category.replace('_', ' ')}"


@service_requests_bp.post("/bulk-dispatch")
@login_required
@require_roles("admin", "supervisor")
def bulk_dispatch_service_requests():
    """Dispatch a batch of SRs in one request. Each SR creates its own
    WO (1:1) using the shared `defaults` block; per-SR auto-generation
    fills in the title. Best-effort: each SR succeeds or skips with a
    reason — no partial rollback. The whole call commits at the end so
    the WO-number generator allocates without contention."""
    if not _can_dispatch():
        raise ValidationError("only admin/supervisor can dispatch", code="forbidden_role")

    data = _validate(ServiceRequestBulkDispatch, request.get_json(silent=True) or {})
    defaults = data.defaults

    # Tenant-scope the explicit assignee and crew once up front rather than per SR.
    if defaults.assigned_to is not None:
        from app.models import User as _User

        found = db.session.scalar(
            select(_User.id).where(
                _User.id == defaults.assigned_to,
                _User.tenant_id == current_user.tenant_id,
            )
        )
        if not found:
            raise ValidationError(f"user {defaults.assigned_to} not found", code="unknown_assignee")
    if defaults.crew_id is not None:
        _require_crew_in_tenant(defaults.crew_id)

    # Load all SRs in one query with deterministic lock order so concurrent
    # dispatches cannot race or deadlock.
    srs_by_number = {
        sr.sr_number: sr
        for sr in db.session.scalars(
            select(ServiceRequest)
            .where(ServiceRequest.sr_number.in_(data.sr_numbers))
            .order_by(ServiceRequest.id)
            .with_for_update(of=ServiceRequest)
        ).all()
    }

    dispatched: list[BulkDispatchResultRow] = []
    skipped: list[BulkDispatchResultRow] = []
    notify_after_commit: list[tuple[SimpleNamespace, int]] = []

    for sr_number in data.sr_numbers:
        sr = srs_by_number.get(sr_number)
        if sr is None:
            skipped.append(BulkDispatchResultRow(sr_number=sr_number, skipped=True, reason="not_found"))
            continue
        if sr.status in {"closed", "duplicate"}:
            skipped.append(BulkDispatchResultRow(sr_number=sr_number, skipped=True, reason=f"sr_{sr.status}"))
            continue
        if sr.status == "dispatched":
            skipped.append(BulkDispatchResultRow(sr_number=sr_number, skipped=True, reason="already_dispatched"))
            continue

        # Priority: shared default sets a floor (never downgrade a higher-
        # severity SR). Caller can leave it None to pass through SR's own.
        priority = sr.priority
        if defaults.priority is not None:
            priority = _max_priority(sr.priority, defaults.priority)

        # Assignee: explicit override beats per-SR routing.
        if defaults.assigned_to is not None:
            assigned_to = defaults.assigned_to
        else:
            from app.services.territory import primary_operator_for

            assigned_to = primary_operator_for(
                tenant_id=current_user.tenant_id,
                location=sr.location,
                asset_id=sr.asset_id,
            )

        wo_number = next_wo_number(current_user.tenant_id)
        wo: WorkOrder | None = None
        for _attempt in range(3):
            try:
                with db.session.begin_nested():
                    wo = WorkOrder(
                        tenant_id=current_user.tenant_id,
                        wo_number=wo_number,
                        type="reactive",
                        category=defaults.category,
                        priority=priority,
                        status="open",
                        title=_autogen_wo_title(sr),
                        description=sr.description,
                        asset_id=sr.asset_id,
                        location=sr.location,
                        scheduled_for=defaults.scheduled_for,
                        due_by=defaults.due_by,
                        reported_by=current_user.id,
                        assigned_to=assigned_to,
                        crew_id=defaults.crew_id,
                        service_request_id=sr.id,
                    )
                    db.session.add(wo)
                    db.session.flush()
                    if sr.asset_id is not None:
                        db.session.add(
                            WorkOrderAsset(
                                work_order_id=wo.id,
                                asset_id=sr.asset_id,
                                tenant_id=wo.tenant_id,
                                role="primary",
                                sequence=1,
                                created_at=datetime.now(UTC),
                            )
                        )
                        db.session.flush()
                break
            except IntegrityError:
                wo_number = next_wo_number(current_user.tenant_id)
                wo = None
                continue
        if wo is None:
            skipped.append(
                BulkDispatchResultRow(
                    sr_number=sr_number,
                    skipped=True,
                    reason="wo_number_collision",
                )
            )
            continue

        prev_status = sr.status
        sr.status = "dispatched"
        sr.work_order_id = wo.id

        emit_event(
            action="sr_dispatch",
            entity_type="ServiceRequest",
            entity_id=str(sr.id),
            tenant_id=sr.tenant_id,
            before={"status": prev_status},
            after={
                "status": "dispatched",
                "wo_number": wo.wo_number,
                "via": "bulk",
            },
        )

        dispatched.append(
            BulkDispatchResultRow(
                sr_number=sr_number,
                wo_number=wo.wo_number,
                assigned_to=wo.assigned_to,
            )
        )
        if wo.assigned_to is not None:
            # Capture primitive fields pre-commit so post-commit fanout doesn't
            # trigger lazy-load SELECTs on expired ORM instances.
            notify_after_commit.append(
                (
                    SimpleNamespace(
                        tenant_id=wo.tenant_id,
                        wo_number=wo.wo_number,
                        priority=wo.priority,
                        title=wo.title,
                        due_by=wo.due_by,
                    ),
                    wo.assigned_to,
                )
            )

    db.session.commit()

    # Notifications fire post-commit so a transient send error can't
    # rollback the dispatch. Looped here rather than per-SR so the
    # bulk action is one atomic write followed by best-effort fanout.
    if notify_after_commit:
        from app.services.notifications import notify_work_order_assigned

        for wo_snapshot, assignee_id in notify_after_commit:
            notify_work_order_assigned(work_order=wo_snapshot, assignee_id=assignee_id)

    return jsonify(
        ServiceRequestBulkDispatchResponse(
            dispatched=dispatched,
            skipped=skipped,
        ).model_dump(mode="json")
    )
