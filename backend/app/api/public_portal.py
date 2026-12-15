"""Public Citizen Portal API (`/{slug}/report`).

Allows unauthenticated residents to submit municipal water/sewer/storm issue
reports and check status by `sr_number`.

Security invariants:
- Tenant resolved strictly from the URL `<slug>`; disabled when
  `tenant.settings.get("citizen_portal_enabled") is False`.
- All endpoints are strictly rate-limited (`flask-limiter`).
- Submission endpoint is CSRF-exempt (no session cookie), enforces Pydantic
  `extra="forbid"`, validates WGS84 coordinates, and includes a honeypot field.
- Status lookup returns ONLY safe public fields (`sr_number`, `category`,
  `domain`, `status`, timestamps, `closure_reason`, `work_order_status`) —
  NEVER leaks caller PII, addresses, internal notes, or staff names.
"""

from __future__ import annotations

import math
from datetime import UTC, datetime
from typing import Any

from flask import Blueprint, g, jsonify, request
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.api import validate_request as _validate
from app.errors import NotFoundError, ValidationError
from app.extensions import csrf, db, limiter
from app.models import ServiceRequest, Tenant, WorkOrder
from app.models.service_request import VALID_CATEGORIES
from app.services.audit import emit_event
from app.services.geometry import geojson_to_wkb
from app.services.gis import autocomplete_gis, reverse_geocode_gis
from app.services.sr_duplicates import find_duplicates
from app.services.sr_number import next_sr_number
from app.services.sse import publish_tenant_event

public_portal_bp = Blueprint("public_portal", __name__, url_prefix="/api/v1/public")

_CATEGORY_DOMAIN: dict[str, str] = {
    "low_pressure": "water",
    "no_water": "water",
    "discoloured_water": "water",
    "water_quality": "water",
    "damaged_asset": "water",
    "sewer_backup": "sewer",
    "odour": "sewer",
    "flooding": "storm",
    "other": "water",
}

_CATEGORY_PRIORITY: dict[str, str] = {
    "no_water": "high",
    "sewer_backup": "high",
    "flooding": "high",
    "low_pressure": "normal",
    "discoloured_water": "normal",
    "water_quality": "high",
    "damaged_asset": "normal",
    "odour": "normal",
    "other": "normal",
}

PUBLIC_CATEGORY_LABELS: list[dict[str, str]] = [
    {"code": "no_water", "label": "No water / main break", "domain": "water"},
    {"code": "low_pressure", "label": "Low water pressure", "domain": "water"},
    {"code": "discoloured_water", "label": "Discoloured or rusty water", "domain": "water"},
    {"code": "water_quality", "label": "Water taste, odour, or quality", "domain": "water"},
    {"code": "damaged_asset", "label": "Damaged hydrant, valve, or curb box", "domain": "water"},
    {"code": "sewer_backup", "label": "Sewer backup or blockage", "domain": "sewer"},
    {"code": "odour", "label": "Sewer odour", "domain": "sewer"},
    {"code": "flooding", "label": "Street flooding or blocked catch basin", "domain": "storm"},
    {"code": "other", "label": "Other water / sewer / storm issue", "domain": "water"},
]


class PublicReportCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    category: str
    description: str = Field(min_length=5, max_length=2000)
    reported_address: str | None = Field(default=None, max_length=300)
    lat: float | None = None
    lon: float | None = None
    caller_name: str | None = Field(default=None, max_length=120)
    caller_phone: str | None = Field(default=None, max_length=40)
    caller_email: EmailStr | None = None
    # Anti-spam honeypot field — must remain empty for real submissions.
    website: str | None = Field(default=None, max_length=200)

    @field_validator("category")
    @classmethod
    def _check_category(cls, v: str) -> str:
        if v not in VALID_CATEGORIES:
            raise ValueError(f"category must be one of: {', '.join(VALID_CATEGORIES)}")
        return v

    @field_validator("lat")
    @classmethod
    def _check_lat(cls, v: float | None) -> float | None:
        if v is None:
            return None
        if not math.isfinite(v) or not (-90.0 <= v <= 90.0):
            raise ValueError("lat must be between -90 and 90")
        return v

    @field_validator("lon")
    @classmethod
    def _check_lon(cls, v: float | None) -> float | None:
        if v is None:
            return None
        if not math.isfinite(v) or not (-180.0 <= v <= 180.0):
            raise ValueError("lon must be between -180 and 180")
        return v

    @field_validator("caller_email", mode="before")
    @classmethod
    def _empty_email_to_none(cls, v: Any) -> Any:
        if isinstance(v, str) and not v.strip():
            return None
        return v


def _resolve_public_tenant(slug: str) -> Tenant:
    tenant = db.session.scalar(
        # justified: public citizen portal resolves tenant strictly by URL slug before setting g.tenant_id
        select(Tenant).where(Tenant.slug == slug).execution_options(skip_tenant_filter=True)
    )
    if not tenant:
        raise NotFoundError("utility portal not found", code="portal_not_found")
    settings = tenant.settings if isinstance(tenant.settings, dict) else {}
    if settings.get("citizen_portal_enabled") is False:
        raise NotFoundError("utility portal is not enabled", code="portal_disabled")
    return tenant


@public_portal_bp.get("/<string:slug>/info")
@limiter.limit("60/minute")
def get_portal_info(slug: str):
    tenant = _resolve_public_tenant(slug)
    return jsonify(
        {
            "slug": tenant.slug,
            "name": tenant.name,
            "categories": PUBLIC_CATEGORY_LABELS,
        }
    )


@public_portal_bp.get("/<string:slug>/gis/autocomplete")
@limiter.limit("60/minute")
def public_gis_autocomplete(slug: str):
    """Rate-limited public civic address autocomplete scoped strictly to `<slug>`."""
    tenant = _resolve_public_tenant(slug)
    g.tenant_id = tenant.id
    q = (request.args.get("q") or "").strip()[:120]
    raw_limit = request.args.get("limit", "8")
    try:
        limit = int(raw_limit)
    except ValueError as err:
        raise ValidationError("limit must be an integer", code="bad_limit") from err
    limit = max(1, min(10, limit))
    items = autocomplete_gis(tenant_id=tenant.id, query=q, limit=limit)
    return jsonify({"items": items})


@public_portal_bp.get("/<string:slug>/gis/reverse")
@limiter.limit("60/minute")
def public_gis_reverse(slug: str):
    """Rate-limited public reverse geocoding scoped strictly to `<slug>`."""
    tenant = _resolve_public_tenant(slug)
    g.tenant_id = tenant.id
    raw_lat = request.args.get("lat")
    raw_lng = request.args.get("lng")
    if raw_lat is None or raw_lng is None:
        raise ValidationError("lat and lng query parameters are required", code="missing_coordinates")
    try:
        lat = float(raw_lat)
        lng = float(raw_lng)
    except ValueError as err:
        raise ValidationError("lat and lng must be numbers", code="bad_coordinates") from err
    hit = reverse_geocode_gis(tenant_id=tenant.id, lat=lat, lng=lng)
    return jsonify({"match": hit})


@public_portal_bp.post("/<string:slug>/requests")
@csrf.exempt
@limiter.limit("10/minute")
def submit_public_report(slug: str):
    tenant = _resolve_public_tenant(slug)
    data = _validate(PublicReportCreate, request.get_json(silent=True) or {})

    if data.website and data.website.strip():
        raise ValidationError("invalid submission", code="spam_detected")
    if (data.lat is None) != (data.lon is None):
        raise ValidationError("both lat and lon must be provided together", code="bad_location")

    # Scope all subsequent session operations strictly to the URL-resolved tenant.
    g.tenant_id = tenant.id

    location_wkb = None
    if data.lat is not None and data.lon is not None:
        location_wkb = geojson_to_wkb({"type": "Point", "coordinates": [data.lon, data.lat]})

    now = datetime.now(UTC)
    possible_dupes = (
        find_duplicates(tenant_id=tenant.id, location=location_wkb, reported_at=now) if location_wkb is not None else []
    )

    domain = _CATEGORY_DOMAIN.get(data.category, "water")
    priority = _CATEGORY_PRIORITY.get(data.category, "normal")

    attrs: dict[str, Any] = {"source": "citizen_portal"}
    if possible_dupes:
        attrs["possible_duplicate_count"] = len(possible_dupes)

    sr: ServiceRequest | None = None
    for attempt in range(3):
        sr_number = next_sr_number(tenant_id=tenant.id)
        try:
            with db.session.begin_nested():
                sr = ServiceRequest(
                    tenant_id=tenant.id,
                    sr_number=sr_number,
                    category=data.category,
                    domain=domain,
                    status="new",
                    priority=priority,
                    reported_at=now,
                    caller_name=(data.caller_name or "").strip() or None,
                    caller_phone=(data.caller_phone or "").strip() or None,
                    caller_email=str(data.caller_email) if data.caller_email else None,
                    reported_address=(data.reported_address or "").strip() or None,
                    location=location_wkb,
                    description=data.description.strip(),
                    attrs=attrs,
                )
                db.session.add(sr)
                db.session.flush()
            break
        except IntegrityError:
            if attempt == 2:
                raise
    assert sr is not None

    emit_event(
        action="citizen_portal_submit",
        entity_type="ServiceRequest",
        entity_id=sr.sr_number,
        tenant_id=tenant.id,
        after={"sr_number": sr.sr_number, "category": sr.category, "domain": sr.domain},
    )
    db.session.commit()

    publish_tenant_event(
        tenant.id,
        "sr.created",
        {
            "sr_number": sr.sr_number,
            "category": sr.category,
            "domain": sr.domain,
            "priority": sr.priority,
            "status": sr.status,
        },
    )

    return (
        jsonify(
            {
                "sr_number": sr.sr_number,
                "category": sr.category,
                "domain": sr.domain,
                "status": sr.status,
                "reported_at": sr.reported_at.isoformat(),
            }
        ),
        201,
    )


@public_portal_bp.get("/<string:slug>/requests/<string:sr_number>")
@limiter.limit("30/minute")
def lookup_public_report(slug: str, sr_number: str):
    """Return ONLY non-PII public status fields for a resident's ticket."""
    tenant = _resolve_public_tenant(slug)
    g.tenant_id = tenant.id

    sr = db.session.scalar(
        select(ServiceRequest).where(
            ServiceRequest.tenant_id == tenant.id,
            ServiceRequest.sr_number == sr_number.strip().upper(),
            ServiceRequest.deleted_at.is_(None),
        )
    )
    if not sr:
        raise NotFoundError("service request not found", code="not_found")

    wo_status: str | None = None
    if sr.work_order_id is not None:
        wo = db.session.scalar(
            select(WorkOrder.status).where(
                WorkOrder.id == sr.work_order_id,
                WorkOrder.tenant_id == tenant.id,
                WorkOrder.deleted_at.is_(None),
            )
        )
        wo_status = str(wo) if wo else None

    return jsonify(
        {
            "sr_number": sr.sr_number,
            "category": sr.category,
            "domain": sr.domain,
            "status": sr.status,
            "reported_at": sr.reported_at.isoformat(),
            "updated_at": sr.updated_at.isoformat(),
            "closed_at": sr.closed_at.isoformat() if sr.closed_at else None,
            "closure_reason": sr.closure_reason,
            "work_order_status": wo_status,
        }
    )
