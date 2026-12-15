"""Recurring-schedule helpers.

`tick(now)` walks every active schedule for the current tenant context whose
`next_run_at <= now`, instantiates the configured WorkOrder or Inspection
from the `spec` JSONB, stamps `schedule_id` on the new instance so the UI
can render a "Recurring" badge, and advances `next_run_at` to the next
rrule occurrence after `now`.

Validation note: we accept any rrule string that `dateutil.rrule.rrulestr`
will parse, which covers RFC 5545 RRULE syntax. We don't accept full VCALENDAR
blocks — keeps the schedule editor simple.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

from dateutil.rrule import rrulestr
from sqlalchemy import func, select

from app.errors import ValidationError
from app.extensions import db
from app.models import (
    Asset,
    Crew,
    Inspection,
    Schedule,
    ServiceArea,
    User,
    WorkOrder,
    WorkOrderAsset,
    WorkOrderTask,
    WoTemplate,
)
from app.services.inspection_number import next_inspection_number
from app.services.wo_number import next_wo_number

logger = logging.getLogger(__name__)

MAX_SCHEDULE_ROUTE_STOPS = 200


def _verify_tenant_ref(
    model: type[Any],
    row_id: Any,
    tenant_id: int,
    *,
    cross_tenant: bool = False,
) -> int | None:
    """Return `int(row_id)` only if a row with that id exists in `tenant_id`."""
    if row_id is None or isinstance(row_id, bool):
        return None
    try:
        int_id = int(row_id)
    except (TypeError, ValueError):
        return None
    stmt = select(model.id).where(model.id == int_id, model.tenant_id == tenant_id)
    if cross_tenant:
        # justified: CLI cron runs cross-tenant; query explicitly scopes by schedule.tenant_id
        stmt = stmt.execution_options(skip_tenant_filter=True)
    found = db.session.scalar(stmt)
    if found is None:
        logger.warning(
            "ignoring out-of-tenant or missing %s id=%s for tenant %s",
            model.__name__,
            int_id,
            tenant_id,
        )
    return found


def parse_rrule(rule: str, *, dtstart: datetime | None = None):
    """Validate + parse an RRULE string. Raises ValidationError on bad input."""
    try:
        anchor = dtstart or datetime.now(UTC)
        return rrulestr(rule, dtstart=anchor)
    except (ValueError, TypeError) as e:
        raise ValidationError(f"invalid rrule: {e}", code="bad_rrule") from e


def next_occurrence_after(rule: str, after: datetime) -> datetime | None:
    """Return the first occurrence strictly after `after`, or None if the
    rrule has no more occurrences (UNTIL / COUNT exhausted)."""
    parsed = parse_rrule(rule, dtstart=after)
    nxt = parsed.after(after, inc=False)
    return nxt


def _resolve_scope_asset_ids(schedule: Schedule, spec: dict[str, Any], *, cross_tenant: bool = False) -> list[int]:
    """Resolve matching active assets for class-wide / service-area recurring PM
    schedules (SPEC §3.10). Returns an ordered list of up to MAX_SCHEDULE_ROUTE_STOPS
    asset IDs scoped strictly to `schedule.tenant_id`."""
    class_code = spec.get("asset_class_code")
    raw_area_id = spec.get("service_area_id")
    if not class_code and raw_area_id is None:
        return []

    area_id = _verify_tenant_ref(ServiceArea, raw_area_id, schedule.tenant_id, cross_tenant=cross_tenant)
    if raw_area_id is not None and area_id is None:
        return []

    stmt = select(Asset.id).where(
        Asset.tenant_id == schedule.tenant_id,
        Asset.status == "active",
        Asset.deleted_at.is_(None),
    )
    if isinstance(class_code, str) and class_code.strip():
        stmt = stmt.where(Asset.class_code == class_code.strip())
    if area_id is not None:
        stmt = stmt.join(ServiceArea, func.ST_Intersects(ServiceArea.geom, Asset.geom)).where(
            ServiceArea.id == area_id,
            ServiceArea.tenant_id == schedule.tenant_id,
            ServiceArea.deleted_at.is_(None),
        )
    stmt = stmt.order_by(Asset.asset_uid).limit(MAX_SCHEDULE_ROUTE_STOPS)
    if cross_tenant:
        # justified: CLI cron runs cross-tenant; query explicitly scopes Asset and ServiceArea by schedule.tenant_id
        stmt = stmt.execution_options(skip_tenant_filter=True)
    return list(db.session.scalars(stmt).all())


def _instantiate_work_order(schedule: Schedule, now: datetime, *, cross_tenant: bool = False) -> WorkOrder:
    spec = schedule.spec or {}

    # If the schedule references a WO template, pull category/priority
    # defaults from it and copy over the task checklist. Without this
    # every recurring flushing WO came out with zero sub-tasks even
    # though the template had a five-step checklist. WO-P1-3.
    template = None
    template_id = spec.get("template_id")
    if template_id is not None and not isinstance(template_id, bool):
        try:
            tid = int(template_id)
        except (TypeError, ValueError):
            tid = None
        if tid is not None:
            tpl_stmt = select(WoTemplate).where(
                WoTemplate.id == tid,
                WoTemplate.tenant_id == schedule.tenant_id,
            )
            if cross_tenant:
                # justified: CLI cron runs cross-tenant; query explicitly scopes WoTemplate by schedule.tenant_id
                tpl_stmt = tpl_stmt.execution_options(skip_tenant_filter=True)
            template = db.session.scalar(tpl_stmt)

    assigned_to = _verify_tenant_ref(User, spec.get("assigned_to"), schedule.tenant_id, cross_tenant=cross_tenant)
    crew_id = _verify_tenant_ref(Crew, spec.get("crew_id"), schedule.tenant_id, cross_tenant=cross_tenant)

    route_asset_ids: list[int] = []
    if schedule.asset_id is not None:
        route_asset_ids = [schedule.asset_id]
    else:
        route_asset_ids = _resolve_scope_asset_ids(schedule, spec, cross_tenant=cross_tenant)
    primary_asset_id = route_asset_ids[0] if route_asset_ids else None

    wo_number = next_wo_number(tenant_id=schedule.tenant_id)
    wo = WorkOrder(
        tenant_id=schedule.tenant_id,
        wo_number=wo_number,
        type=spec.get("type", "planned"),
        category=spec.get("category") or (template.category if template else "other"),
        priority=spec.get("priority") or (template.default_priority if template else "normal"),
        status="open",
        title=spec.get("title") or schedule.name,
        description=spec.get("description") or (template.instructions if template else None),
        asset_id=primary_asset_id,
        scheduled_for=now,
        due_by=spec.get("due_by"),
        assigned_to=assigned_to,
        crew_id=crew_id,
        attrs=spec.get("attrs", {}),
        template_id=template.id if template else None,
        schedule_id=schedule.id,
        reported_by=schedule.created_by,
    )
    db.session.add(wo)
    db.session.flush()

    for idx, aid in enumerate(route_asset_ids, start=1):
        db.session.add(
            WorkOrderAsset(
                work_order_id=wo.id,
                asset_id=aid,
                tenant_id=wo.tenant_id,
                role="primary" if idx == 1 else "affected",
                sequence=idx,
                created_at=now,
            )
        )

    if template and template.task_template:
        for idx, task_def in enumerate(template.task_template):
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

    return wo


def _instantiate_inspection(schedule: Schedule, now: datetime, *, cross_tenant: bool = False) -> Inspection:
    spec = schedule.spec or {}
    kind = spec.get("kind") or "manhole"
    # Validate the per-kind data shape with the same logic the API uses.
    # Without this a schedule with junk in spec.data persists invalid
    # rows that fail later when a user opens or edits them. INS-P1-2.
    from app.api.inspections import _normalize_data

    raw_data = spec.get("data", {})
    try:
        validated_data = _normalize_data(kind, raw_data) if raw_data else {}
    except Exception as exc:
        # Fail loud: the schedule's spec is broken and every tick will
        # re-fail. Caller catches and rolls back this schedule's savepoint so
        # other schedules continue.
        raise ValidationError(
            f"schedule {schedule.id} spec.data fails validation for kind={kind!r}: {exc}",
            code="bad_schedule_spec",
        ) from exc

    performed_by = _verify_tenant_ref(User, spec.get("performed_by"), schedule.tenant_id, cross_tenant=cross_tenant)

    n = next_inspection_number(tenant_id=schedule.tenant_id)
    ins = Inspection(
        tenant_id=schedule.tenant_id,
        inspection_number=n,
        kind=kind,
        asset_id=schedule.asset_id,
        performed_at=now,
        performed_by=performed_by,
        data=validated_data,
        notes=spec.get("notes"),
        schedule_id=schedule.id,
    )
    db.session.add(ins)
    db.session.flush()
    return ins


def tick(
    now: datetime | None = None,
    *,
    tenant_id: int | None = None,
) -> dict[str, Any]:
    """Process due schedules.

    - HTTP callers MUST pass `tenant_id=current_user.tenant_id` so only that
      tenant's schedules are queried and instantiated.
    - The CLI cron entry-point passes `tenant_id=None` to process due
      schedules across all tenants while scoping every child query by
      `schedule.tenant_id`.
    """
    when = now or datetime.now(UTC)
    cross_tenant = tenant_id is None

    stmt = (
        select(Schedule)
        .where(
            Schedule.active.is_(True),
            Schedule.deleted_at.is_(None),
            Schedule.next_run_at.is_not(None),
            Schedule.next_run_at <= when,
        )
        .order_by(Schedule.id)
        .with_for_update(skip_locked=True)
    )
    if tenant_id is not None:
        stmt = stmt.where(Schedule.tenant_id == tenant_id)
    else:
        # justified: CLI cron processes due schedules across all tenants, scoping child queries by schedule.tenant_id
        stmt = stmt.execution_options(skip_tenant_filter=True)

    rows = db.session.scalars(stmt).all()

    instances: list[str] = []
    fired = 0
    for s in rows:
        try:
            with db.session.begin_nested():
                if s.kind == "work_order":
                    wo = _instantiate_work_order(s, when, cross_tenant=cross_tenant)
                    instance_num = wo.wo_number
                elif s.kind == "inspection":
                    ins = _instantiate_inspection(s, when, cross_tenant=cross_tenant)
                    instance_num = ins.inspection_number
                else:
                    logger.warning("schedule %s has unknown kind=%r — skipping", s.id, s.kind)
                    continue

                s.last_run_at = when
                try:
                    s.next_run_at = next_occurrence_after(s.rrule, when)
                except ValidationError:
                    # An rrule that no longer parses shouldn't kill the tick
                    # for other schedules — disable this one and surface in the log.
                    logger.exception("schedule %s rrule failed to parse; deactivating", s.id)
                    s.active = False
                    s.next_run_at = None
                db.session.flush()
            instances.append(instance_num)
            fired += 1
        except Exception:
            logger.exception("schedule %s tick failed", s.id)
            continue

    db.session.commit()
    return {
        "fired": fired,
        "schedules_processed": len(rows),
        "instances": instances,
    }
