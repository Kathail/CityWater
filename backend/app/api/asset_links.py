"""Asset network connectivity (`asset_link`), ORO main-break valve isolation, and sewer clearing trace API."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError

from app.api import validate_request as _validate
from app.errors import ConflictError, NotFoundError, ValidationError
from app.extensions import db
from app.models import Asset, AssetLink, Crew, User, WorkOrder, WorkOrderAsset
from app.services.audit import emit_event
from app.services.isolation import IsolationTraceResult, parse_bypass_valve_ids, run_isolation_trace
from app.services.permissions import require_roles
from app.services.sewer_trace import SewerTraceResult, run_sewer_trace
from app.services.wo_number import next_wo_number

asset_links_bp = Blueprint("asset_links", __name__, url_prefix="/api/v1/assets")

LinkTypeLiteral = Literal["connected_to", "feeds", "isolates", "drains_to"]
PriorityLiteral = Literal["low", "normal", "high", "emergency"]


class AssetConnectionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target_asset_uid: str = Field(min_length=1, max_length=128)
    link_type: LinkTypeLiteral = "connected_to"
    notes: str | None = Field(default=None, max_length=500)


class IsolationDispatchCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=4000)
    assigned_to: int | None = None
    crew_id: int | None = None
    priority: PriorityLiteral = "emergency"
    spatial_fallback: bool = True
    radius_m: float = Field(default=150.0, gt=0.0, le=500.0)
    bypass_valve_ids: list[Annotated[int, Field(gt=0, le=9_223_372_036_854_775_807)]] | None = Field(
        default=None,
        max_length=50,
    )


class SewerTraceDispatchCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=4000)
    assigned_to: int | None = None
    crew_id: int | None = None
    priority: PriorityLiteral = "high"
    spatial_fallback: bool = True
    radius_m: float = Field(default=150.0, gt=0.0, le=500.0)


def _get_asset(asset_uid: str) -> Asset:
    asset = db.session.scalar(select(Asset).where(Asset.asset_uid == asset_uid))
    if asset is None:
        raise NotFoundError(f"asset {asset_uid} not found")
    return asset


def _parse_trace_params() -> tuple[bool, float]:
    spatial_fallback = request.args.get("spatial_fallback", "true").lower() != "false"
    raw_radius = request.args.get("radius_m", "150")
    try:
        radius_m = float(raw_radius)
    except ValueError as e:
        raise ValidationError("radius_m must be a number", code="bad_radius") from e
    if radius_m <= 0 or radius_m > 500:
        raise ValidationError("radius_m must be between 1 and 500 meters", code="bad_radius")
    return spatial_fallback, radius_m


def _require_assignee_and_crew_in_tenant(assigned_to: int | None, crew_id: int | None) -> None:
    if assigned_to is not None:
        found_user = db.session.scalar(
            select(User.id).where(
                User.id == assigned_to,
                User.tenant_id == current_user.tenant_id,
            )
        )
        if not found_user:
            raise ValidationError(f"user {assigned_to} not found", code="unknown_assignee")
    if crew_id is not None:
        found_crew = db.session.scalar(
            select(Crew.id).where(
                Crew.id == crew_id,
                Crew.tenant_id == current_user.tenant_id,
            )
        )
        if not found_crew:
            raise ValidationError(f"crew {crew_id} not found", code="unknown_crew")


def _serialize_dispatched_wo(wo: WorkOrder, target_asset: Asset, stops: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "id": wo.id,
        "wo_number": wo.wo_number,
        "type": wo.type,
        "category": wo.category,
        "priority": wo.priority,
        "status": wo.status,
        "title": wo.title,
        "description": wo.description,
        "asset_uid": target_asset.asset_uid,
        "reported_by": wo.reported_by,
        "assigned_to": wo.assigned_to,
        "crew_id": wo.crew_id,
        "attrs": wo.attrs or {},
        "assets": stops,
        "created_at": wo.created_at.isoformat(),
        "updated_at": wo.updated_at.isoformat(),
    }


def _build_isolation_description(asset: Asset, trace: IsolationTraceResult) -> str:
    impact = trace.impact
    lines = [
        f"Auto-dispatched ORO valve isolation for {asset.asset_uid}"
        + (f" ({asset.address_cached})" if asset.address_cached else "")
        + ".",
        f"Valves to close: {len(trace.isolation_valves)} | "
        f"Out-of-service hydrants: {impact['out_of_service_hydrants']} | "
        f"Buildings affected: {impact['buildings_affected']} "
        f"({impact['units_affected']} units, ~{impact['estimated_people_affected']} people).",
    ]
    if trace.skipped_valves:
        skipped_uids = ", ".join(v.asset_uid for v in trace.skipped_valves)
        lines.append(
            f"WARNING: Skipped {len(trace.skipped_valves)} seized/inoperable valve(s) ({skipped_uids}); "
            f"isolation zone expanded to outer operable valves."
        )
    if trace.critical_facilities:
        crit_list = ", ".join(f"{c['full_address']} ({c['critical_facility_type']})" for c in trace.critical_facilities)
        lines.append(f"CRITICAL FACILITIES IMPACTED: {crit_list}.")
    return "\n".join(lines)


def _build_sewer_description(asset: Asset, trace: SewerTraceResult) -> str:
    summary = trace.to_dict()["summary"]
    setup_uid = trace.setup_manhole.asset_uid if trace.setup_manhole else "TBD (verify in field)"
    check_uid = trace.check_manhole.asset_uid if trace.check_manhole else "TBD (verify in field)"
    lines = [
        f"Auto-dispatched vac/jetter truck clearing for {asset.asset_uid}"
        + (f" ({asset.address_cached})" if asset.address_cached else "")
        + ".",
        f"Setup MH (downstream): {setup_uid} | Check MH (upstream): {check_uid}.",
        f"Upstream surcharge risk: {summary['surcharge_risk_buildings']} buildings "
        f"({summary['surcharge_risk_units']} units, ~{summary['surcharge_risk_occupants']} occupants) | "
        f"Recent PACP defects: {summary['pacp_defect_count']}.",
    ]
    return "\n".join(lines)


@asset_links_bp.get("/<string:asset_uid>/connections")
@login_required
def list_connections(asset_uid: str):
    asset = _get_asset(asset_uid)
    links = db.session.scalars(
        select(AssetLink)
        .where(or_(AssetLink.from_asset_id == asset.id, AssetLink.to_asset_id == asset.id))
        .order_by(AssetLink.id.asc())
    ).all()

    peer_ids = {lnk.to_asset_id if lnk.from_asset_id == asset.id else lnk.from_asset_id for lnk in links}
    peers_by_id: dict[int, Asset] = {}
    if peer_ids:
        for peer in db.session.scalars(select(Asset).where(Asset.id.in_(peer_ids))).all():
            peers_by_id[peer.id] = peer

    items = []
    for lnk in links:
        is_outgoing = lnk.from_asset_id == asset.id
        peer_id = lnk.to_asset_id if is_outgoing else lnk.from_asset_id
        peer = peers_by_id.get(peer_id)
        if peer is None:
            continue
        items.append(
            {
                "id": lnk.id,
                "direction": "outgoing" if is_outgoing else "incoming",
                "link_type": lnk.link_type,
                "notes": lnk.notes,
                "asset_uid": peer.asset_uid,
                "class_code": peer.class_code,
                "status": peer.status,
                "address_cached": peer.address_cached,
                "created_at": lnk.created_at.isoformat(),
            }
        )
    return jsonify({"items": items})


@asset_links_bp.post("/<string:asset_uid>/connections")
@login_required
@require_roles("admin", "supervisor", "tech")
def create_connection(asset_uid: str):
    source = _get_asset(asset_uid)
    data = _validate(AssetConnectionCreate, request.get_json(silent=True) or {})
    target = db.session.scalar(select(Asset).where(Asset.asset_uid == data.target_asset_uid.strip()))
    if target is None:
        raise ValidationError(f"target asset {data.target_asset_uid!r} not found", code="unknown_asset")
    if target.id == source.id:
        raise ValidationError("cannot connect an asset to itself", code="self_link")

    link = AssetLink(
        tenant_id=current_user.tenant_id,
        from_asset_id=source.id,
        to_asset_id=target.id,
        link_type=data.link_type,
        notes=data.notes,
    )
    db.session.add(link)
    try:
        db.session.commit()
    except IntegrityError as e:
        db.session.rollback()
        raise ConflictError("connection already exists", code="duplicate_connection") from e
    db.session.refresh(link)
    return (
        jsonify(
            {
                "id": link.id,
                "direction": "outgoing",
                "link_type": link.link_type,
                "notes": link.notes,
                "asset_uid": target.asset_uid,
                "class_code": target.class_code,
                "status": target.status,
                "address_cached": target.address_cached,
                "created_at": link.created_at.isoformat(),
            }
        ),
        201,
    )


@asset_links_bp.delete("/<string:asset_uid>/connections/<int:link_id>")
@login_required
@require_roles("admin", "supervisor")
def delete_connection(asset_uid: str, link_id: int):
    asset = _get_asset(asset_uid)
    link = db.session.scalar(
        select(AssetLink).where(
            AssetLink.id == link_id,
            or_(AssetLink.from_asset_id == asset.id, AssetLink.to_asset_id == asset.id),
        )
    )
    if link is None:
        raise NotFoundError(f"connection {link_id} not found")
    db.session.delete(link)
    db.session.commit()
    return ("", 204)


@asset_links_bp.get("/<string:asset_uid>/isolation")
@login_required
def trace_isolation(asset_uid: str):
    asset = _get_asset(asset_uid)
    spatial_fallback, radius_m = _parse_trace_params()
    skip_inoperable = request.args.get("skip_inoperable_valves", "true").lower() != "false"
    bypass_valve_ids = parse_bypass_valve_ids(request.args.getlist("bypass_valve_ids"))
    result = run_isolation_trace(
        asset,
        spatial_fallback=spatial_fallback,
        radius_m=radius_m,
        skip_inoperable_valves=skip_inoperable,
        bypass_valve_ids=bypass_valve_ids or None,
    )
    return jsonify(result.to_dict())


@asset_links_bp.post("/<string:asset_uid>/isolation/dispatch")
@login_required
@require_roles("admin", "supervisor", "tech")
def dispatch_isolation_wo(asset_uid: str):
    asset = _get_asset(asset_uid)
    data = _validate(IsolationDispatchCreate, request.get_json(silent=True) or {})
    _require_assignee_and_crew_in_tenant(data.assigned_to, data.crew_id)

    bypass_ids = frozenset(data.bypass_valve_ids) if data.bypass_valve_ids else frozenset()
    trace = run_isolation_trace(
        asset,
        spatial_fallback=data.spatial_fallback,
        radius_m=data.radius_m,
        bypass_valve_ids=bypass_ids or None,
    )
    status = "assigned" if (data.assigned_to is not None or data.crew_id is not None) else "open"
    wo = WorkOrder(
        tenant_id=current_user.tenant_id,
        wo_number=next_wo_number(current_user.tenant_id),
        type="reactive",
        category="main_break",
        priority=data.priority,
        status=status,
        title=data.title or f"Watermain Break Isolation — {asset.asset_uid}",
        description=data.description or _build_isolation_description(asset, trace),
        asset_id=asset.id,
        reported_by=current_user.id,
        assigned_to=data.assigned_to,
        crew_id=data.crew_id,
        attrs={
            "dispatch_source": "isolation_trace",
            "trace_mode": trace.mode,
            "impact": trace.impact,
            "skipped_valve_uids": [v.asset_uid for v in trace.skipped_valves],
            "bypass_valve_ids": sorted(bypass_ids),
        },
    )
    db.session.add(wo)
    db.session.flush()

    seen_asset_ids: set[int] = set()
    stops_payload: list[dict[str, Any]] = []
    seq = 1

    def _add_stop(
        *,
        stop_asset_id: int,
        stop_uid: str,
        stop_class_code: str,
        role: str,
        notes: str,
        tie_notes: str | None,
    ) -> None:
        nonlocal seq
        if stop_asset_id in seen_asset_ids:
            return
        seen_asset_ids.add(stop_asset_id)
        db.session.add(
            WorkOrderAsset(
                tenant_id=current_user.tenant_id,
                work_order_id=wo.id,
                asset_id=stop_asset_id,
                role=role,
                sequence=seq,
                notes=notes,
            )
        )
        stops_payload.append(
            {
                "asset_id": stop_asset_id,
                "asset_uid": stop_uid,
                "class_code": stop_class_code,
                "role": role,
                "sequence": seq,
                "notes": notes,
                "tie_notes": tie_notes,
            }
        )
        seq += 1

    target_note = f"Target break asset {asset.asset_uid}." + (
        f" Tie notes: {asset.tie_notes}" if asset.tie_notes else ""
    )
    _add_stop(
        stop_asset_id=asset.id,
        stop_uid=asset.asset_uid,
        stop_class_code=asset.class_code,
        role="primary",
        notes=target_note,
        tie_notes=asset.tie_notes,
    )

    for valve in trace.isolation_valves:
        v_note = f"Close isolation valve {valve.asset_uid}." + (
            f" Tie notes: {valve.tie_notes}" if valve.tie_notes else " No tie notes on file."
        )
        _add_stop(
            stop_asset_id=valve.id,
            stop_uid=valve.asset_uid,
            stop_class_code=valve.class_code,
            role="isolated_by",
            notes=v_note,
            tie_notes=valve.tie_notes,
        )

    for hyd in trace.affected_hydrants:
        h_note = f"Bag out-of-service hydrant {hyd.asset_uid} and notify Fire Dept." + (
            f" Tie notes: {hyd.tie_notes}" if hyd.tie_notes else ""
        )
        _add_stop(
            stop_asset_id=hyd.id,
            stop_uid=hyd.asset_uid,
            stop_class_code=hyd.class_code,
            role="affected",
            notes=h_note,
            tie_notes=hyd.tie_notes,
        )

    emit_event(
        action="isolation.dispatched",
        entity_type="WorkOrder",
        entity_id=str(wo.id),
        tenant_id=current_user.tenant_id,
        after={
            "wo_number": wo.wo_number,
            "target_asset_uid": asset.asset_uid,
            "status": wo.status,
            "priority": wo.priority,
            "assigned_to": wo.assigned_to,
            "crew_id": wo.crew_id,
            "valve_uids": [v.asset_uid for v in trace.isolation_valves],
            "skipped_valve_uids": [v.asset_uid for v in trace.skipped_valves],
            "bypass_valve_ids": sorted(bypass_ids),
            "hydrant_uids": [h.asset_uid for h in trace.affected_hydrants],
            "impact": trace.impact,
        },
    )

    db.session.commit()
    db.session.refresh(wo)
    return (
        jsonify(
            {
                "work_order": _serialize_dispatched_wo(wo, asset, stops_payload),
                "trace": trace.to_dict(),
            }
        ),
        201,
    )


@asset_links_bp.get("/<string:asset_uid>/sewer-trace")
@login_required
def trace_sewer(asset_uid: str):
    asset = _get_asset(asset_uid)
    spatial_fallback, radius_m = _parse_trace_params()
    result = run_sewer_trace(asset, spatial_fallback=spatial_fallback, radius_m=radius_m)
    return jsonify(result.to_dict())


@asset_links_bp.post("/<string:asset_uid>/sewer-trace/dispatch")
@login_required
@require_roles("admin", "supervisor", "tech")
def dispatch_sewer_trace_wo(asset_uid: str):
    asset = _get_asset(asset_uid)
    data = _validate(SewerTraceDispatchCreate, request.get_json(silent=True) or {})
    _require_assignee_and_crew_in_tenant(data.assigned_to, data.crew_id)

    trace = run_sewer_trace(
        asset,
        spatial_fallback=data.spatial_fallback,
        radius_m=data.radius_m,
    )
    status = "assigned" if (data.assigned_to is not None or data.crew_id is not None) else "open"
    wo = WorkOrder(
        tenant_id=current_user.tenant_id,
        wo_number=next_wo_number(current_user.tenant_id),
        type="reactive",
        category="cleaning",
        priority=data.priority,
        status=status,
        title=data.title or f"Sewer Main Clearing (Vac/Jetter) — {asset.asset_uid}",
        description=data.description or _build_sewer_description(asset, trace),
        asset_id=asset.id,
        reported_by=current_user.id,
        assigned_to=data.assigned_to,
        crew_id=data.crew_id,
        attrs={
            "dispatch_source": "sewer_trace",
            "trace_mode": trace.mode,
            "setup_manhole_uid": trace.setup_manhole.asset_uid if trace.setup_manhole else None,
            "check_manhole_uid": trace.check_manhole.asset_uid if trace.check_manhole else None,
            "summary": trace.to_dict()["summary"],
        },
    )
    db.session.add(wo)
    db.session.flush()

    seen_asset_ids: set[int] = set()
    stops_payload: list[dict[str, Any]] = []
    seq = 1

    def _add_stop(
        *,
        stop_asset_id: int,
        stop_uid: str,
        stop_class_code: str,
        role: str,
        notes: str,
        tie_notes: str | None,
    ) -> None:
        nonlocal seq
        if stop_asset_id in seen_asset_ids:
            return
        seen_asset_ids.add(stop_asset_id)
        db.session.add(
            WorkOrderAsset(
                tenant_id=current_user.tenant_id,
                work_order_id=wo.id,
                asset_id=stop_asset_id,
                role=role,
                sequence=seq,
                notes=notes,
            )
        )
        stops_payload.append(
            {
                "asset_id": stop_asset_id,
                "asset_uid": stop_uid,
                "class_code": stop_class_code,
                "role": role,
                "sequence": seq,
                "notes": notes,
                "tie_notes": tie_notes,
            }
        )
        seq += 1

    # Stop 1: Downstream Setup Manhole (vac/jetter truck setup)
    if trace.setup_manhole is not None and trace.setup_manhole.id != asset.id:
        setup_mh = trace.setup_manhole
        setup_note = f"SETUP MH (vac/jetter truck): {setup_mh.asset_uid}." + (
            f" Tie notes: {setup_mh.tie_notes}" if setup_mh.tie_notes else " No tie notes on file."
        )
        _add_stop(
            stop_asset_id=setup_mh.id,
            stop_uid=setup_mh.asset_uid,
            stop_class_code=setup_mh.class_code,
            role="affected",
            notes=setup_note,
            tie_notes=setup_mh.tie_notes,
        )

    # Stop 2: Target sewer main
    target_note = f"Target sewer main to clear: {asset.asset_uid}." + (
        f" Tie notes: {asset.tie_notes}" if asset.tie_notes else ""
    )
    _add_stop(
        stop_asset_id=asset.id,
        stop_uid=asset.asset_uid,
        stop_class_code=asset.class_code,
        role="primary",
        notes=target_note,
        tie_notes=asset.tie_notes,
    )

    # Stop 3: Upstream Check Manhole (flow / clearing confirmation)
    if trace.check_manhole is not None and trace.check_manhole.id != asset.id:
        check_mh = trace.check_manhole
        check_note = f"CHECK MH (upstream flow check): {check_mh.asset_uid}." + (
            f" Tie notes: {check_mh.tie_notes}" if check_mh.tie_notes else " No tie notes on file."
        )
        _add_stop(
            stop_asset_id=check_mh.id,
            stop_uid=check_mh.asset_uid,
            stop_class_code=check_mh.class_code,
            role="witness",
            notes=check_note,
            tie_notes=check_mh.tie_notes,
        )

    emit_event(
        action="sewer_trace.dispatched",
        entity_type="WorkOrder",
        entity_id=str(wo.id),
        tenant_id=current_user.tenant_id,
        after={
            "wo_number": wo.wo_number,
            "target_asset_uid": asset.asset_uid,
            "status": wo.status,
            "priority": wo.priority,
            "assigned_to": wo.assigned_to,
            "crew_id": wo.crew_id,
            "setup_manhole_uid": trace.setup_manhole.asset_uid if trace.setup_manhole else None,
            "check_manhole_uid": trace.check_manhole.asset_uid if trace.check_manhole else None,
            "summary": trace.to_dict()["summary"],
        },
    )

    db.session.commit()
    db.session.refresh(wo)
    return (
        jsonify(
            {
                "work_order": _serialize_dispatched_wo(wo, asset, stops_payload),
                "trace": trace.to_dict(),
            }
        ),
        201,
    )
