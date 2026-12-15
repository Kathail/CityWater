from __future__ import annotations

from collections.abc import Callable
from functools import wraps
from typing import Any

from flask_login import current_user
from sqlalchemy import or_, select, true
from sqlalchemy.sql.elements import ColumnElement

from app.errors import ForbiddenError
from app.extensions import db
from app.models import Crew, CrewMember, WorkOrder


def _unwrap_user(user: Any) -> Any:
    return user._get_current_object() if hasattr(user, "_get_current_object") else user


def user_roles(user: Any) -> set[str]:
    """Return the set of role codes assigned to `user` (handling Flask-Login proxies)."""
    raw = _unwrap_user(user)
    return {role.code for role in getattr(raw, "roles", ())}


def is_supervisor_or_admin(user: Any) -> bool:
    """True when `user` holds the `admin` or `supervisor` role."""
    return bool(user_roles(user) & {"admin", "supervisor"})


def user_crew_ids(user: Any) -> set[int]:
    """Return all in-tenant crew IDs associated with `user`.

    Includes crews via `CrewMember` membership, `Crew.lead_user_id`, and a
    tenant-validated `user.shift_profile["home_crew_id"]`.
    """
    raw = _unwrap_user(user)
    user_id = getattr(raw, "id", None)
    tenant_id = getattr(raw, "tenant_id", None)
    if user_id is None or tenant_id is None:
        return set()

    member_subq = select(CrewMember.crew_id).where(CrewMember.user_id == user_id)
    predicates: list[Any] = [
        Crew.id.in_(member_subq),
        Crew.lead_user_id == user_id,
    ]

    profile = getattr(raw, "shift_profile", None)
    if isinstance(profile, dict):
        home_crew_id = profile.get("home_crew_id")
        if isinstance(home_crew_id, int) and not isinstance(home_crew_id, bool):
            predicates.append(Crew.id == home_crew_id)

    rows = db.session.scalars(
        select(Crew.id).where(
            Crew.tenant_id == tenant_id,
            or_(*predicates),
        )
    ).all()
    return {int(cid) for cid in rows}


def visible_work_order_clause(user: Any) -> ColumnElement[bool]:
    """SQLAlchemy WHERE predicate for WorkOrders visible to `user` in their tenant."""
    if user_roles(user) & {"admin", "supervisor", "readonly"}:
        return true()
    raw = _unwrap_user(user)
    crew_ids = user_crew_ids(raw)
    if crew_ids:
        return or_(WorkOrder.assigned_to == raw.id, WorkOrder.crew_id.in_(crew_ids))
    return WorkOrder.assigned_to == raw.id


def can_view_work_order(user: Any, wo: Any, *, crew_ids: set[int] | None = None) -> bool:
    """Per-user visibility gate for a WorkOrder within the caller's tenant."""
    roles = user_roles(user)
    if roles & {"admin", "supervisor", "readonly"}:
        return True
    raw = _unwrap_user(user)
    if wo.assigned_to == raw.id:
        return True
    wo_crew_id = getattr(wo, "crew_id", None)
    if wo_crew_id is not None:
        effective_crew_ids = user_crew_ids(raw) if crew_ids is None else crew_ids
        if wo_crew_id in effective_crew_ids:
            return True
    return False


def can_view_inspection(user: Any, ins: Any, *, crew_ids: set[int] | None = None) -> bool:
    """Per-user visibility gate for an Inspection within the caller's tenant."""
    roles = user_roles(user)
    if roles & {"admin", "supervisor", "readonly"}:
        return True
    raw = _unwrap_user(user)
    if ins.performed_by == raw.id:
        return True
    wo = getattr(ins, "work_order_obj", None)
    if wo is None:
        return False
    return can_view_work_order(raw, wo, crew_ids=crew_ids)


def require_roles(*role_codes: str) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Decorator: 403 unless current_user has at least one of the given role codes.

    Stack inside @login_required so unauthenticated requests get 401 first:

        @bp.post("/things")
        @login_required
        @require_roles("admin", "supervisor")
        def create_thing():
            ...
    """

    def decorator(view_func: Callable[..., Any]) -> Callable[..., Any]:
        @wraps(view_func)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            if not (user_roles(current_user) & set(role_codes)):
                raise ForbiddenError(f"requires role: {' or '.join(role_codes)}")
            return view_func(*args, **kwargs)

        return wrapper

    return decorator
