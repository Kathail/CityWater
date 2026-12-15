"""Field operations services: operator shift profiles, daily WO lookup, and SR auto-attach."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.attributes import flag_modified

from app.errors import ConflictError, ValidationError
from app.extensions import db
from app.models import Crew, CrewMember, ServiceRequest, User, WorkOrder, WorkOrderAsset
from app.schemas.field_ops import ShiftProfileRead, ShiftProfileUpdate
from app.services.audit import emit_event
from app.services.wo_number import next_wo_number

ACTIVE_DAILY_WO_STATUSES: tuple[str, ...] = ("open", "assigned", "in_progress")

_DOMAIN_COMPATIBLE_WO_CATEGORIES: dict[str, frozenset[str]] = {
    "water": frozenset(
        {"main_break", "flushing", "valve_exercise", "inspection", "investigation", "repair", "install"}
    ),
    "sewer": frozenset({"cleaning", "inspection", "investigation", "repair", "install"}),
    "storm": frozenset({"cleaning", "inspection", "investigation", "repair", "install"}),
}

_SR_CATEGORY_TO_WO_CATEGORY: dict[str, str] = {
    "low_pressure": "investigation",
    "no_water": "main_break",
    "sewer_backup": "cleaning",
    "flooding": "investigation",
    "odour": "investigation",
    "damaged_asset": "repair",
    "discoloured_water": "flushing",
    "water_quality": "investigation",
    "other": "other",
}


def effective_vehicle(
    profile: Mapping[str, Any] | None,
    *,
    on_date: date | None = None,
) -> tuple[str | None, bool]:
    """Return `(active_vehicle, using_spare_vehicle)` for `on_date` (defaults to today UTC)."""
    data = profile or {}
    target_date = (on_date or datetime.now(UTC).date()).isoformat()
    spare = (data.get("spare_vehicle") or "").strip() or None
    spare_date = (data.get("spare_vehicle_date") or "").strip() or None
    assigned = (data.get("assigned_vehicle") or "").strip() or None

    if spare and spare_date == target_date:
        return spare, True
    return assigned, False


def resolve_shift_profile(user: User, *, on_date: date | None = None) -> dict[str, Any]:
    """Build the normalized shift profile response payload for `user`."""
    raw = user.shift_profile if isinstance(user.shift_profile, dict) else {}
    home_crew_id = raw.get("home_crew_id")
    home_crew_name: str | None = None
    if isinstance(home_crew_id, int):
        crew = db.session.scalar(
            select(Crew).where(
                Crew.id == home_crew_id,
                Crew.tenant_id == user.tenant_id,
            )
        )
        if crew is not None:
            home_crew_name = crew.name
        else:
            home_crew_id = None

    active_vehicle, using_spare = effective_vehicle(raw, on_date=on_date)
    shift_pattern = raw.get("shift_pattern")
    if shift_pattern not in {"day", "afternoon", "night", "on_call"}:
        shift_pattern = "day"

    payload = ShiftProfileRead(
        user_uid=user.user_uid,
        full_name=user.full_name,
        employee_number=user.employee_number,
        assigned_vehicle=raw.get("assigned_vehicle"),
        home_crew_id=home_crew_id,
        home_crew_name=home_crew_name,
        default_labor_code=raw.get("default_labor_code"),
        shift_pattern=shift_pattern,
        spare_vehicle=raw.get("spare_vehicle"),
        spare_vehicle_date=raw.get("spare_vehicle_date"),
        active_vehicle=active_vehicle,
        using_spare_vehicle=using_spare,
    )
    return payload.model_dump(mode="json")


def apply_shift_profile_update(
    user: User,
    data: ShiftProfileUpdate,
    *,
    tenant_id: int,
    on_date: date | None = None,
) -> dict[str, Any]:
    """Validate and apply a partial shift profile update onto `user` (audit-logged)."""
    fields_set = data.model_fields_set
    before = dict(user.shift_profile) if isinstance(user.shift_profile, dict) else {}
    profile = dict(before)

    if "home_crew_id" in fields_set:
        if data.home_crew_id is not None:
            crew = db.session.scalar(
                select(Crew.id).where(
                    Crew.id == data.home_crew_id,
                    Crew.tenant_id == tenant_id,
                )
            )
            if crew is None:
                raise ValidationError(f"crew {data.home_crew_id} not found", code="unknown_crew")
            profile["home_crew_id"] = data.home_crew_id
        else:
            profile.pop("home_crew_id", None)

    for str_field in ("assigned_vehicle", "default_labor_code"):
        if str_field in fields_set:
            val = (getattr(data, str_field) or "").strip() or None
            if val is not None:
                profile[str_field] = val
            else:
                profile.pop(str_field, None)

    if "shift_pattern" in fields_set:
        if data.shift_pattern is not None:
            profile["shift_pattern"] = data.shift_pattern
        else:
            profile.pop("shift_pattern", None)

    today_iso = (on_date or datetime.now(UTC).date()).isoformat()
    if "spare_vehicle" in fields_set:
        spare = (data.spare_vehicle or "").strip() or None
        if spare is not None:
            profile["spare_vehicle"] = spare
            if "spare_vehicle_date" in fields_set and data.spare_vehicle_date:
                profile["spare_vehicle_date"] = data.spare_vehicle_date
            elif not profile.get("spare_vehicle_date"):
                profile["spare_vehicle_date"] = today_iso
        else:
            profile.pop("spare_vehicle", None)
            profile.pop("spare_vehicle_date", None)
    elif "spare_vehicle_date" in fields_set:
        if data.spare_vehicle_date:
            profile["spare_vehicle_date"] = data.spare_vehicle_date
        else:
            profile.pop("spare_vehicle_date", None)

    user.shift_profile = profile
    flag_modified(user, "shift_profile")

    emit_event(
        action="shift_profile_update",
        entity_type="User",
        entity_id=str(user.id),
        tenant_id=tenant_id,
        before=before,
        after=profile,
    )
    return resolve_shift_profile(user, on_date=on_date)


def _utc_day_bounds(target_day: date) -> tuple[datetime, datetime]:
    start = datetime(target_day.year, target_day.month, target_day.day, tzinfo=UTC)
    return start, start + timedelta(days=1)


def active_daily_work_orders_for_user(
    user_id: int,
    *,
    today: date | None = None,
    include_crew_wos: bool = True,
) -> list[WorkOrder]:
    """Return active Daily WOs scheduled today for `user_id` (and optionally their crews)."""
    day_start, day_end = _utc_day_bounds(today or datetime.now(UTC).date())

    crew_ids: list[int] = []
    if include_crew_wos:
        crew_ids = list(db.session.scalars(select(CrewMember.crew_id).where(CrewMember.user_id == user_id)).all())
        user_row = db.session.scalar(select(User).where(User.id == user_id))
        if user_row and isinstance(user_row.shift_profile, dict):
            hc = user_row.shift_profile.get("home_crew_id")
            if isinstance(hc, int) and hc not in crew_ids:
                crew_ids.append(hc)

    assignee_predicate = WorkOrder.assigned_to == user_id
    if crew_ids:
        assignee_predicate = (WorkOrder.assigned_to == user_id) | (WorkOrder.crew_id.in_(crew_ids))

    stmt = (
        select(WorkOrder)
        .where(
            WorkOrder.status.in_(ACTIVE_DAILY_WO_STATUSES),
            WorkOrder.deleted_at.is_(None),
            assignee_predicate,
            WorkOrder.scheduled_for.is_not(None),
            WorkOrder.scheduled_for >= day_start,
            WorkOrder.scheduled_for < day_end,
        )
        .order_by(WorkOrder.scheduled_for.asc(), WorkOrder.id.asc())
    )
    return list(db.session.scalars(stmt).all())


def _wo_domain(wo: WorkOrder) -> str | None:
    attrs = wo.attrs or {}
    explicit = attrs.get("domain")
    if explicit in {"water", "sewer", "storm"}:
        return str(explicit)
    if wo.asset_obj is not None and wo.asset_obj.asset_class is not None:
        return wo.asset_obj.asset_class.domain
    return None


def _wo_area_ids(wo: WorkOrder) -> set[int]:
    from app.api.service_areas import areas_for_wo_or_sr

    ids: set[int] = set()
    attrs = wo.attrs or {}
    if isinstance(attrs.get("service_area_id"), int):
        ids.add(attrs["service_area_id"])
    for area in areas_for_wo_or_sr(location=wo.location, asset_id=wo.asset_id):
        if isinstance(area.get("id"), int):
            ids.add(area["id"])
    return ids


def find_active_daily_wo_for_sr(
    sr: ServiceRequest,
    assigned_user_id: int | None,
    *,
    wo_category: str | None = None,
    today: date | None = None,
) -> WorkOrder | None:
    """Find the best matching active Daily System WO for an operator + SR today."""
    if assigned_user_id is None:
        return None

    from app.api.service_areas import areas_for_wo_or_sr

    day_start, day_end = _utc_day_bounds(today or datetime.now(UTC).date())
    candidates = list(
        db.session.scalars(
            select(WorkOrder)
            .where(
                WorkOrder.assigned_to == assigned_user_id,
                WorkOrder.status.in_(ACTIVE_DAILY_WO_STATUSES),
                WorkOrder.deleted_at.is_(None),
                WorkOrder.scheduled_for.is_not(None),
                WorkOrder.scheduled_for >= day_start,
                WorkOrder.scheduled_for < day_end,
            )
            .order_by(WorkOrder.scheduled_for.asc(), WorkOrder.id.asc())
        ).all()
    )
    if not candidates:
        return None

    sr_area_ids = {
        area["id"]
        for area in areas_for_wo_or_sr(location=sr.location, asset_id=sr.asset_id)
        if isinstance(area.get("id"), int)
    }
    target_cat = wo_category or _SR_CATEGORY_TO_WO_CATEGORY.get(sr.category, "other")
    compatible_cats = _DOMAIN_COMPATIBLE_WO_CATEGORIES.get(sr.domain, frozenset())

    best_wo: WorkOrder | None = None
    best_score = 0

    for wo in candidates:
        wo_dom = _wo_domain(wo)
        # Never attach an SR to a daily WO explicitly scoped to a different utility domain.
        if wo_dom is not None and wo_dom != sr.domain:
            continue

        score = 0
        attrs = wo.attrs or {}
        if attrs.get("daily_system_wo") is True or attrs.get("is_daily_wo") is True:
            score += 4

        domain_match = wo_dom == sr.domain
        if domain_match:
            score += 3

        category_match = wo.category == target_cat or (wo.category in compatible_cats)
        if wo.category == target_cat:
            score += 3
        elif wo.category in compatible_cats:
            score += 1

        area_match = False
        if sr_area_ids:
            wo_areas = _wo_area_ids(wo)
            if sr_area_ids & wo_areas:
                area_match = True
                score += 4

        # Must share at least domain, category, or service area to be eligible.
        if not (domain_match or category_match or area_match):
            continue

        if score > best_score:
            best_score = score
            best_wo = wo

    return best_wo


def _create_standalone_wo_for_sr(
    sr: ServiceRequest,
    *,
    assigned_user_id: int | None,
    wo_category: str,
    wo_title: str,
    wo_description: str | None,
    wo_priority: str,
    asset_id: int | None,
    crew_id: int | None,
    scheduled_for: datetime | None,
    due_by: datetime | None,
    reported_by: int | None,
    attrs: dict[str, Any] | None = None,
) -> WorkOrder:
    wo_number = next_wo_number(sr.tenant_id)
    last_error: IntegrityError | None = None
    wo: WorkOrder | None = None
    for _attempt in range(3):
        try:
            with db.session.begin_nested():
                wo = WorkOrder(
                    tenant_id=sr.tenant_id,
                    wo_number=wo_number,
                    type="reactive",
                    category=wo_category,
                    priority=wo_priority,
                    status="open",
                    title=wo_title,
                    description=wo_description,
                    asset_id=asset_id,
                    location=sr.location,
                    scheduled_for=scheduled_for,
                    due_by=due_by,
                    reported_by=reported_by,
                    assigned_to=assigned_user_id,
                    crew_id=crew_id,
                    service_request_id=sr.id,
                    attrs=attrs or {},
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
            wo_number = next_wo_number(sr.tenant_id)
            wo = None
            continue

    if wo is None:
        raise ConflictError(
            "could not generate unique wo_number after retries",
            code="wo_number_collision",
        ) from last_error
    return wo


def auto_attach_sr_to_daily_wo(
    sr: ServiceRequest,
    assigned_user_id: int | None,
    *,
    wo_category: str | None = None,
    wo_title: str | None = None,
    wo_description: str | None = None,
    wo_priority: str | None = None,
    asset_id: int | None = None,
    crew_id: int | None = None,
    scheduled_for: datetime | None = None,
    due_by: datetime | None = None,
    reported_by: int | None = None,
    today: date | None = None,
) -> tuple[WorkOrder, bool]:
    """Attach `sr` to an operator's active Daily System WO if one matches today;
    otherwise fall back to creating a new standalone reactive WO.

    Returns `(work_order, attached_to_daily)` without committing the session.
    """
    effective_asset_id = asset_id if asset_id is not None else sr.asset_id
    effective_category = wo_category or _SR_CATEGORY_TO_WO_CATEGORY.get(sr.category, "other")
    effective_priority = wo_priority or sr.priority
    effective_title = wo_title or f"{sr.sr_number}: {(sr.description or sr.category.replace('_', ' '))[:60]}"
    effective_description = wo_description if wo_description is not None else sr.description

    daily_wo = find_active_daily_wo_for_sr(
        sr,
        assigned_user_id,
        wo_category=effective_category,
        today=today,
    )
    if daily_wo is not None:
        sr.work_order_id = daily_wo.id
        sr.status = "dispatched"

        attrs = dict(daily_wo.attrs or {})
        attached_srs = list(attrs.get("attached_sr_numbers") or [])
        if sr.sr_number not in attached_srs:
            attached_srs.append(sr.sr_number)
        attrs["attached_sr_numbers"] = attached_srs
        daily_wo.attrs = attrs
        flag_modified(daily_wo, "attrs")

        if effective_asset_id is not None:
            exists = db.session.scalar(
                select(WorkOrderAsset.asset_id).where(
                    WorkOrderAsset.work_order_id == daily_wo.id,
                    WorkOrderAsset.asset_id == effective_asset_id,
                )
            )
            if exists is None:
                max_seq = db.session.scalar(
                    select(func.max(WorkOrderAsset.sequence)).where(WorkOrderAsset.work_order_id == daily_wo.id)
                )
                next_seq = (max_seq or 0) + 1
                role = "primary" if daily_wo.asset_id is None else "affected"
                db.session.add(
                    WorkOrderAsset(
                        work_order_id=daily_wo.id,
                        asset_id=effective_asset_id,
                        tenant_id=daily_wo.tenant_id,
                        role=role,
                        sequence=next_seq,
                        created_at=datetime.now(UTC),
                    )
                )
                if daily_wo.asset_id is None:
                    daily_wo.asset_id = effective_asset_id
                db.session.flush()

        return daily_wo, True

    standalone_wo = _create_standalone_wo_for_sr(
        sr,
        assigned_user_id=assigned_user_id,
        wo_category=effective_category,
        wo_title=effective_title,
        wo_description=effective_description,
        wo_priority=effective_priority,
        asset_id=effective_asset_id,
        crew_id=crew_id,
        scheduled_for=scheduled_for,
        due_by=due_by,
        reported_by=reported_by,
    )
    sr.work_order_id = standalone_wo.id
    sr.status = "dispatched"
    return standalone_wo, False
