from __future__ import annotations

import csv
import io
from collections.abc import Generator
from datetime import UTC, datetime
from typing import Any

from flask import Blueprint, Response, jsonify, request, stream_with_context
from flask_login import current_user, login_required
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy import Select, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import joinedload

from app.api import validate_request as _validate
from app.errors import ConflictError, NotFoundError, ValidationError
from app.extensions import db
from app.models import Asset, TaskDefinition, WorkOrder
from app.models.inspection import Inspection
from app.schemas.inspection import (
    KIND_DATA_SCHEMA,
    InspectionCreate,
    InspectionKind,
    InspectionListResponse,
    InspectionRead,
    InspectionTransition,
    InspectionUpdate,
)
from app.services.audit import emit_event
from app.services.hydrant_flow import color_class, gpm_at_20psi
from app.services.inspection_number import next_inspection_number
from app.services.permissions import (
    can_view_inspection,
    can_view_work_order,
    is_supervisor_or_admin,
    require_roles,
    user_roles,
)
from app.services.report_renderers import sanitize_csv_cell

inspections_bp = Blueprint("inspections", __name__, url_prefix="/api/v1/inspections")

# Per-route caps for PACP/WinCAN imports (INS-P1-1). Global Flask
# MAX_CONTENT_LENGTH is 25 MB; this tightens it for the import endpoint
# specifically because legitimate PACP exports rarely exceed 5 MB and
# observation-count caps protect against deep-nesting / mass-observation
# memory exhaustion.
_PACP_MAX_BYTES = 5 * 1024 * 1024  # 5 MiB
_PACP_MAX_OBSERVATIONS = 2_000

# Maps inspection kind → set of asset class codes that may host this inspection.
KIND_ASSET_COMPATIBILITY: dict[str, set[str]] = {
    "hydrant_flow": {"WAT_HYD"},
    "valve_exercise": {"WAT_VLV"},
    "manhole": {"SAN_MH", "STM_MH"},
    "catch_basin": {"STM_CB", "STM_INL"},
    "lift_station_round": {"SAN_LFT"},
    "cctv": {"SAN_MAIN", "STM_MAIN"},
}


def _user_roles() -> set[str]:
    return user_roles(current_user)


def _is_supervisor_or_admin() -> bool:
    return is_supervisor_or_admin(current_user)


def _parse_iso_ts(raw: str, *, name: str) -> datetime:
    try:
        dt = datetime.fromisoformat(raw)
    except ValueError as e:
        raise ValidationError(f"`{name}` must be an ISO-8601 timestamp", code="bad_timestamp") from e
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt


def _derive_pass_for_cctv(data: dict[str, Any] | None) -> bool | None:
    """Pull the CCTV ratings out of normalized inspection data and run them
    through the documented `derive_pass` rule. Returns None when the survey
    didn't include either rating — keeping the PATCH/POST distinction
    between "field omitted" and "explicit clear" honest."""
    if not data:
        return None
    from app.services.cctv_validation import derive_pass

    ratings = data.get("ratings") or {}
    return derive_pass(ratings.get("structural_qr"), ratings.get("om_qr"))


def _normalize_data(kind: InspectionKind, data: dict[str, Any]) -> dict[str, Any]:
    """Validate the kind-specific data shape and (for hydrant_flow) compute the
    NFPA 291 derived fields server-side. CCTV uses cctv_validation directly."""
    if kind == "cctv":
        from app.services.cctv_validation import validate_cctv

        return validate_cctv(data)
    schema = KIND_DATA_SCHEMA.get(kind)
    if schema is None:
        return dict(data)
    try:
        validated = schema.model_validate(data)
    except PydanticValidationError as e:
        raise ValidationError(str(e.errors()), code="invalid_data") from e
    out = validated.model_dump(mode="json", exclude_none=False)
    if kind == "hydrant_flow":
        gpm20 = gpm_at_20psi(validated.static_psi, validated.residual_psi, validated.flow_gpm)
        out["calc_gpm_at_20psi"] = gpm20
        out["color_class"] = color_class(gpm20)
    return out


def _resolve_asset_id(asset_uid: str | None, kind: str) -> int | None:
    if not asset_uid:
        return None
    asset = db.session.scalar(select(Asset).where(Asset.asset_uid == asset_uid))
    if not asset:
        raise ValidationError(f"asset {asset_uid} not found", code="unknown_asset")
    allowed = KIND_ASSET_COMPATIBILITY.get(kind, set())
    if allowed and asset.class_code not in allowed:
        raise ValidationError(
            (
                f"inspection kind {kind!r} is not compatible with asset class "
                f"{asset.class_code!r} (allowed: {sorted(allowed)})"
            ),
            code="incompatible_asset_class",
        )
    return asset.id


def _resolve_wo_id(wo_number: str | None) -> int | None:
    if not wo_number:
        return None
    wo = db.session.scalar(select(WorkOrder).where(WorkOrder.wo_number == wo_number))
    if not wo or not can_view_work_order(current_user, wo):
        raise ValidationError(f"work order {wo_number} not found", code="unknown_work_order")
    if wo.status in {"completed", "cancelled"}:
        raise ConflictError(
            f"work order {wo_number} is {wo.status} and cannot accept new inspections",
            code="wo_closed",
        )
    return wo.id


def _payload(
    ins: Inspection,
    *,
    task_def_codes: dict[int, str] | None = None,
    summary_only: bool = False,
) -> dict[str, Any]:
    # Eager-loaded relationships (asset_obj, work_order_obj) give us
    # asset_uid and wo_number without an extra round-trip. Earlier code
    # did `db.session.get(Asset, ...)` per inspection in the list
    # endpoint — N+1 plus listener-bypass. INS-P0-2.
    asset_uid = ins.asset_obj.asset_uid if ins.asset_obj else None
    wo_number = ins.work_order_obj.wo_number if ins.work_order_obj else None
    task_definition_code: str | None = None
    if ins.task_definition_id is not None:
        if task_def_codes is not None:
            task_definition_code = task_def_codes.get(ins.task_definition_id)
        else:
            td = db.session.scalar(select(TaskDefinition).where(TaskDefinition.id == ins.task_definition_id))
            task_definition_code = td.code if td else None
    data_payload = ins.data
    if summary_only and isinstance(ins.data, dict) and "observations" in ins.data:
        obs = ins.data.get("observations")
        data_payload = {k: v for k, v in ins.data.items() if k != "observations"}
        data_payload["observation_count"] = len(obs) if isinstance(obs, list) else 0
    return {
        "id": ins.id,
        "inspection_number": ins.inspection_number,
        "kind": ins.kind,
        "status": ins.status,
        "asset_uid": asset_uid,
        "work_order_number": wo_number,
        "performed_at": ins.performed_at.isoformat(),
        "performed_by": ins.performed_by,
        "overall_condition": ins.overall_condition,
        "pass": ins.pass_,
        "notes": ins.notes,
        "data": data_payload,
        "attrs": {} if summary_only else ins.attrs,
        "task_definition_code": task_definition_code,
        "task_data": {} if summary_only else (ins.task_data or {}),
        "created_at": ins.created_at.isoformat(),
        "updated_at": ins.updated_at.isoformat(),
    }


def _get_inspection(n: str) -> Inspection:
    ins = db.session.scalar(
        select(Inspection).options(joinedload(Inspection.work_order_obj)).where(Inspection.inspection_number == n)
    )
    if not ins or not can_view_inspection(current_user, ins):
        raise NotFoundError(f"inspection {n} not found")
    return ins


@inspections_bp.get("")
@login_required
def list_inspections():
    page = max(1, request.args.get("page", 1, type=int))
    page_size = min(200, max(1, request.args.get("page_size", 50, type=int)))

    stmt = select(Inspection)

    kind = request.args.get("kind")
    if kind:
        stmt = stmt.where(Inspection.kind == kind)

    status = request.args.get("status")
    if status:
        stmt = stmt.where(Inspection.status == status)

    asset_uid = request.args.get("asset_uid")
    if asset_uid:
        stmt = stmt.join(Asset, Inspection.asset_id == Asset.id).where(Asset.asset_uid == asset_uid)

    joined_wo = False
    wo_number = request.args.get("work_order")
    if wo_number:
        stmt = stmt.join(WorkOrder, Inspection.work_order_id == WorkOrder.id).where(WorkOrder.wo_number == wo_number)
        joined_wo = True

    after = request.args.get("performed_after")
    if after:
        stmt = stmt.where(Inspection.performed_at >= _parse_iso_ts(after, name="performed_after"))
    before = request.args.get("performed_before")
    if before:
        stmt = stmt.where(Inspection.performed_at <= _parse_iso_ts(before, name="performed_before"))

    pass_ = request.args.get("pass")
    if pass_ is not None:
        stmt = stmt.where(Inspection.pass_ == (pass_.lower() == "true"))

    q = (request.args.get("q") or "").strip()
    if q:
        like = f"%{q}%"
        stmt = stmt.where((Inspection.inspection_number.ilike(like)) | (Inspection.notes.ilike(like)))

    if not _is_supervisor_or_admin() and "readonly" not in _user_roles():
        if not joined_wo:
            stmt = stmt.outerjoin(WorkOrder, Inspection.work_order_id == WorkOrder.id)
        stmt = stmt.where(
            or_(
                Inspection.performed_by == current_user.id,
                WorkOrder.assigned_to == current_user.id,
            )
        )

    total = db.session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    # Load only scalar UIDs on joined Asset/WorkOrder and disable nested
    # lazy="joined" cascades (avoids fetching Asset.geom WKB & AssetClass.attr_schema).
    items = db.session.scalars(
        stmt.options(
            joinedload(Inspection.asset_obj).load_only(Asset.id, Asset.asset_uid).noload(Asset.asset_class),
            joinedload(Inspection.work_order_obj)
            .load_only(WorkOrder.id, WorkOrder.wo_number)
            .noload(WorkOrder.asset_obj),
        )
        .order_by(Inspection.performed_at.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    td_ids = {i.task_definition_id for i in items if i.task_definition_id is not None}
    task_def_codes: dict[int, str] = {}
    if td_ids:
        for td_id, td_code in db.session.execute(
            select(TaskDefinition.id, TaskDefinition.code).where(TaskDefinition.id.in_(td_ids))
        ).all():
            task_def_codes[td_id] = td_code

    summary_only = (request.args.get("summary") or "").lower() in ("true", "1", "yes")
    return jsonify(
        InspectionListResponse(
            items=[
                InspectionRead.model_validate(_payload(i, task_def_codes=task_def_codes, summary_only=summary_only))
                for i in items
            ],
            page=page,
            page_size=page_size,
            total=total,
        ).model_dump(mode="json", by_alias=True)
    )


@inspections_bp.post("")
@login_required
@require_roles("admin", "supervisor", "tech")
def create_inspection():
    data = _validate(InspectionCreate, request.get_json(silent=True) or {})
    normalized_data = _normalize_data(data.kind, data.data)
    asset_id = _resolve_asset_id(data.asset_uid, data.kind)
    work_order_id = _resolve_wo_id(data.work_order_number)

    # INS-P1: when a CCTV inspection is created without an explicit pass
    # field, infer pass/fail from the survey's structural/O&M ratings.
    # The caller-supplied value still wins.
    derived_pass = data.pass_
    if data.kind == "cctv" and data.pass_ is None:
        derived_pass = _derive_pass_for_cctv(normalized_data)

    inspection_number = next_inspection_number(current_user.tenant_id)
    last_error: IntegrityError | None = None
    for _attempt in range(3):
        ins = Inspection(
            tenant_id=current_user.tenant_id,
            inspection_number=inspection_number,
            kind=data.kind,
            asset_id=asset_id,
            work_order_id=work_order_id,
            performed_at=data.performed_at,
            performed_by=current_user.id,
            overall_condition=data.overall_condition,
            pass_=derived_pass,
            notes=data.notes,
            data=normalized_data,
            attrs=data.attrs,
        )
        db.session.add(ins)
        try:
            db.session.commit()
            db.session.refresh(ins)
            return jsonify(_payload(ins)), 201
        except IntegrityError as e:
            db.session.rollback()
            last_error = e
            inspection_number = next_inspection_number(current_user.tenant_id)
    raise ConflictError(
        "could not generate unique inspection_number after retries",
        code="number_collision",
    ) from last_error


@inspections_bp.get("/<string:inspection_number>")
@login_required
def get_inspection(inspection_number: str):
    ins = _get_inspection(inspection_number)
    return jsonify(_payload(ins))


@inspections_bp.patch("/<string:inspection_number>")
@login_required
@require_roles("admin", "supervisor", "tech")
def update_inspection(inspection_number: str):
    data = _validate(InspectionUpdate, request.get_json(silent=True) or {})
    ins = _get_inspection(inspection_number)

    # Approved inspections are locked from edits unless the caller is an
    # admin — the supervisor sign-off is meaningful and shouldn't be
    # silently overwritten by a tech amending the data after the fact.
    # Admins editing an approved inspection means the sign-off itself
    # has been undone implicitly; flag that by requiring an explicit
    # reopen before edits land.
    if ins.status == "approved":
        raise ConflictError(
            "inspection is approved; reopen it first to edit",
            code="approved_locked",
        )

    # INS-P1: distinguish "field omitted" from "explicit null". The previous
    # `is not None` checks meant a tech who set pass=true by mistake had no
    # way to clear it back to "not yet recorded" — every PATCH with pass=null
    # was a no-op. Use the Pydantic `model_fields_set` set so we honour
    # explicit clears for the nullable scalars (pass, overall_condition,
    # notes, performed_at). data/task_data still guard `is not None` because
    # their model defaults are dict, not None.
    fields_set = data.model_fields_set
    if "performed_at" in fields_set:
        if data.performed_at is None:
            raise ValidationError("performed_at cannot be null", code="bad_performed_at")
        ins.performed_at = data.performed_at
    if "overall_condition" in fields_set:
        ins.overall_condition = data.overall_condition
    if "pass_" in fields_set or "pass" in fields_set:
        ins.pass_ = data.pass_
    if "notes" in fields_set:
        ins.notes = data.notes
    if data.data is not None:
        ins.data = _normalize_data(ins.kind, data.data)
        # INS-P1: when CCTV data lands, recompute the auto-pass field so
        # the inspection matches its own observations. Ops can still
        # override via an explicit `pass` field on the same PATCH —
        # `pass_` was applied above and overrides this default.
        if ins.kind == "cctv" and "pass_" not in fields_set and "pass" not in fields_set:
            ins.pass_ = _derive_pass_for_cctv(ins.data)
    if data.task_data is not None:
        ins.task_data = data.task_data

    db.session.commit()
    db.session.refresh(ins)
    return jsonify(_payload(ins))


_INSPECTION_TRANSITIONS: dict[str, set[str]] = {
    "submitted": {"approved"},
    "approved": {"submitted"},  # admin-only reopen edge
}


def _is_inspection_reopen(from_status: str, to_status: str) -> bool:
    return from_status == "approved" and to_status == "submitted"


@inspections_bp.post("/<string:inspection_number>/transition")
@login_required
@require_roles("admin", "supervisor")
def transition_inspection(inspection_number: str):
    """submitted → approved: any supervisor/admin signs off (locks edits).
    approved → submitted: admin only — the reopen edge that undoes a
    sign-off so corrections can land. Same admin-gate pattern as the
    WO reopen flow."""
    data = _validate(InspectionTransition, request.get_json(silent=True) or {})
    ins = _get_inspection(inspection_number)

    valid = _INSPECTION_TRANSITIONS.get(ins.status, set())
    if data.to not in valid:
        raise ConflictError(
            f"cannot transition inspection from {ins.status} to {data.to}",
            code="bad_transition",
        )

    if _is_inspection_reopen(ins.status, data.to):
        roles = {r.code for r in current_user._get_current_object().roles}
        if "admin" not in roles:
            raise ConflictError(
                "reopening an approved inspection requires the admin role",
                code="reopen_requires_admin",
            )

    prev_status = ins.status
    ins.status = data.to
    emit_event(
        action="inspection_transition",
        entity_type="Inspection",
        entity_id=str(ins.id),
        tenant_id=ins.tenant_id,
        before={"status": prev_status},
        after={"status": data.to, "note": data.note},
    )
    db.session.commit()
    db.session.refresh(ins)
    return jsonify(_payload(ins))


@inspections_bp.get("/export")
@login_required
@require_roles("admin", "supervisor", "tech", "readonly")
def export_inspections():
    # `intake` is excluded — they're an intake/dispatch role with no
    # operational stake in inspection history. INS-P0-1.
    fmt = request.args.get("format", "csv")
    if fmt != "csv":
        raise ValidationError("only format=csv is supported in S6", code="bad_format")
    kind = request.args.get("kind")
    if kind is not None and kind != "" and kind not in KIND_ASSET_COMPATIBILITY:
        raise ValidationError(
            f"unknown inspection kind {kind!r} (allowed: {sorted(KIND_ASSET_COMPATIBILITY)})",
            code="bad_kind",
        )

    stmt = select(Inspection)
    if kind:
        stmt = stmt.where(Inspection.kind == kind)
    if not _is_supervisor_or_admin() and "readonly" not in _user_roles():
        stmt = stmt.outerjoin(WorkOrder, Inspection.work_order_id == WorkOrder.id).where(
            or_(
                Inspection.performed_by == current_user.id,
                WorkOrder.assigned_to == current_user.id,
            )
        )
    stmt = stmt.order_by(Inspection.performed_at)

    suffix = f"-{kind}" if kind else ""
    return Response(
        stream_with_context(_stream_csv(stmt, kind)),
        mimetype="text/csv",
        headers={
            "Content-Disposition": f'attachment; filename="inspections{suffix}.csv"',
            "Cache-Control": "private, no-store",
        },
    )


def _stream_csv(stmt: Select, kind: str | None) -> Generator[str, None, None]:
    """Common columns plus kind-specific data keys when `kind` is set."""
    common = [
        "inspection_number",
        "kind",
        "asset_uid",
        "performed_at",
        "overall_condition",
        "pass",
        "notes",
    ]
    extra: list[str] = []
    if kind:
        schema = KIND_DATA_SCHEMA.get(kind)
        if schema is not None:
            extra = list(schema.model_fields.keys())
        if kind == "hydrant_flow":
            extra += ["calc_gpm_at_20psi", "color_class"]

    headers = common + extra
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=headers)
    writer.writeheader()
    yield buffer.getvalue()
    buffer.seek(0)
    buffer.truncate()

    for ins in db.session.scalars(stmt.execution_options(yield_per=500)):
        row: dict[str, Any] = {
            "inspection_number": sanitize_csv_cell(ins.inspection_number),
            "kind": sanitize_csv_cell(ins.kind),
            "asset_uid": "",
            "performed_at": ins.performed_at.isoformat(),
            "overall_condition": ins.overall_condition or "",
            "pass": "" if ins.pass_ is None else str(ins.pass_).lower(),
            "notes": sanitize_csv_cell(ins.notes or ""),
        }
        if ins.asset_obj:
            row["asset_uid"] = sanitize_csv_cell(ins.asset_obj.asset_uid)
        if extra:
            for key in extra:
                v = (ins.data or {}).get(key)
                row[key] = "" if v is None else sanitize_csv_cell(str(v))
        writer.writerow(row)
        if buffer.tell() > 64 * 1024:
            yield buffer.getvalue()
            buffer.seek(0)
            buffer.truncate()
    if buffer.tell():
        yield buffer.getvalue()


@inspections_bp.post("/import-pacp")
@login_required
@require_roles("admin", "supervisor", "tech")
def import_pacp():
    from app.services.wincan_import import parse as parse_wincan

    file = request.files.get("file")
    if not file:
        raise ValidationError("missing 'file' field", code="missing_file")

    # Bound the import per-route. Global Flask MAX_CONTENT_LENGTH is
    # 25 MB but PACP/WinCAN exports rarely exceed 5 MB legitimately —
    # anything bigger is suspicious (deep XML nesting, mass-observation
    # injection). Read bounded + 1 byte, count bytes, then hand to the parser.
    # INS-P1-1.
    raw = file.stream.read(_PACP_MAX_BYTES + 1)
    if len(raw) > _PACP_MAX_BYTES:
        raise ValidationError(
            f"PACP/WinCAN file exceeds {_PACP_MAX_BYTES // (1024 * 1024)} MB cap",
            code="too_large",
        )
    from io import BytesIO

    parsed = parse_wincan(BytesIO(raw), content_type=file.mimetype)
    # Cap observation count after parse so the cap also applies to
    # JSON imports that don't go through the XML parser.
    observations = (parsed or {}).get("observations") or []
    if len(observations) > _PACP_MAX_OBSERVATIONS:
        raise ValidationError(
            f"PACP/WinCAN payload has {len(observations)} observations; cap is {_PACP_MAX_OBSERVATIONS} per inspection",
            code="too_many_observations",
        )
    normalized_data = _normalize_data("cctv", parsed)
    derived_pass = _derive_pass_for_cctv(normalized_data)

    asset_id = _resolve_asset_id(request.form.get("asset_uid"), "cctv")
    work_order_id = _resolve_wo_id(request.form.get("work_order_number"))

    inspection_number = next_inspection_number(current_user.tenant_id)
    last_error: IntegrityError | None = None
    for _attempt in range(3):
        ins = Inspection(
            tenant_id=current_user.tenant_id,
            inspection_number=inspection_number,
            kind="cctv",
            asset_id=asset_id,
            work_order_id=work_order_id,
            performed_at=datetime.now(UTC),
            performed_by=current_user.id,
            pass_=derived_pass,
            data=normalized_data,
            attrs={},
        )
        db.session.add(ins)
        try:
            db.session.commit()
            db.session.refresh(ins)
            return jsonify(_payload(ins)), 201
        except IntegrityError as e:
            db.session.rollback()
            last_error = e
            inspection_number = next_inspection_number(current_user.tenant_id)
    raise ConflictError(
        "could not generate unique inspection_number after retries",
        code="number_collision",
    ) from last_error


@inspections_bp.get("/<string:n>/pacp.xml")
@login_required
def export_pacp_xml_route(n: str):
    """Download a CCTV inspection as a NASSCO PACP / WinCAN exchange XML document."""
    ins = _get_inspection(n)
    if ins.kind != "cctv":
        raise ValidationError("PACP XML export is only available for CCTV inspections", code="not_cctv")

    from app.services.pacp_export import export_pacp_xml, safe_pacp_filename

    asset_uid = ins.asset_obj.asset_uid if ins.asset_obj else None
    xml_bytes = export_pacp_xml(
        inspection_number=ins.inspection_number,
        performed_at=ins.performed_at,
        asset_uid=asset_uid,
        data=ins.data,
    )
    filename = safe_pacp_filename(ins.inspection_number)
    return Response(
        xml_bytes,
        mimetype="application/xml",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "private, no-store",
        },
    )
