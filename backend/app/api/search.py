"""Global cross-entity search endpoint (`GET /api/v1/search`).

Powers the Cmd+K command palette across Assets, Work Orders, Service Requests,
and Inspections. Enforces the same tenant isolation (via SQLAlchemy
`with_loader_criteria`) and per-user visibility rules as each entity's primary
list/detail blueprint.
"""

from __future__ import annotations

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import case, or_, select
from sqlalchemy.orm import joinedload

from app.extensions import db
from app.models import Asset, Inspection, ServiceRequest, WorkOrder
from app.schemas.search import (
    GlobalSearchResponse,
    SearchAssetHit,
    SearchInspectionHit,
    SearchLocationHit,
    SearchServiceRequestHit,
    SearchWorkOrderHit,
)
from app.services.gis import autocomplete_gis
from app.services.permissions import user_roles, visible_work_order_clause

search_bp = Blueprint("search", __name__, url_prefix="/api/v1/search")

VALID_TYPES: frozenset[str] = frozenset({"assets", "work_orders", "service_requests", "inspections", "locations"})
MAX_QUERY_LEN = 120
DEFAULT_LIMIT = 8
MAX_LIMIT = 20


def escape_like(term: str) -> str:
    """Escape SQL LIKE wildcards so literal `%`, `_`, and `\\` match verbatim."""
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _parse_types(raw: str | None) -> set[str]:
    if not raw:
        return set(VALID_TYPES)
    requested = {part.strip() for part in raw.split(",") if part.strip()}
    selected = requested & VALID_TYPES
    return selected if selected else set(VALID_TYPES)


@search_bp.get("")
@login_required
def global_search():
    raw_q = (request.args.get("q") or "").strip()[:MAX_QUERY_LEN]
    limit = min(MAX_LIMIT, max(1, request.args.get("limit", DEFAULT_LIMIT, type=int)))
    wanted_types = _parse_types(request.args.get("types"))

    if not raw_q:
        return jsonify(GlobalSearchResponse(query="").model_dump(mode="json"))

    escaped = escape_like(raw_q)
    contains = f"%{escaped}%"
    prefix = f"{escaped}%"
    roles = user_roles(current_user)
    broad_visibility = bool(roles & {"admin", "supervisor", "readonly"})
    wo_visible = None if broad_visibility else visible_work_order_clause(current_user)

    asset_hits: list[SearchAssetHit] = []
    if "assets" in wanted_types:
        asset_stmt = (
            select(Asset)
            .where(
                or_(
                    Asset.asset_uid.ilike(contains, escape="\\"),
                    Asset.address_cached.ilike(contains, escape="\\"),
                    Asset.class_code.ilike(contains, escape="\\"),
                    Asset.notes.ilike(contains, escape="\\"),
                )
            )
            .order_by(
                case((Asset.asset_uid.ilike(prefix, escape="\\"), 0), else_=1),
                Asset.updated_at.desc(),
            )
            .limit(limit)
        )
        assets = db.session.scalars(asset_stmt).all()
        asset_hits = [
            SearchAssetHit(
                asset_uid=a.asset_uid,
                class_code=a.class_code,
                status=a.status,
                address_cached=a.address_cached,
            )
            for a in assets
        ]

    wo_hits: list[SearchWorkOrderHit] = []
    if "work_orders" in wanted_types:
        wo_stmt = (
            select(WorkOrder)
            .options(joinedload(WorkOrder.asset_obj))
            .where(
                or_(
                    WorkOrder.wo_number.ilike(contains, escape="\\"),
                    WorkOrder.title.ilike(contains, escape="\\"),
                    WorkOrder.description.ilike(contains, escape="\\"),
                    WorkOrder.category.ilike(contains, escape="\\"),
                    WorkOrder.address_override.ilike(contains, escape="\\"),
                )
            )
        )
        if wo_visible is not None:
            wo_stmt = wo_stmt.where(wo_visible)
        wo_stmt = wo_stmt.order_by(
            case((WorkOrder.wo_number.ilike(prefix, escape="\\"), 0), else_=1),
            WorkOrder.updated_at.desc(),
        ).limit(limit)
        work_orders = db.session.scalars(wo_stmt).all()
        wo_hits = [
            SearchWorkOrderHit(
                wo_number=wo.wo_number,
                title=wo.title,
                status=wo.status,
                priority=wo.priority,
                category=wo.category,
                asset_uid=wo.asset_obj.asset_uid if wo.asset_obj else None,
            )
            for wo in work_orders
        ]

    sr_hits: list[SearchServiceRequestHit] = []
    if "service_requests" in wanted_types:
        sr_stmt = (
            select(ServiceRequest)
            .where(
                or_(
                    ServiceRequest.sr_number.ilike(contains, escape="\\"),
                    ServiceRequest.description.ilike(contains, escape="\\"),
                    ServiceRequest.reported_address.ilike(contains, escape="\\"),
                    ServiceRequest.address_override.ilike(contains, escape="\\"),
                    ServiceRequest.caller_name.ilike(contains, escape="\\"),
                    ServiceRequest.category.ilike(contains, escape="\\"),
                )
            )
            .order_by(
                case((ServiceRequest.sr_number.ilike(prefix, escape="\\"), 0), else_=1),
                ServiceRequest.reported_at.desc(),
            )
            .limit(limit)
        )
        srs = db.session.scalars(sr_stmt).all()
        sr_hits = [
            SearchServiceRequestHit(
                sr_number=sr.sr_number,
                category=sr.category,
                domain=sr.domain,
                status=sr.status,
                priority=sr.priority,
                reported_address=sr.address_override or sr.reported_address,
                caller_name=sr.caller_name,
                description=sr.description,
            )
            for sr in srs
        ]

    ins_hits: list[SearchInspectionHit] = []
    if "inspections" in wanted_types:
        ins_stmt = (
            select(Inspection)
            .options(joinedload(Inspection.asset_obj))
            .where(
                or_(
                    Inspection.inspection_number.ilike(contains, escape="\\"),
                    Inspection.kind.ilike(contains, escape="\\"),
                    Inspection.notes.ilike(contains, escape="\\"),
                )
            )
        )
        if wo_visible is not None:
            ins_stmt = ins_stmt.outerjoin(WorkOrder, Inspection.work_order_id == WorkOrder.id).where(
                or_(
                    Inspection.performed_by == current_user.id,
                    wo_visible,
                )
            )
        ins_stmt = ins_stmt.order_by(
            case((Inspection.inspection_number.ilike(prefix, escape="\\"), 0), else_=1),
            Inspection.performed_at.desc(),
        ).limit(limit)
        inspections = db.session.scalars(ins_stmt).all()
        ins_hits = [
            SearchInspectionHit(
                inspection_number=ins.inspection_number,
                kind=ins.kind,
                status=ins.status,
                overall_condition=ins.overall_condition,
                performed_at=ins.performed_at,
                asset_uid=ins.asset_obj.asset_uid if ins.asset_obj else None,
            )
            for ins in inspections
        ]

    location_hits: list[SearchLocationHit] = []
    if "locations" in wanted_types and len(raw_q) >= 2:
        gis_hits = autocomplete_gis(
            tenant_id=current_user.tenant_id,
            query=raw_q,
            limit=min(5, limit),
        )
        location_hits = [SearchLocationHit(**item) for item in gis_hits]

    payload = GlobalSearchResponse(
        query=raw_q,
        assets=asset_hits,
        work_orders=wo_hits,
        service_requests=sr_hits,
        inspections=ins_hits,
        locations=location_hits,
    )
    return jsonify(payload.model_dump(mode="json"))
