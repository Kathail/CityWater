"""Dispatcher Workspace API & Tenant-Scoped Real-Time SSE Stream.

Endpoints:
  - GET  /api/v1/events/stream
  - GET  /api/v1/dispatch/board
  - PATCH /api/v1/dispatch/crews/<int:crew_id>/status
  - POST /api/v1/dispatch/queue/<string:sr_number>/assign-nearest
  - GET  /api/v1/dispatch/caller-templates
  - GET  /api/v1/dispatch/service-requests/<string:sr_number>/notifications
  - POST /api/v1/dispatch/service-requests/<string:sr_number>/notify-caller
  - GET  /api/v1/dispatch/handoffs
  - POST /api/v1/dispatch/handoffs
  - POST /api/v1/dispatch/handoffs/<int:handoff_id>/ack
"""

from __future__ import annotations

import logging
from collections import defaultdict
from datetime import UTC, datetime
from typing import Any

from flask import Blueprint, Response, jsonify, request, stream_with_context
from flask_login import current_user, login_required
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import noload

from app.api import validate_request as _validate
from app.errors import ConflictError, ForbiddenError, NotFoundError, ValidationError
from app.extensions import db
from app.models import (
    CallerNotificationLog,
    Crew,
    CrewMember,
    DispatchHandoffLog,
    ServiceRequest,
    Tenant,
    User,
    WorkOrder,
    WorkOrderAsset,
)
from app.schemas.dispatch import (
    ActiveWorkOrderRead,
    AssignNearestCrewRequest,
    CallerNotificationRead,
    CallerNotifyRequest,
    CallerTemplateRead,
    CrewDispatchRead,
    CrewDispatchStatusUpdate,
    DispatchBoardRead,
    DispatchBoardSummary,
    DispatchHandoffCreate,
    DispatchHandoffRead,
    IncomingQueueItemRead,
    NearestCrewRead,
    SlaStatusRead,
)
from app.schemas.work_order import CrewMemberRead
from app.services.audit import emit_event
from app.services.dispatch import (
    PRIORITY_RANK,
    compute_sla_status,
    default_wo_category_for_sr,
    default_wo_title_for_sr,
    list_caller_templates,
    rank_nearest_crews,
    render_caller_template,
)
from app.services.email import send_caller_update_email
from app.services.geometry import geojson_to_wkb, wkb_to_geojson
from app.services.notifications import notify_work_order_assigned
from app.services.permissions import (
    can_view_work_order,
    is_supervisor_or_admin,
    require_roles,
    user_crew_ids,
    user_roles,
    visible_work_order_clause,
)
from app.services.sms import is_sms_enabled_for_tenant, send_caller_update_sms
from app.services.sse import publish_tenant_event, stream_tenant_events
from app.services.wo_number import next_wo_number

logger = logging.getLogger(__name__)

dispatch_bp = Blueprint("dispatch", __name__, url_prefix="/api/v1/dispatch")
events_bp = Blueprint("events", __name__, url_prefix="/api/v1/events")


def _hydrate_dispatch_crews(
    crews: list[Crew],
    *,
    viewer_crew_ids: set[int] | None = None,
) -> list[dict[str, Any]]:
    if not crews:
        return []
    crew_ids = [c.id for c in crews]
    lead_ids = {c.lead_user_id for c in crews if c.lead_user_id is not None}
    active_wo_ids = {c.active_work_order_id for c in crews if c.active_work_order_id is not None}

    lead_names: dict[int, str] = {}
    if lead_ids:
        rows = db.session.execute(
            select(User.id, User.full_name).where(
                User.id.in_(lead_ids),
                User.tenant_id == current_user.tenant_id,
            )
        ).all()
        lead_names = {uid: name for uid, name in rows}

    visible_wo_meta: dict[int, tuple[str, str]] = {}
    if active_wo_ids:
        effective_crew_ids = viewer_crew_ids
        if effective_crew_ids is None and not (user_roles(current_user) & {"admin", "supervisor", "readonly"}):
            effective_crew_ids = user_crew_ids(current_user)
        wo_rows = db.session.scalars(
            select(WorkOrder)
            .options(noload(WorkOrder.asset_obj))
            .where(
                WorkOrder.id.in_(active_wo_ids),
                WorkOrder.tenant_id == current_user.tenant_id,
            )
        ).all()
        for wo in wo_rows:
            if can_view_work_order(current_user, wo, crew_ids=effective_crew_ids):
                visible_wo_meta[wo.id] = (wo.wo_number, wo.title)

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
        if c.active_work_order_id is not None and c.active_work_order_id in visible_wo_meta:
            active_wo_id: int | None = c.active_work_order_id
            active_num: str | None
            active_title: str | None
            active_num, active_title = visible_wo_meta[c.active_work_order_id]
        else:
            active_wo_id = None
            active_num = None
            active_title = None
        item = CrewDispatchRead(
            id=c.id,
            name=c.name,
            lead_user_id=c.lead_user_id,
            lead_user_name=lead_names.get(c.lead_user_id) if c.lead_user_id is not None else None,
            is_active=c.is_active,
            dispatch_status=c.dispatch_status,
            clocked_in=c.is_active and c.dispatch_status != "out_of_service",
            equipment_kits=list(c.equipment_kits or []),
            current_location=wkb_to_geojson(c.current_location),
            status_updated_at=c.status_updated_at,
            active_work_order_id=active_wo_id,
            active_work_order_number=active_num,
            active_work_order_title=active_title,
            members=members_by_crew.get(c.id, []),
        )
        out.append(item.model_dump(mode="json"))
    return out


def _hydrate_handoffs(
    entries: list[DispatchHandoffLog],
    *,
    viewer_crew_ids: set[int] | None = None,
) -> list[dict[str, Any]]:
    if not entries:
        return []
    user_ids: set[int] = set()
    sr_ids: set[int] = set()
    wo_ids: set[int] = set()
    for e in entries:
        user_ids.add(e.created_by)
        if e.on_call_user_id is not None:
            user_ids.add(e.on_call_user_id)
        if e.acknowledged_by is not None:
            user_ids.add(e.acknowledged_by)
        if e.service_request_id is not None:
            sr_ids.add(e.service_request_id)
        if e.work_order_id is not None:
            wo_ids.add(e.work_order_id)

    user_names: dict[int, str] = {}
    if user_ids:
        rows = db.session.execute(
            select(User.id, User.full_name).where(
                User.id.in_(user_ids),
                User.tenant_id == current_user.tenant_id,
            )
        ).all()
        user_names = {uid: name for uid, name in rows}

    sr_numbers: dict[int, str] = {}
    if sr_ids:
        sr_rows = db.session.execute(
            select(ServiceRequest.id, ServiceRequest.sr_number).where(
                ServiceRequest.id.in_(sr_ids),
                ServiceRequest.tenant_id == current_user.tenant_id,
            )
        ).all()
        sr_numbers = {sid: snum for sid, snum in sr_rows}

    visible_wo_numbers: dict[int, str] = {}
    if wo_ids:
        effective_crew_ids = viewer_crew_ids
        if effective_crew_ids is None and not (user_roles(current_user) & {"admin", "supervisor", "readonly"}):
            effective_crew_ids = user_crew_ids(current_user)
        wo_rows = db.session.scalars(
            select(WorkOrder)
            .options(noload(WorkOrder.asset_obj))
            .where(
                WorkOrder.id.in_(wo_ids),
                WorkOrder.tenant_id == current_user.tenant_id,
            )
        ).all()
        for wo in wo_rows:
            if can_view_work_order(current_user, wo, crew_ids=effective_crew_ids):
                visible_wo_numbers[wo.id] = wo.wo_number

    out: list[dict[str, Any]] = []
    for e in entries:
        if e.work_order_id is not None and e.work_order_id in visible_wo_numbers:
            wo_id: int | None = e.work_order_id
            wo_num: str | None = visible_wo_numbers[e.work_order_id]
        else:
            wo_id = None
            wo_num = None
        model = DispatchHandoffRead(
            id=e.id,
            entry_type=e.entry_type,
            shift_label=e.shift_label,
            severity=e.severity,
            summary=e.summary,
            on_call_user_id=e.on_call_user_id,
            on_call_user_name=user_names.get(e.on_call_user_id) if e.on_call_user_id is not None else None,
            service_request_id=e.service_request_id,
            sr_number=sr_numbers.get(e.service_request_id) if e.service_request_id is not None else None,
            work_order_id=wo_id,
            wo_number=wo_num,
            created_by=e.created_by,
            created_by_name=user_names.get(e.created_by),
            acknowledged_at=e.acknowledged_at,
            acknowledged_by=e.acknowledged_by,
            acknowledged_by_name=user_names.get(e.acknowledged_by) if e.acknowledged_by is not None else None,
            meta=dict(e.meta or {}),
            created_at=e.created_at,
            updated_at=e.updated_at,
        )
        out.append(model.model_dump(mode="json"))
    return out


def _hydrate_notifications(
    rows: list[CallerNotificationLog],
    sr_number: str,
) -> list[dict[str, Any]]:
    if not rows:
        return []
    sender_ids = {r.sent_by for r in rows}
    sender_names: dict[int, str] = {}
    if sender_ids:
        user_rows = db.session.execute(
            select(User.id, User.full_name).where(
                User.id.in_(sender_ids),
                User.tenant_id == current_user.tenant_id,
            )
        ).all()
        sender_names = {uid: name for uid, name in user_rows}
    out: list[dict[str, Any]] = []
    for r in rows:
        model = CallerNotificationRead(
            id=r.id,
            service_request_id=r.service_request_id,
            sr_number=sr_number,
            channel=r.channel,
            template_code=r.template_code,
            recipient=r.recipient,
            subject=r.subject,
            body=r.body,
            status=r.status,
            sent_by=r.sent_by,
            sent_by_name=sender_names.get(r.sent_by),
            sent_at=r.sent_at,
            created_at=r.created_at,
        )
        out.append(model.model_dump(mode="json"))
    return out


def _get_sr_by_number(sr_number: str, *, for_update: bool = False) -> ServiceRequest:
    stmt = select(ServiceRequest).where(ServiceRequest.sr_number == sr_number)
    if for_update:
        stmt = stmt.with_for_update(of=ServiceRequest)
    sr = db.session.scalar(stmt)
    if sr is None:
        raise NotFoundError(f"service request {sr_number} not found")
    return sr


@events_bp.get("/stream")
@login_required
@require_roles("admin", "supervisor", "tech", "readonly")
def events_stream():
    """Tenant-scoped Server-Sent Events stream.

    Always derives tenancy from `current_user.tenant_id` (ignores any client
    query params). Supports `?once=1` (emits initial `connected` frame and
    closes cleanly) and `?max_events=N` for bounded consumption/tests.
    """
    tenant_id = current_user.tenant_id
    tenant_slug = db.session.scalar(select(Tenant.slug).where(Tenant.id == tenant_id))
    once = request.args.get("once", "").strip().lower() in {"1", "true", "yes"}

    max_events_raw = request.args.get("max_events")
    max_events: int | None = None
    if max_events_raw is not None and max_events_raw != "":
        try:
            max_events = int(max_events_raw)
        except ValueError as e:
            raise ValidationError("max_events must be a positive integer", code="bad_max_events") from e
        if max_events < 1 or max_events > 1000:
            raise ValidationError("max_events must be between 1 and 1000", code="bad_max_events")

    generator = stream_tenant_events(
        tenant_id,
        tenant_slug=tenant_slug,
        once=once,
        max_events=max_events,
    )
    db.session.remove()
    return Response(
        stream_with_context(generator),
        mimetype="text/event-stream",
        headers={
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache, no-store",
            "X-Accel-Buffering": "no",
        },
    )


@dispatch_bp.get("/board")
@login_required
@require_roles("admin", "supervisor", "tech", "readonly")
def get_dispatch_board():
    """Unified live dispatcher board payload."""
    now = datetime.now(UTC)
    viewer_crew_ids: set[int] | None = (
        None if (user_roles(current_user) & {"admin", "supervisor", "readonly"}) else user_crew_ids(current_user)
    )

    crews = list(db.session.scalars(select(Crew).where(Crew.is_active.is_(True)).order_by(Crew.name)).all())
    hydrated_crews = _hydrate_dispatch_crews(crews, viewer_crew_ids=viewer_crew_ids)
    crew_name_by_id = {c["id"]: c["name"] for c in hydrated_crews}

    # Incoming queue: new & triaged service requests
    srs = list(db.session.scalars(select(ServiceRequest).where(ServiceRequest.status.in_(("new", "triaged")))).all())
    sr_ids = [s.id for s in srs]
    notif_counts: dict[int, int] = {}
    if sr_ids:
        count_rows = db.session.execute(
            select(CallerNotificationLog.service_request_id, func.count(CallerNotificationLog.id))
            .where(CallerNotificationLog.service_request_id.in_(sr_ids))
            .group_by(CallerNotificationLog.service_request_id)
        ).all()
        notif_counts = {sid: int(cnt) for sid, cnt in count_rows}

    queue_entries: list[tuple[tuple[int, float, datetime], dict[str, Any]]] = []
    sla_at_risk = 0
    sla_breached = 0
    queue_emergency = 0
    queue_high = 0
    for sr in srs:
        sr_loc = wkb_to_geojson(sr.location)
        sla = compute_sla_status(sr.priority, sr.reported_at or sr.created_at, now=now)
        if sla["sla_state"] == "at_risk":
            sla_at_risk += 1
        elif sla["sla_state"] == "breached":
            sla_breached += 1
        if sr.priority == "emergency":
            queue_emergency += 1
        elif sr.priority == "high":
            queue_high += 1

        ranked = rank_nearest_crews(sr_loc, hydrated_crews)[:3]
        nearest = [
            NearestCrewRead(
                crew_id=rc["id"],
                crew_name=rc["name"],
                dispatch_status=rc["dispatch_status"],
                distance_km=rc["distance_km"],
                equipment_kits=list(rc.get("equipment_kits") or []),
            )
            for rc in ranked
        ]
        item = IncomingQueueItemRead(
            id=sr.id,
            sr_number=sr.sr_number,
            category=sr.category,
            domain=sr.domain,
            status=sr.status,
            priority=sr.priority,
            reported_at=sr.reported_at,
            created_at=sr.created_at,
            caller_name=sr.caller_name,
            caller_phone=sr.caller_phone,
            caller_email=sr.caller_email,
            reported_address=sr.reported_address,
            address_override=sr.address_override,
            description=sr.description,
            asset_uid=sr.asset_obj.asset_uid if sr.asset_obj else None,
            location=sr_loc,
            sla=SlaStatusRead.model_validate(sla),
            nearest_crews=nearest,
            notifications_count=notif_counts.get(sr.id, 0),
        )
        sort_key = (
            PRIORITY_RANK.get(sr.priority, 9),
            float(sla["remaining_minutes"]),
            sr.reported_at,
        )
        queue_entries.append((sort_key, item.model_dump(mode="json")))

    queue_entries.sort(key=lambda pair: pair[0])
    incoming_queue = [entry for _, entry in queue_entries]

    # Active work orders (enforcing per-user visibility for tech role)
    wo_rows = list(
        db.session.scalars(
            select(WorkOrder)
            .where(
                WorkOrder.status.in_(("open", "assigned", "in_progress", "on_hold")),
                visible_work_order_clause(current_user),
            )
            .order_by(WorkOrder.created_at.desc())
            .limit(100)
        ).all()
    )
    visible_wos = [wo for wo in wo_rows if can_view_work_order(current_user, wo, crew_ids=viewer_crew_ids)]
    assignee_ids = {wo.assigned_to for wo in visible_wos if wo.assigned_to is not None}
    assignee_names: dict[int, str] = {}
    if assignee_ids:
        u_rows = db.session.execute(
            select(User.id, User.full_name).where(
                User.id.in_(assignee_ids),
                User.tenant_id == current_user.tenant_id,
            )
        ).all()
        assignee_names = {uid: name for uid, name in u_rows}

    active_work_orders: list[dict[str, Any]] = []
    for wo in sorted(
        visible_wos,
        key=lambda w: (PRIORITY_RANK.get(w.priority, 9), -(w.created_at.timestamp())),
    ):
        addr = wo.address_override or (wo.asset_obj.address_cached if wo.asset_obj else None)
        active_work_orders.append(
            ActiveWorkOrderRead(
                id=wo.id,
                wo_number=wo.wo_number,
                title=wo.title,
                category=wo.category,
                priority=wo.priority,
                status=wo.status,
                crew_id=wo.crew_id,
                crew_name=crew_name_by_id.get(wo.crew_id) if wo.crew_id is not None else None,
                assigned_to=wo.assigned_to,
                assigned_to_name=assignee_names.get(wo.assigned_to) if wo.assigned_to is not None else None,
                service_request_id=wo.service_request_id,
                address=addr,
                location=wkb_to_geojson(wo.location),
                due_by=wo.due_by,
                started_at=wo.started_at,
                created_at=wo.created_at,
            ).model_dump(mode="json")
        )

    # Recent handoff & on-call escalation logs
    handoff_rows = list(
        db.session.scalars(
            select(DispatchHandoffLog)
            .order_by(DispatchHandoffLog.created_at.desc(), DispatchHandoffLog.id.desc())
            .limit(50)
        ).all()
    )
    handoff_logs = _hydrate_handoffs(handoff_rows, viewer_crew_ids=viewer_crew_ids)

    unack_handoffs = sum(1 for h in handoff_rows if h.acknowledged_at is None and h.entry_type == "shift_handoff")
    unack_escalations = sum(
        1 for h in handoff_rows if h.acknowledged_at is None and h.entry_type == "on_call_escalation"
    )

    summary = DispatchBoardSummary(
        crews_total=len(hydrated_crews),
        crews_available=sum(1 for c in hydrated_crews if c["dispatch_status"] == "available"),
        crews_en_route=sum(1 for c in hydrated_crews if c["dispatch_status"] == "en_route"),
        crews_on_site=sum(1 for c in hydrated_crews if c["dispatch_status"] == "on_site"),
        crews_out_of_service=sum(1 for c in hydrated_crews if c["dispatch_status"] == "out_of_service"),
        queue_total=len(incoming_queue),
        queue_emergency=queue_emergency,
        queue_high=queue_high,
        sla_at_risk=sla_at_risk,
        sla_breached=sla_breached,
        active_work_orders_total=len(active_work_orders),
        unacknowledged_handoffs=unack_handoffs,
        unacknowledged_escalations=unack_escalations,
    )

    board = DispatchBoardRead(
        crews=[CrewDispatchRead.model_validate(c) for c in hydrated_crews],
        incoming_queue=[IncomingQueueItemRead.model_validate(q) for q in incoming_queue],
        active_work_orders=[ActiveWorkOrderRead.model_validate(w) for w in active_work_orders],
        handoff_logs=[DispatchHandoffRead.model_validate(h) for h in handoff_logs],
        summary=summary,
    )
    return jsonify(board.model_dump(mode="json"))


@dispatch_bp.patch("/crews/<int:crew_id>/status")
@login_required
@require_roles("admin", "supervisor", "tech")
def update_crew_dispatch_status(crew_id: int):
    """Update live crew dispatch status, equipment kits, GPS point, or active work order."""
    crew = db.session.scalar(select(Crew).where(Crew.id == crew_id))
    if crew is None:
        raise NotFoundError(f"crew {crew_id} not found")

    caller_crew_ids: set[int] | None = None
    if not is_supervisor_or_admin(current_user):
        caller_crew_ids = user_crew_ids(current_user)
        if crew.id not in caller_crew_ids:
            raise ForbiddenError(
                "you can only update dispatch status for a crew you belong to",
                code="crew_forbidden",
            )

    data = _validate(CrewDispatchStatusUpdate, request.get_json(silent=True) or {})
    fields = data.model_fields_set

    before = {
        "dispatch_status": crew.dispatch_status,
        "equipment_kits": list(crew.equipment_kits or []),
        "current_location": wkb_to_geojson(crew.current_location),
        "active_work_order_id": crew.active_work_order_id,
    }

    if "dispatch_status" in fields and data.dispatch_status is not None:
        crew.dispatch_status = data.dispatch_status

    if "equipment_kits" in fields and data.equipment_kits is not None:
        crew.equipment_kits = list(data.equipment_kits)

    if "location" in fields:
        crew.current_location = geojson_to_wkb(data.location.model_dump()) if data.location is not None else None

    if "active_work_order_id" in fields:
        if data.active_work_order_id is not None:
            wo = db.session.scalar(
                select(WorkOrder)
                .options(noload(WorkOrder.asset_obj))
                .where(
                    WorkOrder.id == data.active_work_order_id,
                    WorkOrder.tenant_id == current_user.tenant_id,
                )
            )
            if wo is None:
                raise ValidationError(
                    f"work order {data.active_work_order_id} not found",
                    code="unknown_work_order",
                )
            if not can_view_work_order(current_user, wo, crew_ids=caller_crew_ids):
                raise ForbiddenError(
                    f"work order {data.active_work_order_id} is not accessible to your role",
                    code="work_order_forbidden",
                )
        crew.active_work_order_id = data.active_work_order_id

    crew.status_updated_at = datetime.now(UTC)

    after = {
        "dispatch_status": crew.dispatch_status,
        "equipment_kits": list(crew.equipment_kits or []),
        "current_location": wkb_to_geojson(crew.current_location),
        "active_work_order_id": crew.active_work_order_id,
    }
    emit_event(
        action="crew.status_updated",
        entity_type="Crew",
        entity_id=str(crew.id),
        tenant_id=crew.tenant_id,
        before=before,
        after=after,
    )
    db.session.commit()
    db.session.refresh(crew)

    payload = _hydrate_dispatch_crews([crew], viewer_crew_ids=caller_crew_ids)[0]
    publish_tenant_event(crew.tenant_id, "crew.status_updated", payload)
    return jsonify(payload)


@dispatch_bp.post("/queue/<string:sr_number>/assign-nearest")
@login_required
@require_roles("admin", "supervisor")
def assign_nearest_crew(sr_number: str):
    """1-click nearest-crew (or specified crew) assignment from the incoming queue."""
    data = _validate(AssignNearestCrewRequest, request.get_json(silent=True) or {})
    sr = _get_sr_by_number(sr_number, for_update=True)

    if sr.status in {"closed", "duplicate"}:
        raise ConflictError(
            f"cannot dispatch a {sr.status} service request",
            code="bad_status_for_dispatch",
        )
    if sr.status == "dispatched":
        raise ConflictError(
            f"service request already dispatched (work order {sr.work_order_id})",
            code="already_dispatched",
        )

    crew: Crew | None = None
    if data.crew_id is not None:
        crew = db.session.scalar(
            select(Crew).where(
                Crew.id == data.crew_id,
                Crew.tenant_id == current_user.tenant_id,
            )
        )
        if crew is None:
            raise ValidationError(f"crew {data.crew_id} not found", code="unknown_crew")
        if not crew.is_active:
            raise ConflictError(f"crew {crew.name!r} is inactive", code="inactive_crew")
    else:
        active_crews = list(
            db.session.scalars(select(Crew).where(Crew.is_active.is_(True), Crew.dispatch_status == "available")).all()
        )
        if not active_crews:
            raise ConflictError("no available crews to assign", code="no_available_crew")
        crew_by_id = {c.id: c for c in active_crews}
        sr_loc = wkb_to_geojson(sr.location)
        ranked = rank_nearest_crews(
            sr_loc,
            [
                {
                    "id": c.id,
                    "name": c.name,
                    "dispatch_status": c.dispatch_status,
                    "current_location": wkb_to_geojson(c.current_location),
                }
                for c in active_crews
            ],
        )
        crew = crew_by_id[ranked[0]["id"]]

    # Verify crew lead belongs to current tenant (defense-in-depth).
    assigned_to: int | None = None
    if crew.lead_user_id is not None:
        lead_ok = db.session.scalar(
            select(User.id).where(
                User.id == crew.lead_user_id,
                User.tenant_id == current_user.tenant_id,
            )
        )
        assigned_to = lead_ok

    address = sr.address_override or sr.reported_address
    category = data.category or default_wo_category_for_sr(sr.category)
    priority = data.priority or sr.priority
    title = (data.title or "").strip() or default_wo_title_for_sr(sr.sr_number, sr.category, address)

    wo_number = next_wo_number(current_user.tenant_id)
    last_error: IntegrityError | None = None
    wo: WorkOrder | None = None
    now = datetime.now(UTC)

    for _attempt in range(3):
        try:
            with db.session.begin_nested():
                wo = WorkOrder(
                    tenant_id=current_user.tenant_id,
                    wo_number=wo_number,
                    type="reactive",
                    category=category,
                    priority=priority,
                    status="assigned",
                    title=title,
                    description=sr.description,
                    asset_id=sr.asset_id,
                    location=sr.location,
                    address_override=sr.address_override,
                    reported_by=current_user.id,
                    assigned_to=assigned_to,
                    crew_id=crew.id,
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
                            created_at=now,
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

    prev_sr_status = sr.status
    prev_crew_status = crew.dispatch_status

    sr.status = "dispatched"
    sr.work_order_id = wo.id

    if data.auto_set_en_route:
        crew.dispatch_status = "en_route"
    crew.active_work_order_id = wo.id
    crew.status_updated_at = now

    emit_event(
        action="dispatch.assigned",
        entity_type="ServiceRequest",
        entity_id=str(sr.id),
        tenant_id=sr.tenant_id,
        before={"sr_status": prev_sr_status, "crew_status": prev_crew_status},
        after={
            "sr_status": sr.status,
            "wo_number": wo.wo_number,
            "crew_id": crew.id,
            "crew_status": crew.dispatch_status,
        },
    )
    db.session.commit()
    db.session.refresh(wo)
    db.session.refresh(sr)
    db.session.refresh(crew)

    if wo.assigned_to is not None:
        notify_work_order_assigned(work_order=wo, assignee_id=wo.assigned_to)

    crew_payload = _hydrate_dispatch_crews([crew])[0]
    wo_payload = {
        "id": wo.id,
        "wo_number": wo.wo_number,
        "title": wo.title,
        "category": wo.category,
        "priority": wo.priority,
        "status": wo.status,
        "crew_id": wo.crew_id,
        "assigned_to": wo.assigned_to,
        "service_request_id": wo.service_request_id,
        "location": wkb_to_geojson(wo.location),
        "created_at": wo.created_at.isoformat(),
    }
    sr_payload = {
        "id": sr.id,
        "sr_number": sr.sr_number,
        "status": sr.status,
        "priority": sr.priority,
        "category": sr.category,
        "work_order_id": sr.work_order_id,
        "work_order_number": wo.wo_number,
        "reported_address": sr.reported_address,
        "address_override": sr.address_override,
        "location": wkb_to_geojson(sr.location),
    }

    publish_tenant_event(
        sr.tenant_id,
        "dispatch.assigned",
        {
            "sr_number": sr.sr_number,
            "wo_number": wo.wo_number,
            "crew_id": crew.id,
            "crew_name": crew.name,
            "dispatch_status": crew.dispatch_status,
            "priority": wo.priority,
        },
    )
    return jsonify({"work_order": wo_payload, "service_request": sr_payload, "crew": crew_payload}), 201


@dispatch_bp.get("/caller-templates")
@login_required
def get_caller_templates():
    """Return available resident SMS/email notification templates."""
    items = [CallerTemplateRead.model_validate(t).model_dump(mode="json") for t in list_caller_templates()]
    tenant_slug = db.session.scalar(select(Tenant.slug).where(Tenant.id == current_user.tenant_id))
    return jsonify({"items": items, "sms_enabled": is_sms_enabled_for_tenant(tenant_slug)})


@dispatch_bp.get("/service-requests/<string:sr_number>/notifications")
@login_required
def list_sr_caller_notifications(sr_number: str):
    """List resident SMS/email notifications sent for a service request."""
    sr = _get_sr_by_number(sr_number)
    rows = list(
        db.session.scalars(
            select(CallerNotificationLog)
            .where(CallerNotificationLog.service_request_id == sr.id)
            .order_by(CallerNotificationLog.sent_at.desc(), CallerNotificationLog.id.desc())
        ).all()
    )
    return jsonify({"items": _hydrate_notifications(rows, sr.sr_number)})


@dispatch_bp.post("/service-requests/<string:sr_number>/notify-caller")
@login_required
@require_roles("admin", "supervisor")
def notify_sr_caller(sr_number: str):
    """Send and log a templated SMS or email status update to a resident caller."""
    sr = _get_sr_by_number(sr_number)
    data = _validate(CallerNotifyRequest, request.get_json(silent=True) or {})

    recipient = (data.recipient or "").strip()
    if not recipient:
        recipient = (sr.caller_email or "").strip() if data.channel == "email" else (sr.caller_phone or "").strip()
    if not recipient:
        raise ValidationError(
            f"no {data.channel} recipient provided or recorded on {sr.sr_number}",
            code="missing_recipient",
        )
    if "\r" in recipient or "\n" in recipient:
        raise ValidationError("recipient must not contain line breaks", code="bad_recipient")
    if data.channel == "email" and "@" not in recipient:
        raise ValidationError("email recipient must be a valid email address", code="bad_recipient")

    crew_name = (data.crew_name or "").strip() or None
    if crew_name is None and sr.work_order_id is not None:
        wo_crew_id = db.session.scalar(
            select(WorkOrder.crew_id).where(
                WorkOrder.id == sr.work_order_id,
                WorkOrder.tenant_id == current_user.tenant_id,
            )
        )
        if wo_crew_id is not None:
            crew_name = db.session.scalar(
                select(Crew.name).where(
                    Crew.id == wo_crew_id,
                    Crew.tenant_id == current_user.tenant_id,
                )
            )

    address = sr.address_override or sr.reported_address or "your location"
    rendered = render_caller_template(
        data.template_code,
        {
            "sr_number": sr.sr_number,
            "caller_name": sr.caller_name or "Resident",
            "address": address,
            "crew_name": crew_name or "Our field crew",
            "eta_minutes": data.eta_minutes,
        },
        channel=data.channel,
    )

    subject = (data.subject or "").strip() or (rendered["subject"] if data.channel == "email" else None)
    body = (data.body or "").strip() or rendered["body"]
    if not body:
        raise ValidationError("notification body must not be blank", code="empty_body")

    delivery_status = "sent"
    if data.channel == "email":
        try:
            send_caller_update_email(
                to=recipient,
                subject=subject or f"Update on {sr.sr_number}",
                body=body,
            )
        except Exception:
            logger.warning(
                "caller email failed sr=%s recipient=%s",
                sr.sr_number,
                recipient,
                exc_info=True,
            )
            delivery_status = "failed"
    else:
        tenant_slug = db.session.scalar(select(Tenant.slug).where(Tenant.id == current_user.tenant_id))
        if not is_sms_enabled_for_tenant(tenant_slug):
            raise ValidationError(
                "SMS delivery is not configured for this utility; use email notification",
                code="sms_not_configured",
            )
        try:
            send_caller_update_sms(to=recipient, body=body, tenant_slug=tenant_slug)
        except Exception:
            logger.warning(
                "caller sms failed sr=%s recipient=%s",
                sr.sr_number,
                recipient,
                exc_info=True,
            )
            delivery_status = "failed"

    now = datetime.now(UTC)
    log_row = CallerNotificationLog(
        tenant_id=current_user.tenant_id,
        service_request_id=sr.id,
        channel=data.channel,
        template_code=data.template_code,
        recipient=recipient,
        subject=subject,
        body=body,
        status=delivery_status,
        sent_by=current_user.id,
        sent_at=now,
    )
    db.session.add(log_row)
    db.session.flush()

    emit_event(
        action="dispatch.caller_notified",
        entity_type="ServiceRequest",
        entity_id=str(sr.id),
        tenant_id=sr.tenant_id,
        after={
            "notification_id": log_row.id,
            "channel": log_row.channel,
            "template_code": log_row.template_code,
            "status": log_row.status,
        },
    )
    db.session.commit()
    db.session.refresh(log_row)

    payload = _hydrate_notifications([log_row], sr.sr_number)[0]
    publish_tenant_event(
        sr.tenant_id,
        "caller.notified",
        {
            "sr_number": sr.sr_number,
            "notification_id": log_row.id,
            "channel": log_row.channel,
            "template_code": log_row.template_code,
            "status": log_row.status,
        },
    )
    return jsonify(payload), 201


@dispatch_bp.get("/handoffs")
@login_required
def list_dispatch_handoffs():
    """List shift handoff and after-hours on-call escalation entries."""
    limit = min(200, max(1, request.args.get("limit", 50, type=int)))
    stmt = select(DispatchHandoffLog)

    entry_type = request.args.get("entry_type")
    if entry_type:
        stmt = stmt.where(DispatchHandoffLog.entry_type == entry_type)

    severity = request.args.get("severity")
    if severity:
        stmt = stmt.where(DispatchHandoffLog.severity == severity)

    unack = request.args.get("unacknowledged", "").strip().lower()
    if unack in {"1", "true", "yes"}:
        stmt = stmt.where(DispatchHandoffLog.acknowledged_at.is_(None))

    rows = list(
        db.session.scalars(
            stmt.order_by(DispatchHandoffLog.created_at.desc(), DispatchHandoffLog.id.desc()).limit(limit)
        ).all()
    )
    return jsonify({"items": _hydrate_handoffs(rows)})


@dispatch_bp.post("/handoffs")
@login_required
@require_roles("admin", "supervisor", "tech")
def create_dispatch_handoff():
    """Create a shift handoff or after-hours on-call escalation log entry."""
    data = _validate(DispatchHandoffCreate, request.get_json(silent=True) or {})

    on_call_user_id: int | None = None
    if data.on_call_user_id is not None:
        found_user = db.session.scalar(
            select(User.id).where(
                User.id == data.on_call_user_id,
                User.tenant_id == current_user.tenant_id,
            )
        )
        if found_user is None:
            raise ValidationError(
                f"on_call_user_id {data.on_call_user_id} not found",
                code="unknown_on_call_user",
            )
        on_call_user_id = found_user

    service_request_id: int | None = None
    if data.sr_number:
        sr_num = data.sr_number.strip()
        found_sr = db.session.scalar(
            select(ServiceRequest.id).where(
                ServiceRequest.sr_number == sr_num,
                ServiceRequest.tenant_id == current_user.tenant_id,
            )
        )
        if found_sr is None:
            raise ValidationError(
                f"service request {sr_num} not found",
                code="unknown_service_request",
            )
        service_request_id = found_sr

    work_order_id: int | None = None
    if data.wo_number:
        wo_num = data.wo_number.strip()
        found_wo = db.session.scalar(
            select(WorkOrder.id).where(
                WorkOrder.wo_number == wo_num,
                WorkOrder.tenant_id == current_user.tenant_id,
            )
        )
        if found_wo is None:
            raise ValidationError(
                f"work order {wo_num} not found",
                code="unknown_work_order",
            )
        work_order_id = found_wo

    entry = DispatchHandoffLog(
        tenant_id=current_user.tenant_id,
        entry_type=data.entry_type,
        shift_label=(data.shift_label or "").strip() or None,
        severity=data.severity,
        summary=data.summary,
        on_call_user_id=on_call_user_id,
        service_request_id=service_request_id,
        work_order_id=work_order_id,
        created_by=current_user.id,
        meta=dict(data.meta or {}),
    )
    db.session.add(entry)
    db.session.flush()

    emit_event(
        action="dispatch.handoff",
        entity_type="DispatchHandoffLog",
        entity_id=str(entry.id),
        tenant_id=entry.tenant_id,
        after={
            "entry_type": entry.entry_type,
            "severity": entry.severity,
            "on_call_user_id": entry.on_call_user_id,
            "service_request_id": entry.service_request_id,
            "work_order_id": entry.work_order_id,
        },
    )
    db.session.commit()
    db.session.refresh(entry)

    payload = _hydrate_handoffs([entry])[0]
    publish_tenant_event(entry.tenant_id, "handoff.created", payload)
    return jsonify(payload), 201


@dispatch_bp.post("/handoffs/<int:handoff_id>/ack")
@login_required
@require_roles("admin", "supervisor")
def acknowledge_dispatch_handoff(handoff_id: int):
    """Acknowledge a shift handoff or after-hours on-call escalation entry."""
    entry = db.session.scalar(select(DispatchHandoffLog).where(DispatchHandoffLog.id == handoff_id))
    if entry is None:
        raise NotFoundError(f"handoff entry {handoff_id} not found")

    if entry.acknowledged_at is None:
        entry.acknowledged_at = datetime.now(UTC)
        entry.acknowledged_by = current_user.id
        emit_event(
            action="dispatch.handoff_ack",
            entity_type="DispatchHandoffLog",
            entity_id=str(entry.id),
            tenant_id=entry.tenant_id,
            before={"acknowledged_at": None, "acknowledged_by": None},
            after={
                "acknowledged_at": entry.acknowledged_at.isoformat(),
                "acknowledged_by": entry.acknowledged_by,
            },
        )
        db.session.commit()
        db.session.refresh(entry)

        payload = _hydrate_handoffs([entry])[0]
        publish_tenant_event(entry.tenant_id, "handoff.acknowledged", payload)
        return jsonify(payload)

    return jsonify(_hydrate_handoffs([entry])[0])
