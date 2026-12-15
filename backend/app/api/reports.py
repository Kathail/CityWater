from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from flask import Blueprint, Response, jsonify, request, stream_with_context
from flask_login import current_user, login_required

from app.errors import ForbiddenError, ValidationError
from app.extensions import db
from app.models import Tenant
from app.services.permissions import require_roles, user_roles
from app.services.report_renderers import render_csv_lines, render_pdf
from app.services.reports import (
    ReportResult,
    age_distribution,
    break_history,
    condition_criticality_matrix,
    inspection_summary,
    maintenance_summary,
    pacp_rehab_prioritization,
    shift_timesheet,
    wo_summary,
)

reports_bp = Blueprint("reports", __name__, url_prefix="/api/v1/reports")

VALID_FORMATS = {"json", "csv", "pdf"}


def _format() -> str:
    fmt = (request.args.get("format") or "json").lower()
    if fmt not in VALID_FORMATS:
        raise ValidationError(
            f"format must be one of {sorted(VALID_FORMATS)}",
            code="bad_format",
        )
    return fmt


def _current_tenant() -> Tenant | None:
    return db.session.get(Tenant, current_user.tenant_id)


def _tenant_name() -> str:
    tenant = _current_tenant()
    return tenant.name if tenant else "(unknown tenant)"


def _slugify(value: str) -> str:
    return "".join(c if c.isalnum() or c in "-_" else "-" for c in value.lower())


def _respond(result: ReportResult, slug: str) -> Response:
    fmt = _format()
    generated_at = datetime.now(UTC)

    if fmt == "json":
        return jsonify(
            {
                "title": result.title,
                "subtitle": result.subtitle,
                "headers": result.headers,
                "rows": result.rows,
                "generated_at": generated_at.isoformat(),
                "tenant": _tenant_name(),
            }
        )

    if fmt == "csv":
        filename = f"{slug}-{generated_at.date().isoformat()}.csv"
        return Response(
            stream_with_context(render_csv_lines(result.headers, result.rows)),
            mimetype="text/csv",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "Cache-Control": "private, no-store",
            },
        )

    # pdf
    tenant = _current_tenant()
    logo_url = (tenant.settings or {}).get("logo_url") if tenant else None
    pdf_bytes = render_pdf(
        title=result.title,
        subtitle=result.subtitle,
        headers=result.headers,
        rows=result.rows,
        tenant_name=tenant.name if tenant else "(unknown tenant)",
        generated_at=generated_at,
        logo_data_uri=logo_url if isinstance(logo_url, str) else None,
    )
    filename = f"{slug}-{generated_at.date().isoformat()}.pdf"
    return Response(
        pdf_bytes,
        mimetype="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "private, no-store",
        },
    )


def _route(name: str, slug: str, runner: Callable[..., ReportResult], **kwarg_names: str) -> Callable[[], Response]:
    """Build a Flask view that maps query string args to the runner kwargs."""

    @login_required
    @require_roles("admin", "supervisor", "readonly")
    def view() -> Response:
        kwargs: dict[str, Any] = {}
        for kwarg, query_key in kwarg_names.items():
            val = request.args.get(query_key)
            if val:
                kwargs[kwarg] = val
        result = runner(**kwargs)
        return _respond(result, slug)

    view.__name__ = name
    return view


@reports_bp.get("")
@login_required
@require_roles("admin", "supervisor", "readonly")
def list_reports() -> Response:
    """Catalog of available reports — handy for the frontend index page."""
    return jsonify(
        [
            {
                "slug": "break-history",
                "title": "Main break history",
                "description": ("Reactive WOs categorized as main break, with the asset's class and material."),
                "filters": [
                    {"name": "from", "type": "date"},
                    {"name": "to", "type": "date"},
                    {"name": "class", "type": "asset_class_code"},
                ],
            },
            {
                "slug": "wo-summary",
                "title": "Work order summary",
                "description": "Counts of work orders by status and category over a date range.",
                "filters": [
                    {"name": "from", "type": "date"},
                    {"name": "to", "type": "date"},
                ],
            },
            {
                "slug": "inspection-summary",
                "title": "Inspection summary",
                "description": "Counts and pass/fail breakdown by inspection kind.",
                "filters": [
                    {"name": "from", "type": "date"},
                    {"name": "to", "type": "date"},
                    {"name": "kind", "type": "inspection_kind"},
                ],
            },
            {
                "slug": "age-distribution",
                "title": "Asset age distribution",
                "description": ("Asset counts bucketed by install age (0-10y, 10-25y, 25-50y, 50+y, unknown)."),
                "filters": [{"name": "domain", "type": "domain"}],
            },
            {
                "slug": "condition-criticality-matrix",
                "title": "Condition × criticality matrix",
                "description": "Asset counts by condition (1-5) × criticality (1-5).",
                "filters": [{"name": "domain", "type": "domain"}],
            },
            {
                "slug": "pacp-rehab",
                "title": "PACP rehab prioritization",
                "description": (
                    "Sewer and storm mains ranked by latest CCTV PACP structural/O&M Quick Rating, "
                    "defect count, and criticality."
                ),
                "filters": [
                    {"name": "domain", "type": "domain"},
                    {"name": "min_grade", "type": "number"},
                ],
            },
            {
                "slug": "maintenance-summary",
                "title": "Maintenance & operations spend summary",
                "description": (
                    "Internal labour hours & material costs versus contracted quoted/invoiced spend, "
                    "grouped by service area district and system."
                ),
                "filters": [
                    {"name": "from", "type": "date"},
                    {"name": "to", "type": "date"},
                    {"name": "domain", "type": "domain"},
                ],
            },
            {
                "slug": "shift-timesheet",
                "title": "Operator shift timesheet",
                "description": (
                    "Per-shift summary of logged operator hours, assigned/spare vehicle hours, "
                    "and CBA regular/OT/call-in/premium breakdown."
                ),
                "filters": [
                    {"name": "from", "type": "date"},
                    {"name": "to", "type": "date"},
                    {"name": "user_uid", "type": "user_uid"},
                ],
            },
        ]
    )


# Register each report endpoint.
reports_bp.add_url_rule(
    "/break-history",
    view_func=_route(
        "break_history",
        "break-history",
        break_history,
        date_from="from",
        date_to="to",
        class_code="class",
    ),
)
reports_bp.add_url_rule(
    "/wo-summary",
    view_func=_route(
        "wo_summary",
        "wo-summary",
        wo_summary,
        date_from="from",
        date_to="to",
    ),
)
reports_bp.add_url_rule(
    "/inspection-summary",
    view_func=_route(
        "inspection_summary",
        "inspection-summary",
        inspection_summary,
        date_from="from",
        date_to="to",
        kind="kind",
    ),
)
reports_bp.add_url_rule(
    "/age-distribution",
    view_func=_route(
        "age_distribution",
        "age-distribution",
        age_distribution,
        domain="domain",
    ),
)
reports_bp.add_url_rule(
    "/condition-criticality-matrix",
    view_func=_route(
        "condition_criticality_matrix",
        "condition-criticality-matrix",
        condition_criticality_matrix,
        domain="domain",
    ),
)
reports_bp.add_url_rule(
    "/pacp-rehab",
    view_func=_route(
        "pacp_rehab_prioritization",
        "pacp-rehab",
        pacp_rehab_prioritization,
        domain="domain",
        min_grade="min_grade",
    ),
)
reports_bp.add_url_rule(
    "/maintenance-summary",
    view_func=_route(
        "maintenance_summary",
        "maintenance-summary",
        maintenance_summary,
        date_from="from",
        date_to="to",
        domain="domain",
    ),
)


@reports_bp.get("/shift-timesheet")
@login_required
@require_roles("admin", "supervisor", "tech", "readonly")
def shift_timesheet_report() -> Response:
    """Shift timesheet export (JSON, CSV, PDF) with CBA pay & vehicle breakdown.

    Admins, supervisors, and readonly auditors can view all tenant operators or
    filter by `user_uid`. Field techs are scoped strictly to their own shifts.
    """
    roles = user_roles(current_user)
    requested_uid = (request.args.get("user_uid") or "").strip() or None

    if not (roles & {"admin", "supervisor", "readonly"}):
        if requested_uid is not None and requested_uid != current_user.user_uid:
            raise ForbiddenError("operators can only export their own shift timesheet")
        requested_uid = current_user.user_uid

    tenant = _current_tenant()
    result = shift_timesheet(
        date_from=request.args.get("from") or None,
        date_to=request.args.get("to") or None,
        user_uid=requested_uid,
        tenant_settings=tenant.settings if tenant else None,
    )
    return _respond(result, "shift-timesheet")
