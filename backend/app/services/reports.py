"""Canned report queries.

Each report function returns a `ReportResult` — title + subtitle + headers +
rows. The API layer converts that to JSON, CSV, or PDF.

Tenancy is enforced upstream by the SQLAlchemy session listener
(`app/services/tenancy.py::_apply_tenant_filter`); these queries do not need
to filter by tenant_id explicitly.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime, time
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import case, cast, func, select

from app.errors import ValidationError
from app.extensions import db
from app.models import (
    Asset,
    AssetClass,
    Inspection,
    ServiceArea,
    User,
    WorkOrder,
    WorkOrderMaterial,
    WorkOrderTimeLog,
)
from app.services.cba_rules import CbaRules, ShiftEntry, calculate_shift_pay, resolve_cba_rules
from app.services.field_ops import effective_vehicle

# Allowed domain values mirror SPEC §3.4 / §3.7 enum.
DOMAINS = ("water", "sewer", "storm")

INSPECTION_KINDS = (
    "cctv",
    "hydrant_flow",
    "valve_exercise",
    "manhole",
    "catch_basin",
    "lift_station_round",
)

_CLASS_CODE_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")


@dataclass
class ReportResult:
    """Container for a canned report's content + metadata."""

    title: str
    subtitle: str
    headers: list[str]
    rows: list[list[Any]]


def _parse_date(value: str | None, *, name: str) -> datetime | None:
    if value is None or value == "":
        return None
    try:
        # Accept date-only ('2026-01-01') or full ISO; anchor "from" to UTC
        # start-of-day and "to" to UTC end-of-day so range filters are inclusive.
        if len(value) == 10:
            base = datetime.fromisoformat(value)
            dt = datetime.combine(base.date(), time.max, tzinfo=UTC) if name == "to" else base.replace(tzinfo=UTC)
        else:
            dt = datetime.fromisoformat(value)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=UTC)
        return dt
    except ValueError as e:
        raise ValidationError(f"`{name}` must be ISO-8601 date or datetime", code="bad_date") from e


def _validate_class_code(class_code: str | None) -> str | None:
    if class_code is None or class_code == "":
        return None
    if not _CLASS_CODE_RE.match(class_code):
        raise ValidationError(
            "`class` must be 1-64 alphanumeric, underscore, dot, or hyphen characters",
            code="bad_class_code",
        )
    return class_code


def _validate_kind(kind: str | None) -> str | None:
    if kind is None or kind == "":
        return None
    if kind not in INSPECTION_KINDS:
        raise ValidationError(
            f"`kind` must be one of {INSPECTION_KINDS}",
            code="bad_kind",
        )
    return kind


def _range_subtitle(date_from: datetime | None, date_to: datetime | None) -> str:
    if date_from and date_to:
        return f"From {date_from.date()} to {date_to.date()} (inclusive)"
    if date_from:
        return f"From {date_from.date()}"
    if date_to:
        return f"Through {date_to.date()}"
    return "All time"


def break_history(
    *,
    date_from: str | None = None,
    date_to: str | None = None,
    class_code: str | None = None,
) -> ReportResult:
    """Main breaks: WOs categorized as `main_break`, optionally narrowed
    by asset class. Includes the linked asset's class + UID + material."""
    df = _parse_date(date_from, name="from")
    dt = _parse_date(date_to, name="to")
    class_code = _validate_class_code(class_code)

    stmt = (
        select(
            WorkOrder.wo_number,
            WorkOrder.created_at,
            WorkOrder.status,
            WorkOrder.priority,
            Asset.asset_uid,
            AssetClass.name,
            Asset.material,
            Asset.diameter_mm,
            WorkOrder.title,
            WorkOrder.resolution,
        )
        .select_from(WorkOrder)
        .outerjoin(Asset, WorkOrder.asset_id == Asset.id)
        .outerjoin(AssetClass, Asset.class_code == AssetClass.code)
        .where(WorkOrder.category == "main_break")
        .order_by(WorkOrder.created_at.asc())
    )
    if df:
        stmt = stmt.where(WorkOrder.created_at >= df)
    if dt:
        stmt = stmt.where(WorkOrder.created_at <= dt)
    if class_code:
        stmt = stmt.where(Asset.class_code == class_code)

    rows: list[list[Any]] = []
    for (
        wo_number,
        created_at,
        status,
        priority,
        asset_uid,
        class_name,
        material,
        diameter_mm,
        title,
        resolution,
    ) in db.session.execute(stmt).all():
        rows.append(
            [
                wo_number,
                created_at.date().isoformat(),
                status,
                priority,
                asset_uid or "",
                class_name or "",
                material or "",
                diameter_mm if diameter_mm else "",
                title,
                resolution or "",
            ]
        )

    subtitle_parts = [_range_subtitle(df, dt)]
    if class_code:
        subtitle_parts.append(f"class={class_code}")
    return ReportResult(
        title="Main break history",
        subtitle=" · ".join(subtitle_parts),
        headers=[
            "WO number",
            "Reported",
            "Status",
            "Priority",
            "Asset UID",
            "Class",
            "Material",
            "Diameter (mm)",
            "Title",
            "Resolution",
        ],
        rows=rows,
    )


def wo_summary(*, date_from: str | None = None, date_to: str | None = None) -> ReportResult:
    """Counts of work orders by status × category in the window."""
    df = _parse_date(date_from, name="from")
    dt = _parse_date(date_to, name="to")

    stmt = (
        select(WorkOrder.status, WorkOrder.category, func.count(WorkOrder.id))
        .group_by(WorkOrder.status, WorkOrder.category)
        .order_by(WorkOrder.status, WorkOrder.category)
    )
    if df:
        stmt = stmt.where(WorkOrder.created_at >= df)
    if dt:
        stmt = stmt.where(WorkOrder.created_at <= dt)

    rows: list[list[Any]] = []
    for status, category, count in db.session.execute(stmt).all():
        rows.append([status, category, int(count)])

    return ReportResult(
        title="Work order summary",
        subtitle=_range_subtitle(df, dt),
        headers=["Status", "Category", "Count"],
        rows=rows,
    )


def inspection_summary(
    *,
    date_from: str | None = None,
    date_to: str | None = None,
    kind: str | None = None,
) -> ReportResult:
    """Per-kind counts with pass/fail breakdown and mean overall condition."""
    df = _parse_date(date_from, name="from")
    dt = _parse_date(date_to, name="to")
    kind = _validate_kind(kind)

    pass_count = func.sum(case((Inspection.pass_.is_(True), 1), else_=0))
    fail_count = func.sum(case((Inspection.pass_.is_(False), 1), else_=0))
    null_count = func.sum(case((Inspection.pass_.is_(None), 1), else_=0))

    stmt = (
        select(
            Inspection.kind,
            func.count(Inspection.id),
            pass_count,
            fail_count,
            null_count,
            func.avg(Inspection.overall_condition),
        )
        .group_by(Inspection.kind)
        .order_by(Inspection.kind)
    )
    if df:
        stmt = stmt.where(Inspection.performed_at >= df)
    if dt:
        stmt = stmt.where(Inspection.performed_at <= dt)
    if kind:
        stmt = stmt.where(Inspection.kind == kind)

    rows: list[list[Any]] = []
    for k, total, passed, failed, untracked, mean_cond in db.session.execute(stmt).all():
        rows.append(
            [
                k,
                int(total),
                int(passed or 0),
                int(failed or 0),
                int(untracked or 0),
                round(float(mean_cond), 2) if mean_cond is not None else "",
            ]
        )

    subtitle_parts = [_range_subtitle(df, dt)]
    if kind:
        subtitle_parts.append(f"kind={kind}")
    return ReportResult(
        title="Inspection summary",
        subtitle=" · ".join(subtitle_parts),
        headers=[
            "Kind",
            "Total",
            "Passed",
            "Failed",
            "Untracked",
            "Mean condition",
        ],
        rows=rows,
    )


def age_distribution(*, domain: str | None = None) -> ReportResult:
    """Asset age buckets per class, by install_date.

    Buckets reflect typical utility-asset lifecycle thresholds:
      0-10y, 10-25y, 25-50y, 50+y, unknown
    """
    if domain is not None and domain not in DOMAINS:
        raise ValidationError(f"`domain` must be one of {DOMAINS}", code="bad_domain")

    today = datetime.now(UTC).date()
    age_years = func.extract(
        "year",
        func.age(cast(today, db.Date), Asset.install_date),
    )
    bucket = case(
        (Asset.install_date.is_(None), "unknown"),
        (age_years < 10, "0-10y"),
        (age_years < 25, "10-25y"),
        (age_years < 50, "25-50y"),
        else_="50+y",
    ).label("bucket")

    stmt = (
        select(AssetClass.code, AssetClass.name, bucket, func.count(Asset.id))
        .join(AssetClass, Asset.class_code == AssetClass.code)
        .group_by(AssetClass.code, AssetClass.name, bucket)
        .order_by(AssetClass.code, bucket)
    )
    if domain:
        stmt = stmt.where(AssetClass.domain == domain)

    rows: list[list[Any]] = []
    for class_code, class_name, b, count in db.session.execute(stmt).all():
        rows.append([class_code, class_name, b, int(count)])

    return ReportResult(
        title="Asset age distribution",
        subtitle=f"Domain: {domain}" if domain else "All domains",
        headers=["Class code", "Class", "Age bucket", "Count"],
        rows=rows,
    )


def condition_criticality_matrix(*, domain: str | None = None) -> ReportResult:
    """5×5 matrix of condition (1-5) × criticality (1-5) asset counts.

    The output is one row per (condition, criticality) combination — easier
    for CSV/PDF rendering than a true 2-D table. Combinations with zero
    assets are omitted; consumers can fill the matrix client-side.
    """
    if domain is not None and domain not in DOMAINS:
        raise ValidationError(f"`domain` must be one of {DOMAINS}", code="bad_domain")

    stmt = (
        select(
            Asset.condition,
            Asset.criticality,
            func.count(Asset.id),
        )
        .join(AssetClass, Asset.class_code == AssetClass.code)
        .group_by(Asset.condition, Asset.criticality)
        .order_by(Asset.condition, Asset.criticality)
    )
    if domain:
        stmt = stmt.where(AssetClass.domain == domain)

    rows: list[list[Any]] = []
    for cond, crit, count in db.session.execute(stmt).all():
        rows.append(
            [
                cond if cond is not None else "n/a",
                crit if crit is not None else "n/a",
                int(count),
            ]
        )

    return ReportResult(
        title="Condition × criticality matrix",
        subtitle=f"Domain: {domain}" if domain else "All domains",
        headers=["Condition (1-5)", "Criticality (1-5)", "Asset count"],
        rows=rows,
    )


def compute_pacp_rehab_score(
    *,
    structural_qr: int | None,
    om_qr: int | None,
    criticality: int | None,
    defect_count: int,
) -> tuple[int, str]:
    """Compute a deterministic PACP capital rehabilitation priority score and tier."""
    s_qr = max(0, min(5, int(structural_qr or 0)))
    o_qr = max(0, min(5, int(om_qr or 0)))
    crit = max(1, min(5, int(criticality or 3)))
    defects = max(0, int(defect_count))
    score = s_qr * 20 + o_qr * 10 + crit * 8 + min(defects, 20)
    if s_qr >= 4 or score >= 110:
        tier = "Immediate rehab"
    elif s_qr == 3 or o_qr >= 4 or score >= 80:
        tier = "Short-term plan"
    else:
        tier = "Monitor / O&M"
    return score, tier


def pacp_rehab_prioritization(
    *,
    domain: str | None = None,
    min_grade: str | None = None,
) -> ReportResult:
    """Rank inspected sewer/storm mains by latest PACP structural/O&M ratings,
    defect count, and asset criticality for capital rehab prioritization."""
    if domain is not None and domain not in DOMAINS:
        raise ValidationError(f"`domain` must be one of {DOMAINS}", code="bad_domain")

    parsed_min_grade: int | None = None
    if min_grade is not None and min_grade != "":
        try:
            parsed_min_grade = int(min_grade)
        except ValueError as e:
            raise ValidationError("`min_grade` must be an integer 1..5", code="bad_min_grade") from e
        if not 1 <= parsed_min_grade <= 5:
            raise ValidationError("`min_grade` must be between 1 and 5", code="bad_min_grade")

    latest_cctv = (
        select(
            Inspection.asset_id.label("asset_id"),
            Inspection.inspection_number.label("inspection_number"),
            Inspection.performed_at.label("performed_at"),
            Inspection.overall_condition.label("overall_condition"),
            Inspection.data.label("data"),
        )
        .where(
            Inspection.kind == "cctv",
            Inspection.asset_id.is_not(None),
        )
        .distinct(Inspection.asset_id)
        .order_by(Inspection.asset_id, Inspection.performed_at.desc(), Inspection.id.desc())
        .subquery()
    )

    stmt = (
        select(
            Asset.asset_uid,
            AssetClass.name,
            Asset.material,
            Asset.diameter_mm,
            Asset.length_m,
            Asset.criticality,
            latest_cctv.c.inspection_number,
            latest_cctv.c.performed_at,
            latest_cctv.c.data,
        )
        .join(AssetClass, Asset.class_code == AssetClass.code)
        .join(latest_cctv, latest_cctv.c.asset_id == Asset.id)
        .where(Asset.status == "active")
    )
    if domain:
        stmt = stmt.where(AssetClass.domain == domain)

    scored_rows: list[tuple[int, str, list[Any]]] = []
    for (
        asset_uid,
        class_name,
        material,
        diameter_mm,
        length_m,
        criticality,
        ins_number,
        performed_at,
        data,
    ) in db.session.execute(stmt).all():
        payload = data if isinstance(data, dict) else {}
        ratings = payload.get("ratings") if isinstance(payload.get("ratings"), dict) else {}
        observations = payload.get("observations") if isinstance(payload.get("observations"), list) else []
        s_qr = ratings.get("structural_qr")
        o_qr = ratings.get("om_qr")
        peak_grade = max(int(s_qr or 0), int(o_qr or 0))
        if parsed_min_grade is not None and peak_grade < parsed_min_grade:
            continue
        score, tier = compute_pacp_rehab_score(
            structural_qr=s_qr,
            om_qr=o_qr,
            criticality=criticality,
            defect_count=len(observations),
        )
        scored_rows.append(
            (
                score,
                asset_uid,
                [
                    asset_uid,
                    class_name or "",
                    material or "",
                    diameter_mm if diameter_mm is not None else "",
                    float(length_m) if length_m is not None else "",
                    criticality if criticality is not None else "",
                    s_qr if s_qr is not None else "",
                    o_qr if o_qr is not None else "",
                    len(observations),
                    score,
                    tier,
                    ins_number,
                    performed_at.date().isoformat() if performed_at else "",
                ],
            )
        )

    scored_rows.sort(key=lambda item: (-item[0], item[1]))
    subtitle_parts = [f"Domain: {domain}" if domain else "All domains"]
    if parsed_min_grade is not None:
        subtitle_parts.append(f"min grade ≥ {parsed_min_grade}")

    return ReportResult(
        title="PACP rehabilitation prioritization",
        subtitle=" · ".join(subtitle_parts),
        headers=[
            "Asset UID",
            "Class",
            "Material",
            "Diameter (mm)",
            "Length (m)",
            "Criticality",
            "Structural QR",
            "O&M QR",
            "Defects",
            "Rehab score",
            "Action tier",
            "Latest CCTV",
            "Surveyed",
        ],
        rows=[row for _, _, row in scored_rows],
    )


_AREA_KIND_TO_DOMAIN: dict[str, str] = {
    "water_system": "water",
    "sewer_system": "sewer",
    "storm_system": "storm",
}

_CATEGORY_TO_DOMAIN: dict[str, str] = {
    "main_break": "water",
    "flushing": "water",
    "valve_exercise": "water",
    "cleaning": "sewer",
}


def resolve_wo_district_and_domain(
    *,
    areas: list[tuple[str, str]],
    asset_domain: str | None,
    category: str | None,
) -> tuple[str, str]:
    """Resolve a single `(district, domain)` bucket for a work order.

    `areas` is a list of `(service_area_name, service_area_kind)` tuples
    spatially intersecting the WO's location or primary asset.
    """
    maintenance_names = sorted(name for name, kind in areas if kind == "maintenance" and name)
    if maintenance_names:
        district = maintenance_names[0]
    else:
        any_names = sorted(name for name, _kind in areas if name)
        district = any_names[0] if any_names else "Unassigned"

    if asset_domain in DOMAINS:
        resolved_domain = asset_domain
    else:
        area_domains = sorted(_AREA_KIND_TO_DOMAIN[kind] for _name, kind in areas if kind in _AREA_KIND_TO_DOMAIN)
        if area_domains:
            resolved_domain = area_domains[0]
        elif category in _CATEGORY_TO_DOMAIN:
            resolved_domain = _CATEGORY_TO_DOMAIN[category]
        else:
            resolved_domain = "general"

    return district, resolved_domain


def build_maintenance_summary_rows(
    wo_records: list[dict[str, Any]],
    *,
    domain_filter: str | None = None,
) -> list[list[Any]]:
    """Aggregate WO spend records into sorted Internal vs. Contracted rows."""
    buckets: dict[tuple[str, str], dict[str, Any]] = {}
    for rec in wo_records:
        district, resolved_domain = resolve_wo_district_and_domain(
            areas=rec.get("areas") or [],
            asset_domain=rec.get("asset_domain"),
            category=rec.get("category"),
        )
        if domain_filter and resolved_domain != domain_filter:
            continue

        key = (district, resolved_domain)
        agg = buckets.setdefault(
            key,
            {
                "internal_wos": 0,
                "contracted_wos": 0,
                "internal_hours": Decimal("0"),
                "internal_material_cost": Decimal("0"),
                "contracted_quoted": Decimal("0"),
                "contracted_invoiced": Decimal("0"),
                "contracted_effective": Decimal("0"),
            },
        )
        is_contracted = rec.get("contractor_id") is not None
        if is_contracted:
            agg["contracted_wos"] += 1
        else:
            agg["internal_wos"] += 1

        agg["internal_hours"] += Decimal(str(rec.get("hours") or 0))
        agg["internal_material_cost"] += Decimal(str(rec.get("material_cost") or 0))

        quoted = rec.get("quoted_cost")
        invoiced = rec.get("invoiced_cost")
        if quoted is not None:
            agg["contracted_quoted"] += Decimal(str(quoted))
        if invoiced is not None:
            agg["contracted_invoiced"] += Decimal(str(invoiced))
            agg["contracted_effective"] += Decimal(str(invoiced))
        elif quoted is not None:
            agg["contracted_effective"] += Decimal(str(quoted))

    sorted_keys = sorted(
        buckets.keys(),
        key=lambda item: (item[0] == "Unassigned", item[0].lower(), item[1].lower()),
    )
    rows: list[list[Any]] = []
    for district, resolved_domain in sorted_keys:
        agg = buckets[(district, resolved_domain)]
        total_spend = agg["internal_material_cost"] + agg["contracted_effective"]
        rows.append(
            [
                district,
                resolved_domain,
                int(agg["internal_wos"]),
                int(agg["contracted_wos"]),
                round(float(agg["internal_hours"]), 2),
                round(float(agg["internal_material_cost"]), 2),
                round(float(agg["contracted_quoted"]), 2),
                round(float(agg["contracted_invoiced"]), 2),
                round(float(total_spend), 2),
            ]
        )
    return rows


def maintenance_summary(
    *,
    date_from: str | None = None,
    date_to: str | None = None,
    domain: str | None = None,
) -> ReportResult:
    """Internal vs. Contracted maintenance spend grouped by district and domain/system."""
    df = _parse_date(date_from, name="from")
    dt = _parse_date(date_to, name="to")
    if domain is not None and domain != "" and domain not in DOMAINS:
        raise ValidationError(f"`domain` must be one of {DOMAINS}", code="bad_domain")
    domain_filter = domain if domain else None

    wo_stmt = (
        select(
            WorkOrder.id,
            WorkOrder.contractor_id,
            WorkOrder.quoted_cost,
            WorkOrder.invoiced_cost,
            WorkOrder.category,
            AssetClass.domain,
        )
        .select_from(WorkOrder)
        .outerjoin(Asset, WorkOrder.asset_id == Asset.id)
        .outerjoin(AssetClass, Asset.class_code == AssetClass.code)
        .where(WorkOrder.status != "cancelled")
    )
    if df:
        wo_stmt = wo_stmt.where(WorkOrder.created_at >= df)
    if dt:
        wo_stmt = wo_stmt.where(WorkOrder.created_at <= dt)

    wo_rows = db.session.execute(wo_stmt).all()
    wo_ids = [r[0] for r in wo_rows]

    hours_by_wo: dict[int, Decimal] = {}
    materials_by_wo: dict[int, Decimal] = {}
    areas_by_wo: dict[int, list[tuple[str, str]]] = defaultdict(list)

    if wo_ids:
        for wo_id, total_hours in db.session.execute(
            select(
                WorkOrderTimeLog.work_order_id,
                func.coalesce(func.sum(WorkOrderTimeLog.hours_decimal), 0),
            )
            .where(WorkOrderTimeLog.work_order_id.in_(wo_ids))
            .group_by(WorkOrderTimeLog.work_order_id)
        ).all():
            hours_by_wo[wo_id] = Decimal(str(total_hours or 0))

        for wo_id, total_mat in db.session.execute(
            select(
                WorkOrderMaterial.work_order_id,
                func.coalesce(
                    func.sum(WorkOrderMaterial.quantity * func.coalesce(WorkOrderMaterial.unit_cost, 0)),
                    0,
                ),
            )
            .where(WorkOrderMaterial.work_order_id.in_(wo_ids))
            .group_by(WorkOrderMaterial.work_order_id)
        ).all():
            materials_by_wo[wo_id] = Decimal(str(total_mat or 0))

        wo_geom = func.coalesce(WorkOrder.location, Asset.geom)
        for wo_id, area_name, area_kind in db.session.execute(
            select(WorkOrder.id, ServiceArea.name, ServiceArea.kind)
            .select_from(WorkOrder)
            .outerjoin(Asset, WorkOrder.asset_id == Asset.id)
            .join(ServiceArea, func.ST_Intersects(ServiceArea.geom, wo_geom))
            .where(
                WorkOrder.id.in_(wo_ids),
                wo_geom.is_not(None),
            )
            .order_by(ServiceArea.name.asc())
        ).all():
            areas_by_wo[wo_id].append((area_name, area_kind))

    records = [
        {
            "wo_id": wo_id,
            "contractor_id": contractor_id,
            "quoted_cost": quoted_cost,
            "invoiced_cost": invoiced_cost,
            "category": category,
            "asset_domain": asset_domain,
            "hours": hours_by_wo.get(wo_id, Decimal("0")),
            "material_cost": materials_by_wo.get(wo_id, Decimal("0")),
            "areas": areas_by_wo.get(wo_id, []),
        }
        for wo_id, contractor_id, quoted_cost, invoiced_cost, category, asset_domain in wo_rows
    ]
    rows = build_maintenance_summary_rows(records, domain_filter=domain_filter)

    subtitle_parts = [_range_subtitle(df, dt)]
    if domain_filter:
        subtitle_parts.append(f"domain={domain_filter}")

    return ReportResult(
        title="Maintenance & operations spend summary",
        subtitle=" · ".join(subtitle_parts),
        headers=[
            "District",
            "System / Domain",
            "Internal WOs",
            "Contracted WOs",
            "Internal Hours",
            "Internal Material Cost",
            "Contracted Quoted Cost",
            "Contracted Invoiced Cost",
            "Total Spend",
        ],
        rows=rows,
    )


def _infer_entry_flags(
    *,
    time_log: WorkOrderTimeLog,
    wo: WorkOrder,
    rules: CbaRules,
    local_start: datetime,
) -> tuple[bool, bool, tuple[str, ...]]:
    """Derive `(is_call_in, is_standby, premium_codes)` from WO + time log metadata."""
    attrs = wo.attrs if isinstance(wo.attrs, dict) else {}
    notes_lower = (time_log.notes or "").lower()

    # Call-in detection: explicit flag, note tag, or emergency WO outside regular hours/days.
    is_call_in = bool(attrs.get("is_call_in")) or any(
        token in notes_lower for token in ("call-in", "call_in", "callout", "call out")
    )
    if not is_call_in and wo.priority == "emergency":
        start_hour = local_start.hour + local_start.minute / 60.0 + local_start.second / 3600.0
        is_off_day = local_start.weekday() not in rules.regular_days or local_start.date().isoformat() in set(
            rules.statutory_holidays
        )
        is_off_hour = start_hour < rules.regular_start_hour or start_hour >= rules.regular_end_hour
        if is_off_day or is_off_hour:
            is_call_in = True

    is_standby = bool(attrs.get("is_standby")) or "standby" in notes_lower

    codes: list[str] = []
    explicit_premiums = attrs.get("cba_premiums")
    if isinstance(explicit_premiums, list):
        codes.extend(str(c) for c in explicit_premiums if c)

    wo_domain = attrs.get("domain")
    if wo_domain is None and wo.asset_obj is not None and wo.asset_obj.asset_class is not None:
        wo_domain = wo.asset_obj.asset_class.domain
    if wo_domain == "sewer" or "sewer" in notes_lower:
        codes.append("sewer_premium_per_hr")
    if "confined space" in notes_lower or "confined_space" in notes_lower:
        codes.append("confined_space_per_hr")
    if "lead hand" in notes_lower or "lead_hand" in notes_lower:
        codes.append("lead_hand_per_hr")

    return is_call_in, is_standby, tuple(dict.fromkeys(codes))


def _format_premiums_summary(premium_hours: Mapping[str, float]) -> str:
    if not premium_hours:
        return ""
    parts = [f"{code}: {hours:g}h" for code, hours in sorted(premium_hours.items())]
    return "; ".join(parts)


def shift_timesheet(
    *,
    date_from: str | None = None,
    date_to: str | None = None,
    user_uid: str | None = None,
    tenant_settings: Mapping[str, Any] | None = None,
) -> ReportResult:
    """Per-operator, per-shift timesheet summarizing logged WO hours, assigned/spare
    vehicle hours, and CBA regular/OT/call-in/premium breakdown."""
    df = _parse_date(date_from, name="from")
    dt = _parse_date(date_to, name="to")
    rules = resolve_cba_rules(tenant_settings)
    tz = ZoneInfo(rules.timezone) if rules.timezone else None

    stmt = (
        select(WorkOrderTimeLog, User, WorkOrder)
        .join(User, User.id == WorkOrderTimeLog.user_id)
        .join(WorkOrder, WorkOrder.id == WorkOrderTimeLog.work_order_id)
        .order_by(WorkOrderTimeLog.started_at.asc(), User.full_name.asc())
    )
    if df:
        stmt = stmt.where(WorkOrderTimeLog.started_at >= df)
    if dt:
        stmt = stmt.where(WorkOrderTimeLog.started_at <= dt)
    if user_uid:
        stmt = stmt.where(User.user_uid == user_uid)

    grouped: dict[tuple[int, date], dict[str, Any]] = defaultdict(
        lambda: {"user": None, "entries": [], "wo_numbers": set()}
    )

    for time_log, user, wo in db.session.execute(stmt).all():
        started = time_log.started_at
        if started.tzinfo is None:
            started = started.replace(tzinfo=UTC)
        local_start = started.astimezone(tz) if tz is not None else started
        shift_day = local_start.date()

        is_call_in, is_standby, premium_codes = _infer_entry_flags(
            time_log=time_log,
            wo=wo,
            rules=rules,
            local_start=local_start,
        )
        bucket = grouped[(user.id, shift_day)]
        bucket["user"] = user
        bucket["wo_numbers"].add(wo.wo_number)
        bucket["entries"].append(
            ShiftEntry(
                started_at=time_log.started_at,
                ended_at=time_log.ended_at,
                hours_decimal=time_log.hours_decimal,
                is_call_in=is_call_in,
                is_standby=is_standby,
                premium_codes=premium_codes,
            )
        )

    rows: list[list[Any]] = []
    for (_uid, shift_day), bucket in sorted(
        grouped.items(),
        key=lambda item: (item[0][1], item[1]["user"].full_name if item[1]["user"] else ""),
    ):
        user = bucket["user"]
        pay = calculate_shift_pay(bucket["entries"], rules)
        vehicle, is_spare = effective_vehicle(user.shift_profile, on_date=shift_day)
        vehicle_label = f"{vehicle} (spare)" if (vehicle and is_spare) else (vehicle or "")
        vehicle_hours = pay.actual_hours if vehicle else 0.0
        wo_list = ", ".join(sorted(bucket["wo_numbers"]))

        rows.append(
            [
                shift_day.isoformat(),
                user.full_name,
                user.employee_number or "",
                vehicle_label,
                vehicle_hours,
                pay.actual_hours,
                pay.regular_hours,
                pay.ot_1_5x_hours,
                pay.ot_2_0x_hours,
                pay.call_in_top_up_hours,
                pay.total_payable_hours,
                _format_premiums_summary(pay.premium_hours_by_code),
                f"{pay.total_premium_dollars:.2f}",
                wo_list,
            ]
        )

    subtitle_parts = [_range_subtitle(df, dt)]
    if user_uid:
        subtitle_parts.append(f"operator={user_uid}")

    return ReportResult(
        title="Operator shift timesheet",
        subtitle=" · ".join(subtitle_parts),
        headers=[
            "Shift date",
            "Operator",
            "Employee #",
            "Vehicle",
            "Vehicle hrs",
            "Worked hrs",
            "Regular hrs",
            "OT 1.5x hrs",
            "OT 2.0x hrs",
            "Call-in top-up",
            "Payable equiv hrs",
            "Premiums",
            "Premium $",
            "Work orders",
        ],
        rows=rows,
    )
