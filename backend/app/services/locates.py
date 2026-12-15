"""811 / Ontario One Call underground utility locate clearance gating.

Municipal excavation and main-break repairs require valid underground utility
locates (Ontario One Call, US 811, Info-Excavation) before digging begins.
Locate metadata is stored in `work_order.attrs["locate"]` so it requires no
schema migration while staying strictly validated and audit-logged.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

VALID_LOCATE_STATUSES: tuple[str, ...] = ("pending", "cleared", "expired")


def parse_locate_timestamp(raw: Any) -> datetime | None:
    if raw is None or raw == "":
        return None
    if isinstance(raw, datetime):
        return raw if raw.tzinfo is not None else raw.replace(tzinfo=UTC)
    if isinstance(raw, str):
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except ValueError:
            return None
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)
    return None


def get_locate_info(attrs: dict[str, Any] | None) -> dict[str, Any]:
    """Return normalized locate metadata dict from `work_order.attrs`."""
    raw = (attrs or {}).get("locate")
    if not isinstance(raw, dict):
        return {
            "required": False,
            "ticket_number": None,
            "provider": None,
            "status": "pending",
            "requested_at": None,
            "cleared_at": None,
            "expires_at": None,
            "notes": None,
        }
    return {
        "required": bool(raw.get("required", False)),
        "ticket_number": raw.get("ticket_number"),
        "provider": raw.get("provider"),
        "status": raw.get("status") if raw.get("status") in VALID_LOCATE_STATUSES else "pending",
        "requested_at": raw.get("requested_at"),
        "cleared_at": raw.get("cleared_at"),
        "expires_at": raw.get("expires_at"),
        "notes": raw.get("notes"),
    }


def check_locate_clearance(
    attrs: dict[str, Any] | None,
    *,
    now: datetime | None = None,
) -> tuple[bool, str | None]:
    """Check whether locate clearance permits starting excavation work.

    Returns `(allowed, blocking_reason)`.
    - If `locate.required` is falsy → `(True, None)`.
    - If `locate.status != "cleared"` → blocked with reason.
    - If `locate.expires_at` is in the past → blocked (expired).
    """
    info = get_locate_info(attrs)
    if not info["required"]:
        return True, None

    ticket = info["ticket_number"] or "unassigned ticket"
    provider = info["provider"] or "811 / One Call"
    status = info["status"]

    if status == "expired":
        return (
            False,
            f"Locate clearance expired ({provider} {ticket}); renew locates before starting work.",
        )
    if status != "cleared":
        return (
            False,
            f"Locate clearance is still pending ({provider} {ticket}); mark locates cleared before starting work.",
        )

    expires_at = parse_locate_timestamp(info["expires_at"])
    ref_now = now or datetime.now(UTC)
    if expires_at is not None and expires_at < ref_now:
        exp_date = expires_at.date().isoformat()
        return (
            False,
            f"Locate ticket ({provider} {ticket}) expired on {exp_date}; renew before starting work.",
        )

    return True, None
