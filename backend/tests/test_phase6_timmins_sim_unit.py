"""Unit tests for Phase 6 deterministic Timmins year simulator (no Postgres required)."""

from __future__ import annotations

import inspect
import random
from datetime import UTC, date, datetime

import pytest

from app import create_app
from app.cli import timmins_gis
from app.cli.timmins_simulation import (
    NFPA_COLOR_TO_CLASS,
    build_catch_basin_data,
    build_cctv_pacp_data,
    build_featured_cctv_pacp_data,
    build_hydrant_flow_data,
    build_lift_station_data,
    build_manhole_data,
    build_schedule_specs,
    build_timmins_cba_rules,
    build_timmins_contractor_specs,
    build_timmins_crew_specs,
    build_timmins_material_preset_specs,
    build_timmins_operator_specs,
    build_valve_exercise_data,
    pick_seasonal_date,
    season_for_month,
    seasonal_event_weight,
)
from app.config import Settings
from app.models.contractor import CONTRACTOR_TRADES
from app.models.schedule import SCHEDULE_KINDS
from app.models.work_order import VALID_CATEGORIES
from app.schemas.cctv import CctvData
from app.schemas.inspection import (
    CatchBasinData,
    HydrantFlowData,
    LiftStationData,
    ManholeData,
    ValveExerciseData,
)
from app.services.cba_rules import resolve_cba_rules


def test_seasonal_weights_reflect_northern_ontario_patterns():
    # Winter frost heaves peak Dec-Mar vs Jul-Aug
    assert seasonal_event_weight(1, "watermain_break") > 5 * seasonal_event_weight(7, "watermain_break")
    assert seasonal_event_weight(2, "watermain_break") > seasonal_event_weight(8, "watermain_break")

    # Spring snowmelt peaks Apr-May for storm flooding & sewer backups
    assert seasonal_event_weight(4, "storm_flooding") > seasonal_event_weight(1, "storm_flooding")
    assert seasonal_event_weight(4, "sewer_backup") > seasonal_event_weight(7, "sewer_backup")

    # Warm-season PM & paving peak Jun-Aug and paving is zero in deep winter
    assert seasonal_event_weight(7, "hydrant_flow") > 20 * seasonal_event_weight(1, "hydrant_flow")
    assert seasonal_event_weight(7, "valve_exercise") > 10 * seasonal_event_weight(1, "valve_exercise")
    assert seasonal_event_weight(1, "paving_restoration") == 0.0
    assert seasonal_event_weight(6, "paving_restoration") > 2.0

    # Season classification
    assert [season_for_month(m) for m in (11, 12, 1, 2, 3)] == ["winter"] * 5
    assert [season_for_month(m) for m in (4, 5)] == ["spring"] * 2
    assert [season_for_month(m) for m in (6, 7, 8, 9, 10)] == ["summer_fall"] * 5

    with pytest.raises(ValueError):
        season_for_month(0)
    with pytest.raises(ValueError):
        seasonal_event_weight(13, "watermain_break")


def test_pick_seasonal_date_is_deterministic_and_seasonally_skewed():
    start = date(2025, 1, 1)
    end = date(2025, 12, 31)

    r1 = random.Random(42)
    r2 = random.Random(42)
    draws1 = [pick_seasonal_date(r1, start_day=start, end_day=end, event_kind="watermain_break") for _ in range(120)]
    draws2 = [pick_seasonal_date(r2, start_day=start, end_day=end, event_kind="watermain_break") for _ in range(120)]
    assert draws1 == draws2

    winter_breaks = sum(1 for d in draws1 if season_for_month(d.month) == "winter")
    summer_breaks = sum(1 for d in draws1 if season_for_month(d.month) == "summer_fall")
    assert winter_breaks > summer_breaks * 2

    r_flow = random.Random(99)
    flow_draws = [
        pick_seasonal_date(r_flow, start_day=start, end_day=end, event_kind="hydrant_flow", workdays_only=True)
        for _ in range(100)
    ]
    assert all(d.weekday() < 5 for d in flow_draws)
    warm_flows = sum(1 for d in flow_draws if d.month in {5, 6, 7, 8, 9, 10})
    assert warm_flows >= 85


def test_timmins_crews_and_operators_specs_are_complete():
    crews = build_timmins_crew_specs()
    assert len(crews) == 6
    crew_names = {c["name"] for c in crews}
    assert crew_names == {
        "Timmins Central Water",
        "Schumacher & South Porcupine Distribution",
        "Porcupine & Mountjoy Sewer",
        "Storm & Catch Basin Crew",
        "Hydrant & Valve PM Crew",
        "ORO & Compliance Supervision",
    }

    operators = build_timmins_operator_specs()
    assert len(operators) == 20
    assert len({o["email"] for o in operators}) == 20
    assert len({o["employee_number"] for o in operators}) == 20
    vehicles = [o["assigned_vehicle"] for o in operators]
    assert len(set(vehicles)) == 20
    assert vehicles[0] == "TRK-401"
    assert vehicles[-1] == "TRK-420"

    # Every crew has at least 3 assigned operators and a designated lead
    crew_keys = {c["key"] for c in crews}
    assert {o["crew_key"] for o in operators} == crew_keys
    for ck in crew_keys:
        members = [o for o in operators if o["crew_key"] == ck]
        assert len(members) >= 3
        assert any(m["is_crew_lead"] for m in members)

    valid_patterns = {"day", "afternoon", "night", "on_call"}
    for o in operators:
        assert o["shift_pattern"] in valid_patterns
        assert o["default_labor_code"]
        assert o["home_crew"] in crew_names


def test_timmins_contractors_and_material_presets_specs_valid():
    contractors = build_timmins_contractor_specs(2026)
    assert len(contractors) == 6
    assert len({c["name"] for c in contractors}) == 6
    assert {c["trade"] for c in contractors} == set(CONTRACTOR_TRADES)
    for c in contractors:
        assert c["active_po_number"].startswith("PO-2026-")
        assert c["contract_ref"].startswith("CON-TIM-2026-")
        assert c["phone"].startswith("705-")

    presets = build_timmins_material_preset_specs()
    assert 10 <= len(presets) <= 14
    assert len({p["code"] for p in presets}) == len(presets)
    for p in presets:
        assert p["default_qty"] >= 0
        assert p["unit_cost"] >= 0
        assert p["work_categories"]
        assert set(p["work_categories"]).issubset(set(VALID_CATEGORIES))


def test_cba_rules_and_inspection_builders_validate_cleanly():
    raw_cba = build_timmins_cba_rules(2026)
    resolved = resolve_cba_rules({"cba_rules": raw_cba}, year=2026)
    assert resolved.timezone == "America/Toronto"
    assert resolved.call_in_min_hours == 3.0
    assert resolved.ot_multiplier == 1.5
    assert resolved.sunday_holiday_multiplier == 2.0
    assert len(resolved.statutory_holidays) >= 9

    rng1 = random.Random(123)
    rng2 = random.Random(123)
    hf1, cls1, cond1, pass1 = build_hydrant_flow_data(rng1)
    hf2, cls2, cond2, pass2 = build_hydrant_flow_data(rng2)
    assert (hf1, cls1, cond1, pass1) == (hf2, cls2, cond2, pass2)
    HydrantFlowData.model_validate(hf1)
    assert cls1 == NFPA_COLOR_TO_CLASS[hf1["color_class"]]
    assert 1 <= cond1 <= 5

    v_ok, vc_ok, vp_ok = build_valve_exercise_data(random.Random(7), seized=False)
    ValveExerciseData.model_validate(v_ok)
    assert v_ok["operates"] is True
    assert 1 <= vc_ok <= 5
    assert isinstance(vp_ok, bool)

    v_bad, vc_bad, vp_bad = build_valve_exercise_data(random.Random(7), seized=True)
    ValveExerciseData.model_validate(v_bad)
    assert v_bad["operates"] is False
    assert vc_bad == 5
    assert vp_bad is False

    mh_data, mh_cond, _ = build_manhole_data(random.Random(11))
    ManholeData.model_validate(mh_data)
    assert 1 <= mh_cond <= 5

    cb_data, cb_cond, _ = build_catch_basin_data(random.Random(13))
    CatchBasinData.model_validate(cb_data)
    assert 1 <= cb_cond <= 5

    ls_data, ls_cond, _ = build_lift_station_data(random.Random(17))
    LiftStationData.model_validate(ls_data)
    assert 1 <= ls_cond <= 5

    cctv_data, cctv_cond, _ = build_cctv_pacp_data(
        random.Random(19),
        upstream_mh="MH-00001",
        downstream_mh="MH-00002",
        length_m=110.0,
    )
    parsed_cctv = CctvData.model_validate(cctv_data)
    assert parsed_cctv.standard == "PACP"
    assert len(parsed_cctv.observations) >= 1
    assert parsed_cctv.ratings is not None
    assert 1 <= cctv_cond <= 5

    feat_data, feat_cond, feat_pass = build_featured_cctv_pacp_data(
        upstream_mh="MH-00010",
        downstream_mh="MH-00011",
        length_m=105.0,
    )
    parsed_feat = CctvData.model_validate(feat_data)
    assert parsed_feat.standard == "PACP"
    assert parsed_feat.upstream_mh == "MH-00010"
    assert parsed_feat.downstream_mh == "MH-00011"
    assert [obs.code for obs in parsed_feat.observations] == ["RMJ", "FM"]
    assert all(obs.severity == 4 for obs in parsed_feat.observations)
    assert all(obs.distance_m <= parsed_feat.length_surveyed_m for obs in parsed_feat.observations)
    assert parsed_feat.ratings is not None
    assert parsed_feat.ratings.structural_qr == 4
    assert parsed_feat.ratings.om_qr == 4
    assert feat_cond == 4
    assert feat_pass is False

    scheds = build_schedule_specs(datetime(2026, 6, 15, 12, 0, tzinfo=UTC))
    assert len(scheds) == 6
    for s in scheds:
        assert s["kind"] in SCHEDULE_KINDS
        assert s["rrule"].startswith("FREQ=")


def test_simulate_timmins_year_cli_registered_and_wipe_covers_phase2_to_5a_tables():
    flask_app = create_app(Settings(environment="test", git_sha="unit-test"))
    assert "simulate-timmins-year" in flask_app.cli.commands
    cmd = flask_app.cli.commands["simulate-timmins-year"]
    param_names = {p.name for p in cmd.params}
    assert {"tenant_slug", "seed", "months", "scale"}.issubset(param_names)

    wipe_src = inspect.getsource(timmins_gis.wipe_tenant_operational_data)
    for token in ("IncidentReport", "WaterQualityReading", "Contractor", "MaterialPreset", "contractor_id=None"):
        assert token in wipe_src

    wipe_cmd = flask_app.cli.commands["wipe-demo-data"]
    wipe_params = {p.name: p for p in wipe_cmd.params}
    assert {"tenant_slug", "yes", "allow_non_demo", "keep_email"}.issubset(wipe_params)
    assert wipe_params["tenant_slug"].default == "demo"
    assert wipe_params["allow_non_demo"].default is False
