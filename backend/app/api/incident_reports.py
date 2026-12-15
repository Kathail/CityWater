"""Phase 3A API endpoints: Incident Reports, 1-Click Locate Requests & Door-Hanger Packets."""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, time
from typing import Any

from flask import Blueprint, Response, jsonify, request, stream_with_context
from flask_login import current_user, login_required
from sqlalchemy import func, or_, select
from sqlalchemy.orm import selectinload
from sqlalchemy.orm.attributes import flag_modified

from app.api import validate_request as _validate
from app.errors import ConflictError, NotFoundError, ValidationError
from app.extensions import db
from app.models import (
    VALID_INCIDENT_REPORT_STATUSES,
    Asset,
    IncidentReport,
    Tenant,
    WorkOrder,
    WorkOrderAsset,
)
from app.schemas.incident_report import (
    DoorHangerPacketCreate,
    LocateRequestCreate,
    SewerBackupCreate,
    SewerBackupUpdate,
    SpawnCctvRequest,
    WatermainBreakCreate,
    WatermainBreakUpdate,
)
from app.services.audit import emit_event
from app.services.incident_pdfs import (
    render_door_hanger_pdf,
    render_locate_request_pdf,
    render_sewer_backup_pdf,
    render_watermain_break_pdf,
)
from app.services.incident_reports import (
    apply_sewer_backup_patch,
    apply_watermain_break_patch,
    build_door_hanger_snapshot,
    build_locate_request_packet,
    build_sewer_backup_snapshot,
    build_watermain_break_snapshot,
    finalize_incident_report,
    format_locate_request_text,
    next_report_number,
    safe_content_disposition_filename,
    serialize_incident_report,
    sewer_backups_table,
    spawn_cctv_followup_wo,
    watermain_breaks_table,
)
from app.services.isolation import parse_bypass_valve_ids
from app.services.locates import get_locate_info
from app.services.permissions import can_view_work_order, require_roles, user_roles
from app.services.report_renderers import render_csv_lines, render_pdf

incident_reports_bp = Blueprint("incident_reports", __name__, url_prefix="/api/v1")

_VALID_EXPORT_FORMATS = frozenset({"json", "csv", "pdf"})
_VALID_LOCATE_FORMATS = frozenset({"json", "pdf", "text"})
_VALID_DOOR_HANGER_FORMATS = frozenset({"json", "pdf"})
_TERMINAL_WO_STATUSES = frozenset({"completed", "cancelled"})
_MAX_EXPORT_ROWS = 5_000


def _current_tenant() -> Tenant:
    tenant = db.session.get(Tenant, current_user.tenant_id)
    if tenant is None:
        raise NotFoundError("tenant not found")
    return tenant


def _tenant_logo(tenant: Tenant) -> str | None:
    logo = (tenant.settings or {}).get("logo_url")
    return logo if isinstance(logo, str) else None


def _parse_date_filter(raw: str | None, *, name: str) -> datetime | None:
    if not raw:
        return None
    try:
        if len(raw) == 10:
            base = datetime.fromisoformat(raw)
            return datetime.combine(base.date(), time.max, tzinfo=UTC) if name == "to" else base.replace(tzinfo=UTC)
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)
    except ValueError as err:
        raise ValidationError(f"`{name}` must be an ISO-8601 date or datetime", code="bad_date") from err


def _get_wo(wo_number: str) -> WorkOrder:
    wo = db.session.scalar(
        select(WorkOrder)
        .options(
            selectinload(WorkOrder.tasks),
            selectinload(WorkOrder.time_logs),
            selectinload(WorkOrder.materials),
            selectinload(WorkOrder.attachments),
        )
        .where(
            WorkOrder.wo_number == wo_number,
            WorkOrder.tenant_id == current_user.tenant_id,
        )
    )
    if wo is None or not can_view_work_order(current_user, wo):
        raise NotFoundError(f"work order {wo_number} not found")
    return wo


def _get_asset(asset_uid: str) -> Asset:
    asset = db.session.scalar(
        select(Asset).where(
            Asset.asset_uid == asset_uid,
            Asset.tenant_id == current_user.tenant_id,
        )
    )
    if asset is None:
        raise NotFoundError(f"asset {asset_uid} not found")
    return asset


def _can_view_report(report: IncidentReport) -> bool:
    if user_roles(current_user) & {"admin", "supervisor", "readonly"}:
        return True
    if report.created_by == current_user.id:
        return True
    if report.work_order_id is not None:
        wo = db.session.scalar(
            select(WorkOrder).where(
                WorkOrder.id == report.work_order_id,
                WorkOrder.tenant_id == current_user.tenant_id,
            )
        )
        if wo is not None and can_view_work_order(current_user, wo):
            return True
    return False


def _get_report(report_number: str, *, report_type: str) -> IncidentReport:
    report = db.session.scalar(
        select(IncidentReport).where(
            IncidentReport.report_number == report_number,
            IncidentReport.report_type == report_type,
            IncidentReport.tenant_id == current_user.tenant_id,
        )
    )
    if report is None or not _can_view_report(report):
        raise NotFoundError(f"incident report {report_number} not found")
    return report


def _resolve_wo_and_asset(
    wo_number: str | None,
    asset_uid: str | None,
) -> tuple[WorkOrder | None, Asset | None]:
    wo: WorkOrder | None = _get_wo(wo_number) if wo_number else None
    asset: Asset | None = _get_asset(asset_uid) if asset_uid else None
    if asset is None and wo is not None and wo.asset_id is not None:
        asset = db.session.scalar(
            select(Asset).where(
                Asset.id == wo.asset_id,
                Asset.tenant_id == current_user.tenant_id,
            )
        )
    return wo, asset


def _list_reports_response(
    *,
    report_type: str,
    title: str,
    slug: str,
    table_builder: Callable[[list[IncidentReport]], tuple[list[str], list[list[Any]]]],
) -> Response:
    fmt = (request.args.get("format") or "json").lower()
    if fmt not in _VALID_EXPORT_FORMATS:
        raise ValidationError(
            f"format must be one of {sorted(_VALID_EXPORT_FORMATS)}",
            code="bad_format",
        )

    stmt = select(IncidentReport).where(
        IncidentReport.report_type == report_type,
        IncidentReport.tenant_id == current_user.tenant_id,
    )

    if not (user_roles(current_user) & {"admin", "supervisor", "readonly"}):
        assigned_wo_ids = select(WorkOrder.id).where(
            WorkOrder.tenant_id == current_user.tenant_id,
            WorkOrder.assigned_to == current_user.id,
        )
        stmt = stmt.where(
            or_(
                IncidentReport.created_by == current_user.id,
                IncidentReport.work_order_id.in_(assigned_wo_ids),
            )
        )

    status_filter = request.args.get("status")
    if status_filter:
        if status_filter not in VALID_INCIDENT_REPORT_STATUSES:
            raise ValidationError(
                f"status must be one of {VALID_INCIDENT_REPORT_STATUSES}",
                code="bad_status",
            )
        stmt = stmt.where(IncidentReport.status == status_filter)

    date_from = _parse_date_filter(request.args.get("from"), name="from")
    date_to = _parse_date_filter(request.args.get("to"), name="to")
    if date_from is not None:
        stmt = stmt.where(IncidentReport.occurred_at >= date_from)
    if date_to is not None:
        stmt = stmt.where(IncidentReport.occurred_at <= date_to)

    empty_subtitle: str | None = None
    asset_uid = request.args.get("asset_uid")
    if asset_uid:
        asset_id = db.session.scalar(
            select(Asset.id).where(Asset.asset_uid == asset_uid, Asset.tenant_id == current_user.tenant_id)
        )
        if asset_id is None:
            empty_subtitle = "No matching asset"
        else:
            stmt = stmt.where(IncidentReport.asset_id == asset_id)

    wo_number = request.args.get("wo_number")
    if wo_number and empty_subtitle is None:
        wo_id = db.session.scalar(
            select(WorkOrder.id).where(
                WorkOrder.wo_number == wo_number,
                WorkOrder.tenant_id == current_user.tenant_id,
            )
        )
        if wo_id is None:
            empty_subtitle = "No matching work order"
        else:
            stmt = stmt.where(IncidentReport.work_order_id == wo_id)

    if empty_subtitle is not None:
        subtitle = empty_subtitle
    else:
        parts: list[str] = []
        if date_from and date_to:
            parts.append(f"From {date_from.date()} to {date_to.date()}")
        elif date_from:
            parts.append(f"From {date_from.date()}")
        elif date_to:
            parts.append(f"Through {date_to.date()}")
        else:
            parts.append("All time")
        if status_filter:
            parts.append(f"status={status_filter}")
        subtitle = " · ".join(parts)

    generated_at = datetime.now(UTC)
    tenant = _current_tenant()
    ordered = stmt.order_by(IncidentReport.occurred_at.desc().nullslast(), IncidentReport.id.desc())

    if fmt == "json":
        page = max(1, request.args.get("page", 1, type=int))
        page_size = min(200, max(1, request.args.get("page_size", 50, type=int)))
        if empty_subtitle is not None:
            total = 0
            reports: list[IncidentReport] = []
        else:
            total = int(db.session.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
            reports = list(db.session.scalars(ordered.offset((page - 1) * page_size).limit(page_size)).all())

        payload: dict[str, Any] = {
            "title": title,
            "subtitle": subtitle,
            "items": [serialize_incident_report(r, include_snapshot=False) for r in reports],
            "total": total,
            "page": page,
            "page_size": page_size,
            "generated_at": generated_at.isoformat(),
            "tenant": tenant.name,
        }
        if (request.args.get("include_rows") or "").lower() in ("true", "1", "yes"):
            headers, rows = table_builder(reports)
            payload["headers"] = headers
            payload["rows"] = rows
        return jsonify(payload)

    reports = [] if empty_subtitle is not None else list(db.session.scalars(ordered.limit(_MAX_EXPORT_ROWS)).all())
    headers, rows = table_builder(reports)

    if fmt == "csv":
        filename = safe_content_disposition_filename(f"{slug}-{generated_at.date().isoformat()}", "csv")
        return Response(
            stream_with_context(render_csv_lines(headers, rows)),
            mimetype="text/csv; charset=utf-8",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "Cache-Control": "private, no-store",
            },
        )

    pdf_bytes = render_pdf(
        title=title,
        subtitle=subtitle,
        headers=headers,
        rows=rows,
        tenant_name=tenant.name,
        generated_at=generated_at,
        logo_data_uri=_tenant_logo(tenant),
    )
    filename = safe_content_disposition_filename(f"{slug}-{generated_at.date().isoformat()}", "pdf")
    return Response(
        pdf_bytes,
        mimetype="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "private, no-store",
        },
    )


def _pdf_response(pdf_bytes: bytes, *, stem: str, extra_headers: dict[str, str] | None = None) -> Response:
    filename = safe_content_disposition_filename(stem, "pdf")
    headers = {
        "Content-Disposition": f'attachment; filename="{filename}"',
        "Cache-Control": "private, no-store",
    }
    if extra_headers:
        headers.update(extra_headers)
    return Response(pdf_bytes, mimetype="application/pdf", headers=headers)


# ---------------------------------------------------------------------------
# 1. Watermain Break Reports
# ---------------------------------------------------------------------------


@incident_reports_bp.get("/reports/watermain-breaks")
@login_required
def list_watermain_breaks():
    return _list_reports_response(
        report_type="watermain_break",
        title="Watermain break reports",
        slug="watermain-breaks",
        table_builder=watermain_breaks_table,
    )


@incident_reports_bp.post("/reports/watermain-breaks")
@login_required
@require_roles("admin", "supervisor", "tech")
def create_watermain_break():
    data = _validate(WatermainBreakCreate, request.get_json(silent=True) or {})
    tenant = _current_tenant()
    wo, asset = _resolve_wo_and_asset(data.wo_number, data.asset_uid)

    snapshot = build_watermain_break_snapshot(tenant=tenant, wo=wo, asset=asset, overrides=data)
    report_number = next_report_number(tenant.id, "watermain_break")
    occurred_at = (
        data.occurred_at or (wo.started_at if wo else None) or (wo.created_at if wo else None) or datetime.now(UTC)
    )

    report = IncidentReport(
        tenant_id=tenant.id,
        report_number=report_number,
        report_type="watermain_break",
        status="draft",
        work_order_id=wo.id if wo else None,
        asset_id=asset.id if asset else None,
        occurred_at=occurred_at,
        created_by=current_user.id,
        report_snapshot=snapshot,
    )
    db.session.add(report)
    db.session.flush()

    if data.finalize:
        finalize_incident_report(report, user=current_user)

    db.session.commit()
    db.session.refresh(report)
    return jsonify(serialize_incident_report(report)), 201


@incident_reports_bp.get("/reports/watermain-breaks/<string:report_number>.pdf")
@login_required
def watermain_break_pdf(report_number: str):
    report = _get_report(report_number, report_type="watermain_break")
    tenant = _current_tenant()
    pdf_bytes = render_watermain_break_pdf(
        report_number=report.report_number,
        status=report.status,
        snapshot=report.report_snapshot or {},
        tenant_name=tenant.name,
        generated_at=datetime.now(UTC),
        logo_data_uri=_tenant_logo(tenant),
    )
    return _pdf_response(pdf_bytes, stem=report.report_number)


@incident_reports_bp.get("/reports/watermain-breaks/<string:report_number>")
@login_required
def get_watermain_break(report_number: str):
    report = _get_report(report_number, report_type="watermain_break")
    return jsonify(serialize_incident_report(report))


@incident_reports_bp.patch("/reports/watermain-breaks/<string:report_number>")
@login_required
@require_roles("admin", "supervisor", "tech")
def update_watermain_break(report_number: str):
    data = _validate(WatermainBreakUpdate, request.get_json(silent=True) or {})
    report = _get_report(report_number, report_type="watermain_break")
    apply_watermain_break_patch(report, data)
    db.session.commit()
    db.session.refresh(report)
    return jsonify(serialize_incident_report(report))


@incident_reports_bp.post("/reports/watermain-breaks/<string:report_number>/finalize")
@login_required
@require_roles("admin", "supervisor", "tech")
def finalize_watermain_break(report_number: str):
    report = _get_report(report_number, report_type="watermain_break")
    finalize_incident_report(report, user=current_user)
    db.session.commit()
    db.session.refresh(report)
    return jsonify(serialize_incident_report(report))


# ---------------------------------------------------------------------------
# 2. Sewer Backup & Main Clearing Reports
# ---------------------------------------------------------------------------


@incident_reports_bp.get("/reports/sewer-backups")
@login_required
def list_sewer_backups():
    return _list_reports_response(
        report_type="sewer_backup",
        title="Sewer backup & main clearing reports",
        slug="sewer-backups",
        table_builder=sewer_backups_table,
    )


@incident_reports_bp.post("/reports/sewer-backups")
@login_required
@require_roles("admin", "supervisor", "tech")
def create_sewer_backup():
    data = _validate(SewerBackupCreate, request.get_json(silent=True) or {})
    tenant = _current_tenant()
    wo, asset = _resolve_wo_and_asset(data.wo_number, data.asset_uid)

    snapshot = build_sewer_backup_snapshot(tenant=tenant, wo=wo, asset=asset, overrides=data)
    report_number = next_report_number(tenant.id, "sewer_backup")
    occurred_at = (
        data.occurred_at or (wo.started_at if wo else None) or (wo.created_at if wo else None) or datetime.now(UTC)
    )

    report = IncidentReport(
        tenant_id=tenant.id,
        report_number=report_number,
        report_type="sewer_backup",
        status="draft",
        work_order_id=wo.id if wo else None,
        asset_id=asset.id if asset else None,
        occurred_at=occurred_at,
        created_by=current_user.id,
        report_snapshot=snapshot,
    )
    db.session.add(report)
    db.session.flush()

    if data.finalize:
        finalize_incident_report(report, user=current_user)

    db.session.commit()
    db.session.refresh(report)
    return jsonify(serialize_incident_report(report)), 201


@incident_reports_bp.get("/reports/sewer-backups/<string:report_number>.pdf")
@login_required
def sewer_backup_pdf(report_number: str):
    report = _get_report(report_number, report_type="sewer_backup")
    tenant = _current_tenant()
    pdf_bytes = render_sewer_backup_pdf(
        report_number=report.report_number,
        status=report.status,
        snapshot=report.report_snapshot or {},
        tenant_name=tenant.name,
        generated_at=datetime.now(UTC),
        logo_data_uri=_tenant_logo(tenant),
    )
    return _pdf_response(pdf_bytes, stem=report.report_number)


@incident_reports_bp.get("/reports/sewer-backups/<string:report_number>")
@login_required
def get_sewer_backup(report_number: str):
    report = _get_report(report_number, report_type="sewer_backup")
    return jsonify(serialize_incident_report(report))


@incident_reports_bp.patch("/reports/sewer-backups/<string:report_number>")
@login_required
@require_roles("admin", "supervisor", "tech")
def update_sewer_backup(report_number: str):
    data = _validate(SewerBackupUpdate, request.get_json(silent=True) or {})
    report = _get_report(report_number, report_type="sewer_backup")
    apply_sewer_backup_patch(report, data)
    db.session.commit()
    db.session.refresh(report)
    return jsonify(serialize_incident_report(report))


@incident_reports_bp.post("/reports/sewer-backups/<string:report_number>/finalize")
@login_required
@require_roles("admin", "supervisor", "tech")
def finalize_sewer_backup(report_number: str):
    report = _get_report(report_number, report_type="sewer_backup")
    finalize_incident_report(report, user=current_user)
    db.session.commit()
    db.session.refresh(report)
    return jsonify(serialize_incident_report(report))


@incident_reports_bp.post("/reports/sewer-backups/<string:report_number>/spawn-cctv")
@login_required
@require_roles("admin", "supervisor", "tech")
def spawn_sewer_backup_cctv(report_number: str):
    data = _validate(SpawnCctvRequest, request.get_json(silent=True) or {})
    report = _get_report(report_number, report_type="sewer_backup")
    new_wo, entity_link = spawn_cctv_followup_wo(report, user=current_user, data=data)
    db.session.commit()
    db.session.refresh(new_wo)
    db.session.refresh(report)
    return (
        jsonify(
            {
                "report_number": report.report_number,
                "report_status": report.status,
                "cctv_followup_wo_number": new_wo.wo_number,
                "entity_link_id": entity_link.id if entity_link else None,
                "work_order": {
                    "id": new_wo.id,
                    "wo_number": new_wo.wo_number,
                    "type": new_wo.type,
                    "category": new_wo.category,
                    "priority": new_wo.priority,
                    "status": new_wo.status,
                    "title": new_wo.title,
                    "description": new_wo.description,
                    "asset_id": new_wo.asset_id,
                    "assigned_to": new_wo.assigned_to,
                    "crew_id": new_wo.crew_id,
                },
            }
        ),
        201,
    )


# ---------------------------------------------------------------------------
# 3. 1-Click Locate Request Packet (Ontario One Call / 811)
# ---------------------------------------------------------------------------


@incident_reports_bp.get("/work-orders/<string:wo_number>/locate-request")
@login_required
def get_wo_locate_request(wo_number: str):
    fmt = (request.args.get("format") or "json").lower()
    if fmt not in _VALID_LOCATE_FORMATS:
        raise ValidationError(
            f"format must be one of {sorted(_VALID_LOCATE_FORMATS)}",
            code="bad_format",
        )
    wo = _get_wo(wo_number)
    tenant = _current_tenant()
    packet = build_locate_request_packet(tenant=tenant, wo=wo, user=current_user)

    if fmt == "json":
        return jsonify({**packet, "plain_text": format_locate_request_text(packet)})

    if fmt == "text":
        return Response(
            format_locate_request_text(packet),
            mimetype="text/plain; charset=utf-8",
            headers={"Cache-Control": "private, no-store"},
        )

    pdf_bytes = render_locate_request_pdf(
        packet=packet,
        tenant_name=tenant.name,
        generated_at=datetime.now(UTC),
        logo_data_uri=_tenant_logo(tenant),
    )
    return _pdf_response(pdf_bytes, stem=f"locate-{wo.wo_number}")


@incident_reports_bp.post("/work-orders/<string:wo_number>/locate-request")
@login_required
@require_roles("admin", "supervisor", "tech")
def create_wo_locate_request(wo_number: str):
    data = _validate(LocateRequestCreate, request.get_json(silent=True) or {})
    wo = _get_wo(wo_number)
    tenant = _current_tenant()

    if data.link_to_wo_gate and wo.status in _TERMINAL_WO_STATUSES:
        raise ConflictError(
            f"work order {wo.wo_number} is {wo.status} and cannot have its locate gate modified",
            code="wo_closed",
        )

    now = datetime.now(UTC)
    packet = build_locate_request_packet(tenant=tenant, wo=wo, user=current_user, overrides=data)

    linked_gate = False
    work_order_locate = get_locate_info(wo.attrs)
    if data.link_to_wo_gate:
        prev_locate = dict(work_order_locate)
        next_locate = {
            "required": True,
            "ticket_number": packet.get("ticket_number"),
            "provider": packet.get("provider") or "Ontario One Call",
            "status": "pending",
            "requested_at": now.isoformat(),
            "cleared_at": None,
            "expires_at": data.expires_at.isoformat() if data.expires_at else prev_locate.get("expires_at"),
            "notes": packet.get("notes"),
        }
        attrs = dict(wo.attrs or {})
        attrs["locate"] = next_locate
        wo.attrs = attrs
        flag_modified(wo, "attrs")
        work_order_locate = next_locate
        packet["locate_clearance"] = next_locate
        linked_gate = True

    report_number = next_report_number(tenant.id, "locate_request")
    report = IncidentReport(
        tenant_id=tenant.id,
        report_number=report_number,
        report_type="locate_request",
        status="draft",
        work_order_id=wo.id,
        asset_id=wo.asset_id,
        occurred_at=now,
        created_by=current_user.id,
        report_snapshot=packet,
    )
    db.session.add(report)
    db.session.flush()

    if data.finalize:
        finalize_incident_report(report, user=current_user)

    emit_event(
        action="locate_request.generated",
        entity_type="IncidentReport",
        entity_id=str(report.id),
        tenant_id=tenant.id,
        user_id=current_user.id,
        after={
            "report_number": report.report_number,
            "wo_number": wo.wo_number,
            "provider": packet.get("provider"),
            "ticket_number": packet.get("ticket_number"),
            "linked_to_wo_gate": linked_gate,
        },
    )
    db.session.commit()
    db.session.refresh(report)

    payload = serialize_incident_report(report)
    payload["work_order_locate"] = work_order_locate
    payload["plain_text"] = format_locate_request_text(packet)
    return jsonify(payload), 201


# ---------------------------------------------------------------------------
# 4. Printable ORO / Door-Hanger Field Packet PDF
# ---------------------------------------------------------------------------


@incident_reports_bp.get("/assets/<string:asset_uid>/door-hanger.pdf")
@login_required
def asset_door_hanger_pdf(asset_uid: str):
    asset = _get_asset(asset_uid)
    tenant = _current_tenant()
    bypass_valve_ids = parse_bypass_valve_ids(request.args.getlist("bypass_valve_ids"))
    snapshot = build_door_hanger_snapshot(
        tenant=tenant,
        asset=asset,
        wo=None,
        bypass_valve_ids=bypass_valve_ids or None,
    )
    pdf_bytes = render_door_hanger_pdf(
        snapshot=snapshot,
        tenant_name=tenant.name,
        generated_at=datetime.now(UTC),
        logo_data_uri=_tenant_logo(tenant),
    )
    return _pdf_response(pdf_bytes, stem=f"door-hanger-{asset.asset_uid}")


@incident_reports_bp.get("/work-orders/<string:wo_number>/door-hanger.pdf")
@login_required
def work_order_door_hanger_pdf(wo_number: str):
    wo = _get_wo(wo_number)
    tenant = _current_tenant()
    bypass_valve_ids = parse_bypass_valve_ids(request.args.getlist("bypass_valve_ids"))
    if not bypass_valve_ids and isinstance((wo.attrs or {}).get("bypass_valve_ids"), list):
        stored = [
            int(v)
            for v in (wo.attrs or {}).get("bypass_valve_ids", [])
            if isinstance(v, int) and not isinstance(v, bool) and v > 0
        ]
        bypass_valve_ids = frozenset(stored)
    asset: Asset | None = None
    if wo.asset_id is not None:
        asset = db.session.scalar(select(Asset).where(Asset.id == wo.asset_id, Asset.tenant_id == tenant.id))
    if asset is None:
        first_link = db.session.scalar(
            select(WorkOrderAsset)
            .where(WorkOrderAsset.work_order_id == wo.id, WorkOrderAsset.tenant_id == tenant.id)
            .order_by(WorkOrderAsset.sequence.asc().nullslast())
            .limit(1)
        )
        if first_link is not None:
            asset = db.session.scalar(
                select(Asset).where(Asset.id == first_link.asset_id, Asset.tenant_id == tenant.id)
            )
    snapshot = build_door_hanger_snapshot(
        tenant=tenant,
        asset=asset,
        wo=wo,
        bypass_valve_ids=bypass_valve_ids or None,
    )
    pdf_bytes = render_door_hanger_pdf(
        snapshot=snapshot,
        tenant_name=tenant.name,
        generated_at=datetime.now(UTC),
        logo_data_uri=_tenant_logo(tenant),
    )
    return _pdf_response(pdf_bytes, stem=f"door-hanger-{wo.wo_number}")


@incident_reports_bp.post("/reports/door-hanger-packet")
@login_required
@require_roles("admin", "supervisor", "tech")
def create_door_hanger_packet():
    fmt = (request.args.get("format") or "json").lower()
    if fmt not in _VALID_DOOR_HANGER_FORMATS:
        raise ValidationError(
            f"format must be one of {sorted(_VALID_DOOR_HANGER_FORMATS)}",
            code="bad_format",
        )
    data = _validate(DoorHangerPacketCreate, request.get_json(silent=True) or {})
    if not data.asset_uid and not data.wo_number:
        raise ValidationError("asset_uid or wo_number is required", code="missing_target")

    tenant = _current_tenant()
    wo, asset = _resolve_wo_and_asset(data.wo_number, data.asset_uid)
    snapshot = build_door_hanger_snapshot(
        tenant=tenant,
        asset=asset,
        wo=wo,
        boil_water_advisory=data.boil_water_advisory,
        estimated_restoration_hours=data.estimated_restoration_hours,
        crew_notes=data.crew_notes,
    )

    report: IncidentReport | None = None
    if data.save_snapshot:
        now = datetime.now(UTC)
        report_number = next_report_number(tenant.id, "door_hanger_packet")
        report = IncidentReport(
            tenant_id=tenant.id,
            report_number=report_number,
            report_type="door_hanger_packet",
            status="draft",
            work_order_id=wo.id if wo else None,
            asset_id=asset.id if asset else None,
            occurred_at=now,
            created_by=current_user.id,
            report_snapshot=snapshot,
        )
        db.session.add(report)
        db.session.flush()
        if data.finalize:
            finalize_incident_report(report, user=current_user)
        db.session.commit()
        db.session.refresh(report)

    if fmt == "pdf":
        stem = report.report_number if report else f"door-hanger-{(asset.asset_uid if asset else wo.wo_number)}"
        pdf_bytes = render_door_hanger_pdf(
            snapshot=snapshot,
            tenant_name=tenant.name,
            generated_at=datetime.now(UTC),
            report_number=report.report_number if report else None,
            logo_data_uri=_tenant_logo(tenant),
        )
        extra = {"X-Report-Number": report.report_number} if report else None
        return _pdf_response(pdf_bytes, stem=stem, extra_headers=extra)

    if report is not None:
        return jsonify(serialize_incident_report(report)), 201
    return jsonify({"report_snapshot": snapshot}), 200
