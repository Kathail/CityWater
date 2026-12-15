from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from pydantic import ValidationError as PydanticValidationError

from app.schemas.field_ops import (
    CbaRulesUpdate,
    MaterialPresetCreate,
    ShiftProfileUpdate,
    WoAssetQuickComplete,
)
from app.services.cba_rules import (
    CbaRules,
    ShiftEntry,
    calculate_shift_pay,
    default_cba_rules,
    default_ontario_stat_holidays,
    resolve_cba_rules,
)
from app.services.field_ops import effective_vehicle
from app.services.report_renderers import render_csv_lines, render_pdf, sanitize_csv_cell


def test_ontario_stat_holidays_2026():
    holidays = default_ontario_stat_holidays(2026)
    assert holidays == [
        "2026-01-01",  # New Year's Day
        "2026-02-16",  # Family Day
        "2026-04-03",  # Good Friday
        "2026-05-18",  # Victoria Day
        "2026-07-01",  # Canada Day
        "2026-08-03",  # Civic Holiday
        "2026-09-07",  # Labour Day
        "2026-10-12",  # Thanksgiving
        "2026-12-25",  # Christmas Day
        "2026-12-26",  # Boxing Day
    ]


def test_regular_weekday_shift():
    rules = default_cba_rules(year=2026)
    # Monday 2026-06-08 07:00 - 15:00 (8.0h regular)
    entries = [
        ShiftEntry(
            started_at=datetime(2026, 6, 8, 7, 0, tzinfo=UTC),
            ended_at=datetime(2026, 6, 8, 15, 0, tzinfo=UTC),
        )
    ]
    pay = calculate_shift_pay(entries, rules)
    assert pay.actual_hours == 8.0
    assert pay.regular_hours == 8.0
    assert pay.ot_1_5x_hours == 0.0
    assert pay.ot_2_0x_hours == 0.0
    assert pay.call_in_top_up_hours == 0.0
    assert pay.total_payable_hours == 8.0


def test_weekday_shift_exceeding_daily_regular_and_window():
    rules = default_cba_rules(year=2026)
    # Monday 2026-06-08 07:00 - 17:30 (10.5h total):
    # 07:00-15:30 is 8.5h in window, capped at 8.0h daily regular + 0.5h OT 1.5x;
    # 15:30-17:30 is 2.0h outside window -> OT 1.5x. Total OT 1.5x = 2.5h.
    entries = [
        ShiftEntry(
            started_at=datetime(2026, 6, 8, 7, 0, tzinfo=UTC),
            ended_at=datetime(2026, 6, 8, 17, 30, tzinfo=UTC),
        )
    ]
    pay = calculate_shift_pay(entries, rules)
    assert pay.actual_hours == 10.5
    assert pay.regular_hours == 8.0
    assert pay.ot_1_5x_hours == 2.5
    assert pay.ot_2_0x_hours == 0.0
    assert pay.total_payable_hours == 11.75  # 8.0 + 2.5 * 1.5


def test_early_morning_before_window_is_ot():
    rules = default_cba_rules(year=2026)
    # Tuesday 2026-06-09 05:00 - 11:00 -> 2h OT 1.5x + 4h regular
    entries = [
        {
            "started_at": datetime(2026, 6, 9, 5, 0, tzinfo=UTC),
            "ended_at": datetime(2026, 6, 9, 11, 0, tzinfo=UTC),
        }
    ]
    pay = calculate_shift_pay(entries, rules)
    assert pay.regular_hours == 4.0
    assert pay.ot_1_5x_hours == 2.0
    assert pay.total_payable_hours == 7.0  # 4 + 2*1.5


def test_saturday_1_5x_and_sunday_2_0x_and_cross_midnight():
    rules = default_cba_rules(year=2026)
    # Saturday 2026-06-13 22:00 to Sunday 2026-06-14 02:00 (2h Sat 1.5x, 2h Sun 2.0x)
    entries = [
        ShiftEntry(
            started_at=datetime(2026, 6, 13, 22, 0, tzinfo=UTC),
            ended_at=datetime(2026, 6, 14, 2, 0, tzinfo=UTC),
        )
    ]
    pay = calculate_shift_pay(entries, rules)
    assert pay.actual_hours == 4.0
    assert pay.regular_hours == 0.0
    assert pay.ot_1_5x_hours == 2.0
    assert pay.ot_2_0x_hours == 2.0
    assert pay.total_payable_hours == 7.0  # 2*1.5 + 2*2.0


def test_statutory_holiday_is_double_time():
    rules = default_cba_rules(year=2026)
    # Canada Day: Wednesday 2026-07-01 08:00 - 12:00 (normally a regular weekday, but stat holiday!)
    entries = [
        ShiftEntry(
            started_at=datetime(2026, 7, 1, 8, 0, tzinfo=UTC),
            ended_at=datetime(2026, 7, 1, 12, 0, tzinfo=UTC),
        )
    ]
    pay = calculate_shift_pay(entries, rules)
    assert pay.regular_hours == 0.0
    assert pay.ot_1_5x_hours == 0.0
    assert pay.ot_2_0x_hours == 4.0
    assert pay.total_payable_hours == 8.0


def test_call_in_three_hour_minimum_weekday_after_hours():
    rules = default_cba_rules(year=2026)
    # Tuesday 2026-06-09 22:00 - 23:00 (1.0h emergency call-in -> 2.0h top-up @ 1.5x)
    entries = [
        ShiftEntry(
            started_at=datetime(2026, 6, 9, 22, 0, tzinfo=UTC),
            ended_at=datetime(2026, 6, 9, 23, 0, tzinfo=UTC),
            is_call_in=True,
        )
    ]
    pay = calculate_shift_pay(entries, rules)
    assert pay.actual_hours == 1.0
    assert pay.ot_1_5x_hours == 1.0
    assert pay.call_in_top_up_hours == 2.0
    assert pay.total_payable_hours == 4.5  # (1.0 + 2.0) * 1.5


def test_call_in_three_hour_minimum_on_stat_holiday_pays_double_time():
    rules = default_cba_rules(year=2026)
    # Canada Day 2026-07-01 10:00 - 11:30 (1.5h call-in -> 1.5h top-up @ 2.0x)
    entries = [
        ShiftEntry(
            started_at=datetime(2026, 7, 1, 10, 0, tzinfo=UTC),
            ended_at=datetime(2026, 7, 1, 11, 30, tzinfo=UTC),
            is_call_in=True,
        )
    ]
    pay = calculate_shift_pay(entries, rules)
    assert pay.actual_hours == 1.5
    assert pay.ot_2_0x_hours == 1.5
    assert pay.call_in_top_up_hours == 1.5
    assert pay.total_payable_hours == 6.0  # (1.5 + 1.5) * 2.0


def test_call_in_over_minimum_has_zero_top_up():
    rules = default_cba_rules(year=2026)
    entries = [
        ShiftEntry(
            started_at=datetime(2026, 6, 9, 20, 0, tzinfo=UTC),
            ended_at=datetime(2026, 6, 10, 0, 0, tzinfo=UTC),
            is_call_in=True,
        )
    ]
    pay = calculate_shift_pay(entries, rules)
    assert pay.actual_hours == 4.0
    assert pay.call_in_top_up_hours == 0.0
    assert pay.total_payable_hours == 6.0  # 4.0 * 1.5


def test_standby_and_job_premiums_and_aliases():
    rules = default_cba_rules(year=2026)
    entries = [
        ShiftEntry(
            started_at=datetime(2026, 6, 8, 8, 0, tzinfo=UTC),
            ended_at=datetime(2026, 6, 8, 11, 0, tzinfo=UTC),
            premium_codes=("sewer", "confined_space_per_hr", "sewer_premium_per_hr"),  # duplicate alias deduped
        ),
        ShiftEntry(
            started_at=datetime(2026, 6, 8, 18, 0, tzinfo=UTC),
            ended_at=datetime(2026, 6, 8, 18, 0, tzinfo=UTC),
            is_standby=True,
        ),
    ]
    pay = calculate_shift_pay(entries, rules)
    assert pay.regular_hours == 3.0
    assert pay.standby_hours == 2.0
    assert pay.total_payable_hours == 5.0
    assert pay.premium_hours_by_code == {
        "confined_space_per_hr": 3.0,
        "sewer_premium_per_hr": 3.0,
    }
    assert pay.premium_dollars_by_code == {
        "confined_space_per_hr": 6.0,
        "sewer_premium_per_hr": 4.5,
    }
    assert pay.total_premium_dollars == 10.5


def test_timezone_conversion_america_toronto():
    rules = CbaRules(
        regular_start_hour=7.0,
        regular_end_hour=15.5,
        timezone="America/Toronto",
        statutory_holidays=(),
    )
    # 2026-06-08 is EDT (UTC-4): 11:00 UTC = 07:00 EDT, 19:00 UTC = 15:00 EDT -> 8h regular!
    entries = [
        ShiftEntry(
            started_at=datetime(2026, 6, 8, 11, 0, tzinfo=UTC),
            ended_at=datetime(2026, 6, 8, 19, 0, tzinfo=UTC),
        )
    ]
    pay = calculate_shift_pay(entries, rules)
    assert pay.regular_hours == 8.0
    assert pay.ot_1_5x_hours == 0.0


def test_resolve_cba_rules_merges_partial_overrides():
    resolved = resolve_cba_rules(
        {
            "cba_rules": {
                "call_in_min_hours": 4.0,
                "premiums": {"sewer_premium_per_hr": 2.25},
            }
        },
        year=2026,
    )
    assert resolved.call_in_min_hours == 4.0
    assert resolved.ot_multiplier == 1.5
    assert resolved.premiums == {"sewer_premium_per_hr": 2.25}


def test_effective_vehicle_spare_override_date_match():
    profile = {
        "assigned_vehicle": "TRK-412",
        "spare_vehicle": "TRK-909",
        "spare_vehicle_date": "2026-06-10",
    }
    assert effective_vehicle(profile, on_date=date(2026, 6, 10)) == ("TRK-909", True)
    assert effective_vehicle(profile, on_date=date(2026, 6, 11)) == ("TRK-412", False)
    assert effective_vehicle({}, on_date=date(2026, 6, 10)) == (None, False)


def test_schema_validations():
    with pytest.raises(PydanticValidationError):
        CbaRulesUpdate(regular_start_hour=16.0, regular_end_hour=7.0)
    with pytest.raises(PydanticValidationError):
        CbaRulesUpdate(timezone="Not/A_Zone")
    with pytest.raises(PydanticValidationError):
        MaterialPresetCreate(code="BAD CODE!", description="Clamp")
    with pytest.raises(PydanticValidationError):
        ShiftProfileUpdate(spare_vehicle_date="2026/01/01")
    qc = WoAssetQuickComplete(
        notes="Done",
        preset_codes=["CLAMP-150"],
        preset_quantities={"CLAMP-150": Decimal("2")},
    )
    assert qc.preset_quantities["CLAMP-150"] == Decimal("2")


def test_csv_formula_neutralization_and_pdf_xml_escaping_wide_timesheet():
    # CSV safety against formula injection
    for payload in ("=CMD|' /C calc'!A0", "+2+3", "-10", "@SUM(A1:A2)", "\t=1", "  =HYPERLINK()"):
        assert sanitize_csv_cell(payload).startswith("'")

    headers = [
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
    ]
    rows = [
        [
            "2026-06-08",
            '=HYPERLINK("http://evil") <img src="http://127.0.0.1/x"/> & Co',
            "1042",
            "TRK-412",
            8.0,
            8.0,
            8.0,
            0.0,
            0.0,
            0.0,
            8.0,
            "sewer_premium_per_hr: 2h",
            "3.00",
            "WO-2026-0001",
        ]
    ]

    csv_text = "".join(render_csv_lines(headers, rows))
    assert "'=HYPERLINK" in csv_text

    # Wide PDF (14 columns) must render cleanly in landscape with XML-escaped paragraphs.
    pdf_bytes = render_pdf(
        title="Operator shift timesheet <script>x</script>",
        subtitle="From 2026-06-01 to 2026-06-30",
        headers=headers,
        rows=rows,
        tenant_name="Timmins & District <Water>",
        generated_at=datetime(2026, 6, 9, 12, 0, tzinfo=UTC),
    )
    assert pdf_bytes.startswith(b"%PDF-")
    assert len(pdf_bytes) > 500
