"""Pure domain helpers for the Dispatcher Workspace.

All functions in this module are side-effect free and unit-testable without a
database or Flask app context:
  - Per-priority SLA target computation (`compute_sla_status`)
  - Nearest-crew Haversine ranking (`rank_nearest_crews`)
  - Templated resident SMS/email message rendering (`CALLER_TEMPLATES`,
    `render_caller_template`)
"""

from __future__ import annotations

import math
import re
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

from app.errors import ValidationError

EARTH_RADIUS_KM = 6371.0088

SLA_TARGET_MINUTES: dict[str, int] = {
    "emergency": 30,
    "high": 120,
    "normal": 480,
    "low": 1440,
}

PRIORITY_RANK: dict[str, int] = {
    "emergency": 0,
    "high": 1,
    "normal": 2,
    "low": 3,
}

DISPATCH_STATUS_RANK: dict[str, int] = {
    "available": 0,
    "en_route": 1,
    "on_site": 2,
    "out_of_service": 3,
}

_SR_TO_WO_CATEGORY: dict[str, str] = {
    "no_water": "main_break",
    "low_pressure": "investigation",
    "sewer_backup": "cleaning",
    "flooding": "repair",
    "odour": "investigation",
    "damaged_asset": "repair",
    "discoloured_water": "flushing",
    "water_quality": "investigation",
    "other": "other",
}

CALLER_TEMPLATES: dict[str, dict[str, str]] = {
    "received": {
        "code": "received",
        "label": "Request Received",
        "default_subject": "Service Request {sr_number} Received",
        "sms_template": (
            "CityWater: We received your service request ({sr_number}) for {address}. "
            "Our dispatch team is reviewing it now."
        ),
        "email_template": (
            "Hello {caller_name},\n\n"
            "We have received your service request ({sr_number}) regarding {address}. "
            "Our municipal water operations dispatch team is reviewing your report and will "
            "update you once a crew is assigned.\n\n"
            "Reference: {sr_number}"
        ),
    },
    "crew_en_route": {
        "code": "crew_en_route",
        "label": "Crew En Route",
        "default_subject": "Update on {sr_number}: Crew En Route",
        "sms_template": (
            "CityWater ({sr_number}): {crew_name} is en route to {address}. Estimated arrival: {eta_text}."
        ),
        "email_template": (
            "Hello {caller_name},\n\n"
            "A CityWater field crew ({crew_name}) has been dispatched and is en route to {address}.\n"
            "Estimated arrival: {eta_text}.\n\n"
            "Reference: {sr_number}"
        ),
    },
    "crew_on_site": {
        "code": "crew_on_site",
        "label": "Crew On Site",
        "default_subject": "Update on {sr_number}: Crew On Site",
        "sms_template": ("CityWater ({sr_number}): {crew_name} has arrived on site at {address} and is investigating."),
        "email_template": (
            "Hello {caller_name},\n\n"
            "{crew_name} has arrived on site at {address} and is actively investigating "
            "your service request ({sr_number}).\n\n"
            "Thank you for your patience."
        ),
    },
    "water_shutoff_notice": {
        "code": "water_shutoff_notice",
        "label": "Temporary Water Shutoff Notice",
        "default_subject": "Temporary Water Shutoff Notice ({sr_number})",
        "sms_template": (
            "CityWater Notice ({sr_number}): A temporary water service interruption is required "
            "near {address} for repairs. Estimated duration: {eta_text}."
        ),
        "email_template": (
            "Hello {caller_name},\n\n"
            "To safely complete repairs near {address} (reference {sr_number}), a temporary "
            "water shutoff is in effect. Estimated duration: {eta_text}.\n\n"
            "Once service is restored, please run a cold water tap briefly if water appears discoloured.\n\n"
            "Thank you for your cooperation."
        ),
    },
    "resolved": {
        "code": "resolved",
        "label": "Issue Resolved",
        "default_subject": "Service Request {sr_number} Resolved",
        "sms_template": (
            "CityWater ({sr_number}): Work at {address} is complete and service has been restored. "
            "Please contact dispatch if you notice any remaining issues."
        ),
        "email_template": (
            "Hello {caller_name},\n\n"
            "Work for your service request ({sr_number}) at {address} has been completed. "
            "If you notice any lingering pressure or water quality issues, please contact our dispatch desk.\n\n"
            "Reference: {sr_number}"
        ),
    },
}

_PLACEHOLDER_RE = re.compile(r"\{([a-z_]+)\}")


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def compute_sla_status(
    priority: str,
    created_at: datetime,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Compute SLA target, elapsed/remaining minutes, and state (`ok` | `at_risk` | `breached`).

    `at_risk` triggers when remaining minutes are > 0 and <= 25% of target.
    `breached` triggers when remaining minutes <= 0.
    """
    target = SLA_TARGET_MINUTES.get(priority, SLA_TARGET_MINUTES["normal"])
    now_utc = _to_utc(now) if now is not None else datetime.now(UTC)
    created_utc = _to_utc(created_at)

    elapsed_raw = max(0.0, (now_utc - created_utc).total_seconds() / 60.0)
    remaining_raw = target - elapsed_raw

    elapsed_minutes = round(elapsed_raw, 1)
    remaining_minutes = round(remaining_raw, 1)

    if remaining_minutes <= 0:
        sla_state = "breached"
    elif remaining_minutes <= target * 0.25:
        sla_state = "at_risk"
    else:
        sla_state = "ok"

    return {
        "sla_target_minutes": target,
        "elapsed_minutes": elapsed_minutes,
        "remaining_minutes": remaining_minutes,
        "sla_state": sla_state,
    }


def haversine_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """Great-circle distance between two WGS84 `(lon, lat)` coordinates in kilometers."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlam = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlam / 2.0) ** 2
    return 2.0 * EARTH_RADIUS_KM * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def extract_lon_lat(location: Any) -> tuple[float, float] | None:
    """Extract `(lon, lat)` from a GeoJSON Point dict or `(lon, lat)` sequence."""
    if location is None:
        return None
    if isinstance(location, Mapping):
        coords = location.get("coordinates")
        if isinstance(coords, list | tuple) and len(coords) >= 2:
            try:
                lon, lat = float(coords[0]), float(coords[1])
            except (TypeError, ValueError):
                return None
            if math.isfinite(lon) and math.isfinite(lat):
                return (lon, lat)
        return None
    if isinstance(location, list | tuple) and len(location) >= 2:
        try:
            lon, lat = float(location[0]), float(location[1])
        except (TypeError, ValueError):
            return None
        if math.isfinite(lon) and math.isfinite(lat):
            return (lon, lat)
    return None


def rank_nearest_crews(
    sr_coords: Any,
    crews: Sequence[Mapping[str, Any]],
) -> list[dict[str, Any]]:
    """Rank crews for an SR: `available` crews first, then closest Haversine distance.

    Accepts `sr_coords` as `(lon, lat)` or GeoJSON Point dict (or `None`).
    Each crew mapping may carry `current_location` or `location` as `(lon, lat)`
    or GeoJSON Point dict. Returns a new list of dicts including `distance_km`.
    """
    target = extract_lon_lat(sr_coords)
    enriched: list[dict[str, Any]] = []
    for crew in crews:
        row = dict(crew)
        crew_coords = extract_lon_lat(row.get("current_location") or row.get("location"))
        if target is not None and crew_coords is not None:
            dist = round(haversine_km(target[0], target[1], crew_coords[0], crew_coords[1]), 2)
        else:
            dist = None
        row["distance_km"] = dist
        enriched.append(row)

    def _sort_key(item: dict[str, Any]) -> tuple[int, int, float, str, int]:
        status = str(item.get("dispatch_status") or "available")
        status_tier = DISPATCH_STATUS_RANK.get(status, 9)
        dist = item.get("distance_km")
        has_dist_rank = 0 if dist is not None else 1
        dist_val = float(dist) if dist is not None else float("inf")
        name = str(item.get("name") or item.get("crew_name") or "").lower()
        cid = int(item.get("id") or item.get("crew_id") or 0)
        return (status_tier, has_dist_rank, dist_val, name, cid)

    enriched.sort(key=_sort_key)
    return enriched


def list_caller_templates() -> list[dict[str, str]]:
    return [dict(tmpl) for tmpl in CALLER_TEMPLATES.values()]


def _interpolate(template: str, values: Mapping[str, str]) -> str:
    return _PLACEHOLDER_RE.sub(lambda m: values.get(m.group(1), m.group(0)), template)


def render_caller_template(
    template_code: str,
    context: Mapping[str, Any] | None = None,
    *,
    channel: str = "sms",
) -> dict[str, str]:
    """Render subject + SMS/email bodies for a caller notification template."""
    tmpl = CALLER_TEMPLATES.get(template_code)
    if tmpl is None:
        raise ValidationError(
            f"unknown caller template {template_code!r}",
            code="unknown_template",
        )
    ctx = context or {}
    eta_minutes = ctx.get("eta_minutes")
    eta_text = f"{eta_minutes} minutes" if eta_minutes is not None else "shortly"
    safe_values = {
        "sr_number": str(ctx.get("sr_number") or "SR"),
        "caller_name": str(ctx.get("caller_name") or "Resident"),
        "address": str(ctx.get("address") or "your location"),
        "crew_name": str(ctx.get("crew_name") or "Our field crew"),
        "eta_text": eta_text,
    }
    subject = _interpolate(tmpl["default_subject"], safe_values)
    sms_body = _interpolate(tmpl["sms_template"], safe_values)
    email_body = _interpolate(tmpl["email_template"], safe_values)
    body = email_body if channel == "email" else sms_body
    return {
        "template_code": template_code,
        "subject": subject,
        "body": body,
        "sms_body": sms_body,
        "email_body": email_body,
    }


def default_wo_category_for_sr(sr_category: str) -> str:
    return _SR_TO_WO_CATEGORY.get(sr_category, "other")


def default_wo_title_for_sr(sr_number: str, sr_category: str, address: str | None) -> str:
    label = sr_category.replace("_", " ").title()
    loc = (address or "").strip() or sr_number
    return f"{label} — {loc}"[:200]
