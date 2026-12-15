"""Maintenance Planner Workspace REST API (/api/v1/planner/*)."""

from __future__ import annotations

from datetime import UTC, datetime

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import func, select
from sqlalchemy.orm.attributes import flag_modified

from app.api import validate_request as _validate
from app.errors import NotFoundError, ValidationError
from app.extensions import db
from app.models import (
    BACKLOG_SEVERITIES,
    BACKLOG_SOURCE_TYPES,
    BACKLOG_STATUSES,
    INSPECTION_PROGRAM_STATUSES,
    INSPECTION_PROGRAM_TYPES,
    PM_REGULATORY_FRAMEWORKS,
    Asset,
    Inspection,
    InspectionProgram,
    PlannerBacklogItem,
    PmRule,
)
from app.schemas.planner import (
    BacklogConvertWoRequest,
    BacklogItemCreate,
    BacklogItemUpdate,
    ClusterCommitRequest,
    ClusterPreviewRequest,
    InspectionProgramCreate,
    InspectionProgramUpdate,
    PmRuleCreate,
    PmRuleUpdate,
)
from app.services.audit import emit_event
from app.services.permissions import require_roles
from app.services.planner import (
    PROGRAM_DEFAULT_CLASS_CODES,
    BacklogAgingInput,
    build_workload_forecast,
    commit_route_clusters,
    compute_deferred_aging_buckets,
    convert_backlog_to_wo,
    enrich_inspection_programs,
    evaluate_tenant_compliance,
    preview_route_clusters,
    serialize_backlog_items,
    serialize_pm_rule,
    sync_field_defects,
    verify_class_codes_exist,
    verify_service_areas_in_tenant,
)

planner_bp = Blueprint("planner", __name__, url_prefix="/api/v1/planner")

_COMPLIANCE_STATUSES = frozenset({"compliant", "due_this_quarter", "overdue"})


def _get_pm_rule(rule_id: int) -> PmRule:
    rule = db.session.scalar(
        select(PmRule).where(
            PmRule.id == rule_id,
            PmRule.tenant_id == current_user.tenant_id,
            PmRule.deleted_at.is_(None),
        )
    )
    if rule is None:
        raise NotFoundError(f"PM rule {rule_id} not found")
    return rule


def _get_backlog_item(item_id: int) -> PlannerBacklogItem:
    item = db.session.scalar(
        select(PlannerBacklogItem).where(
            PlannerBacklogItem.id == item_id,
            PlannerBacklogItem.tenant_id == current_user.tenant_id,
            PlannerBacklogItem.deleted_at.is_(None),
        )
    )
    if item is None:
        raise NotFoundError(f"backlog item {item_id} not found")
    return item


def _get_program(program_id: int) -> InspectionProgram:
    prog = db.session.scalar(
        select(InspectionProgram).where(
            InspectionProgram.id == program_id,
            InspectionProgram.tenant_id == current_user.tenant_id,
            InspectionProgram.deleted_at.is_(None),
        )
    )
    if prog is None:
        raise NotFoundError(f"inspection program {program_id} not found")
    return prog


# ---------------------------------------------------------------------------
# 1. Conditional JSONB PM Rule Engine
# ---------------------------------------------------------------------------


@planner_bp.get("/pm-rules")
@login_required
def list_pm_rules():
    stmt = select(PmRule).where(
        PmRule.tenant_id == current_user.tenant_id,
        PmRule.deleted_at.is_(None),
    )

    class_code = request.args.get("class_code")
    if class_code:
        stmt = stmt.where(PmRule.class_code == class_code)

    framework = request.args.get("regulatory_framework")
    if framework:
        if framework not in PM_REGULATORY_FRAMEWORKS:
            raise ValidationError(
                f"regulatory_framework must be one of {PM_REGULATORY_FRAMEWORKS}",
                code="bad_framework",
            )
        stmt = stmt.where(PmRule.regulatory_framework == framework)

    is_active_raw = request.args.get("is_active")
    if is_active_raw is not None:
        val = is_active_raw.strip().lower()
        if val not in {"true", "false"}:
            raise ValidationError("is_active must be 'true' or 'false'", code="bad_bool")
        stmt = stmt.where(PmRule.is_active.is_(val == "true"))

    stmt = stmt.order_by(PmRule.class_code.asc(), PmRule.interval_days.asc(), PmRule.id.asc())
    rules = list(db.session.scalars(stmt).all())
    return jsonify({"items": [serialize_pm_rule(r) for r in rules], "total": len(rules)})


@planner_bp.post("/pm-rules")
@login_required
@require_roles("admin", "supervisor")
def create_pm_rule():
    data = _validate(PmRuleCreate, request.get_json(silent=True) or {})
    verify_class_codes_exist([data.class_code])

    rule = PmRule(
        tenant_id=current_user.tenant_id,
        name=data.name,
        class_code=data.class_code,
        attr_match=dict(data.attr_match),
        interval_days=data.interval_days,
        regulatory_framework=data.regulatory_framework,
        work_category=data.work_category,
        priority=data.priority,
        estimated_hours=data.estimated_hours,
        is_active=data.is_active,
        notes=data.notes,
    )
    db.session.add(rule)
    db.session.flush()

    emit_event(
        action="planner.pm_rule_saved",
        entity_type="PmRule",
        entity_id=str(rule.id),
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
        after={
            "name": rule.name,
            "class_code": rule.class_code,
            "interval_days": rule.interval_days,
            "attr_match": rule.attr_match,
        },
    )
    db.session.commit()
    db.session.refresh(rule)
    return jsonify(serialize_pm_rule(rule)), 201


@planner_bp.patch("/pm-rules/<int:rule_id>")
@login_required
@require_roles("admin", "supervisor")
def update_pm_rule(rule_id: int):
    rule = _get_pm_rule(rule_id)
    data = _validate(PmRuleUpdate, request.get_json(silent=True) or {})
    updates = data.model_dump(exclude_unset=True)

    if "class_code" in updates and updates["class_code"] is not None:
        verify_class_codes_exist([updates["class_code"]])

    for field, value in updates.items():
        setattr(rule, field, value)
        if field == "attr_match":
            flag_modified(rule, "attr_match")

    emit_event(
        action="planner.pm_rule_saved",
        entity_type="PmRule",
        entity_id=str(rule.id),
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
        after={"updated_fields": sorted(updates.keys())},
    )
    db.session.commit()
    db.session.refresh(rule)
    return jsonify(serialize_pm_rule(rule))


@planner_bp.delete("/pm-rules/<int:rule_id>")
@login_required
@require_roles("admin", "supervisor")
def delete_pm_rule(rule_id: int):
    rule = _get_pm_rule(rule_id)
    rule.deleted_at = datetime.now(UTC)
    rule.is_active = False

    emit_event(
        action="planner.pm_rule_deleted",
        entity_type="PmRule",
        entity_id=str(rule.id),
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
        before={"name": rule.name, "class_code": rule.class_code},
    )
    db.session.commit()
    return jsonify({"deleted": True, "id": rule.id})


# ---------------------------------------------------------------------------
# 2. Regulatory Compliance Dashboard
# ---------------------------------------------------------------------------


@planner_bp.get("/compliance")
@login_required
def get_compliance():
    class_code = request.args.get("class_code") or None
    framework = request.args.get("regulatory_framework") or None
    if framework and framework not in PM_REGULATORY_FRAMEWORKS:
        raise ValidationError(
            f"regulatory_framework must be one of {PM_REGULATORY_FRAMEWORKS}",
            code="bad_framework",
        )
    status_filter = request.args.get("status") or None
    if status_filter and status_filter not in _COMPLIANCE_STATUSES:
        raise ValidationError(
            f"status must be one of {sorted(_COMPLIANCE_STATUSES)}",
            code="bad_status",
        )
    raw_limit = request.args.get("limit")
    limit = 200
    if raw_limit is not None:
        try:
            limit = max(1, min(1000, int(raw_limit)))
        except ValueError as err:
            raise ValidationError("limit must be an integer", code="bad_limit") from err

    payload = evaluate_tenant_compliance(
        current_user.tenant_id,
        class_code=class_code,
        regulatory_framework=framework,
        status_filter=status_filter,
        limit=limit,
    )
    return jsonify(payload)


# ---------------------------------------------------------------------------
# 3. Geographically Clustered Batch Route WO Generation
# ---------------------------------------------------------------------------


@planner_bp.post("/cluster-preview")
@login_required
@require_roles("admin", "supervisor", "readonly")
def cluster_preview():
    data = _validate(ClusterPreviewRequest, request.get_json(silent=True) or {})
    result = preview_route_clusters(
        current_user.tenant_id,
        class_code=data.class_code,
        regulatory_framework=data.regulatory_framework,
        status_filter=data.status_filter,
        max_stops_per_route=data.max_stops_per_route,
        max_radius_m=data.max_radius_m,
    )
    return jsonify(result)


@planner_bp.post("/cluster-commit")
@login_required
@require_roles("admin", "supervisor")
def cluster_commit():
    data = _validate(ClusterCommitRequest, request.get_json(silent=True) or {})
    work_orders = commit_route_clusters(
        current_user.tenant_id,
        user_id=current_user.id,
        req=data,
    )
    db.session.commit()
    return jsonify({"work_orders": work_orders}), 201


# ---------------------------------------------------------------------------
# 4. Closed-Loop Defect Intake & Deferred-PM Aging Backlog
# ---------------------------------------------------------------------------


@planner_bp.post("/backlog/sync-defects")
@login_required
@require_roles("admin", "supervisor")
def backlog_sync_defects():
    result = sync_field_defects(current_user.tenant_id, user_id=current_user.id)
    db.session.commit()
    return jsonify(result)


@planner_bp.get("/backlog")
@login_required
def list_backlog():
    page = max(1, request.args.get("page", 1, type=int))
    raw_page_size = request.args.get("page_size", type=int)
    if raw_page_size is None:
        raw_page_size = request.args.get("limit", 200, type=int)
    page_size = min(500, max(1, raw_page_size))

    filters = [
        PlannerBacklogItem.tenant_id == current_user.tenant_id,
        PlannerBacklogItem.deleted_at.is_(None),
    ]

    status_filter = request.args.get("status")
    if status_filter:
        if status_filter not in BACKLOG_STATUSES:
            raise ValidationError(f"status must be one of {BACKLOG_STATUSES}", code="bad_status")
        filters.append(PlannerBacklogItem.status == status_filter)

    source_type = request.args.get("source_type")
    if source_type:
        if source_type not in BACKLOG_SOURCE_TYPES:
            raise ValidationError(f"source_type must be one of {BACKLOG_SOURCE_TYPES}", code="bad_source_type")
        filters.append(PlannerBacklogItem.source_type == source_type)

    severity = request.args.get("severity")
    if severity:
        if severity not in BACKLOG_SEVERITIES:
            raise ValidationError(f"severity must be one of {BACKLOG_SEVERITIES}", code="bad_severity")
        filters.append(PlannerBacklogItem.severity == severity)

    total = int(db.session.scalar(select(func.count(PlannerBacklogItem.id)).where(*filters)) or 0)
    stmt = (
        select(PlannerBacklogItem)
        .where(*filters)
        .order_by(PlannerBacklogItem.detected_at.asc(), PlannerBacklogItem.id.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    items = list(db.session.scalars(stmt).all())
    now = datetime.now(UTC)

    aging_rows = db.session.execute(
        select(
            PlannerBacklogItem.status,
            PlannerBacklogItem.detected_at,
            PlannerBacklogItem.created_at,
            PlannerBacklogItem.estimated_hours,
            PlannerBacklogItem.deferred_until,
        ).where(*filters)
    ).all()
    aging_inputs = [
        BacklogAgingInput(
            status=r.status,
            detected_date=(r.detected_at or r.created_at or now).date(),
            estimated_hours=float(r.estimated_hours),
            deferred_until=r.deferred_until,
        )
        for r in aging_rows
    ]
    return jsonify(
        {
            "items": serialize_backlog_items(current_user.tenant_id, items, as_of=now),
            "total": total,
            "page": page,
            "page_size": page_size,
            "aging_summary": compute_deferred_aging_buckets(aging_inputs, now.date()),
        }
    )


@planner_bp.post("/backlog")
@login_required
@require_roles("admin", "supervisor", "tech")
def create_backlog_item():
    data = _validate(BacklogItemCreate, request.get_json(silent=True) or {})

    asset_id = data.asset_id
    if asset_id is not None:
        asset = db.session.scalar(
            select(Asset).where(
                Asset.id == asset_id,
                Asset.tenant_id == current_user.tenant_id,
                Asset.deleted_at.is_(None),
            )
        )
        if asset is None:
            raise ValidationError(f"asset {asset_id} not found", code="unknown_asset")
    elif data.asset_uid:
        asset = db.session.scalar(
            select(Asset).where(
                Asset.asset_uid == data.asset_uid,
                Asset.tenant_id == current_user.tenant_id,
                Asset.deleted_at.is_(None),
            )
        )
        if asset is None:
            raise ValidationError(f"asset {data.asset_uid} not found", code="unknown_asset")
        asset_id = asset.id

    inspection_id = data.inspection_id
    if inspection_id is not None:
        ins = db.session.scalar(
            select(Inspection).where(
                Inspection.id == inspection_id,
                Inspection.tenant_id == current_user.tenant_id,
                Inspection.deleted_at.is_(None),
            )
        )
        if ins is None:
            raise ValidationError(f"inspection {inspection_id} not found", code="unknown_inspection")

    item = PlannerBacklogItem(
        tenant_id=current_user.tenant_id,
        source_type=data.source_type,
        asset_id=asset_id,
        inspection_id=inspection_id,
        title=data.title,
        description=data.description,
        severity=data.severity,
        status=data.status,
        estimated_hours=data.estimated_hours,
        deferred_until=data.deferred_until,
        deferral_reason=data.deferral_reason,
        detected_at=data.detected_at or datetime.now(UTC),
    )
    db.session.add(item)
    db.session.flush()

    emit_event(
        action="planner.backlog_saved",
        entity_type="PlannerBacklogItem",
        entity_id=str(item.id),
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
        after={"source_type": item.source_type, "status": item.status, "severity": item.severity},
    )
    db.session.commit()
    db.session.refresh(item)
    return jsonify(serialize_backlog_items(current_user.tenant_id, [item])[0]), 201


@planner_bp.patch("/backlog/<int:item_id>")
@login_required
@require_roles("admin", "supervisor")
def update_backlog_item(item_id: int):
    item = _get_backlog_item(item_id)
    data = _validate(BacklogItemUpdate, request.get_json(silent=True) or {})
    updates = data.model_dump(exclude_unset=True)

    for field, value in updates.items():
        setattr(item, field, value)

    emit_event(
        action="planner.backlog_saved",
        entity_type="PlannerBacklogItem",
        entity_id=str(item.id),
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
        after={"status": item.status, "updated_fields": sorted(updates.keys())},
    )
    db.session.commit()
    db.session.refresh(item)
    return jsonify(serialize_backlog_items(current_user.tenant_id, [item])[0])


@planner_bp.post("/backlog/<int:item_id>/convert-wo")
@login_required
@require_roles("admin", "supervisor")
def convert_backlog_item_to_wo(item_id: int):
    item = _get_backlog_item(item_id)
    data = _validate(BacklogConvertWoRequest, request.get_json(silent=True) or {})
    item, wo = convert_backlog_to_wo(
        current_user.tenant_id,
        user_id=current_user.id,
        item=item,
        req=data,
    )
    db.session.commit()
    db.session.refresh(item)
    db.session.refresh(wo)
    return (
        jsonify(
            {
                "backlog_item": serialize_backlog_items(current_user.tenant_id, [item])[0],
                "work_order": {
                    "id": wo.id,
                    "wo_number": wo.wo_number,
                    "type": wo.type,
                    "category": wo.category,
                    "priority": wo.priority,
                    "status": wo.status,
                    "title": wo.title,
                    "description": wo.description,
                    "asset_id": wo.asset_id,
                    "scheduled_for": wo.scheduled_for.isoformat() if wo.scheduled_for else None,
                    "due_by": wo.due_by.isoformat() if wo.due_by else None,
                    "crew_id": wo.crew_id,
                    "assigned_to": wo.assigned_to,
                },
            }
        ),
        201,
    )


# ---------------------------------------------------------------------------
# 5. 90-Day Crew Workload Forecast vs. Capacity
# ---------------------------------------------------------------------------


@planner_bp.get("/forecast")
@login_required
def get_forecast():
    return jsonify(build_workload_forecast(current_user.tenant_id))


# ---------------------------------------------------------------------------
# 6. Multi-Year Inspection Programs
# ---------------------------------------------------------------------------


@planner_bp.get("/programs")
@login_required
def list_programs():
    stmt = select(InspectionProgram).where(
        InspectionProgram.tenant_id == current_user.tenant_id,
        InspectionProgram.deleted_at.is_(None),
    )

    status_filter = request.args.get("status")
    if status_filter:
        if status_filter not in INSPECTION_PROGRAM_STATUSES:
            raise ValidationError(
                f"status must be one of {INSPECTION_PROGRAM_STATUSES}",
                code="bad_status",
            )
        stmt = stmt.where(InspectionProgram.status == status_filter)

    program_type = request.args.get("program_type")
    if program_type:
        if program_type not in INSPECTION_PROGRAM_TYPES:
            raise ValidationError(
                f"program_type must be one of {INSPECTION_PROGRAM_TYPES}",
                code="bad_program_type",
            )
        stmt = stmt.where(InspectionProgram.program_type == program_type)

    stmt = stmt.order_by(InspectionProgram.start_year.desc(), InspectionProgram.id.asc())
    programs = list(db.session.scalars(stmt).all())
    enriched = enrich_inspection_programs(current_user.tenant_id, programs)
    return jsonify({"items": enriched, "total": len(enriched)})


@planner_bp.post("/programs")
@login_required
@require_roles("admin", "supervisor")
def create_program():
    data = _validate(InspectionProgramCreate, request.get_json(silent=True) or {})
    class_codes = (
        list(dict.fromkeys(data.target_class_codes))
        if data.target_class_codes is not None
        else list(PROGRAM_DEFAULT_CLASS_CODES.get(data.program_type, []))
    )
    area_ids = list(dict.fromkeys(data.service_area_ids))

    verify_class_codes_exist(class_codes)
    verify_service_areas_in_tenant(current_user.tenant_id, area_ids)

    prog = InspectionProgram(
        tenant_id=current_user.tenant_id,
        name=data.name,
        program_type=data.program_type,
        start_year=data.start_year,
        end_year=data.end_year,
        cycle_years=data.cycle_years,
        target_class_codes=class_codes,
        service_area_ids=area_ids,
        annual_budget=data.annual_budget,
        status=data.status,
        notes=data.notes,
    )
    db.session.add(prog)
    db.session.flush()

    emit_event(
        action="planner.program_saved",
        entity_type="InspectionProgram",
        entity_id=str(prog.id),
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
        after={
            "name": prog.name,
            "program_type": prog.program_type,
            "start_year": prog.start_year,
            "end_year": prog.end_year,
        },
    )
    db.session.commit()
    db.session.refresh(prog)
    return jsonify(enrich_inspection_programs(current_user.tenant_id, [prog])[0]), 201


@planner_bp.patch("/programs/<int:program_id>")
@login_required
@require_roles("admin", "supervisor")
def update_program(program_id: int):
    prog = _get_program(program_id)
    data = _validate(InspectionProgramUpdate, request.get_json(silent=True) or {})
    updates = data.model_dump(exclude_unset=True)

    new_start = updates.get("start_year", prog.start_year)
    new_end = updates.get("end_year", prog.end_year)
    if new_end < new_start:
        raise ValidationError("end_year must be >= start_year", code="bad_year_range")

    if "target_class_codes" in updates and updates["target_class_codes"] is not None:
        dedup_codes = list(dict.fromkeys(updates["target_class_codes"]))
        verify_class_codes_exist(dedup_codes)
        updates["target_class_codes"] = dedup_codes

    if "service_area_ids" in updates and updates["service_area_ids"] is not None:
        dedup_areas = list(dict.fromkeys(updates["service_area_ids"]))
        verify_service_areas_in_tenant(current_user.tenant_id, dedup_areas)
        updates["service_area_ids"] = dedup_areas

    for field, value in updates.items():
        setattr(prog, field, value)
        if field in {"target_class_codes", "service_area_ids"}:
            flag_modified(prog, field)

    emit_event(
        action="planner.program_saved",
        entity_type="InspectionProgram",
        entity_id=str(prog.id),
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
        after={"updated_fields": sorted(updates.keys())},
    )
    db.session.commit()
    db.session.refresh(prog)
    return jsonify(enrich_inspection_programs(current_user.tenant_id, [prog])[0])


@planner_bp.delete("/programs/<int:program_id>")
@login_required
@require_roles("admin", "supervisor")
def delete_program(program_id: int):
    prog = _get_program(program_id)
    prog.deleted_at = datetime.now(UTC)

    emit_event(
        action="planner.program_deleted",
        entity_type="InspectionProgram",
        entity_id=str(prog.id),
        tenant_id=current_user.tenant_id,
        user_id=current_user.id,
        before={"name": prog.name, "program_type": prog.program_type},
    )
    db.session.commit()
    return jsonify({"deleted": True, "id": prog.id})
