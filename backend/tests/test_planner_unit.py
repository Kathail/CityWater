"""Pure unit tests for Maintenance Planner Workspace algorithms (no Postgres needed)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest

from app.services.planner import (
    BacklogAgingInput,
    ClusterPoint,
    attr_match_specificity,
    classify_compliance,
    cluster_assets_spatially,
    compute_deferred_aging_buckets,
    compute_workload_forecast,
    haversine_m,
    jsonb_contains,
    match_pm_rule,
    resolve_effective_pm_rule,
)


@dataclass
class FakeRule:
    id: int
    name: str
    class_code: str
    interval_days: int
    attr_match: dict[str, Any] = field(default_factory=dict)
    regulatory_framework: str | None = "O. Reg. 170/03"
    work_category: str = "flushing"
    priority: str = "normal"
    estimated_hours: Decimal = Decimal("1.50")
    is_active: bool = True
    deleted_at: datetime | None = None


# ---------------------------------------------------------------------------
# 1. JSONB Containment & PM Rule Specificity Matching
# ---------------------------------------------------------------------------


def test_jsonb_contains_handles_booleans_strictly_and_nested_dicts():
    assert jsonb_contains({"dead_end": True, "diameter_mm": 150}, {"dead_end": True}) is True
    assert jsonb_contains({"dead_end": 1}, {"dead_end": True}) is False
    assert jsonb_contains({"dead_end": True}, {"dead_end": 1}) is False
    assert jsonb_contains({"diameter_mm": 150}, {"diameter_mm": 150.0}) is True
    assert jsonb_contains({"meta": {"zone": "N", "critical": True}}, {"meta": {"zone": "N"}}) is True
    assert jsonb_contains({"meta": {"zone": "S"}}, {"meta": {"zone": "N"}}) is False
    assert jsonb_contains({"tags": ["dead_end", "cast_iron"]}, {"tags": ["dead_end"]}) is True
    assert jsonb_contains({"tags": ["looped"]}, {"tags": ["dead_end"]}) is False


def test_match_pm_rule_prefers_most_specific_then_shortest_interval():
    standard_main = FakeRule(
        id=1,
        name="Standard watermain annual flushing",
        class_code="WAT_MAIN",
        interval_days=365,
        attr_match={},
    )
    dead_end_main = FakeRule(
        id=2,
        name="Dead-end semi-annual flushing",
        class_code="WAT_MAIN",
        interval_days=180,
        attr_match={"dead_end": True},
    )
    dead_end_ci_main = FakeRule(
        id=3,
        name="Dead-end cast-iron quarterly flushing",
        class_code="WAT_MAIN",
        interval_days=90,
        attr_match={"dead_end": True, "material": "CI"},
    )
    dead_end_strict = FakeRule(
        id=4,
        name="Dead-end stricter 120d rule",
        class_code="WAT_MAIN",
        interval_days=120,
        attr_match={"dead_end": True},
    )
    inactive_rule = FakeRule(
        id=5,
        name="Inactive 30d rule",
        class_code="WAT_MAIN",
        interval_days=30,
        attr_match={"dead_end": True, "material": "CI"},
        is_active=False,
    )
    deleted_rule = FakeRule(
        id=6,
        name="Deleted 15d rule",
        class_code="WAT_MAIN",
        interval_days=15,
        attr_match={"dead_end": True, "material": "CI"},
        deleted_at=datetime.now(UTC),
    )

    rules = [standard_main, dead_end_main, dead_end_ci_main, inactive_rule, deleted_rule]

    # Standard main matches empty attr_match -> 365 days
    m1 = match_pm_rule("WAT_MAIN", {"dead_end": False, "material": "PVC"}, rules)
    assert m1 is standard_main
    assert m1.interval_days == 365

    # Dead-end PVC main matches dead_end=True -> 180 days
    m2 = match_pm_rule("WAT_MAIN", {"dead_end": True, "material": "PVC"}, rules)
    assert m2 is dead_end_main
    assert m2.interval_days == 180

    # Dead-end CI main matches 2-key rule (ignores inactive & soft-deleted) -> 90 days
    m3 = match_pm_rule("WAT_MAIN", {"dead_end": True, "material": "CI"}, rules)
    assert m3 is dead_end_ci_main
    assert m3.interval_days == 90

    # Tie-breaker on equal specificity: shortest interval wins (120d beats 180d)
    m4 = match_pm_rule("WAT_MAIN", {"dead_end": True}, [dead_end_main, dead_end_strict])
    assert m4 is dead_end_strict
    assert m4.interval_days == 120

    # Wrong class returns None
    assert match_pm_rule("WAT_HYD", {"dead_end": True}, rules) is None


def test_attr_match_specificity_counts_nested_keys():
    assert attr_match_specificity({}) == 0
    assert attr_match_specificity({"dead_end": True}) == 1
    assert attr_match_specificity({"dead_end": True, "zone": {"north": True, "high_pressure": True}}) == 3


def test_resolve_effective_pm_rule_falls_back_to_regulatory_baselines():
    rule, source = resolve_effective_pm_rule("WAT_HYD", {}, [])
    assert source == "baseline"
    assert rule is not None
    assert rule.interval_days == 365
    assert rule.regulatory_framework == "AWWA"

    rule_san, source_san = resolve_effective_pm_rule("SAN_MAIN", {}, [])
    assert source_san == "baseline"
    assert rule_san is not None
    assert rule_san.interval_days == 1825
    assert rule_san.regulatory_framework == "O. Reg. 588/17"

    custom = FakeRule(id=10, name="Custom hydrant", class_code="WAT_HYD", interval_days=180, attr_match={})
    rule_override, source_override = resolve_effective_pm_rule("WAT_HYD", {}, [custom])
    assert source_override == "custom"
    assert rule_override is custom

    rule_unknown, source_unknown = resolve_effective_pm_rule("STM_DITCH_UNKNOWN", {}, [])
    assert rule_unknown is None
    assert source_unknown == "none"


def test_classify_compliance_buckets():
    as_of = datetime(2026, 12, 15, 12, 0, tzinfo=UTC)

    # Never serviced & no install date -> overdue
    st, due, days = classify_compliance(last_service_at=None, install_date=None, interval_days=365, as_of=as_of)
    assert st == "overdue"
    assert due is None
    assert days is None

    # Serviced 400 days ago on 365d cycle -> overdue
    st, due, days = classify_compliance(
        last_service_at=as_of - timedelta(days=400),
        install_date=None,
        interval_days=365,
        as_of=as_of,
    )
    assert st == "overdue"
    assert days == -35

    # Serviced 320 days ago on 365d cycle -> due in 45 days -> due_this_quarter
    st, due, days = classify_compliance(
        last_service_at=as_of - timedelta(days=320),
        install_date=None,
        interval_days=365,
        as_of=as_of,
    )
    assert st == "due_this_quarter"
    assert days == 45

    # Serviced 100 days ago on 365d cycle -> due in 265 days -> compliant
    st, due, days = classify_compliance(
        last_service_at=as_of - timedelta(days=100),
        install_date=None,
        interval_days=365,
        as_of=as_of,
    )
    assert st == "compliant"
    assert days == 265

    # Never serviced, but installed 30 days ago on 365d cycle -> compliant
    st, due, days = classify_compliance(
        last_service_at=None,
        install_date=date(2026, 11, 15),
        interval_days=365,
        as_of=as_of,
    )
    assert st == "compliant"
    assert days is not None and days > 300


# ---------------------------------------------------------------------------
# 2. Spatial Batch Route Clustering
# ---------------------------------------------------------------------------


def test_cluster_assets_spatially_separates_neighborhoods_and_caps_stops():
    # Neighborhood A (downtown Timmins): 5 tight hydrants ~100m apart
    hood_a = [
        ClusterPoint(
            asset_id=i,
            asset_uid=f"HYD-A{i}",
            class_code="WAT_HYD",
            lon=-81.3300 + i * 0.0012,
            lat=48.4750,
            estimated_hours=0.75,
            work_category="inspection",
        )
        for i in range(1, 6)
    ]
    # Neighborhood B (~5 km east, South Porcupine): 2 hydrants
    hood_b = [
        ClusterPoint(
            asset_id=100 + i,
            asset_uid=f"HYD-B{i}",
            class_code="WAT_HYD",
            lon=-81.2400 + i * 0.0010,
            lat=48.4850,
            estimated_hours=0.75,
            work_category="inspection",
        )
        for i in range(1, 3)
    ]

    # With max_stops=3 and max_radius=1200m, hood_a splits into 2 clusters (3 + 2), hood_b is 1 cluster (2)
    clusters = cluster_assets_spatially(hood_a + hood_b, max_stops_per_route=3, max_radius_m=1200.0)
    assert len(clusters) == 3
    assert sum(c["stop_count"] for c in clusters) == 7

    for c in clusters:
        assert 1 <= c["stop_count"] <= 3
        assert c["radius_m"] <= 1200.0
        assert c["polygon"]["type"] == "Polygon"
        assert len(c["polygon"]["coordinates"][0]) >= 4
        assert len(c["bbox"]) == 4
        assert c["estimated_hours"] == pytest.approx(c["stop_count"] * 0.75)
        seqs = [s["sequence"] for s in c["stops"]]
        assert seqs == list(range(1, c["stop_count"] + 1))

    # Stops in hood_b should never mix with hood_a
    for c in clusters:
        prefixes = {uid.split("-")[1][0] for uid in c["asset_uids"]}
        assert len(prefixes) == 1


def test_cluster_assets_spatially_orders_stops_linearly_and_handles_edge_cases():
    # Single point still produces valid GeoJSON polygon
    single = cluster_assets_spatially(
        [ClusterPoint(asset_id=1, asset_uid="VLV-1", class_code="WAT_VLV", lon=-81.33, lat=48.47)]
    )
    assert len(single) == 1
    assert single[0]["polygon"]["type"] == "Polygon"
    assert single[0]["route_distance_m"] == 0.0

    # Shuffled points along a west-to-east line should be ordered monotonically
    pts = [
        ClusterPoint(asset_id=3, asset_uid="VLV-3", class_code="WAT_VLV", lon=-81.326, lat=48.47),
        ClusterPoint(asset_id=1, asset_uid="VLV-1", class_code="WAT_VLV", lon=-81.330, lat=48.47),
        ClusterPoint(asset_id=4, asset_uid="VLV-4", class_code="WAT_VLV", lon=-81.324, lat=48.47),
        ClusterPoint(asset_id=2, asset_uid="VLV-2", class_code="WAT_VLV", lon=-81.328, lat=48.47),
    ]
    res = cluster_assets_spatially(pts, max_stops_per_route=10, max_radius_m=2000.0)
    assert len(res) == 1
    assert res[0]["asset_uids"] == ["VLV-1", "VLV-2", "VLV-3", "VLV-4"]
    assert res[0]["route_distance_m"] > 0
    assert haversine_m(-81.330, 48.47, -81.324, 48.47) == pytest.approx(res[0]["route_distance_m"], rel=0.02)

    assert cluster_assets_spatially([]) == []
    with pytest.raises(ValueError):
        cluster_assets_spatially(pts, max_stops_per_route=0)
    with pytest.raises(ValueError):
        cluster_assets_spatially(pts, max_radius_m=0)


# ---------------------------------------------------------------------------
# 3. 90-Day Workload Forecast & Deferred Aging Buckets
# ---------------------------------------------------------------------------


def test_compute_deferred_aging_buckets():
    as_of = date(2026, 12, 15)
    items = [
        BacklogAgingInput(status="open", detected_date=as_of - timedelta(days=5)),
        BacklogAgingInput(status="deferred", detected_date=as_of - timedelta(days=30)),
        BacklogAgingInput(status="open", detected_date=as_of - timedelta(days=31)),
        BacklogAgingInput(status="deferred", detected_date=as_of - timedelta(days=90)),
        BacklogAgingInput(status="deferred", detected_date=as_of - timedelta(days=91)),
        BacklogAgingInput(status="open", detected_date=as_of - timedelta(days=180)),
        # Scheduled & resolved are excluded from unresolved aging backlog
        BacklogAgingInput(status="scheduled", detected_date=as_of - timedelta(days=120)),
        BacklogAgingInput(status="resolved", detected_date=as_of - timedelta(days=200)),
    ]
    buckets = compute_deferred_aging_buckets(items, as_of)
    assert buckets == {
        "bucket_0_30": 2,
        "bucket_31_90": 2,
        "bucket_90_plus": 2,
    }


def test_compute_workload_forecast_13_weeks_and_overload_detection():
    # Tuesday Dec 15, 2026 -> week 0 starts Monday Dec 14, 2026
    as_of = date(2026, 12, 15)
    forecast = compute_workload_forecast(
        as_of=as_of,
        scheduled_wos=[
            (date(2026, 12, 16), 40.0),  # week 0
            (date(2026, 12, 23), 20.0),  # week 1
        ],
        pm_projections=[
            (None, 25.0, 365),  # overdue -> week 0
            (date(2026, 12, 22), 10.0, 30),  # week 1 + repeats in ~30d (week 5) and ~60d (week 9)
        ],
        backlog_items=[
            BacklogAgingInput(status="open", detected_date=as_of - timedelta(days=10), estimated_hours=15.0),
            BacklogAgingInput(
                status="deferred",
                detected_date=as_of - timedelta(days=100),
                estimated_hours=12.0,
                deferred_until=date(2026, 12, 29),  # week 2
            ),
        ],
        active_crew_members=2,  # 2 * 35h = 70h/week
    )

    assert forecast["horizon_weeks"] == 13
    assert len(forecast["weeks"]) == 13
    assert forecast["weekly_capacity_hours"] == 70.0
    assert forecast["capacity_source"] == "crews"

    w0 = forecast["weeks"][0]
    assert w0["week_start"] == "2026-12-14"
    assert w0["scheduled_hours"] == 40.0
    assert w0["pm_projected_hours"] == 25.0
    assert w0["backlog_hours"] == 15.0
    assert w0["total_demand_hours"] == 80.0
    assert w0["utilization_pct"] == pytest.approx(114.3, abs=0.1)
    assert w0["overloaded"] is True

    w1 = forecast["weeks"][1]
    assert w1["scheduled_hours"] == 20.0
    assert w1["pm_projected_hours"] == 10.0
    assert w1["total_demand_hours"] == 30.0
    assert w1["overloaded"] is False

    w2 = forecast["weeks"][2]
    assert w2["backlog_hours"] == 12.0

    # Short 30-day PM repeats across horizon
    total_pm_hours = sum(w["pm_projected_hours"] for w in forecast["weeks"])
    assert total_pm_hours >= 25.0 + 30.0

    assert forecast["overloaded_weeks"] == 1
    assert forecast["deferred_aging"] == {
        "bucket_0_30": 1,
        "bucket_31_90": 0,
        "bucket_90_plus": 1,
    }


def test_compute_workload_forecast_defaults_capacity_when_no_crews():
    forecast = compute_workload_forecast(
        as_of=date(2026, 12, 15),
        scheduled_wos=[],
        pm_projections=[],
        backlog_items=[],
        active_crew_members=0,
    )
    assert forecast["capacity_source"] == "default"
    assert forecast["weekly_capacity_hours"] == 70.0
    assert len(forecast["weeks"]) == 13
    assert forecast["overloaded_weeks"] == 0


def test_audit_action_strings_stay_within_varchar_32():
    actions = [
        "planner.pm_rule_saved",
        "planner.pm_rule_deleted",
        "planner.routes_committed",
        "planner.defects_synced",
        "planner.backlog_saved",
        "planner.backlog_converted",
        "planner.program_saved",
        "planner.program_deleted",
    ]
    for action in actions:
        assert len(action) <= 32, f"{action!r} exceeds VARCHAR(32)"
