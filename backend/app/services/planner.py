"""Maintenance Planner Workspace business logic & pure algorithms.

Pure, unit-testable functions (no DB required):
- ``jsonb_contains`` / ``attr_match_specificity`` / ``match_pm_rule`` / ``resolve_effective_pm_rule``
- ``classify_compliance``
- ``haversine_m`` / ``cluster_assets_spatially``
- ``compute_deferred_aging_buckets`` / ``compute_workload_forecast``

Tenant-scoped DB orchestration functions:
- ``evaluate_tenant_compliance``
- ``preview_route_clusters`` / ``commit_route_clusters``
- ``sync_field_defects`` / ``serialize_backlog_items`` / ``convert_backlog_to_wo``
- ``build_workload_forecast``
- ``enrich_inspection_programs``
"""

from __future__ import annotations

import math
from collections import Counter, defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import Any, Protocol

from geoalchemy2.shape import from_shape
from shapely.geometry import MultiPoint, Point
from sqlalchemy import exists, func, or_, select

from app.errors import ConflictError, ValidationError
from app.extensions import db
from app.models import (
    Asset,
    AssetClass,
    Crew,
    CrewMember,
    GisAddress,
    GisServiceLateral,
    Inspection,
    InspectionProgram,
    PlannerBacklogItem,
    PmRule,
    ServiceArea,
    User,
    WorkOrder,
    WorkOrderAsset,
)
from app.schemas.planner import BacklogConvertWoRequest, ClusterCommitRequest
from app.services.audit import emit_event
from app.services.wo_number import next_wo_number

# ---------------------------------------------------------------------------
# Constants & Baseline Regulatory PM Rules
# ---------------------------------------------------------------------------

CORE_REGULATORY_FRAMEWORKS: tuple[str, ...] = (
    "MECP",
    "AWWA",
    "O. Reg. 170/03",
    "O. Reg. 588/17",
)

DEFAULT_HOURS_PER_MEMBER_PER_WEEK = 35.0
DEFAULT_FALLBACK_CREW_MEMBERS = 2
DEFAULT_WO_ESTIMATED_HOURS = 2.0
HORIZON_WEEKS = 13

_PRIORITY_RANK: dict[str, int] = {
    "low": 1,
    "normal": 2,
    "high": 3,
    "emergency": 4,
}

PROGRAM_DEFAULT_CLASS_CODES: dict[str, list[str]] = {
    "pacp_cctv": ["SAN_MAIN"],
    "manhole_condition": ["SAN_MH"],
    "hydrant_flow": ["WAT_HYD"],
    "valve_exercise": ["WAT_VLV"],
    "custom": [],
}

PROGRAM_INSPECTION_KIND: dict[str, str | None] = {
    "pacp_cctv": "cctv",
    "manhole_condition": "manhole",
    "hydrant_flow": "hydrant_flow",
    "valve_exercise": "valve_exercise",
    "custom": None,
}

_BACKLOG_DEFAULT_CATEGORY: dict[str, str] = {
    "seized_valve": "repair",
    "frozen_service": "repair",
    "pacp_defect": "repair",
    "deferred_pm": "flushing",
    "manual": "repair",
}

_SEVERITY_TO_PRIORITY: dict[str, str] = {
    "low": "low",
    "medium": "normal",
    "high": "high",
    "critical": "emergency",
}


class PmRuleLike(Protocol):
    """Duck-typed PM rule interface shared by ORM ``PmRule`` and baseline defaults."""

    id: int | None
    name: str
    class_code: str
    attr_match: dict[str, Any]
    interval_days: int
    regulatory_framework: str | None
    work_category: str
    priority: str
    estimated_hours: Decimal | float
    is_active: bool


@dataclass(frozen=True)
class BaselinePmRule:
    """Built-in municipal regulatory baseline used when no custom ``PmRule`` matches."""

    name: str
    class_code: str
    interval_days: int
    regulatory_framework: str
    work_category: str
    priority: str
    estimated_hours: Decimal
    attr_match: dict[str, Any]
    id: int | None = None
    is_active: bool = True
    deleted_at: datetime | None = None


BASELINE_PM_RULES: dict[str, BaselinePmRule] = {
    "WAT_HYD": BaselinePmRule(
        name="Annual Hydrant Flow & Inspection (AWWA M17)",
        class_code="WAT_HYD",
        interval_days=365,
        regulatory_framework="AWWA",
        work_category="inspection",
        priority="normal",
        estimated_hours=Decimal("0.75"),
        attr_match={},
    ),
    "WAT_VLV": BaselinePmRule(
        name="Annual Mainline Valve Exercise (AWWA M44)",
        class_code="WAT_VLV",
        interval_days=365,
        regulatory_framework="AWWA",
        work_category="valve_exercise",
        priority="normal",
        estimated_hours=Decimal("0.50"),
        attr_match={},
    ),
    "WAT_MAIN": BaselinePmRule(
        name="Annual Watermain Flushing (O. Reg. 170/03)",
        class_code="WAT_MAIN",
        interval_days=365,
        regulatory_framework="O. Reg. 170/03",
        work_category="flushing",
        priority="normal",
        estimated_hours=Decimal("1.50"),
        attr_match={},
    ),
    "SAN_MAIN": BaselinePmRule(
        name="5-Year PACP CCTV Inspection Cycle (O. Reg. 588/17)",
        class_code="SAN_MAIN",
        interval_days=1825,
        regulatory_framework="O. Reg. 588/17",
        work_category="inspection",
        priority="normal",
        estimated_hours=Decimal("2.00"),
        attr_match={},
    ),
    "SAN_MH": BaselinePmRule(
        name="5-Year Sanitary Manhole Condition Cycle (MECP)",
        class_code="SAN_MH",
        interval_days=1825,
        regulatory_framework="MECP",
        work_category="inspection",
        priority="normal",
        estimated_hours=Decimal("0.75"),
        attr_match={},
    ),
}


# ---------------------------------------------------------------------------
# 1. Pure Conditional JSONB PM Rule Matching
# ---------------------------------------------------------------------------


def _scalar_equal(a: Any, b: Any) -> bool:
    """Strict JSONB scalar equality (never equating Python ``True == 1``)."""
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, int | float | Decimal) and isinstance(b, int | float | Decimal):
        return float(a) == float(b)
    return bool(a == b)


def jsonb_contains(target: Any, pattern: Any) -> bool:
    """Evaluate Postgres JSONB containment (``target @> pattern``) in pure Python."""
    if isinstance(pattern, dict):
        if not isinstance(target, dict):
            return False
        for key, pat_val in pattern.items():
            if key not in target:
                return False
            if not jsonb_contains(target[key], pat_val):
                return False
        return True
    if isinstance(pattern, list):
        if not isinstance(target, list):
            return False
        return all(any(jsonb_contains(t_item, p_item) for t_item in target) for p_item in pattern)
    return _scalar_equal(target, pattern)


def attr_match_specificity(attr_match: dict[str, Any] | None) -> int:
    """Count matching leaf predicates in ``attr_match`` for rule specificity ranking."""
    if not attr_match:
        return 0
    total = 0
    for val in attr_match.values():
        if isinstance(val, dict) and val:
            total += attr_match_specificity(val)
        else:
            total += 1
    return total


def match_pm_rule(
    asset_class_code: str,
    asset_attrs: dict[str, Any] | None,
    rules: Sequence[Any],
) -> Any | None:
    """Select the most specific active ``PmRule`` matching ``(asset_class_code, asset_attrs)``.

    Ranking order:
    1. Highest JSONB ``attr_match`` specificity (most matched predicates).
    2. Shortest ``interval_days`` (stricter maintenance cadence wins ties).
    3. Lowest ``id`` (deterministic tie-breaker).
    """
    attrs = asset_attrs if isinstance(asset_attrs, dict) else {}
    best_rule: Any | None = None
    best_key: tuple[int, int, int] | None = None

    for rule in rules:
        if not getattr(rule, "is_active", True):
            continue
        if getattr(rule, "deleted_at", None) is not None:
            continue
        if getattr(rule, "class_code", None) != asset_class_code:
            continue
        pattern = getattr(rule, "attr_match", None) or {}
        if not isinstance(pattern, dict):
            continue
        if not jsonb_contains(attrs, pattern):
            continue

        specificity = attr_match_specificity(pattern)
        interval_days = int(getattr(rule, "interval_days", 365))
        rule_id = int(getattr(rule, "id", 0) or 0)
        rank_key = (-specificity, interval_days, rule_id)
        if best_key is None or rank_key < best_key:
            best_key = rank_key
            best_rule = rule

    return best_rule


def resolve_effective_pm_rule(
    asset_class_code: str,
    asset_attrs: dict[str, Any] | None,
    rules: Sequence[Any],
) -> tuple[Any | None, str]:
    """Return ``(rule, source)`` where ``source`` is ``'custom'``, ``'baseline'``, or ``'none'``."""
    custom = match_pm_rule(asset_class_code, asset_attrs, rules)
    if custom is not None:
        return custom, "custom"
    baseline = BASELINE_PM_RULES.get(asset_class_code)
    if baseline is not None:
        return baseline, "baseline"
    return None, "none"


def classify_compliance(
    *,
    last_service_at: datetime | None,
    install_date: date | None,
    interval_days: int,
    as_of: datetime,
) -> tuple[str, datetime | None, int | None]:
    """Return ``(status, next_due_at, days_until_due)`` relative to ``as_of``.

    - ``overdue``: never serviced (without recent install date) or ``next_due_at < as_of``
    - ``due_this_quarter``: ``0 <= (next_due_at - as_of).days <= 90``
    - ``compliant``: ``next_due_at > as_of + 90 days``
    """
    ref_dt: datetime | None = last_service_at
    if ref_dt is None and install_date is not None:
        ref_dt = datetime.combine(install_date, time.min, tzinfo=UTC)

    if ref_dt is None:
        return "overdue", None, None

    if ref_dt.tzinfo is None:
        ref_dt = ref_dt.replace(tzinfo=UTC)

    next_due_at = ref_dt + timedelta(days=interval_days)
    delta_seconds = (next_due_at - as_of).total_seconds()
    days_until_due = math.floor(delta_seconds / 86400.0)

    if next_due_at < as_of:
        return "overdue", next_due_at, days_until_due
    if next_due_at <= as_of + timedelta(days=90):
        return "due_this_quarter", next_due_at, days_until_due
    return "compliant", next_due_at, days_until_due


# ---------------------------------------------------------------------------
# 3. Pure Spatial Clustering & Route Stop Ordering
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ClusterPoint:
    asset_id: int
    asset_uid: str
    class_code: str
    lon: float
    lat: float
    address: str | None = None
    estimated_hours: float = 1.0
    work_category: str = "flushing"
    priority: str = "normal"
    status: str = "overdue"
    regulatory_framework: str | None = None
    days_until_due: int | None = None


def haversine_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """Great-circle distance between two WGS84 points in meters."""
    r = 6_371_000.0
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlam = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlam / 2.0) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def _order_stops_nearest_neighbor(stops: list[ClusterPoint]) -> tuple[list[ClusterPoint], float]:
    """Order stops into a compact route via deterministic nearest-neighbor traversal."""
    if len(stops) <= 1:
        return list(stops), 0.0

    # Start from the westernmost/southernmost stop for natural linear progression.
    remaining = sorted(stops, key=lambda p: (p.lon, p.lat, p.asset_uid))
    ordered = [remaining.pop(0)]
    total_dist = 0.0

    while remaining:
        cur = ordered[-1]
        best_idx = 0
        best_dist = haversine_m(cur.lon, cur.lat, remaining[0].lon, remaining[0].lat)
        for idx in range(1, len(remaining)):
            cand = remaining[idx]
            d = haversine_m(cur.lon, cur.lat, cand.lon, cand.lat)
            if d < best_dist:
                best_dist = d
                best_idx = idx
        total_dist += best_dist
        ordered.append(remaining.pop(best_idx))

    return ordered, total_dist


def _build_cluster_polygon(stops: list[ClusterPoint]) -> dict[str, Any]:
    """Build a valid GeoJSON Polygon preview enclosing ``stops`` (buffered for 1-2 point hulls)."""
    mp = MultiPoint([(s.lon, s.lat) for s in stops])
    hull = mp.convex_hull
    # ~35m visual pad so single-point and collinear clusters still render as valid Polygons.
    poly = hull.buffer(0.00035, quad_segs=4)
    return dict(poly.__geo_interface__)


def cluster_assets_spatially(
    points: Sequence[ClusterPoint],
    max_stops_per_route: int = 15,
    max_radius_m: float = 1200.0,
) -> list[dict[str, Any]]:
    """Group geographic asset points into compact batch routes.

    Guarantees:
    - Every cluster has ``1 <= stop_count <= max_stops_per_route``.
    - Every stop in a cluster is within ``max_radius_m`` of its cluster centroid.
    - Stops inside each cluster are ordered spatially via nearest-neighbor traversal.
    - Returns GeoJSON polygon preview, centroid, bbox, estimated hours, and stop list.
    """
    if max_stops_per_route < 1:
        raise ValueError("max_stops_per_route must be >= 1")
    if max_radius_m <= 0:
        raise ValueError("max_radius_m must be > 0")
    if not points:
        return []

    unassigned = sorted(
        points,
        key=lambda p: (round(p.lat, 6), round(p.lon, 6), p.asset_uid),
    )

    raw_clusters: list[list[ClusterPoint]] = []
    while unassigned:
        seed = unassigned.pop(0)
        group = [seed]
        c_lon = seed.lon
        c_lat = seed.lat

        while len(group) < max_stops_per_route and unassigned:
            best_idx: int | None = None
            best_dist = float("inf")
            for idx, cand in enumerate(unassigned):
                d = haversine_m(c_lon, c_lat, cand.lon, cand.lat)
                if d <= max_radius_m and d < best_dist:
                    # Verify adding candidate keeps all stops within max_radius_m of new centroid.
                    n_next = len(group) + 1
                    next_lon = (c_lon * len(group) + cand.lon) / n_next
                    next_lat = (c_lat * len(group) + cand.lat) / n_next
                    if (
                        haversine_m(next_lon, next_lat, cand.lon, cand.lat) <= max_radius_m
                        and max(haversine_m(next_lon, next_lat, m.lon, m.lat) for m in group) <= max_radius_m
                    ):
                        best_dist = d
                        best_idx = idx
            if best_idx is None:
                break
            chosen = unassigned.pop(best_idx)
            group.append(chosen)
            c_lon = sum(m.lon for m in group) / len(group)
            c_lat = sum(m.lat for m in group) / len(group)

        raw_clusters.append(group)

    out: list[dict[str, Any]] = []
    for idx, group in enumerate(raw_clusters, start=1):
        ordered, route_dist_m = _order_stops_nearest_neighbor(group)
        c_lon = sum(s.lon for s in ordered) / len(ordered)
        c_lat = sum(s.lat for s in ordered) / len(ordered)
        radius_m = max(haversine_m(c_lon, c_lat, s.lon, s.lat) for s in ordered)
        lons = [s.lon for s in ordered]
        lats = [s.lat for s in ordered]
        dom_class = Counter(s.class_code for s in ordered).most_common(1)[0][0]
        dom_cat = Counter(s.work_category for s in ordered).most_common(1)[0][0]
        highest_prio = max(ordered, key=lambda s: _PRIORITY_RANK.get(s.priority, 2)).priority
        est_hours = round(sum(float(s.estimated_hours) for s in ordered), 2)

        out.append(
            {
                "cluster_id": f"cluster-{idx}",
                "label": f"Route {idx} — {dom_class} ({len(ordered)} stops)",
                "stop_count": len(ordered),
                "estimated_hours": est_hours,
                "dominant_class_code": dom_class,
                "dominant_work_category": dom_cat,
                "highest_priority": highest_prio,
                "centroid": {"lon": round(c_lon, 6), "lat": round(c_lat, 6)},
                "bbox": [round(min(lons), 6), round(min(lats), 6), round(max(lons), 6), round(max(lats), 6)],
                "radius_m": round(radius_m, 1),
                "route_distance_m": round(route_dist_m, 1),
                "polygon": _build_cluster_polygon(ordered),
                "asset_ids": [s.asset_id for s in ordered],
                "asset_uids": [s.asset_uid for s in ordered],
                "stops": [
                    {
                        "sequence": seq,
                        "asset_id": s.asset_id,
                        "asset_uid": s.asset_uid,
                        "class_code": s.class_code,
                        "lon": round(s.lon, 6),
                        "lat": round(s.lat, 6),
                        "address": s.address,
                        "status": s.status,
                        "estimated_hours": round(float(s.estimated_hours), 2),
                        "work_category": s.work_category,
                        "priority": s.priority,
                        "regulatory_framework": s.regulatory_framework,
                        "days_until_due": s.days_until_due,
                    }
                    for seq, s in enumerate(ordered, start=1)
                ],
            }
        )

    return out


# ---------------------------------------------------------------------------
# 5. Pure 90-Day Workload Forecast & Deferred Aging Buckets
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class BacklogAgingInput:
    status: str
    detected_date: date
    estimated_hours: float = 2.0
    deferred_until: date | None = None


def compute_deferred_aging_buckets(
    items: Sequence[BacklogAgingInput],
    as_of: date,
) -> dict[str, int]:
    """Bucket unresolved backlog items (``open`` / ``deferred``) by age in days."""
    b_0_30 = 0
    b_31_90 = 0
    b_90_plus = 0

    for item in items:
        if item.status not in {"open", "deferred"}:
            continue
        age_days = max(0, (as_of - item.detected_date).days)
        if age_days <= 30:
            b_0_30 += 1
        elif age_days <= 90:
            b_31_90 += 1
        else:
            b_90_plus += 1

    return {
        "bucket_0_30": b_0_30,
        "bucket_31_90": b_31_90,
        "bucket_90_plus": b_90_plus,
    }


def compute_workload_forecast(
    *,
    as_of: date,
    scheduled_wos: Sequence[tuple[date, float]],
    pm_projections: Sequence[tuple[date | None, float, int | None]],
    backlog_items: Sequence[BacklogAgingInput],
    active_crew_members: int,
    hours_per_member_per_week: float = DEFAULT_HOURS_PER_MEMBER_PER_WEEK,
    horizon_weeks: int = HORIZON_WEEKS,
) -> dict[str, Any]:
    """Project weekly workload demand vs. crew capacity over ``horizon_weeks`` (default 13)."""
    start_monday = as_of - timedelta(days=as_of.weekday())
    end_date = start_monday + timedelta(days=horizon_weeks * 7 - 1)

    effective_members = active_crew_members if active_crew_members > 0 else DEFAULT_FALLBACK_CREW_MEMBERS
    capacity_source = "crews" if active_crew_members > 0 else "default"
    weekly_capacity = round(effective_members * hours_per_member_per_week, 2)

    sched_by_week = [0.0] * horizon_weeks
    pm_by_week = [0.0] * horizon_weeks
    backlog_by_week = [0.0] * horizon_weeks

    def _week_index(target: date) -> int | None:
        if target < start_monday:
            return 0
        idx = (target - start_monday).days // 7
        return idx if 0 <= idx < horizon_weeks else None

    for wo_date, hours in scheduled_wos:
        w_idx = _week_index(wo_date)
        if w_idx is not None and hours > 0:
            sched_by_week[w_idx] += float(hours)

    for due_date, hours, interval_days in pm_projections:
        if hours <= 0:
            continue
        if due_date is None or due_date < start_monday:
            pm_by_week[0] += float(hours)
            if interval_days and interval_days > 0:
                next_dt = as_of + timedelta(days=interval_days)
                while next_dt <= end_date:
                    w_idx = _week_index(next_dt)
                    if w_idx is not None:
                        pm_by_week[w_idx] += float(hours)
                    next_dt += timedelta(days=interval_days)
        else:
            cur_dt = due_date
            while cur_dt <= end_date:
                w_idx = _week_index(cur_dt)
                if w_idx is not None:
                    pm_by_week[w_idx] += float(hours)
                if not interval_days or interval_days <= 0:
                    break
                cur_dt += timedelta(days=interval_days)

    for item in backlog_items:
        if item.status == "open":
            backlog_by_week[0] += float(item.estimated_hours)
        elif item.status == "deferred":
            target = item.deferred_until or as_of
            w_idx = _week_index(target)
            if w_idx is not None:
                backlog_by_week[w_idx] += float(item.estimated_hours)

    weeks: list[dict[str, Any]] = []
    overloaded_count = 0
    for w in range(horizon_weeks):
        w_start = start_monday + timedelta(weeks=w)
        w_end = w_start + timedelta(days=6)
        s_h = round(sched_by_week[w], 2)
        p_h = round(pm_by_week[w], 2)
        b_h = round(backlog_by_week[w], 2)
        total_h = round(s_h + p_h + b_h, 2)
        util_pct = round((total_h / weekly_capacity) * 100.0, 1) if weekly_capacity > 0 else 0.0
        overloaded = total_h > weekly_capacity
        if overloaded:
            overloaded_count += 1
        weeks.append(
            {
                "week_start": w_start.isoformat(),
                "week_end": w_end.isoformat(),
                "scheduled_hours": s_h,
                "pm_projected_hours": p_h,
                "backlog_hours": b_h,
                "total_demand_hours": total_h,
                "capacity_hours": weekly_capacity,
                "utilization_pct": util_pct,
                "overloaded": overloaded,
            }
        )

    return {
        "as_of": as_of.isoformat(),
        "horizon_weeks": horizon_weeks,
        "active_crew_members": effective_members,
        "weekly_capacity_hours": weekly_capacity,
        "capacity_source": capacity_source,
        "overloaded_weeks": overloaded_count,
        "weeks": weeks,
        "deferred_aging": compute_deferred_aging_buckets(backlog_items, as_of),
    }


# ---------------------------------------------------------------------------
# Serializers
# ---------------------------------------------------------------------------


def serialize_pm_rule(rule: PmRule) -> dict[str, Any]:
    return {
        "id": rule.id,
        "name": rule.name,
        "class_code": rule.class_code,
        "attr_match": dict(rule.attr_match or {}),
        "interval_days": rule.interval_days,
        "regulatory_framework": rule.regulatory_framework,
        "work_category": rule.work_category,
        "priority": rule.priority,
        "estimated_hours": float(rule.estimated_hours),
        "is_active": rule.is_active,
        "notes": rule.notes,
        "created_at": rule.created_at.isoformat() if rule.created_at else None,
        "updated_at": rule.updated_at.isoformat() if rule.updated_at else None,
    }


# ---------------------------------------------------------------------------
# DB-Backed Orchestration Helpers
# ---------------------------------------------------------------------------


def _load_asset_compliance_rows(
    tenant_id: int,
    *,
    class_code: str | None = None,
    regulatory_framework: str | None = None,
    as_of: datetime | None = None,
    include_coords: bool = False,
) -> list[dict[str, Any]]:
    now = as_of or datetime.now(UTC)

    rules = list(
        db.session.scalars(
            select(PmRule).where(
                PmRule.tenant_id == tenant_id,
                PmRule.is_active.is_(True),
                PmRule.deleted_at.is_(None),
            )
        ).all()
    )
    rules_by_class: dict[str, list[Any]] = defaultdict(list)
    for r in rules:
        if r.is_active and r.deleted_at is None:
            rules_by_class[r.class_code].append(r)

    active_asset_filters = [
        Asset.tenant_id == tenant_id,
        Asset.status == "active",
        Asset.deleted_at.is_(None),
    ]
    if class_code:
        active_asset_filters.append(Asset.class_code == class_code)

    asset_columns: list[Any] = [
        Asset.id,
        Asset.asset_uid,
        Asset.class_code,
        Asset.attrs,
        Asset.install_date,
        Asset.address_cached,
        AssetClass.name.label("class_name"),
    ]
    if include_coords:
        asset_columns.extend(
            [
                func.ST_X(func.ST_Centroid(Asset.geom)).label("lon"),
                func.ST_Y(func.ST_Centroid(Asset.geom)).label("lat"),
            ]
        )

    asset_stmt = (
        select(*asset_columns)
        .outerjoin(AssetClass, Asset.class_code == AssetClass.code)
        .where(*active_asset_filters)
        .order_by(Asset.asset_uid.asc())
    )

    asset_rows = db.session.execute(asset_stmt).all()
    if not asset_rows:
        return []

    active_assets_sq = select(Asset.id.label("asset_id")).where(*active_asset_filters).subquery()

    # Latest completed WorkOrder date via primary asset_id (GROUP BY subquery, no giant IN list)
    latest_service: dict[int, datetime] = {}
    wo_direct = db.session.execute(
        select(
            WorkOrder.asset_id,
            func.max(func.coalesce(WorkOrder.completed_at, WorkOrder.updated_at)),
        )
        .join(active_assets_sq, WorkOrder.asset_id == active_assets_sq.c.asset_id)
        .where(
            WorkOrder.tenant_id == tenant_id,
            WorkOrder.status == "completed",
            WorkOrder.deleted_at.is_(None),
        )
        .group_by(WorkOrder.asset_id)
    ).all()
    for aid, dt in wo_direct:
        if aid is not None and dt is not None:
            latest_service[aid] = dt

    # Latest completed route-stop date via WorkOrderAsset
    wo_stops = db.session.execute(
        select(
            WorkOrderAsset.asset_id,
            func.max(func.coalesce(WorkOrderAsset.completed_at, WorkOrder.completed_at, WorkOrder.updated_at)),
        )
        .join(active_assets_sq, WorkOrderAsset.asset_id == active_assets_sq.c.asset_id)
        .join(WorkOrder, WorkOrderAsset.work_order_id == WorkOrder.id)
        .where(
            WorkOrderAsset.tenant_id == tenant_id,
            WorkOrder.tenant_id == tenant_id,
            WorkOrder.deleted_at.is_(None),
            (WorkOrder.status == "completed") | WorkOrderAsset.completed_at.is_not(None),
        )
        .group_by(WorkOrderAsset.asset_id)
    ).all()
    for aid, dt in wo_stops:
        if aid is not None and dt is not None:
            prev = latest_service.get(aid)
            if prev is None or dt > prev:
                latest_service[aid] = dt

    # Latest Inspection date per asset
    insp_rows = db.session.execute(
        select(Inspection.asset_id, func.max(Inspection.performed_at))
        .join(active_assets_sq, Inspection.asset_id == active_assets_sq.c.asset_id)
        .where(
            Inspection.tenant_id == tenant_id,
            Inspection.deleted_at.is_(None),
        )
        .group_by(Inspection.asset_id)
    ).all()
    for aid, dt in insp_rows:
        if aid is not None and dt is not None:
            prev = latest_service.get(aid)
            if prev is None or dt > prev:
                latest_service[aid] = dt

    evaluated: list[dict[str, Any]] = []
    for row in asset_rows:
        rule, source = resolve_effective_pm_rule(row.class_code, row.attrs, rules_by_class.get(row.class_code, ()))
        if rule is None:
            continue
        fw = rule.regulatory_framework or "internal"
        if regulatory_framework and fw != regulatory_framework:
            continue

        last_dt = latest_service.get(row.id)
        status, next_due_at, days_until_due = classify_compliance(
            last_service_at=last_dt,
            install_date=row.install_date,
            interval_days=int(rule.interval_days),
            as_of=now,
        )
        evaluated.append(
            {
                "asset_id": row.id,
                "asset_uid": row.asset_uid,
                "class_code": row.class_code,
                "class_name": row.class_name or row.class_code,
                "address": row.address_cached,
                "lon": float(row.lon) if include_coords and row.lon is not None else None,
                "lat": float(row.lat) if include_coords and row.lat is not None else None,
                "rule_id": rule.id,
                "rule_name": rule.name,
                "rule_source": source,
                "regulatory_framework": fw,
                "work_category": rule.work_category,
                "priority": rule.priority,
                "interval_days": int(rule.interval_days),
                "estimated_hours": float(rule.estimated_hours),
                "last_service_at": last_dt.isoformat() if last_dt else None,
                "next_due_at": next_due_at.isoformat() if next_due_at else None,
                "next_due_date": next_due_at.date() if next_due_at else None,
                "days_until_due": days_until_due,
                "status": status,
            }
        )

    return evaluated


def _summarize_bucket(rows: Sequence[dict[str, Any]]) -> dict[str, Any]:
    total = len(rows)
    compliant = sum(1 for r in rows if r["status"] == "compliant")
    due_q = sum(1 for r in rows if r["status"] == "due_this_quarter")
    overdue = sum(1 for r in rows if r["status"] == "overdue")
    pct = round(((total - overdue) / total) * 100.0, 1) if total > 0 else 100.0
    return {
        "total_assets": total,
        "compliant": compliant,
        "due_this_quarter": due_q,
        "overdue": overdue,
        "compliance_pct": pct,
    }


def evaluate_tenant_compliance(
    tenant_id: int,
    *,
    class_code: str | None = None,
    regulatory_framework: str | None = None,
    status_filter: str | None = None,
    limit: int = 200,
    as_of: datetime | None = None,
) -> dict[str, Any]:
    """Compute per-framework, per-class, and per-asset regulatory compliance dashboard."""
    now = as_of or datetime.now(UTC)
    rows = _load_asset_compliance_rows(
        tenant_id,
        class_code=class_code,
        regulatory_framework=regulatory_framework,
        as_of=now,
    )

    overall = _summarize_bucket(rows)

    fw_groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    class_groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    class_names: dict[str, str] = {}
    for row in rows:
        fw_groups[row["regulatory_framework"]].append(row)
        class_groups[row["class_code"]].append(row)
        class_names[row["class_code"]] = row["class_name"]

    frameworks_ordered = list(CORE_REGULATORY_FRAMEWORKS)
    for extra_fw in sorted(fw_groups.keys()):
        if extra_fw not in frameworks_ordered:
            frameworks_ordered.append(extra_fw)

    by_framework = [
        {"regulatory_framework": fw, **_summarize_bucket(fw_groups.get(fw, []))}
        for fw in frameworks_ordered
        if not regulatory_framework or fw == regulatory_framework
    ]
    by_class = [
        {
            "class_code": code,
            "class_name": class_names[code],
            **_summarize_bucket(class_groups[code]),
        }
        for code in sorted(class_groups.keys())
    ]

    filtered_items = rows
    if status_filter:
        filtered_items = [r for r in rows if r["status"] == status_filter]

    # Sort most urgent first (overdue / lowest days_until_due)
    status_order = {"overdue": 0, "due_this_quarter": 1, "compliant": 2}
    filtered_items = sorted(
        filtered_items,
        key=lambda r: (
            status_order.get(r["status"], 3),
            -999999 if r["days_until_due"] is None else r["days_until_due"],
            r["asset_uid"],
        ),
    )

    serialized_items = [
        {k: v for k, v in r.items() if k not in {"next_due_date", "lon", "lat", "class_name"}}
        for r in filtered_items[:limit]
    ]

    return {
        "as_of": now.isoformat(),
        **overall,
        "by_framework": by_framework,
        "by_class": by_class,
        "items": serialized_items,
        "items_total": len(filtered_items),
    }


def preview_route_clusters(
    tenant_id: int,
    *,
    class_code: str | None = None,
    regulatory_framework: str | None = None,
    status_filter: str = "overdue",
    max_stops_per_route: int = 15,
    max_radius_m: float = 1200.0,
    as_of: datetime | None = None,
) -> dict[str, Any]:
    """Read-only spatial cluster preview of due/overdue assets for batch route planning."""
    rows = _load_asset_compliance_rows(
        tenant_id,
        class_code=class_code,
        regulatory_framework=regulatory_framework,
        as_of=as_of,
        include_coords=True,
    )

    if status_filter == "overdue":
        selected = [r for r in rows if r["status"] == "overdue"]
    elif status_filter == "due_this_quarter":
        selected = [r for r in rows if r["status"] in {"overdue", "due_this_quarter"}]
    else:
        selected = rows

    points = [
        ClusterPoint(
            asset_id=r["asset_id"],
            asset_uid=r["asset_uid"],
            class_code=r["class_code"],
            lon=r["lon"],
            lat=r["lat"],
            address=r["address"],
            estimated_hours=r["estimated_hours"],
            work_category=r["work_category"],
            priority=r["priority"],
            status=r["status"],
            regulatory_framework=r["regulatory_framework"],
            days_until_due=r["days_until_due"],
        )
        for r in selected
        if r["lon"] is not None and r["lat"] is not None
    ]

    clusters = cluster_assets_spatially(
        points,
        max_stops_per_route=max_stops_per_route,
        max_radius_m=max_radius_m,
    )
    return {
        "total_assets": len(points),
        "cluster_count": len(clusters),
        "clusters": clusters,
    }


def _verify_crew_in_tenant(tenant_id: int, crew_id: int | None) -> Crew | None:
    if crew_id is None:
        return None
    crew = db.session.scalar(
        select(Crew).where(
            Crew.id == crew_id,
            Crew.tenant_id == tenant_id,
        )
    )
    if crew is None:
        raise ValidationError(f"crew {crew_id} not found", code="unknown_crew")
    return crew


def _verify_user_in_tenant(tenant_id: int, user_id: int | None) -> User | None:
    if user_id is None:
        return None
    user = db.session.scalar(
        select(User).where(
            User.id == user_id,
            User.tenant_id == tenant_id,
            User.is_active.is_(True),
        )
    )
    if user is None:
        raise ValidationError(f"user {user_id} not found", code="unknown_user")
    return user


def commit_route_clusters(
    tenant_id: int,
    *,
    user_id: int,
    req: ClusterCommitRequest,
) -> list[dict[str, Any]]:
    """Commit selected spatial clusters as multi-asset planned route WorkOrders."""
    _verify_crew_in_tenant(tenant_id, req.crew_id)
    _verify_user_in_tenant(tenant_id, req.assigned_to)

    created_wos: list[dict[str, Any]] = []
    committed_wo_numbers: list[str] = []

    for idx, cluster in enumerate(req.clusters, start=1):
        crew_id = cluster.crew_id if cluster.crew_id is not None else req.crew_id
        assigned_to = cluster.assigned_to if cluster.assigned_to is not None else req.assigned_to
        scheduled_for = cluster.scheduled_for if cluster.scheduled_for is not None else req.scheduled_for
        due_by = cluster.due_by if cluster.due_by is not None else req.due_by

        _verify_crew_in_tenant(tenant_id, crew_id)
        _verify_user_in_tenant(tenant_id, assigned_to)

        ordered_assets: list[Asset] = []
        if cluster.asset_ids:
            unique_ids = list(dict.fromkeys(cluster.asset_ids))
            rows = db.session.execute(
                select(
                    Asset,
                    func.ST_X(func.ST_Centroid(Asset.geom)),
                    func.ST_Y(func.ST_Centroid(Asset.geom)),
                ).where(
                    Asset.tenant_id == tenant_id,
                    Asset.deleted_at.is_(None),
                    Asset.id.in_(unique_ids),
                )
            ).all()
            by_id = {a.id: (a, lon, lat) for a, lon, lat in rows}
            missing_ids = [aid for aid in unique_ids if aid not in by_id]
            if missing_ids:
                raise ValidationError(f"asset {missing_ids[0]} not found", code="unknown_asset")
            ordered_triples = [by_id[aid] for aid in unique_ids]
        else:
            assert cluster.asset_uids is not None
            unique_uids = list(dict.fromkeys(cluster.asset_uids))
            rows = db.session.execute(
                select(
                    Asset,
                    func.ST_X(func.ST_Centroid(Asset.geom)),
                    func.ST_Y(func.ST_Centroid(Asset.geom)),
                ).where(
                    Asset.tenant_id == tenant_id,
                    Asset.deleted_at.is_(None),
                    Asset.asset_uid.in_(unique_uids),
                )
            ).all()
            by_uid = {a.asset_uid: (a, lon, lat) for a, lon, lat in rows}
            missing_uids = [uid for uid in unique_uids if uid not in by_uid]
            if missing_uids:
                raise ValidationError(f"asset {missing_uids[0]} not found", code="unknown_asset")
            ordered_triples = [by_uid[uid] for uid in unique_uids]

        ordered_assets = [t[0] for t in ordered_triples]
        coords = [(float(lon), float(lat)) for _, lon, lat in ordered_triples if lon is not None and lat is not None]
        location_wkb = None
        if coords:
            c_lon = sum(c[0] for c in coords) / len(coords)
            c_lat = sum(c[1] for c in coords) / len(coords)
            location_wkb = from_shape(Point(c_lon, c_lat), srid=4326)

        dom_class = Counter(a.class_code for a in ordered_assets).most_common(1)[0][0]
        title = cluster.title or f"PM Route {idx} — {dom_class} ({len(ordered_assets)} stops)"
        est_hours = (
            float(cluster.estimated_hours) if cluster.estimated_hours is not None else float(len(ordered_assets))
        )

        wo = WorkOrder(
            tenant_id=tenant_id,
            wo_number=next_wo_number(tenant_id),
            type="planned",
            category=cluster.work_category,
            priority=cluster.priority,
            status="assigned" if (crew_id is not None or assigned_to is not None) else "open",
            title=title,
            description=cluster.notes,
            asset_id=ordered_assets[0].id,
            location=location_wkb,
            scheduled_for=scheduled_for,
            due_by=due_by,
            reported_by=user_id,
            assigned_to=assigned_to,
            crew_id=crew_id,
            attrs={
                "planner_route": True,
                "estimated_hours": round(est_hours, 2),
                "stop_count": len(ordered_assets),
            },
        )
        db.session.add(wo)
        db.session.flush()

        stops_out: list[dict[str, Any]] = []
        for seq, asset in enumerate(ordered_assets, start=1):
            role = "primary" if seq == 1 else "affected"
            db.session.add(
                WorkOrderAsset(
                    tenant_id=tenant_id,
                    work_order_id=wo.id,
                    asset_id=asset.id,
                    role=role,
                    sequence=seq,
                )
            )
            stops_out.append(
                {
                    "sequence": seq,
                    "asset_id": asset.id,
                    "asset_uid": asset.asset_uid,
                    "class_code": asset.class_code,
                    "role": role,
                }
            )

        committed_wo_numbers.append(wo.wo_number)
        created_wos.append(
            {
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
                "estimated_hours": round(est_hours, 2),
                "stop_count": len(stops_out),
                "stops": stops_out,
            }
        )

    emit_event(
        action="planner.routes_committed",
        entity_type="WorkOrder",
        entity_id=",".join(committed_wo_numbers),
        tenant_id=tenant_id,
        user_id=user_id,
        after={"wo_numbers": committed_wo_numbers, "count": len(committed_wo_numbers)},
    )
    return created_wos


# ---------------------------------------------------------------------------
# 4. Closed-Loop Defect Intake & Backlog Services
# ---------------------------------------------------------------------------


def _extract_pacp_max_grade_values(overall_condition: int | None, data: dict[str, Any] | None) -> int:
    grades: list[int] = []
    if overall_condition is not None:
        grades.append(int(overall_condition))
    payload = data or {}
    ratings = payload.get("ratings")
    if isinstance(ratings, dict):
        for key in ("structural_qr", "om_qr"):
            val = ratings.get(key)
            if isinstance(val, int) and not isinstance(val, bool):
                grades.append(val)
    observations = payload.get("observations")
    if isinstance(observations, list):
        for obs in observations:
            if isinstance(obs, dict):
                sev = obs.get("severity")
                if isinstance(sev, int) and not isinstance(sev, bool):
                    grades.append(sev)
    return max(grades) if grades else 0


def sync_field_defects(
    tenant_id: int,
    *,
    user_id: int,
    as_of: datetime | None = None,
) -> dict[str, Any]:
    """Scan seized valves, frozen/damaged services, and Grade 4/5 PACP CCTV defects into backlog."""
    now = as_of or datetime.now(UTC)
    candidates: list[dict[str, Any]] = []
    seen_keys: set[str] = set()

    # 1. Seized / inoperable water valves (filtered in SQL; scalar projection avoids WKB geom)
    valve_rows = db.session.execute(
        select(
            Asset.id,
            Asset.asset_uid,
            Asset.criticality,
            Asset.address_cached,
            Asset.notes,
            Asset.updated_at,
        ).where(
            Asset.tenant_id == tenant_id,
            Asset.class_code == "WAT_VLV",
            Asset.deleted_at.is_(None),
            or_(
                Asset.status == "out_of_service",
                Asset.attrs.contains({"seized": True}),
                Asset.attrs.contains({"inoperable": True}),
                Asset.attrs.contains({"operable": False}),
            ),
        )
    ).all()
    for valve in valve_rows:
        dedup_key = f"seized_valve:asset:{valve.id}"
        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)
        sev = "critical" if (valve.criticality or 0) >= 4 else "high"
        loc_part = f" ({valve.address_cached})" if valve.address_cached else ""
        candidates.append(
            {
                "dedup_key": dedup_key,
                "source_type": "seized_valve",
                "title": f"Seized/inoperable valve {valve.asset_uid}{loc_part}",
                "description": valve.notes or "Valve flagged out-of-service or seized in asset registry.",
                "severity": sev,
                "estimated_hours": Decimal("4.00"),
                "asset_id": valve.id,
                "inspection_id": None,
                "detected_at": valve.updated_at or now,
            }
        )

    # Also catch failed valve_exercise inspections (operates == False) in SQL
    valve_insp_rows = db.session.execute(
        select(
            Inspection.id,
            Inspection.inspection_number,
            Inspection.asset_id,
            Asset.asset_uid,
            Inspection.notes,
            Inspection.performed_at,
        )
        .outerjoin(Asset, (Inspection.asset_id == Asset.id) & (Asset.tenant_id == tenant_id))
        .where(
            Inspection.tenant_id == tenant_id,
            Inspection.kind == "valve_exercise",
            Inspection.deleted_at.is_(None),
            Inspection.data.contains({"operates": False}),
        )
    ).all()
    for ins in valve_insp_rows:
        dedup_key = f"seized_valve:asset:{ins.asset_id}" if ins.asset_id else f"seized_valve:inspection:{ins.id}"
        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)
        uid_label = ins.asset_uid or ins.inspection_number
        candidates.append(
            {
                "dedup_key": dedup_key,
                "source_type": "seized_valve",
                "title": f"Inoperable valve reported during exercise — {uid_label}",
                "description": ins.notes or f"Valve exercise {ins.inspection_number} recorded operates=false.",
                "severity": "high",
                "estimated_hours": Decimal("4.00"),
                "asset_id": ins.asset_id,
                "inspection_id": ins.id,
                "detected_at": ins.performed_at or now,
            }
        )

    # 2. Frozen / damaged services (gis_service_laterals filtered in SQL + outer-joined address)
    flagged_laterals = db.session.execute(
        select(
            GisServiceLateral.id,
            GisServiceLateral.service_type,
            GisServiceLateral.main_asset_id,
            GisServiceLateral.status,
            GisServiceLateral.tie_notes,
            GisServiceLateral.updated_at,
            GisAddress.full_address,
        )
        .outerjoin(
            GisAddress,
            (GisAddress.id == GisServiceLateral.address_id) & (GisAddress.tenant_id == tenant_id),
        )
        .where(
            GisServiceLateral.tenant_id == tenant_id,
            or_(
                func.lower(GisServiceLateral.status).in_(("frozen", "damaged", "out_of_service")),
                GisServiceLateral.tie_notes.ilike("%frozen%"),
                GisServiceLateral.tie_notes.ilike("%freeze%"),
                GisServiceLateral.tie_notes.ilike("%damaged%"),
                GisServiceLateral.tie_notes.ilike("%thaw%"),
            ),
        )
    ).all()
    for lat in flagged_laterals:
        dedup_key = f"frozen_service:lateral:{lat.id}"
        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)
        addr_label = lat.full_address or f"lateral #{lat.id}"
        candidates.append(
            {
                "dedup_key": dedup_key,
                "source_type": "frozen_service",
                "title": f"Frozen/damaged {lat.service_type} service — {addr_label}",
                "description": lat.tie_notes or f"Service lateral status: {lat.status}",
                "severity": "high",
                "estimated_hours": Decimal("3.00"),
                "asset_id": lat.main_asset_id,
                "inspection_id": None,
                "detected_at": lat.updated_at or now,
            }
        )

    service_asset_rows = db.session.execute(
        select(
            Asset.id,
            Asset.asset_uid,
            Asset.address_cached,
            Asset.notes,
            Asset.updated_at,
        ).where(
            Asset.tenant_id == tenant_id,
            Asset.class_code.in_(("WAT_SVC", "SAN_LAT")),
            Asset.deleted_at.is_(None),
            or_(
                Asset.status == "out_of_service",
                Asset.attrs.contains({"frozen": True}),
                Asset.attrs.contains({"damaged": True}),
                Asset.notes.ilike("%frozen%"),
                Asset.notes.ilike("%freeze%"),
            ),
        )
    ).all()
    for svc in service_asset_rows:
        dedup_key = f"frozen_service:asset:{svc.id}"
        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)
        loc_part = f" ({svc.address_cached})" if svc.address_cached else ""
        candidates.append(
            {
                "dedup_key": dedup_key,
                "source_type": "frozen_service",
                "title": f"Frozen/damaged service {svc.asset_uid}{loc_part}",
                "description": svc.notes or "Service line flagged frozen or damaged.",
                "severity": "high",
                "estimated_hours": Decimal("3.00"),
                "asset_id": svc.id,
                "inspection_id": None,
                "detected_at": svc.updated_at or now,
            }
        )

    # 3. Grade 4/5 PACP CCTV defects (filtered in SQL before extracting exact max grade)
    cctv_rows = db.session.execute(
        select(
            Inspection.id,
            Inspection.inspection_number,
            Inspection.asset_id,
            Asset.asset_uid,
            Inspection.overall_condition,
            Inspection.data,
            Inspection.notes,
            Inspection.performed_at,
        )
        .outerjoin(Asset, (Inspection.asset_id == Asset.id) & (Asset.tenant_id == tenant_id))
        .where(
            Inspection.tenant_id == tenant_id,
            Inspection.kind == "cctv",
            Inspection.deleted_at.is_(None),
            or_(
                Inspection.overall_condition >= 4,
                Inspection.data["ratings"]["structural_qr"].astext.in_(("4", "5")),
                Inspection.data["ratings"]["om_qr"].astext.in_(("4", "5")),
                Inspection.data.contains({"observations": [{"severity": 4}]}),
                Inspection.data.contains({"observations": [{"severity": 5}]}),
            ),
        )
    ).all()
    for ins in cctv_rows:
        max_grade = _extract_pacp_max_grade_values(ins.overall_condition, ins.data)
        if max_grade < 4:
            continue
        dedup_key = f"pacp_defect:inspection:{ins.id}"
        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)
        uid_label = ins.asset_uid or ins.inspection_number
        sev = "critical" if max_grade >= 5 else "high"
        candidates.append(
            {
                "dedup_key": dedup_key,
                "source_type": "pacp_defect",
                "title": f"PACP Grade {max_grade} CCTV defect — {uid_label}",
                "description": ins.notes
                or f"Inspection {ins.inspection_number} recorded PACP severity Grade {max_grade}.",
                "severity": sev,
                "estimated_hours": Decimal("6.00"),
                "asset_id": ins.asset_id,
                "inspection_id": ins.id,
                "detected_at": ins.performed_at or now,
            }
        )

    # Batch-load all existing backlog items for candidate dedup_keys in a single query
    existing_by_key: dict[str, PlannerBacklogItem] = {}
    if candidates:
        existing_rows = db.session.scalars(
            select(PlannerBacklogItem).where(
                PlannerBacklogItem.tenant_id == tenant_id,
                PlannerBacklogItem.dedup_key.in_([c["dedup_key"] for c in candidates]),
                PlannerBacklogItem.deleted_at.is_(None),
            )
        ).all()
        existing_by_key = {row.dedup_key: row for row in existing_rows if row.dedup_key}

    created_items: list[PlannerBacklogItem] = []
    existing_count = 0
    for cand in candidates:
        existing = existing_by_key.get(cand["dedup_key"])
        if existing is not None:
            if existing.status in {"open", "deferred"}:
                existing.title = cand["title"][:200]
                existing.description = cand["description"]
                existing.severity = cand["severity"]
            existing_count += 1
            continue

        with db.session.begin_nested():
            item = PlannerBacklogItem(
                tenant_id=tenant_id,
                source_type=cand["source_type"],
                asset_id=cand["asset_id"],
                inspection_id=cand["inspection_id"],
                title=cand["title"][:200],
                description=cand["description"],
                severity=cand["severity"],
                status="open",
                estimated_hours=cand["estimated_hours"],
                dedup_key=cand["dedup_key"],
                detected_at=cand["detected_at"],
            )
            db.session.add(item)
            db.session.flush()
        existing_by_key[cand["dedup_key"]] = item
        created_items.append(item)

    emit_event(
        action="planner.defects_synced",
        entity_type="PlannerBacklogItem",
        entity_id=f"tenant:{tenant_id}",
        tenant_id=tenant_id,
        user_id=user_id,
        after={
            "created": len(created_items),
            "existing": existing_count,
            "total_scanned": len(seen_keys),
        },
    )

    return {
        "created": len(created_items),
        "existing": existing_count,
        "total_scanned": len(seen_keys),
        "items": serialize_backlog_items(tenant_id, created_items, as_of=now),
    }


def serialize_backlog_items(
    tenant_id: int,
    items: Sequence[PlannerBacklogItem],
    *,
    as_of: datetime | None = None,
) -> list[dict[str, Any]]:
    """Batch-hydrate asset_uid, inspection_number, work_order_number, and age_days."""
    if not items:
        return []
    now_date = (as_of or datetime.now(UTC)).date()

    asset_ids = {i.asset_id for i in items if i.asset_id is not None}
    insp_ids = {i.inspection_id for i in items if i.inspection_id is not None}
    wo_ids = {i.work_order_id for i in items if i.work_order_id is not None}

    asset_uids: dict[int, str] = {}
    if asset_ids:
        for aid, uid in db.session.execute(
            select(Asset.id, Asset.asset_uid).where(Asset.tenant_id == tenant_id, Asset.id.in_(asset_ids))
        ).all():
            asset_uids[aid] = uid

    insp_numbers: dict[int, str] = {}
    if insp_ids:
        for iid, num in db.session.execute(
            select(Inspection.id, Inspection.inspection_number).where(
                Inspection.tenant_id == tenant_id,
                Inspection.id.in_(insp_ids),
            )
        ).all():
            insp_numbers[iid] = num

    wo_numbers: dict[int, str] = {}
    if wo_ids:
        for wid, num in db.session.execute(
            select(WorkOrder.id, WorkOrder.wo_number).where(WorkOrder.tenant_id == tenant_id, WorkOrder.id.in_(wo_ids))
        ).all():
            wo_numbers[wid] = num

    out: list[dict[str, Any]] = []
    for item in items:
        det_dt = item.detected_at or item.created_at or datetime.now(UTC)
        age_days = max(0, (now_date - det_dt.date()).days)
        out.append(
            {
                "id": item.id,
                "source_type": item.source_type,
                "asset_id": item.asset_id,
                "asset_uid": asset_uids.get(item.asset_id) if item.asset_id is not None else None,
                "inspection_id": item.inspection_id,
                "inspection_number": insp_numbers.get(item.inspection_id) if item.inspection_id is not None else None,
                "title": item.title,
                "description": item.description,
                "severity": item.severity,
                "status": item.status,
                "estimated_hours": float(item.estimated_hours),
                "deferred_until": item.deferred_until.isoformat() if item.deferred_until else None,
                "deferral_reason": item.deferral_reason,
                "work_order_id": item.work_order_id,
                "work_order_number": wo_numbers.get(item.work_order_id) if item.work_order_id is not None else None,
                "dedup_key": item.dedup_key,
                "detected_at": det_dt.isoformat(),
                "age_days": age_days,
                "created_at": item.created_at.isoformat() if item.created_at else None,
                "updated_at": item.updated_at.isoformat() if item.updated_at else None,
            }
        )
    return out


def convert_backlog_to_wo(
    tenant_id: int,
    *,
    user_id: int,
    item: PlannerBacklogItem,
    req: BacklogConvertWoRequest,
) -> tuple[PlannerBacklogItem, WorkOrder]:
    """Convert an open/deferred backlog item into a linked WorkOrder."""
    if item.status == "resolved":
        raise ConflictError("cannot convert a resolved backlog item to a work order", code="backlog_resolved")
    if item.work_order_id is not None:
        raise ConflictError("backlog item is already linked to a work order", code="already_converted")

    _verify_crew_in_tenant(tenant_id, req.crew_id)
    _verify_user_in_tenant(tenant_id, req.assigned_to)

    location_wkb = None
    if item.asset_id is not None:
        row = db.session.execute(
            select(
                func.ST_X(func.ST_Centroid(Asset.geom)),
                func.ST_Y(func.ST_Centroid(Asset.geom)),
            ).where(
                Asset.id == item.asset_id,
                Asset.tenant_id == tenant_id,
            )
        ).first()
        if row and row[0] is not None and row[1] is not None:
            location_wkb = from_shape(Point(float(row[0]), float(row[1])), srid=4326)

    category = req.work_category or _BACKLOG_DEFAULT_CATEGORY.get(item.source_type, "repair")
    priority = req.priority or _SEVERITY_TO_PRIORITY.get(item.severity, "normal")
    wo_type = "planned" if item.source_type == "deferred_pm" else "reactive"
    status = "assigned" if (req.crew_id is not None or req.assigned_to is not None) else "open"

    wo = WorkOrder(
        tenant_id=tenant_id,
        wo_number=next_wo_number(tenant_id),
        type=wo_type,
        category=category,
        priority=priority,
        status=status,
        title=req.title or item.title,
        description=req.notes or item.description,
        asset_id=item.asset_id,
        location=location_wkb,
        scheduled_for=req.scheduled_for,
        due_by=req.due_by,
        reported_by=user_id,
        assigned_to=req.assigned_to,
        crew_id=req.crew_id,
        attrs={
            "planner_backlog_id": item.id,
            "source_type": item.source_type,
            "estimated_hours": float(item.estimated_hours),
        },
    )
    db.session.add(wo)
    db.session.flush()

    if item.asset_id is not None:
        db.session.add(
            WorkOrderAsset(
                tenant_id=tenant_id,
                work_order_id=wo.id,
                asset_id=item.asset_id,
                role="primary",
                sequence=1,
            )
        )

    item.work_order_id = wo.id
    item.status = "scheduled"

    emit_event(
        action="planner.backlog_converted",
        entity_type="PlannerBacklogItem",
        entity_id=str(item.id),
        tenant_id=tenant_id,
        user_id=user_id,
        after={"wo_number": wo.wo_number, "work_order_id": wo.id},
    )
    return item, wo


# ---------------------------------------------------------------------------
# 5. DB-Backed 90-Day Workload Forecast
# ---------------------------------------------------------------------------


def _count_active_crew_members(tenant_id: int) -> int:
    active_crews = list(
        db.session.scalars(
            select(Crew).where(
                Crew.tenant_id == tenant_id,
                Crew.is_active.is_(True),
            )
        ).all()
    )
    if not active_crews:
        return 0
    crew_ids = [c.id for c in active_crews]
    member_user_ids = set(
        db.session.scalars(
            select(CrewMember.user_id)
            .join(User, CrewMember.user_id == User.id)
            .where(
                CrewMember.crew_id.in_(crew_ids),
                User.tenant_id == tenant_id,
                User.is_active.is_(True),
            )
        ).all()
    )
    lead_ids = {c.lead_user_id for c in active_crews if c.lead_user_id is not None}
    if lead_ids:
        active_leads = set(
            db.session.scalars(
                select(User.id).where(
                    User.id.in_(lead_ids),
                    User.tenant_id == tenant_id,
                    User.is_active.is_(True),
                )
            ).all()
        )
        member_user_ids.update(active_leads)
    return len(member_user_ids)


def build_workload_forecast(tenant_id: int, *, as_of: datetime | None = None) -> dict[str, Any]:
    """Assemble 13-week demand vs. crew capacity forecast + deferred aging buckets."""
    now = as_of or datetime.now(UTC)
    today = now.date()

    # 1. Open/scheduled work orders (scalar projection avoids lazy="joined" Asset/AssetClass)
    open_wos = db.session.execute(
        select(WorkOrder.scheduled_for, WorkOrder.due_by, WorkOrder.attrs).where(
            WorkOrder.tenant_id == tenant_id,
            WorkOrder.deleted_at.is_(None),
            WorkOrder.status.notin_(("completed", "cancelled")),
        )
    ).all()
    scheduled_wos: list[tuple[date, float]] = []
    for wo in open_wos:
        dt = wo.scheduled_for or wo.due_by
        if dt is None:
            continue
        raw_est = (wo.attrs or {}).get("estimated_hours")
        try:
            hours = float(raw_est) if raw_est is not None and float(raw_est) > 0 else DEFAULT_WO_ESTIMATED_HOURS
        except (TypeError, ValueError):
            hours = DEFAULT_WO_ESTIMATED_HOURS
        scheduled_wos.append((dt.date(), hours))

    # 2. Projected PM hours from active compliance rules
    comp_rows = _load_asset_compliance_rows(tenant_id, as_of=now)
    pm_projections: list[tuple[date | None, float, int | None]] = [
        (r["next_due_date"], float(r["estimated_hours"]), int(r["interval_days"])) for r in comp_rows
    ]

    # 3. Unresolved backlog items (scalar projection)
    backlog_rows = db.session.execute(
        select(
            PlannerBacklogItem.status,
            PlannerBacklogItem.detected_at,
            PlannerBacklogItem.created_at,
            PlannerBacklogItem.estimated_hours,
            PlannerBacklogItem.deferred_until,
        ).where(
            PlannerBacklogItem.tenant_id == tenant_id,
            PlannerBacklogItem.deleted_at.is_(None),
            PlannerBacklogItem.status.in_(("open", "deferred")),
        )
    ).all()
    backlog_inputs = [
        BacklogAgingInput(
            status=b.status,
            detected_date=(b.detected_at or b.created_at or now).date(),
            estimated_hours=float(b.estimated_hours),
            deferred_until=b.deferred_until,
        )
        for b in backlog_rows
    ]

    active_members = _count_active_crew_members(tenant_id)
    return compute_workload_forecast(
        as_of=today,
        scheduled_wos=scheduled_wos,
        pm_projections=pm_projections,
        backlog_items=backlog_inputs,
        active_crew_members=active_members,
    )


# ---------------------------------------------------------------------------
# 6. Multi-Year Inspection Programs Enrichment & Validation
# ---------------------------------------------------------------------------


def verify_class_codes_exist(class_codes: Sequence[str]) -> None:
    if not class_codes:
        return
    unique = set(class_codes)
    found = set(db.session.scalars(select(AssetClass.code).where(AssetClass.code.in_(unique))).all())
    missing = sorted(unique - found)
    if missing:
        raise ValidationError(f"unknown asset class code: {missing[0]}", code="unknown_asset_class")


def verify_service_areas_in_tenant(tenant_id: int, service_area_ids: Sequence[int]) -> None:
    if not service_area_ids:
        return
    unique = set(service_area_ids)
    found = set(
        db.session.scalars(
            select(ServiceArea.id).where(
                ServiceArea.tenant_id == tenant_id,
                ServiceArea.deleted_at.is_(None),
                ServiceArea.id.in_(unique),
            )
        ).all()
    )
    missing = sorted(unique - found)
    if missing:
        raise ValidationError(f"service area {missing[0]} not found", code="unknown_service_area")


def enrich_inspection_programs(
    tenant_id: int,
    programs: Sequence[InspectionProgram],
) -> list[dict[str, Any]]:
    """Serialize inspection programs with live ``total_target_assets``, ``inspected_in_cycle``, ``progress_pct``."""
    out: list[dict[str, Any]] = []
    for prog in programs:
        class_codes = list(prog.target_class_codes or [])
        area_ids = list(prog.service_area_ids or [])

        total_target = 0
        inspected_count = 0
        if class_codes:
            target_stmt = select(Asset.id.label("asset_id")).where(
                Asset.tenant_id == tenant_id,
                Asset.status == "active",
                Asset.deleted_at.is_(None),
                Asset.class_code.in_(class_codes),
            )
            if area_ids:
                target_stmt = target_stmt.where(
                    exists(
                        select(1).where(
                            ServiceArea.tenant_id == tenant_id,
                            ServiceArea.deleted_at.is_(None),
                            ServiceArea.id.in_(area_ids),
                            func.ST_Intersects(Asset.geom, ServiceArea.geom),
                        )
                    )
                )
            target_sq = target_stmt.subquery()
            total_target = int(db.session.scalar(select(func.count()).select_from(target_sq)) or 0)

            if total_target > 0:
                cycle_start = datetime(prog.start_year, 1, 1, 0, 0, 0, tzinfo=UTC)
                cycle_end = datetime(prog.end_year, 12, 31, 23, 59, 59, tzinfo=UTC)
                insp_stmt = (
                    select(func.count(func.distinct(Inspection.asset_id)))
                    .join(target_sq, Inspection.asset_id == target_sq.c.asset_id)
                    .where(
                        Inspection.tenant_id == tenant_id,
                        Inspection.deleted_at.is_(None),
                        Inspection.performed_at >= cycle_start,
                        Inspection.performed_at <= cycle_end,
                    )
                )
                kind_filter = PROGRAM_INSPECTION_KIND.get(prog.program_type)
                if kind_filter is not None:
                    insp_stmt = insp_stmt.where(Inspection.kind == kind_filter)
                inspected_count = int(db.session.scalar(insp_stmt) or 0)

        progress_pct = round((inspected_count / total_target) * 100.0, 1) if total_target > 0 else 0.0
        out.append(
            {
                "id": prog.id,
                "name": prog.name,
                "program_type": prog.program_type,
                "start_year": prog.start_year,
                "end_year": prog.end_year,
                "cycle_years": prog.cycle_years,
                "target_class_codes": class_codes,
                "service_area_ids": area_ids,
                "annual_budget": float(prog.annual_budget) if prog.annual_budget is not None else None,
                "status": prog.status,
                "notes": prog.notes,
                "total_target_assets": total_target,
                "inspected_in_cycle": inspected_count,
                "progress_pct": progress_pct,
                "created_at": prog.created_at.isoformat() if prog.created_at else None,
                "updated_at": prog.updated_at.isoformat() if prog.updated_at else None,
            }
        )
    return out
