"""Read-Only SCADA/AMI Telemetry Context & O. Reg. 170/03 2-Step Bacti Sample Checklist API.

Strictly ONE-WAY, READ-ONLY SCADA telemetry ingestion — ZERO plant-control endpoints or commands.
"""

from __future__ import annotations

import json
import math
from typing import Any

from flask import Blueprint, g, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.api import validate_request as _validate
from app.errors import AuthError, NotFoundError, ValidationError
from app.extensions import csrf, db, limiter
from app.models import ScadaAlarm, Tenant
from app.schemas.scada_bacti import (
    BactiChecklistCreate,
    BactiChecklistUpdate,
    BactiOroClearRequest,
    ScadaIngestBatch,
    ScadaPointIngest,
    ScadaWebhookSecretRequest,
)
from app.services.permissions import require_roles
from app.services.scada_bacti import (
    acknowledge_scada_alarm,
    create_bacti_checklist,
    get_scada_context,
    ingest_scada_points,
    list_bacti_checklists,
    load_serialized_bacti_checklist,
    oro_clear_bacti_checklist,
    rotate_scada_webhook_secret,
    serialize_alarm,
    update_bacti_checklist,
    verify_scada_signature,
)

scada_bacti_bp = Blueprint("scada_bacti", __name__, url_prefix="/api/v1")


def _get_current_tenant() -> Tenant:
    tenant = db.session.get(Tenant, current_user.tenant_id)
    if tenant is None:
        raise NotFoundError("tenant not found")
    return tenant


def _parse_optional_float(raw: str | None, *, name: str) -> float | None:
    if raw is None or not raw.strip():
        return None
    try:
        val = float(raw.strip())
    except ValueError as err:
        raise ValidationError(f"{name} must be a finite number", code=f"bad_{name}") from err
    if not math.isfinite(val):
        raise ValidationError(f"{name} must be a finite number", code=f"bad_{name}")
    return val


# ---------------------------------------------------------------------------
# Read-Only SCADA / AMI Telemetry Endpoints
# ---------------------------------------------------------------------------


@scada_bacti_bp.post("/scada/webhook-secret")
@login_required
@require_roles("admin")
def rotate_webhook_secret():
    """Generate/rotate per-tenant 32-byte hex HMAC secret for one-way SCADA telemetry ingestion."""
    data = _validate(ScadaWebhookSecretRequest, request.get_json(silent=True) or {})
    tenant = _get_current_tenant()
    secret, auto_intake = rotate_scada_webhook_secret(
        tenant=tenant,
        user_id=current_user.id,
        scada_auto_intake=data.scada_auto_intake,
    )
    db.session.commit()
    return (
        jsonify(
            {
                "tenant_slug": tenant.slug,
                "webhook_url": f"/api/v1/scada/ingest/{tenant.slug}",
                "secret": secret,
                "scada_auto_intake": auto_intake,
                "signature_header": "X-CityWater-Signature",
                "signature_format": "sha256=<hmac_sha256_hex>",
            }
        ),
        200,
    )


@scada_bacti_bp.post("/scada/ingest/<string:tenant_slug>")
@csrf.exempt
@limiter.limit("120/minute")
def ingest_scada_webhook(tenant_slug: str):
    """One-way, HMAC-SHA256 authenticated SCADA/AMI telemetry webhook (fail-closed)."""
    raw_body = request.get_data(cache=True, as_text=False)
    sig_header = request.headers.get("X-CityWater-Signature")

    tenant = db.session.scalar(
        select(Tenant)
        .where(Tenant.slug == tenant_slug)
        # justified: SCADA webhook resolves tenant strictly by URL slug to verify HMAC secret before setting g.tenant_id
        .execution_options(skip_tenant_filter=True)
    )
    secret = (tenant.settings or {}).get("scada_webhook_secret") if tenant is not None else None
    if tenant is None or not verify_scada_signature(secret, raw_body, sig_header):
        raise AuthError("invalid webhook signature", code="invalid_signature")

    # Scope all subsequent ORM queries strictly to the authenticated tenant.
    g.tenant_id = tenant.id

    try:
        parsed: Any = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as err:
        raise ValidationError("webhook body must be valid UTF-8 JSON", code="bad_json") from err

    if not isinstance(parsed, dict):
        raise ValidationError("webhook body must be a JSON object", code="bad_json")

    if "points" in parsed:
        batch = _validate(ScadaIngestBatch, parsed)
        items = batch.points
    else:
        items = [_validate(ScadaPointIngest, parsed)]

    result = ingest_scada_points(tenant=tenant, items=items)
    db.session.commit()
    return jsonify(result), 200


@scada_bacti_bp.get("/scada/context")
@login_required
@require_roles("admin", "supervisor", "tech", "readonly")
def get_scada_context_route():
    """Return latest read-only SCADA telemetry points and active alarms for investigation context."""
    tenant = _get_current_tenant()
    asset_uid = (request.args.get("asset_uid") or "").strip() or None

    raw_area = (request.args.get("service_area_id") or "").strip()
    service_area_id: int | None = None
    if raw_area:
        try:
            service_area_id = int(raw_area)
        except ValueError as err:
            raise ValidationError("service_area_id must be an integer", code="bad_service_area_id") from err

    lat = _parse_optional_float(request.args.get("lat"), name="lat")
    lng = _parse_optional_float(request.args.get("lng"), name="lng")
    radius_m = _parse_optional_float(request.args.get("radius_m"), name="radius_m")

    if (lat is None) != (lng is None):
        raise ValidationError("lat and lng must both be provided", code="bad_coordinates")
    if lat is not None and not (-90.0 <= lat <= 90.0):
        raise ValidationError("lat must be between -90 and 90", code="bad_lat")
    if lng is not None and not (-180.0 <= lng <= 180.0):
        raise ValidationError("lng must be between -180 and 180", code="bad_lng")
    if radius_m is not None and radius_m <= 0:
        raise ValidationError("radius_m must be positive", code="bad_radius_m")

    alarm_status = (request.args.get("alarm_status") or "").strip() or None

    payload = get_scada_context(
        tenant=tenant,
        asset_uid=asset_uid,
        service_area_id=service_area_id,
        lat=lat,
        lng=lng,
        radius_m=radius_m,
        alarm_status=alarm_status,
    )
    return jsonify(payload), 200


@scada_bacti_bp.post("/scada/alarms/<int:alarm_id>/ack")
@login_required
@require_roles("admin", "supervisor", "tech")
def acknowledge_alarm_route(alarm_id: int):
    """Acknowledge an active SCADA alarm (read-only operational acknowledgement; zero plant control)."""
    alarm = acknowledge_scada_alarm(
        alarm_id=alarm_id,
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
    )
    db.session.commit()
    loaded = db.session.scalar(
        select(ScadaAlarm)
        .where(ScadaAlarm.id == alarm.id)
        .options(
            selectinload(ScadaAlarm.point_obj),
            selectinload(ScadaAlarm.acknowledged_by_user),
            selectinload(ScadaAlarm.service_request_obj),
        )
    )
    assert loaded is not None
    return jsonify(serialize_alarm(loaded)), 200


# ---------------------------------------------------------------------------
# O. Reg. 170/03 2-Step Bacti Sample Checklist Endpoints
# ---------------------------------------------------------------------------


@scada_bacti_bp.get("/water-quality/bacti")
@login_required
def list_bacti_route():
    """List O. Reg. 170/03 2-step bacti sample checklists and dashboard summary counts."""
    page = max(1, request.args.get("page", 1, type=int))
    page_size = min(200, max(1, request.args.get("page_size", 50, type=int)))
    status = (request.args.get("status") or "").strip() or None
    wo_number = (request.args.get("wo_number") or "").strip() or None
    asset_uid = (request.args.get("asset_uid") or "").strip() or None

    result = list_bacti_checklists(
        tenant_id=current_user.tenant_id,
        status=status,
        wo_number=wo_number,
        asset_uid=asset_uid,
        page=page,
        page_size=page_size,
    )
    return jsonify(result), 200


@scada_bacti_bp.post("/water-quality/bacti")
@login_required
@require_roles("admin", "supervisor", "tech")
def create_bacti_route():
    """Spawn a 2-step (24h + 48h) bacti sample checklist for a Category 2 watermain break."""
    data = _validate(BactiChecklistCreate, request.get_json(silent=True) or {})
    checklist = create_bacti_checklist(
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
        payload=data,
    )
    db.session.commit()
    return jsonify(load_serialized_bacti_checklist(checklist.id)), 201


@scada_bacti_bp.patch("/water-quality/bacti/<int:checklist_id>")
@login_required
@require_roles("admin", "supervisor", "tech")
def update_bacti_route(checklist_id: int):
    """Record 24h / 48h sample collection times, results, and lab references."""
    data = _validate(BactiChecklistUpdate, request.get_json(silent=True) or {})
    checklist = update_bacti_checklist(
        checklist_id=checklist_id,
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
        payload=data,
    )
    db.session.commit()
    return jsonify(load_serialized_bacti_checklist(checklist.id)), 200


@scada_bacti_bp.post("/water-quality/bacti/<int:checklist_id>/oro-clear")
@login_required
@require_roles("admin", "supervisor")
def oro_clear_bacti_route(checklist_id: int):
    """ORO sign-off clearing a bacti checklist after both 24h and 48h samples are `'clear'`."""
    data = _validate(BactiOroClearRequest, request.get_json(silent=True) or {})
    checklist = oro_clear_bacti_checklist(
        checklist_id=checklist_id,
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
        payload=data,
    )
    db.session.commit()
    return jsonify(load_serialized_bacti_checklist(checklist.id)), 200
