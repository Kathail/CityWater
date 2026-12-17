"""Pure unit tests for Phase 2: ORO valve isolation, sewer clearing trace, and O. Reg. 170/03 residuals."""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.api.asset_links import IsolationDispatchCreate, SewerTraceDispatchCreate
from app.errors import ValidationError as AppValidationError
from app.models import (
    ASSET_VALID_STATUSES,
    AuditableMixin,
    SoftDeleteMixin,
    TenantScopedMixin,
    TimestampMixin,
    WaterQualityReading,
)
from app.schemas.water_quality import (
    HydrantBagRequest,
    HydrantUnbagRequest,
    OroReviewRequest,
    WaterQualityReadingCreate,
)
from app.services.isolation import (
    AssetSummary,
    _is_valve_inoperable,
    _resolve_turns_to_close,
    address_sort_key,
    compute_blast_radius_delta,
    parse_bypass_valve_ids,
    trace_isolation_zone,
)
from app.services.sewer_trace import trace_sewer_clearing
from app.services.water_quality import LOW_FREE_CHLORINE_THRESHOLD_MG_L, is_low_free_chlorine


def test_is_valve_inoperable_detects_all_status_and_attr_conditions():
    assert _is_valve_inoperable(SimpleNamespace(class_code="WAT_VLV", status="active", attrs={})) is False
    assert (
        _is_valve_inoperable(SimpleNamespace(class_code="WAT_MAIN", status="out_of_service", attrs={"seized": True}))
        is False
    )

    for status in ("seized", "inoperable", "out_of_service"):
        assert _is_valve_inoperable(SimpleNamespace(class_code="WAT_VLV", status=status, attrs={})) is True

    assert (
        _is_valve_inoperable(SimpleNamespace(class_code="WAT_VLV", status="active", attrs={"operable": False})) is True
    )
    assert (
        _is_valve_inoperable(SimpleNamespace(class_code="WAT_VLV", status="active", attrs={"operable": True})) is False
    )
    assert (
        _is_valve_inoperable(
            SimpleNamespace(class_code="WAT_VLV", status="active", attrs={"condition_status": "Seized"})
        )
        is True
    )
    assert (
        _is_valve_inoperable(
            SimpleNamespace(class_code="WAT_VLV", status="active", attrs={"condition_status": "inoperable"})
        )
        is True
    )
    assert (
        _is_valve_inoperable(
            SimpleNamespace(class_code="WAT_VLV", status="active", attrs={"valve_status": "INOPERABLE"})
        )
        is True
    )
    assert _is_valve_inoperable(SimpleNamespace(class_code="WAT_VLV", status="active", attrs={"seized": True})) is True


def test_trace_isolation_zone_skips_seized_valve_and_reports_blast_radius_delta():
    # Topology:
    #   VLV-W (operable) --- MAIN-BREAK --- VLV-E (SEIZED!) --- MAIN-EAST --- VLV-E1 (operable)
    #                           |                                  |  \
    #                         HYD-1                             HYD-2  VLV-E2 (operable) --- MAIN-SAFE
    assets = {
        1: AssetSummary(id=1, asset_uid="MAIN-BREAK", class_code="WAT_MAIN", status="active"),
        2: AssetSummary(
            id=2,
            asset_uid="VLV-W",
            class_code="WAT_VLV",
            status="active",
            tie_notes="2.1m N of curb at Pine St",
        ),
        3: AssetSummary(
            id=3,
            asset_uid="VLV-E",
            class_code="WAT_VLV",
            status="out_of_service",
            operable=False,
            inoperable_reason="status:out_of_service",
            tie_notes="Seized bonnet nut",
        ),
        4: AssetSummary(id=4, asset_uid="HYD-1", class_code="WAT_HYD", status="active", tie_notes="SW corner"),
        5: AssetSummary(id=5, asset_uid="MAIN-EAST", class_code="WAT_MAIN", status="active"),
        6: AssetSummary(id=6, asset_uid="HYD-2", class_code="WAT_HYD", status="active"),
        7: AssetSummary(id=7, asset_uid="VLV-E1", class_code="WAT_VLV", status="active", tie_notes="3.0m E of pole"),
        8: AssetSummary(id=8, asset_uid="VLV-E2", class_code="WAT_VLV", status="active", tie_notes="1.8m S of hyd"),
        9: AssetSummary(id=9, asset_uid="MAIN-SAFE", class_code="WAT_MAIN", status="active"),
        10: AssetSummary(id=10, asset_uid="VLV-DEAD", class_code="WAT_VLV", status="abandoned"),
    }
    edges = [
        (1, 2),
        (1, 3),
        (1, 4),
        (1, 10),
        (3, 5),
        (5, 6),
        (5, 7),
        (5, 8),
        (8, 9),
    ]

    # Expanded trace (default skip_inoperable_valves=True): skips VLV-E and finds outer valves VLV-E1 & VLV-E2.
    expanded = trace_isolation_zone(start_asset_id=1, edges=edges, assets_by_id=assets)
    assert [v.asset_uid for v in expanded.isolation_valves] == ["VLV-E1", "VLV-E2", "VLV-W"]
    assert [v.asset_uid for v in expanded.skipped_valves] == ["VLV-E"]
    assert [m.asset_uid for m in expanded.affected_mains] == ["MAIN-EAST"]
    assert [h.asset_uid for h in expanded.affected_hydrants] == ["HYD-1", "HYD-2"]

    payload = expanded.to_dict()
    # Backwards-compatible keys preserved
    for key in (
        "mode",
        "radius_m",
        "target",
        "isolation_valves",
        "affected_hydrants",
        "affected_mains",
        "other_affected",
        "truncated",
        "summary",
        "skipped_valves",
        "affected_addresses",
        "critical_facilities",
        "impact",
    ):
        assert key in payload

    # Tie notes included on valve summaries
    vlw = next(v for v in payload["isolation_valves"] if v["asset_uid"] == "VLV-W")
    assert vlw["tie_notes"] == "2.1m N of curb at Pine St"
    assert vlw["operable"] is True
    assert payload["skipped_valves"][0]["operable"] is False
    assert payload["skipped_valves"][0]["inoperable_reason"] == "status:out_of_service"

    delta = payload["impact"]["blast_radius_delta"]
    assert delta == {
        "triggered": True,
        "skipped_valve_count": 1,
        "extra_valves_to_close": 1,  # 3 outer valves vs 2 baseline valves (VLV-W, VLV-E)
        "extra_mains": 1,  # MAIN-EAST
        "extra_hydrants": 1,  # HYD-2
        "extra_buildings": 0,
        "extra_units": 0,
        "extra_occupants": 0,
    }

    # Baseline trace (skip_inoperable_valves=False): stops at VLV-E.
    baseline = trace_isolation_zone(
        start_asset_id=1,
        edges=edges,
        assets_by_id=assets,
        skip_inoperable_valves=False,
    )
    assert [v.asset_uid for v in baseline.isolation_valves] == ["VLV-E", "VLV-W"]
    assert baseline.skipped_valves == []
    assert baseline.affected_mains == []
    assert [h.asset_uid for h in baseline.affected_hydrants] == ["HYD-1"]
    assert baseline.blast_radius_delta["triggered"] is False

    # Building/unit/occupant delta computation
    full_delta = compute_blast_radius_delta(
        baseline=baseline,
        expanded=expanded,
        baseline_buildings=8,
        expanded_buildings=21,
        baseline_units=10,
        expanded_units=34,
        baseline_occupants=22,
        expanded_occupants=75,
    )
    assert full_delta["extra_buildings"] == 13
    assert full_delta["extra_units"] == 24
    assert full_delta["extra_occupants"] == 53


def test_address_sort_key_orders_numerically_by_street_and_civic():
    rows = [
        {"address_id": 5, "street_name": "Cedar", "civic_number": "100"},
        {"address_id": 2, "street_name": "Algonquin", "civic_number": "100"},
        {"address_id": 3, "street_name": "Algonquin", "civic_number": "2"},
        {"address_id": 4, "street_name": "Algonquin", "civic_number": "10B"},
        {"address_id": 1, "street_name": "Algonquin", "civic_number": "10A"},
        {"address_id": 6, "street_name": "Algonquin", "civic_number": None},
    ]
    ordered = sorted(rows, key=address_sort_key)
    assert [r["address_id"] for r in ordered] == [3, 1, 4, 2, 6, 5]


def test_trace_sewer_clearing_identifies_setup_check_manholes_and_upstream_mains():
    # Directed gravity flow:
    #   MH-UP2 -> MAIN-UP -> MH-UP1 -> MAIN-BLOCKED -> MH-DN1 -> MAIN-DN -> MH-DN2
    #   Also a side branch: MH-SIDE -> MAIN-SIDE -> MH-UP1
    assets = {
        1: AssetSummary(id=1, asset_uid="MH-UP2", class_code="SAN_MH", status="active", tie_notes="North end"),
        2: AssetSummary(id=2, asset_uid="MAIN-UP", class_code="SAN_MAIN", status="active"),
        3: AssetSummary(id=3, asset_uid="MH-UP1", class_code="SAN_MH", status="active", tie_notes="Check MH tie"),
        4: AssetSummary(id=4, asset_uid="MAIN-BLOCKED", class_code="SAN_MAIN", status="active"),
        5: AssetSummary(id=5, asset_uid="MH-DN1", class_code="SAN_MH", status="active", tie_notes="Setup MH tie"),
        6: AssetSummary(id=6, asset_uid="MAIN-DN", class_code="SAN_MAIN", status="active"),
        7: AssetSummary(id=7, asset_uid="MH-DN2", class_code="SEW_MH", status="active"),
        8: AssetSummary(id=8, asset_uid="MH-SIDE", class_code="STM_MH", status="active"),
        9: AssetSummary(id=9, asset_uid="MAIN-SIDE", class_code="SAN_MAIN", status="active"),
        10: AssetSummary(id=10, asset_uid="MH-ABANDONED", class_code="SAN_MH", status="abandoned"),
    }
    directed_edges = [
        (1, 2),
        (2, 3),
        (3, 4),
        (4, 5),
        (5, 6),
        (6, 7),
        (8, 9),
        (9, 3),
        (4, 10),
    ]

    res = trace_sewer_clearing(start_asset_id=4, directed_edges=directed_edges, assets_by_id=assets)
    assert res.mode == "topology"
    assert res.setup_manhole is not None
    assert res.setup_manhole.asset_uid == "MH-DN1"
    assert res.setup_manhole.tie_notes == "Setup MH tie"
    assert res.check_manhole is not None
    assert res.check_manhole.asset_uid == "MH-UP1"
    assert res.check_manhole.tie_notes == "Check MH tie"
    assert [m.asset_uid for m in res.downstream_manholes] == ["MH-DN1", "MH-DN2"]
    assert [m.asset_uid for m in res.upstream_manholes] == ["MH-UP1", "MH-SIDE", "MH-UP2"]
    assert [m.asset_uid for m in res.upstream_mains] == ["MAIN-SIDE", "MAIN-UP"]

    payload = res.to_dict()
    assert payload["summary"]["has_setup_manhole"] is True
    assert payload["summary"]["has_check_manhole"] is True
    assert payload["summary"]["upstream_mains_count"] == 2
    assert payload["setup_manhole"]["asset_uid"] == "MH-DN1"
    assert payload["check_manhole"]["asset_uid"] == "MH-UP1"


def test_trace_sewer_clearing_handles_cycle_without_infinite_loop():
    assets = {
        1: AssetSummary(id=1, asset_uid="MAIN-A", class_code="SAN_MAIN", status="active"),
        2: AssetSummary(id=2, asset_uid="MH-1", class_code="SAN_MH", status="active"),
    }
    res = trace_sewer_clearing(start_asset_id=1, directed_edges=[(1, 2), (2, 1)], assets_by_id=assets)
    assert res.setup_manhole is not None
    assert res.setup_manhole.asset_uid == "MH-1"
    assert res.check_manhole is not None
    assert res.check_manhole.asset_uid == "MH-1"


def test_oreg_170_03_low_free_chlorine_threshold():
    assert Decimal("0.05") == LOW_FREE_CHLORINE_THRESHOLD_MG_L
    assert is_low_free_chlorine(Decimal("0.000")) is True
    assert is_low_free_chlorine(Decimal("0.049")) is True
    assert is_low_free_chlorine(Decimal("0.050")) is False
    assert is_low_free_chlorine(Decimal("0.051")) is False
    assert is_low_free_chlorine(Decimal("1.250")) is False
    assert is_low_free_chlorine(None) is False


def test_phase2_schemas_reject_invalid_ranges_and_extra_fields():
    valid = WaterQualityReadingCreate(
        asset_uid="HYD-01",
        free_chlorine_mg_l=Decimal("0.049"),
        turbidity_ntu=Decimal("0.85"),
    )
    assert valid.free_chlorine_mg_l == Decimal("0.049")

    # Requires at least one measurement
    with pytest.raises(ValidationError):
        WaterQualityReadingCreate(asset_uid="HYD-01")

    # Negative values rejected
    with pytest.raises(ValidationError):
        WaterQualityReadingCreate(asset_uid="HYD-01", free_chlorine_mg_l=Decimal("-0.01"))
    with pytest.raises(ValidationError):
        WaterQualityReadingCreate(asset_uid="HYD-01", turbidity_ntu=Decimal("-1"))

    # Upper bounds rejected
    with pytest.raises(ValidationError):
        WaterQualityReadingCreate(asset_uid="HYD-01", free_chlorine_mg_l=Decimal("25"))
    with pytest.raises(ValidationError):
        WaterQualityReadingCreate(asset_uid="HYD-01", turbidity_ntu=Decimal("1001"))

    # Client-supplied tenant_id rejected across all Phase 2 schemas (extra="forbid")
    for schema_cls, kwargs in (
        (WaterQualityReadingCreate, {"free_chlorine_mg_l": Decimal("0.5"), "tenant_id": 99}),
        (HydrantBagRequest, {"reason": "Frozen", "tenant_id": 99}),
        (HydrantUnbagRequest, {"notes": "Thawed", "tenant_id": 99}),
        (OroReviewRequest, {"oro_notes": "Reviewed", "tenant_id": 99}),
        (IsolationDispatchCreate, {"tenant_id": 99}),
        (SewerTraceDispatchCreate, {"tenant_id": 99}),
    ):
        with pytest.raises(ValidationError):
            schema_cls(**kwargs)  # type: ignore[arg-type]


def test_water_quality_model_and_asset_status_metadata():
    assert "out_of_service" in ASSET_VALID_STATUSES
    assert issubclass(WaterQualityReading, TenantScopedMixin)
    assert issubclass(WaterQualityReading, TimestampMixin)
    assert issubclass(WaterQualityReading, SoftDeleteMixin)
    assert issubclass(WaterQualityReading, AuditableMixin)
    assert WaterQualityReading.__tablename__ == "water_quality_reading"

    cols = set(WaterQualityReading.__table__.columns.keys())
    assert {
        "id",
        "tenant_id",
        "asset_id",
        "work_order_id",
        "recorded_by",
        "sampled_at",
        "free_chlorine_mg_l",
        "total_chlorine_mg_l",
        "turbidity_ntu",
        "temperature_c",
        "flush_duration_min",
        "low_residual_flag",
        "oro_reviewed_at",
        "oro_reviewed_by",
        "oro_notes",
        "notes",
        "created_at",
        "updated_at",
        "deleted_at",
    }.issubset(cols)


def test_parse_bypass_valve_ids_validates_and_clamps():
    assert parse_bypass_valve_ids(None) == frozenset()
    assert parse_bypass_valve_ids("") == frozenset()
    assert parse_bypass_valve_ids("  , , ") == frozenset()
    assert parse_bypass_valve_ids("12, 34, 12") == frozenset({12, 34})
    assert parse_bypass_valve_ids(["10,20", "30"]) == frozenset({10, 20, 30})

    for bad in ("abc", "12,xyz", "0", "-5", "12,-3", "99999999999999999999"):
        with pytest.raises(AppValidationError) as exc:
            parse_bypass_valve_ids(bad)
        assert exc.value.status_code == 400
        assert exc.value.code == "bad_bypass_valve_ids"

    too_many = ",".join(str(i) for i in range(1, 52))
    with pytest.raises(AppValidationError) as exc_many:
        parse_bypass_valve_ids(too_many)
    assert exc_many.value.status_code == 400
    assert exc_many.value.code == "too_many_bypass_valves"


def test_resolve_turns_to_close_and_asset_summary_bagged():
    # Stored positive int wins over diameter estimate
    assert _resolve_turns_to_close("WAT_VLV", 150, {"turns_to_close": 18}) == 18
    assert _resolve_turns_to_close("WAT_VLV", 200, {"turns_to_close": 28}) == 28
    # AWWA gate-valve fallback when turns_to_close missing or invalid
    assert _resolve_turns_to_close("WAT_VLV", 100, {}) == 14
    assert _resolve_turns_to_close("WAT_VLV", 150, None) == 20
    assert _resolve_turns_to_close("WAT_VLV", 200, {"turns_to_close": 0}) == 26
    assert _resolve_turns_to_close("WAT_VLV", 150, {"turns_to_close": True}) == 20
    assert _resolve_turns_to_close("WAT_VLV", 25, {}) == 6
    assert _resolve_turns_to_close("WAT_VLV", None, {}) is None
    # Non-valves always return None
    assert _resolve_turns_to_close("WAT_MAIN", 200, {"turns_to_close": 20}) is None
    assert _resolve_turns_to_close("WAT_HYD", 150, {}) is None

    summary = AssetSummary(
        id=42,
        asset_uid="HYD-BAG-1",
        class_code="WAT_HYD",
        status="out_of_service",
        turns_to_close=None,
        bagged=True,
    )
    d = summary.to_dict()
    assert d["turns_to_close"] is None
    assert d["bagged"] is True


def test_trace_isolation_zone_interactive_bypass_valve_ids():
    # Topology where all valves are initially operable:
    #   VLV-W --- MAIN-BREAK --- VLV-E --- MAIN-EAST --- VLV-E1
    #                 |                       |  \
    #               HYD-1                   HYD-2  VLV-E2 --- MAIN-SAFE
    assets = {
        1: AssetSummary(id=1, asset_uid="MAIN-BREAK", class_code="WAT_MAIN", status="active"),
        2: AssetSummary(id=2, asset_uid="VLV-W", class_code="WAT_VLV", status="active", turns_to_close=20),
        3: AssetSummary(id=3, asset_uid="VLV-E", class_code="WAT_VLV", status="active", turns_to_close=18),
        4: AssetSummary(id=4, asset_uid="HYD-1", class_code="WAT_HYD", status="active", bagged=True),
        5: AssetSummary(id=5, asset_uid="MAIN-EAST", class_code="WAT_MAIN", status="active"),
        6: AssetSummary(id=6, asset_uid="HYD-2", class_code="WAT_HYD", status="active", bagged=False),
        7: AssetSummary(id=7, asset_uid="VLV-E1", class_code="WAT_VLV", status="active", turns_to_close=26),
        8: AssetSummary(id=8, asset_uid="VLV-E2", class_code="WAT_VLV", status="active", turns_to_close=14),
        9: AssetSummary(id=9, asset_uid="MAIN-SAFE", class_code="WAT_MAIN", status="active"),
    }
    edges = [(1, 2), (1, 3), (1, 4), (3, 5), (5, 6), (5, 7), (5, 8), (8, 9)]

    # Without bypass: stops at VLV-W and VLV-E
    base = trace_isolation_zone(start_asset_id=1, edges=edges, assets_by_id=assets)
    assert [v.asset_uid for v in base.isolation_valves] == ["VLV-E", "VLV-W"]
    assert base.skipped_valves == []
    assert base.blast_radius_delta["triggered"] is False

    # With interactive bypass of VLV-E (id=3) plus a non-valve id (4) that must be ignored
    bypassed = trace_isolation_zone(
        start_asset_id=1,
        edges=edges,
        assets_by_id=assets,
        bypass_valve_ids={3, 4},
    )
    assert [v.asset_uid for v in bypassed.isolation_valves] == ["VLV-E1", "VLV-E2", "VLV-W"]
    assert [v.asset_uid for v in bypassed.skipped_valves] == ["VLV-E"]
    assert bypassed.skipped_valves[0].operable is False
    assert bypassed.skipped_valves[0].inoperable_reason == "seized_override"
    assert [m.asset_uid for m in bypassed.affected_mains] == ["MAIN-EAST"]
    assert [h.asset_uid for h in bypassed.affected_hydrants] == ["HYD-1", "HYD-2"]
    assert bypassed.blast_radius_delta == {
        "triggered": True,
        "skipped_valve_count": 1,
        "extra_valves_to_close": 1,
        "extra_mains": 1,
        "extra_hydrants": 1,
        "extra_buildings": 0,
        "extra_units": 0,
        "extra_occupants": 0,
    }

    # IsolationDispatchCreate schema accepts valid bypass_valve_ids and rejects invalid ones
    valid_disp = IsolationDispatchCreate(bypass_valve_ids=[3, 7])
    assert valid_disp.bypass_valve_ids == [3, 7]
    with pytest.raises(ValidationError):
        IsolationDispatchCreate(bypass_valve_ids=[0])
    with pytest.raises(ValidationError):
        IsolationDispatchCreate(bypass_valve_ids=[-2])
    with pytest.raises(ValidationError):
        IsolationDispatchCreate(bypass_valve_ids=list(range(1, 52)))


def test_light_summary_and_attach_geometries_hydrates_only_reached_nodes() -> None:
    """Two-stage O(1) geometry hydration preserves operability, turns, delta, and reached geoms."""
    from types import SimpleNamespace

    from app.services.isolation import (
        _attach_geometries,
        _light_summary_from_row,
        trace_isolation_zone,
    )

    rows = [
        SimpleNamespace(
            id=1,
            asset_uid="MAIN-1",
            class_code="WAT_MAIN",
            status="active",
            address_cached="100 Main St",
            condition="good",
            criticality="high",
            diameter_mm=200,
            tie_notes=None,
            attrs={},
        ),
        SimpleNamespace(
            id=2,
            asset_uid="VLV-OP",
            class_code="WAT_VLV",
            status="active",
            address_cached="102 Main St",
            condition="good",
            criticality="medium",
            diameter_mm=200,
            tie_notes="3m N of curb",
            attrs={"turns_to_close": 16, "bagged": True},
        ),
        SimpleNamespace(
            id=3,
            asset_uid="VLV-INOP",
            class_code="WAT_VLV",
            status="active",
            address_cached="98 Main St",
            condition="poor",
            criticality="high",
            diameter_mm=150,
            tie_notes=None,
            attrs={"operable": False, "inoperable_reason": "seized"},
        ),
        SimpleNamespace(
            id=4,
            asset_uid="VLV-OUTER",
            class_code="WAT_VLV",
            status="active",
            address_cached="90 Main St",
            condition="good",
            criticality="medium",
            diameter_mm=150,
            tie_notes=None,
            attrs={},
        ),
        SimpleNamespace(
            id=5,
            asset_uid="UNREACHED-MAIN",
            class_code="WAT_MAIN",
            status="active",
            address_cached="999 Far Rd",
            condition="good",
            criticality="low",
            diameter_mm=100,
            tie_notes=None,
            attrs={},
        ),
    ]
    assets_by_id = {r.id: _light_summary_from_row(r) for r in rows}
    assert all(s.geometry is None for s in assets_by_id.values())
    assert assets_by_id[2].operable is True
    assert assets_by_id[2].turns_to_close == 16
    assert assets_by_id[2].bagged is True
    assert assets_by_id[3].operable is False
    assert assets_by_id[3].inoperable_reason == "operable:false"

    edges = [(1, 2), (1, 3), (3, 4), (4, 5)]
    traced = trace_isolation_zone(start_asset_id=1, edges=edges, assets_by_id=assets_by_id)
    assert traced.blast_radius_delta["triggered"] is True
    assert traced.blast_radius_delta["skipped_valve_count"] == 1

    geom_by_id = {
        1: {"type": "LineString", "coordinates": [[-79.38, 43.65], [-79.37, 43.65]]},
        2: {"type": "Point", "coordinates": [-79.38, 43.65]},
        3: {"type": "Point", "coordinates": [-79.39, 43.65]},
        4: {"type": "Point", "coordinates": [-79.40, 43.65]},
    }
    hydrated = _attach_geometries(traced, geom_by_id)
    assert hydrated.target.geometry == geom_by_id[1]
    assert [v.geometry for v in hydrated.isolation_valves] == [geom_by_id[2], geom_by_id[4]]
    assert [v.geometry for v in hydrated.skipped_valves] == [geom_by_id[3]]
    assert assets_by_id[5].geometry is None
