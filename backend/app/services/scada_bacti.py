"""Business logic for read-only SCADA/AMI telemetry context and O. Reg. 170/03 2-step bacti checklists."""

from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any

from geoalchemy2 import Geography
from sqlalchemy import case, cast, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload
from sqlalchemy.orm.attributes import flag_modified

from app.errors import ConflictError, NotFoundError, ValidationError
from app.extensions import db
from app.models import (
    Asset,
    BactiSampleChecklist,
    IncidentReport,
    ScadaAlarm,
    ScadaTelemetryPoint,
    ServiceArea,
    ServiceRequest,
    Tenant,
    WorkOrder,
)
from app.models.scada_bacti import VALID_BACTI_STATUSES, VALID_SCADA_ALARM_STATUSES
from app.schemas.scada_bacti import (
    BactiChecklistCreate,
    BactiChecklistUpdate,
    BactiOroClearRequest,
    ScadaPointIngest,
)
from app.services.audit import emit_event
from app.services.geometry import geojson_to_wkb, wkb_to_geojson
from app.services.sr_number import next_sr_number
from app.services.sse import publish_tenant_event

_SEVERITY_RANK = case(
    (ScadaAlarm.severity == "critical", 3),
    (ScadaAlarm.severity == "alarm", 2),
    (ScadaAlarm.severity == "warning", 1),
    else_=0,
)

_OPEN_ALARM_STATUSES = ("active", "acknowledged")


def _ensure_tz_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def generate_scada_webhook_secret() -> str:
    """Generate a cryptographically random 32-byte (64-char hex) HMAC secret."""
    return secrets.token_hex(32)


def compute_scada_signature(secret: str, raw_body: bytes) -> str:
    """Compute canonical `sha256=<hex>` HMAC-SHA256 signature for raw webhook bytes."""
    digest = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def verify_scada_signature(
    secret: str | None,
    raw_body: bytes,
    signature_header: str | None,
) -> bool:
    """Constant-time, fail-closed HMAC-SHA256 verification for `X-CityWater-Signature`."""
    if not isinstance(secret, str) or not secret.strip():
        return False
    if not isinstance(signature_header, str):
        return False
    header = signature_header.strip()
    if not header.startswith("sha256="):
        return False
    provided_hex = header[len("sha256=") :].strip().lower()
    if len(provided_hex) != 64:
        return False
    expected_hex = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected_hex, provided_hex)


def map_scada_alarm_to_sr_defaults(point_type: str, severity: str) -> tuple[str, str, str]:
    """Map SCADA point type + alarm severity to valid ServiceRequest (domain, category, priority)."""
    if point_type == "lift_station_wet_well":
        domain = "sewer"
        category = "sewer_backup"
    elif point_type == "zone_pressure":
        domain = "water"
        category = "low_pressure"
    else:
        domain = "water"
        category = "other"

    if severity == "critical":
        priority = "emergency"
    elif severity == "alarm":
        priority = "high"
    else:
        priority = "normal"

    return domain, category, priority


def compute_bacti_due_dates(break_repaired_at: datetime) -> tuple[datetime, datetime]:
    """Compute O. Reg. 170/03 24h and 48h bacteriological sample due timestamps in UTC."""
    repaired_utc = _ensure_tz_utc(break_repaired_at)
    return repaired_utc + timedelta(hours=24), repaired_utc + timedelta(hours=48)


def compute_bacti_status(sample_1_result: str, sample_2_result: str) -> str:
    """Compute non-cleared checklist status from sample results.

    Never returns `'cleared'` — O. Reg. 170/03 clearance requires explicit ORO sign-off.
    """
    if sample_1_result == "positive" or sample_2_result == "positive":
        return "failed_resample_required"
    if sample_1_result == "clear":
        return "awaiting_2nd_clear_sample"
    return "awaiting_1st_sample"


# ---------------------------------------------------------------------------
# SCADA / AMI Read-Only Telemetry Services
# ---------------------------------------------------------------------------


def rotate_scada_webhook_secret(
    *,
    tenant: Tenant,
    user_id: int,
    scada_auto_intake: bool | None = None,
) -> tuple[str, bool]:
    """Rotate per-tenant SCADA webhook HMAC secret and optionally update auto-intake setting."""
    settings_copy = dict(tenant.settings or {})
    prev_configured = bool(settings_copy.get("scada_webhook_secret"))
    prev_auto_intake = bool(settings_copy.get("scada_auto_intake", False))

    secret = generate_scada_webhook_secret()
    auto_intake = prev_auto_intake if scada_auto_intake is None else bool(scada_auto_intake)

    settings_copy["scada_webhook_secret"] = secret
    settings_copy["scada_auto_intake"] = auto_intake
    tenant.settings = settings_copy
    flag_modified(tenant, "settings")

    # Never log the plaintext secret in the audit trail.
    emit_event(
        action="scada.secret_rotated",
        entity_type="Tenant",
        entity_id=str(tenant.id),
        tenant_id=tenant.id,
        user_id=user_id,
        before={"secret_configured": prev_configured, "scada_auto_intake": prev_auto_intake},
        after={"secret_configured": True, "scada_auto_intake": auto_intake},
    )
    return secret, auto_intake


def _resolve_asset_in_tenant(
    *,
    tenant_id: int,
    asset_id: int | None,
    asset_uid: str | None,
) -> Asset | None:
    if asset_id is None and not asset_uid:
        return None
    if asset_id is not None:
        asset = db.session.scalar(select(Asset).where(Asset.id == asset_id, Asset.tenant_id == tenant_id))
        if asset is None:
            raise ValidationError(f"asset {asset_id} not found", code="unknown_asset")
        if asset_uid and asset.asset_uid != asset_uid.strip():
            raise ValidationError("asset_id and asset_uid do not match", code="mismatched_asset")
        return asset
    uid = (asset_uid or "").strip()
    asset = db.session.scalar(select(Asset).where(Asset.asset_uid == uid, Asset.tenant_id == tenant_id))
    if asset is None:
        raise ValidationError(f"asset {uid!r} not found", code="unknown_asset")
    return asset


def _resolve_service_area_in_tenant(
    *,
    tenant_id: int,
    service_area_id: int | None,
    service_area_code: str | None,
) -> ServiceArea | None:
    if service_area_id is None and not service_area_code:
        return None
    if service_area_id is not None:
        area = db.session.scalar(
            select(ServiceArea).where(
                ServiceArea.id == service_area_id,
                ServiceArea.tenant_id == tenant_id,
            )
        )
        if area is None:
            raise ValidationError(f"service area {service_area_id} not found", code="unknown_service_area")
        if service_area_code and area.code != service_area_code.strip():
            raise ValidationError(
                "service_area_id and service_area_code do not match",
                code="mismatched_service_area",
            )
        return area
    code = (service_area_code or "").strip()
    area = db.session.scalar(
        select(ServiceArea).where(
            ServiceArea.code == code,
            ServiceArea.tenant_id == tenant_id,
        )
    )
    if area is None:
        raise ValidationError(f"service area {code!r} not found", code="unknown_service_area")
    return area


def _resolve_work_order_in_tenant(
    *,
    tenant_id: int,
    work_order_id: int | None,
    wo_number: str | None,
) -> WorkOrder | None:
    if work_order_id is None and not wo_number:
        return None
    if work_order_id is not None:
        wo = db.session.scalar(select(WorkOrder).where(WorkOrder.id == work_order_id, WorkOrder.tenant_id == tenant_id))
        if wo is None:
            raise ValidationError(f"work order {work_order_id} not found", code="unknown_work_order")
        if wo_number and wo.wo_number != wo_number.strip():
            raise ValidationError("work_order_id and wo_number do not match", code="mismatched_work_order")
        return wo
    num = (wo_number or "").strip()
    wo = db.session.scalar(select(WorkOrder).where(WorkOrder.wo_number == num, WorkOrder.tenant_id == tenant_id))
    if wo is None:
        raise ValidationError(f"work order {num!r} not found", code="unknown_work_order")
    return wo


def _resolve_incident_report_in_tenant(
    *,
    tenant_id: int,
    incident_report_id: int | None,
    report_number: str | None,
) -> IncidentReport | None:
    if incident_report_id is None and not report_number:
        return None
    if incident_report_id is not None:
        ir = db.session.scalar(
            select(IncidentReport).where(
                IncidentReport.id == incident_report_id,
                IncidentReport.tenant_id == tenant_id,
            )
        )
        if ir is None:
            raise ValidationError(f"incident report {incident_report_id} not found", code="unknown_incident_report")
        if report_number and ir.report_number != report_number.strip():
            raise ValidationError(
                "incident_report_id and report_number do not match",
                code="mismatched_incident_report",
            )
        return ir
    num = (report_number or "").strip()
    ir = db.session.scalar(
        select(IncidentReport).where(
            IncidentReport.report_number == num,
            IncidentReport.tenant_id == tenant_id,
        )
    )
    if ir is None:
        raise ValidationError(f"incident report {num!r} not found", code="unknown_incident_report")
    return ir


def _auto_create_sr_for_alarm(
    *,
    tenant: Tenant,
    point: ScadaTelemetryPoint,
    alarm: ScadaAlarm,
) -> ServiceRequest:
    domain, category, priority = map_scada_alarm_to_sr_defaults(point.point_type, alarm.severity)
    sr: ServiceRequest | None = None
    for attempt in range(3):
        sr_number = next_sr_number(tenant.id)
        try:
            with db.session.begin_nested():
                sr = ServiceRequest(
                    tenant_id=tenant.id,
                    sr_number=sr_number,
                    category=category,
                    domain=domain,
                    status="new",
                    priority=priority,
                    reported_at=alarm.first_seen_at,
                    caller_name="SCADA Telemetry",
                    asset_id=point.asset_id,
                    location=point.location,
                    description=f"[SCADA {alarm.severity.upper()}] {point.label} ({point.point_key}): {alarm.message}",
                    attrs={
                        "source": "scada_alarm",
                        "point_key": point.point_key,
                        "point_type": point.point_type,
                        "dedup_key": alarm.dedup_key,
                        "severity": alarm.severity,
                        "value": str(point.value),
                        "unit": point.unit,
                    },
                )
                db.session.add(sr)
                db.session.flush()
            break
        except IntegrityError:
            if attempt == 2:
                raise
    assert sr is not None
    alarm.service_request_id = sr.id
    emit_event(
        action="scada.alarm_auto_sr",
        entity_type="ScadaAlarm",
        entity_id=str(alarm.id),
        tenant_id=tenant.id,
        after={
            "alarm_id": alarm.id,
            "dedup_key": alarm.dedup_key,
            "service_request_id": sr.id,
            "sr_number": sr.sr_number,
            "point_key": point.point_key,
        },
    )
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
    return sr


def ingest_scada_points(
    *,
    tenant: Tenant,
    items: list[ScadaPointIngest],
) -> dict[str, Any]:
    """Upsert read-only SCADA points, deduplicate alarms, clear recovered points, and optionally auto-create SRs."""
    auto_intake = bool((tenant.settings or {}).get("scada_auto_intake", False))
    point_ids: list[int] = []
    affected_alarm_ids: list[int] = []
    alarms_created = 0
    alarms_deduplicated = 0
    alarms_cleared = 0
    sr_numbers_created: list[str] = []

    for item in items:
        observed_at = _ensure_tz_utc(item.observed_at) if item.observed_at is not None else datetime.now(UTC)
        asset = _resolve_asset_in_tenant(
            tenant_id=tenant.id,
            asset_id=item.asset_id,
            asset_uid=item.asset_uid,
        )
        area = _resolve_service_area_in_tenant(
            tenant_id=tenant.id,
            service_area_id=item.service_area_id,
            service_area_code=item.service_area_code,
        )
        location_wkb = (
            geojson_to_wkb({"type": "Point", "coordinates": [item.lng, item.lat]})
            if item.lat is not None and item.lng is not None
            else None
        )

        point = db.session.scalar(
            select(ScadaTelemetryPoint).where(
                ScadaTelemetryPoint.tenant_id == tenant.id,
                ScadaTelemetryPoint.point_key == item.point_key,
            )
        )
        if point is None:
            point = ScadaTelemetryPoint(
                tenant_id=tenant.id,
                point_key=item.point_key,
                label=item.label,
                point_type=item.point_type,
                value=item.value,
                unit=item.unit,
                status=item.status,
                asset_id=asset.id if asset is not None else None,
                service_area_id=area.id if area is not None else None,
                location=location_wkb,
                observed_at=observed_at,
                meta=dict(item.meta or {}),
            )
            db.session.add(point)
            db.session.flush()
        else:
            point.label = item.label
            point.point_type = item.point_type
            point.value = item.value
            point.unit = item.unit
            point.status = item.status
            point.observed_at = observed_at
            point.meta = dict(item.meta or {})
            if asset is not None:
                point.asset_id = asset.id
            if area is not None:
                point.service_area_id = area.id
            if location_wkb is not None:
                point.location = location_wkb
            flag_modified(point, "meta")
            db.session.flush()

        point_ids.append(point.id)

        if item.status == "normal":
            open_alarms = db.session.scalars(
                select(ScadaAlarm).where(
                    ScadaAlarm.tenant_id == tenant.id,
                    ScadaAlarm.point_id == point.id,
                    ScadaAlarm.status.in_(_OPEN_ALARM_STATUSES),
                )
            ).all()
            for alarm in open_alarms:
                alarm.status = "cleared"
                alarm.last_seen_at = observed_at
                alarms_cleared += 1
                affected_alarm_ids.append(alarm.id)
        else:
            alarm_spec = item.alarm
            raw_dedup = (
                (alarm_spec.dedup_key if alarm_spec and alarm_spec.dedup_key else None)
                or item.dedup_key
                or f"{point.point_key}:{item.status}"
            ).strip()
            severity = (
                (alarm_spec.severity if alarm_spec and alarm_spec.severity else None)
                or item.severity
                or ("alarm" if item.status == "alarm" else "warning")
            )
            message = (
                (alarm_spec.message if alarm_spec and alarm_spec.message else None)
                or item.message
                or f"{point.label} ({point.point_key}) reported {item.status}: {point.value} {point.unit}"
            ).strip()

            existing_alarm = db.session.scalar(
                select(ScadaAlarm)
                .where(
                    ScadaAlarm.tenant_id == tenant.id,
                    ScadaAlarm.dedup_key == raw_dedup,
                    ScadaAlarm.status.in_(_OPEN_ALARM_STATUSES),
                )
                .order_by(ScadaAlarm.id.desc())
            )
            if existing_alarm is not None:
                existing_alarm.point_id = point.id
                existing_alarm.occurrences += 1
                existing_alarm.last_seen_at = observed_at
                existing_alarm.severity = severity
                existing_alarm.message = message
                alarms_deduplicated += 1
                affected_alarm_ids.append(existing_alarm.id)
            else:
                new_alarm = ScadaAlarm(
                    tenant_id=tenant.id,
                    point_id=point.id,
                    dedup_key=raw_dedup,
                    severity=severity,
                    message=message,
                    status="active",
                    occurrences=1,
                    first_seen_at=observed_at,
                    last_seen_at=observed_at,
                )
                db.session.add(new_alarm)
                db.session.flush()
                alarms_created += 1
                affected_alarm_ids.append(new_alarm.id)
                if auto_intake:
                    sr = _auto_create_sr_for_alarm(tenant=tenant, point=point, alarm=new_alarm)
                    sr_numbers_created.append(sr.sr_number)

    db.session.flush()

    unique_point_ids = list(dict.fromkeys(point_ids))
    unique_alarm_ids = list(dict.fromkeys(affected_alarm_ids))

    loaded_points = (
        db.session.scalars(
            select(ScadaTelemetryPoint)
            .where(ScadaTelemetryPoint.id.in_(unique_point_ids))
            .options(
                selectinload(ScadaTelemetryPoint.asset_obj),
                selectinload(ScadaTelemetryPoint.service_area_obj),
            )
        ).all()
        if unique_point_ids
        else []
    )
    points_by_id = {p.id: p for p in loaded_points}

    loaded_alarms = (
        db.session.scalars(
            select(ScadaAlarm)
            .where(ScadaAlarm.id.in_(unique_alarm_ids))
            .options(
                selectinload(ScadaAlarm.point_obj),
                selectinload(ScadaAlarm.acknowledged_by_user),
                selectinload(ScadaAlarm.service_request_obj),
            )
        ).all()
        if unique_alarm_ids
        else []
    )
    alarms_by_id = {a.id: a for a in loaded_alarms}

    return {
        "ingested": len(items),
        "points": [serialize_telemetry_point(points_by_id[pid]) for pid in unique_point_ids if pid in points_by_id],
        "alarms_created": alarms_created,
        "alarms_deduplicated": alarms_deduplicated,
        "alarms_cleared": alarms_cleared,
        "service_requests_created": sr_numbers_created,
        "alarms": [serialize_alarm(alarms_by_id[aid]) for aid in unique_alarm_ids if aid in alarms_by_id],
    }


def get_scada_context(
    *,
    tenant: Tenant,
    asset_uid: str | None = None,
    service_area_id: int | None = None,
    lat: float | None = None,
    lng: float | None = None,
    radius_m: float | None = None,
    alarm_status: str | None = None,
) -> dict[str, Any]:
    """Return read-only SCADA telemetry points and active alarms for investigation context."""
    settings = tenant.settings if isinstance(tenant.settings, dict) else {}
    webhook_configured = bool(settings.get("scada_webhook_secret"))
    auto_intake = bool(settings.get("scada_auto_intake", False))

    stmt = select(ScadaTelemetryPoint).where(ScadaTelemetryPoint.tenant_id == tenant.id)
    has_point_filter = False

    if asset_uid:
        has_point_filter = True
        asset = db.session.scalar(
            select(Asset).where(Asset.asset_uid == asset_uid.strip(), Asset.tenant_id == tenant.id)
        )
        if asset is None:
            return {
                "read_only": True,
                "webhook_configured": webhook_configured,
                "scada_auto_intake": auto_intake,
                "points": [],
                "alarms": [],
                "summary": {
                    "total_points": 0,
                    "alarm_points": 0,
                    "warning_points": 0,
                    "active_alarms": 0,
                    "acknowledged_alarms": 0,
                },
            }
        if radius_m is not None and asset.geom is not None:
            clamped = max(1.0, min(50_000.0, radius_m))
            radius_deg = max(0.01, clamped / 15_000.0)
            stmt = stmt.where(
                or_(
                    ScadaTelemetryPoint.asset_id == asset.id,
                    (
                        ScadaTelemetryPoint.location.is_not(None)
                        & func.ST_DWithin(ScadaTelemetryPoint.location, asset.geom, radius_deg)
                        & func.ST_DWithin(
                            cast(ScadaTelemetryPoint.location, Geography),
                            cast(asset.geom, Geography),
                            clamped,
                        )
                    ),
                )
            )
        else:
            stmt = stmt.where(ScadaTelemetryPoint.asset_id == asset.id)

    if service_area_id is not None:
        has_point_filter = True
        stmt = stmt.where(ScadaTelemetryPoint.service_area_id == service_area_id)

    if lat is not None and lng is not None:
        has_point_filter = True
        clamped = max(1.0, min(50_000.0, radius_m if radius_m is not None else 1000.0))
        radius_deg = max(0.01, clamped / 15_000.0)
        ref_wkb = geojson_to_wkb({"type": "Point", "coordinates": [lng, lat]})
        stmt = stmt.where(
            ScadaTelemetryPoint.location.is_not(None),
            func.ST_DWithin(ScadaTelemetryPoint.location, ref_wkb, radius_deg),
            func.ST_DWithin(
                cast(ScadaTelemetryPoint.location, Geography),
                cast(ref_wkb, Geography),
                clamped,
            ),
        )

    points = db.session.scalars(
        stmt.options(
            selectinload(ScadaTelemetryPoint.asset_obj),
            selectinload(ScadaTelemetryPoint.service_area_obj),
        )
        .order_by(ScadaTelemetryPoint.observed_at.desc(), ScadaTelemetryPoint.id.desc())
        .limit(200)
    ).all()

    alarm_stmt = select(ScadaAlarm).where(ScadaAlarm.tenant_id == tenant.id)
    if alarm_status:
        cleaned_status = alarm_status.strip().lower()
        if cleaned_status not in VALID_SCADA_ALARM_STATUSES:
            raise ValidationError(
                f"alarm_status must be one of: {', '.join(VALID_SCADA_ALARM_STATUSES)}",
                code="bad_alarm_status",
            )
        alarm_stmt = alarm_stmt.where(ScadaAlarm.status == cleaned_status)
    else:
        alarm_stmt = alarm_stmt.where(ScadaAlarm.status.in_(_OPEN_ALARM_STATUSES))

    if has_point_filter:
        matched_ids = [p.id for p in points]
        if matched_ids:
            alarm_stmt = alarm_stmt.where(ScadaAlarm.point_id.in_(matched_ids))
        else:
            alarms: list[ScadaAlarm] = []
            return {
                "read_only": True,
                "webhook_configured": webhook_configured,
                "scada_auto_intake": auto_intake,
                "points": [],
                "alarms": alarms,
                "summary": {
                    "total_points": 0,
                    "alarm_points": 0,
                    "warning_points": 0,
                    "active_alarms": 0,
                    "acknowledged_alarms": 0,
                },
            }

    alarms = db.session.scalars(
        alarm_stmt.options(
            selectinload(ScadaAlarm.point_obj),
            selectinload(ScadaAlarm.acknowledged_by_user),
            selectinload(ScadaAlarm.service_request_obj),
        )
        .order_by(_SEVERITY_RANK.desc(), ScadaAlarm.last_seen_at.desc(), ScadaAlarm.id.desc())
        .limit(200)
    ).all()

    return {
        "read_only": True,
        "webhook_configured": webhook_configured,
        "scada_auto_intake": auto_intake,
        "points": [serialize_telemetry_point(p) for p in points],
        "alarms": [serialize_alarm(a) for a in alarms],
        "summary": {
            "total_points": len(points),
            "alarm_points": sum(1 for p in points if p.status == "alarm"),
            "warning_points": sum(1 for p in points if p.status == "warning"),
            "active_alarms": sum(1 for a in alarms if a.status == "active"),
            "acknowledged_alarms": sum(1 for a in alarms if a.status == "acknowledged"),
        },
    }


def acknowledge_scada_alarm(
    *,
    alarm_id: int,
    tenant_id: int,
    user_id: int,
) -> ScadaAlarm:
    """Acknowledge an active SCADA alarm within the caller's tenant."""
    alarm = db.session.scalar(
        select(ScadaAlarm).where(
            ScadaAlarm.id == alarm_id,
            ScadaAlarm.tenant_id == tenant_id,
        )
    )
    if alarm is None:
        raise NotFoundError(f"SCADA alarm {alarm_id} not found")
    if alarm.status == "cleared":
        raise ConflictError("cleared SCADA alarm cannot be acknowledged", code="alarm_cleared")

    prev_status = alarm.status
    now = datetime.now(UTC)
    alarm.status = "acknowledged"
    alarm.acknowledged_at = now
    alarm.acknowledged_by = user_id

    emit_event(
        action="scada.alarm_acked",
        entity_type="ScadaAlarm",
        entity_id=str(alarm.id),
        tenant_id=tenant_id,
        user_id=user_id,
        before={"status": prev_status},
        after={
            "alarm_id": alarm.id,
            "dedup_key": alarm.dedup_key,
            "status": alarm.status,
            "acknowledged_at": now.isoformat(),
            "acknowledged_by": user_id,
        },
    )
    return alarm


def serialize_telemetry_point(point: ScadaTelemetryPoint) -> dict[str, Any]:
    asset = point.asset_obj
    area = point.service_area_obj
    return {
        "id": point.id,
        "point_key": point.point_key,
        "label": point.label,
        "point_type": point.point_type,
        "value": str(point.value),
        "unit": point.unit,
        "status": point.status,
        "asset_id": point.asset_id,
        "asset_uid": asset.asset_uid if asset is not None else None,
        "service_area_id": point.service_area_id,
        "service_area_code": area.code if area is not None else None,
        "service_area_name": area.name if area is not None else None,
        "location": wkb_to_geojson(point.location),
        "observed_at": point.observed_at.isoformat(),
        "meta": point.meta or {},
        "created_at": point.created_at.isoformat(),
        "updated_at": point.updated_at.isoformat(),
    }


def serialize_alarm(alarm: ScadaAlarm) -> dict[str, Any]:
    point = alarm.point_obj
    ack_user = alarm.acknowledged_by_user
    sr = alarm.service_request_obj
    return {
        "id": alarm.id,
        "point_id": alarm.point_id,
        "point_key": point.point_key if point is not None else None,
        "point_label": point.label if point is not None else None,
        "point_type": point.point_type if point is not None else None,
        "dedup_key": alarm.dedup_key,
        "severity": alarm.severity,
        "message": alarm.message,
        "status": alarm.status,
        "occurrences": alarm.occurrences,
        "first_seen_at": alarm.first_seen_at.isoformat(),
        "last_seen_at": alarm.last_seen_at.isoformat(),
        "acknowledged_at": alarm.acknowledged_at.isoformat() if alarm.acknowledged_at else None,
        "acknowledged_by": alarm.acknowledged_by,
        "acknowledged_by_name": ack_user.full_name if ack_user is not None else None,
        "service_request_id": alarm.service_request_id,
        "sr_number": sr.sr_number if sr is not None else None,
        "created_at": alarm.created_at.isoformat(),
        "updated_at": alarm.updated_at.isoformat(),
    }


# ---------------------------------------------------------------------------
# O. Reg. 170/03 2-Step Bacti Sample Checklist Services
# ---------------------------------------------------------------------------


def _bacti_summary(tenant_id: int) -> dict[str, int]:
    rows = db.session.execute(
        select(BactiSampleChecklist.status, func.count(BactiSampleChecklist.id))
        .where(BactiSampleChecklist.tenant_id == tenant_id)
        .group_by(BactiSampleChecklist.status)
    ).all()
    counts = {status: 0 for status in VALID_BACTI_STATUSES}
    for status, count in rows:
        if status in counts:
            counts[status] = int(count)
    counts["active_total"] = (
        counts["awaiting_1st_sample"] + counts["awaiting_2nd_clear_sample"] + counts["failed_resample_required"]
    )
    return counts


def _load_bacti_checklist(checklist_id: int) -> BactiSampleChecklist:
    loaded = db.session.scalar(
        select(BactiSampleChecklist)
        .where(BactiSampleChecklist.id == checklist_id)
        .options(
            selectinload(BactiSampleChecklist.work_order_obj),
            selectinload(BactiSampleChecklist.incident_report_obj),
            selectinload(BactiSampleChecklist.asset_obj),
            selectinload(BactiSampleChecklist.created_by_user),
            selectinload(BactiSampleChecklist.oro_cleared_by_user),
        )
    )
    assert loaded is not None
    return loaded


def list_bacti_checklists(
    *,
    tenant_id: int,
    status: str | None = None,
    wo_number: str | None = None,
    asset_uid: str | None = None,
    page: int = 1,
    page_size: int = 50,
) -> dict[str, Any]:
    """List O. Reg. 170/03 bacti checklists and tenant-wide dashboard summary counts."""
    summary = _bacti_summary(tenant_id)
    stmt = select(BactiSampleChecklist).where(BactiSampleChecklist.tenant_id == tenant_id)

    if status:
        cleaned_status = status.strip()
        if cleaned_status not in VALID_BACTI_STATUSES:
            raise ValidationError(
                f"status must be one of: {', '.join(VALID_BACTI_STATUSES)}",
                code="bad_bacti_status",
            )
        stmt = stmt.where(BactiSampleChecklist.status == cleaned_status)

    if wo_number:
        wo = db.session.scalar(
            select(WorkOrder).where(WorkOrder.wo_number == wo_number.strip(), WorkOrder.tenant_id == tenant_id)
        )
        if wo is None:
            return {"items": [], "page": page, "page_size": page_size, "total": 0, "summary": summary}
        stmt = stmt.where(BactiSampleChecklist.work_order_id == wo.id)

    if asset_uid:
        asset = db.session.scalar(
            select(Asset).where(Asset.asset_uid == asset_uid.strip(), Asset.tenant_id == tenant_id)
        )
        if asset is None:
            return {"items": [], "page": page, "page_size": page_size, "total": 0, "summary": summary}
        stmt = stmt.where(BactiSampleChecklist.asset_id == asset.id)

    total = db.session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.session.scalars(
        stmt.options(
            selectinload(BactiSampleChecklist.work_order_obj),
            selectinload(BactiSampleChecklist.incident_report_obj),
            selectinload(BactiSampleChecklist.asset_obj),
            selectinload(BactiSampleChecklist.created_by_user),
            selectinload(BactiSampleChecklist.oro_cleared_by_user),
        )
        .order_by(BactiSampleChecklist.sample_1_due_at.asc(), BactiSampleChecklist.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    return {
        "items": [serialize_bacti_checklist(r) for r in rows],
        "page": page,
        "page_size": page_size,
        "total": total,
        "summary": summary,
    }


def create_bacti_checklist(
    *,
    tenant_id: int,
    user_id: int,
    payload: BactiChecklistCreate,
) -> BactiSampleChecklist:
    """Spawn a 2-step (24h + 48h) O. Reg. 170/03 bacti sample checklist."""
    wo = _resolve_work_order_in_tenant(
        tenant_id=tenant_id,
        work_order_id=payload.work_order_id,
        wo_number=payload.wo_number,
    )
    ir = _resolve_incident_report_in_tenant(
        tenant_id=tenant_id,
        incident_report_id=payload.incident_report_id,
        report_number=payload.report_number,
    )
    asset = _resolve_asset_in_tenant(
        tenant_id=tenant_id,
        asset_id=payload.asset_id,
        asset_uid=payload.asset_uid,
    )

    resolved_wo_id = wo.id if wo is not None else (ir.work_order_id if ir is not None else None)
    resolved_asset_id = (
        asset.id
        if asset is not None
        else (ir.asset_id if ir is not None and ir.asset_id is not None else (wo.asset_id if wo is not None else None))
    )

    repaired_at = (
        _ensure_tz_utc(payload.break_repaired_at) if payload.break_repaired_at is not None else datetime.now(UTC)
    )
    sample_1_due, sample_2_due = compute_bacti_due_dates(repaired_at)

    checklist = BactiSampleChecklist(
        tenant_id=tenant_id,
        work_order_id=resolved_wo_id,
        incident_report_id=ir.id if ir is not None else None,
        asset_id=resolved_asset_id,
        category=payload.category,
        status="awaiting_1st_sample",
        break_repaired_at=repaired_at,
        sample_1_due_at=sample_1_due,
        sample_1_result="pending",
        sample_2_due_at=sample_2_due,
        sample_2_result="pending",
        created_by=user_id,
    )
    db.session.add(checklist)
    db.session.flush()

    emit_event(
        action="bacti.created",
        entity_type="BactiSampleChecklist",
        entity_id=str(checklist.id),
        tenant_id=tenant_id,
        user_id=user_id,
        after={
            "checklist_id": checklist.id,
            "category": checklist.category,
            "status": checklist.status,
            "work_order_id": checklist.work_order_id,
            "incident_report_id": checklist.incident_report_id,
            "asset_id": checklist.asset_id,
            "break_repaired_at": repaired_at.isoformat(),
            "sample_1_due_at": sample_1_due.isoformat(),
            "sample_2_due_at": sample_2_due.isoformat(),
        },
    )
    return checklist


def update_bacti_checklist(
    *,
    checklist_id: int,
    tenant_id: int,
    user_id: int,
    payload: BactiChecklistUpdate,
) -> BactiSampleChecklist:
    """Update Sample 1 / Sample 2 collection & lab results; auto-recomputes status without auto-clearing."""
    checklist = db.session.scalar(
        select(BactiSampleChecklist).where(
            BactiSampleChecklist.id == checklist_id,
            BactiSampleChecklist.tenant_id == tenant_id,
        )
    )
    if checklist is None:
        raise NotFoundError(f"bacti checklist {checklist_id} not found")
    if checklist.status == "cleared":
        raise ConflictError("cleared bacti checklist cannot be modified", code="bacti_already_cleared")

    before = {
        "status": checklist.status,
        "sample_1_result": checklist.sample_1_result,
        "sample_1_lab_ref": checklist.sample_1_lab_ref,
        "sample_1_collected_at": checklist.sample_1_collected_at.isoformat()
        if checklist.sample_1_collected_at
        else None,
        "sample_2_result": checklist.sample_2_result,
        "sample_2_lab_ref": checklist.sample_2_lab_ref,
        "sample_2_collected_at": checklist.sample_2_collected_at.isoformat()
        if checklist.sample_2_collected_at
        else None,
    }

    fields = payload.model_fields_set
    now = datetime.now(UTC)

    if "break_repaired_at" in fields and payload.break_repaired_at is not None:
        repaired_at = _ensure_tz_utc(payload.break_repaired_at)
        checklist.break_repaired_at = repaired_at
        checklist.sample_1_due_at, checklist.sample_2_due_at = compute_bacti_due_dates(repaired_at)

    if "sample_1_collected_at" in fields:
        checklist.sample_1_collected_at = (
            _ensure_tz_utc(payload.sample_1_collected_at) if payload.sample_1_collected_at is not None else None
        )
    if "sample_1_result" in fields and payload.sample_1_result is not None:
        checklist.sample_1_result = payload.sample_1_result
        if (
            payload.sample_1_result in ("clear", "positive")
            and "sample_1_collected_at" not in fields
            and checklist.sample_1_collected_at is None
        ):
            checklist.sample_1_collected_at = now
    if "sample_1_lab_ref" in fields:
        checklist.sample_1_lab_ref = (payload.sample_1_lab_ref or "").strip() or None

    if "sample_2_collected_at" in fields:
        checklist.sample_2_collected_at = (
            _ensure_tz_utc(payload.sample_2_collected_at) if payload.sample_2_collected_at is not None else None
        )
    if "sample_2_result" in fields and payload.sample_2_result is not None:
        checklist.sample_2_result = payload.sample_2_result
        if (
            payload.sample_2_result in ("clear", "positive")
            and "sample_2_collected_at" not in fields
            and checklist.sample_2_collected_at is None
        ):
            checklist.sample_2_collected_at = now
    if "sample_2_lab_ref" in fields:
        checklist.sample_2_lab_ref = (payload.sample_2_lab_ref or "").strip() or None

    checklist.status = compute_bacti_status(checklist.sample_1_result, checklist.sample_2_result)

    emit_event(
        action="bacti.updated",
        entity_type="BactiSampleChecklist",
        entity_id=str(checklist.id),
        tenant_id=tenant_id,
        user_id=user_id,
        before=before,
        after={
            "checklist_id": checklist.id,
            "status": checklist.status,
            "sample_1_result": checklist.sample_1_result,
            "sample_1_lab_ref": checklist.sample_1_lab_ref,
            "sample_1_collected_at": (
                checklist.sample_1_collected_at.isoformat() if checklist.sample_1_collected_at else None
            ),
            "sample_2_result": checklist.sample_2_result,
            "sample_2_lab_ref": checklist.sample_2_lab_ref,
            "sample_2_collected_at": (
                checklist.sample_2_collected_at.isoformat() if checklist.sample_2_collected_at else None
            ),
        },
    )
    return checklist


def oro_clear_bacti_checklist(
    *,
    checklist_id: int,
    tenant_id: int,
    user_id: int,
    payload: BactiOroClearRequest,
) -> BactiSampleChecklist:
    """ORO sign-off clearing a 2-step bacti checklist after BOTH samples are verified `'clear'`."""
    checklist = db.session.scalar(
        select(BactiSampleChecklist).where(
            BactiSampleChecklist.id == checklist_id,
            BactiSampleChecklist.tenant_id == tenant_id,
        )
    )
    if checklist is None:
        raise NotFoundError(f"bacti checklist {checklist_id} not found")
    if checklist.status == "cleared":
        raise ConflictError("bacti checklist is already cleared", code="bacti_already_cleared")
    if checklist.sample_1_result != "clear" or checklist.sample_2_result != "clear":
        raise ValidationError(
            "both sample_1_result and sample_2_result must be 'clear' before ORO sign-off",
            code="bacti_samples_not_clear",
        )

    cleared_at = _ensure_tz_utc(payload.cleared_at) if payload.cleared_at is not None else datetime.now(UTC)
    prev_status = checklist.status
    checklist.status = "cleared"
    checklist.oro_cleared_at = cleared_at
    checklist.oro_cleared_by = user_id
    checklist.oro_notes = (payload.oro_notes or "").strip() or None

    emit_event(
        action="bacti.oro_cleared",
        entity_type="BactiSampleChecklist",
        entity_id=str(checklist.id),
        tenant_id=tenant_id,
        user_id=user_id,
        before={"status": prev_status},
        after={
            "checklist_id": checklist.id,
            "status": checklist.status,
            "oro_cleared_at": cleared_at.isoformat(),
            "oro_cleared_by": user_id,
            "oro_notes": checklist.oro_notes,
            "regulation": "O. Reg. 170/03",
        },
    )
    return checklist


def serialize_bacti_checklist(item: BactiSampleChecklist) -> dict[str, Any]:
    wo = item.work_order_obj
    ir = item.incident_report_obj
    asset = item.asset_obj
    creator = item.created_by_user
    oro_user = item.oro_cleared_by_user
    return {
        "id": item.id,
        "work_order_id": item.work_order_id,
        "wo_number": wo.wo_number if wo is not None else None,
        "incident_report_id": item.incident_report_id,
        "report_number": ir.report_number if ir is not None else None,
        "asset_id": item.asset_id,
        "asset_uid": asset.asset_uid if asset is not None else None,
        "asset_class_code": asset.class_code if asset is not None else None,
        "asset_address": asset.address_cached if asset is not None else None,
        "category": item.category,
        "status": item.status,
        "ready_for_oro_clear": (
            item.status != "cleared" and item.sample_1_result == "clear" and item.sample_2_result == "clear"
        ),
        "break_repaired_at": item.break_repaired_at.isoformat(),
        "sample_1_due_at": item.sample_1_due_at.isoformat(),
        "sample_1_collected_at": item.sample_1_collected_at.isoformat() if item.sample_1_collected_at else None,
        "sample_1_result": item.sample_1_result,
        "sample_1_lab_ref": item.sample_1_lab_ref,
        "sample_2_due_at": item.sample_2_due_at.isoformat(),
        "sample_2_collected_at": item.sample_2_collected_at.isoformat() if item.sample_2_collected_at else None,
        "sample_2_result": item.sample_2_result,
        "sample_2_lab_ref": item.sample_2_lab_ref,
        "oro_cleared_at": item.oro_cleared_at.isoformat() if item.oro_cleared_at else None,
        "oro_cleared_by": item.oro_cleared_by,
        "oro_cleared_by_name": oro_user.full_name if oro_user is not None else None,
        "oro_notes": item.oro_notes,
        "created_by": item.created_by,
        "created_by_name": creator.full_name if creator is not None else None,
        "created_at": item.created_at.isoformat(),
        "updated_at": item.updated_at.isoformat(),
    }


def load_serialized_bacti_checklist(checklist_id: int) -> dict[str, Any]:
    return serialize_bacti_checklist(_load_bacti_checklist(checklist_id))
