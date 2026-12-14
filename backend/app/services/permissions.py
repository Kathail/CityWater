from __future__ import annotations

from collections.abc import Callable
from functools import wraps
from typing import Any

from flask_login import current_user

from app.errors import ForbiddenError


def user_roles(user: Any) -> set[str]:
    """Return the set of role codes assigned to `user` (handling Flask-Login proxies)."""
    raw = user._get_current_object() if hasattr(user, "_get_current_object") else user
    return {role.code for role in getattr(raw, "roles", ())}


def is_supervisor_or_admin(user: Any) -> bool:
    """True when `user` holds the `admin` or `supervisor` role."""
    return bool(user_roles(user) & {"admin", "supervisor"})


def can_view_work_order(user: Any, wo: Any) -> bool:
    """Per-user visibility gate for a WorkOrder within the caller's tenant."""
    roles = user_roles(user)
    if roles & {"admin", "supervisor", "readonly"}:
        return True
    return wo.assigned_to == user.id


def can_view_inspection(user: Any, ins: Any) -> bool:
    """Per-user visibility gate for an Inspection within the caller's tenant."""
    roles = user_roles(user)
    if roles & {"admin", "supervisor", "readonly"}:
        return True
    if ins.performed_by == user.id:
        return True
    wo = getattr(ins, "work_order_obj", None)
    return bool(wo is not None and wo.assigned_to == user.id)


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
