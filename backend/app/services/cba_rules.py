"""Per-tenant Collective Bargaining Agreement (CBA) shift pay rules engine.

Pure, deterministic pay calculator tailored to Northern Ontario municipal
water/wastewater operations (e.g. CUPE municipal collective agreements):

- Regular shift window (e.g. 07:00-15:30 Mon-Fri, capped at `daily_regular_hours`)
- After-hours & Saturday overtime at `ot_multiplier` (default 1.5x)
- Sunday & statutory holiday overtime at `sunday_holiday_multiplier` (default 2.0x)
- Emergency / after-hours call-in minimum guarantee (`call_in_min_hours`, default 3.0h)
- Standby flat-hour allowance (`standby_flat_hours`, default 2.0h per standby shift)
- Configurable hourly job premiums (`sewer_premium_per_hr`, `confined_space_per_hr`,
  `lead_hand_per_hr`, plus any custom tenant premium keys)
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from itertools import pairwise
from typing import Any
from zoneinfo import ZoneInfo

DEFAULT_PREMIUMS: dict[str, float] = {
    "sewer_premium_per_hr": 1.50,
    "confined_space_per_hr": 2.00,
    "lead_hand_per_hr": 1.75,
}

# Friendly short aliases accepted in entry `premium_codes` that map onto the
# canonical Northern Ontario CBA premium keys when present in `rules.premiums`.
_PREMIUM_ALIASES: dict[str, str] = {
    "sewer": "sewer_premium_per_hr",
    "sewer_premium": "sewer_premium_per_hr",
    "confined_space": "confined_space_per_hr",
    "confined": "confined_space_per_hr",
    "lead_hand": "lead_hand_per_hr",
    "lead": "lead_hand_per_hr",
}


def _easter_sunday(year: int) -> date:
    """Anonymous Gregorian algorithm (Meeus/Jones/Butcher) for Easter Sunday."""
    a = year % 19
    b = year // 100
    c = year % 100
    d = b // 4
    e = b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i = c // 4
    k = c % 4
    ell = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * ell) // 451
    month = (h + ell - 7 * m + 114) // 31
    day = ((h + ell - 7 * m + 114) % 31) + 1
    return date(year, month, day)


def _nth_weekday_of_month(year: int, month: int, weekday: int, n: int) -> date:
    """Return the n-th occurrence (1-indexed) of `weekday` (Mon=0..Sun=6) in month."""
    first = date(year, month, 1)
    offset = (weekday - first.weekday()) % 7
    return first + timedelta(days=offset + (n - 1) * 7)


def _victoria_day(year: int) -> date:
    """Last Monday preceding May 25 (Canada / Ontario Victoria Day)."""
    may_24 = date(year, 5, 24)
    offset = (may_24.weekday() - 0) % 7
    return may_24 - timedelta(days=offset)


def default_ontario_stat_holidays(year: int) -> list[str]:
    """Return sorted ISO dates for Ontario municipal statutory holidays in `year`.

    Includes the 9 Ontario ESA statutory holidays plus the August Civic Holiday
    (standard in Northern Ontario municipal CBAs).
    """
    good_friday = _easter_sunday(year) - timedelta(days=2)
    holidays = [
        date(year, 1, 1),  # New Year's Day
        _nth_weekday_of_month(year, 2, 0, 3),  # Family Day (3rd Monday in Feb)
        good_friday,  # Good Friday
        _victoria_day(year),  # Victoria Day (Monday before May 25)
        date(year, 7, 1),  # Canada Day
        _nth_weekday_of_month(year, 8, 0, 1),  # Civic Holiday (1st Monday in Aug)
        _nth_weekday_of_month(year, 9, 0, 1),  # Labour Day (1st Monday in Sep)
        _nth_weekday_of_month(year, 10, 0, 2),  # Thanksgiving (2nd Monday in Oct)
        date(year, 12, 25),  # Christmas Day
        date(year, 12, 26),  # Boxing Day
    ]
    return sorted(d.isoformat() for d in holidays)


@dataclass(frozen=True)
class CbaRules:
    """Resolved Collective Bargaining Agreement pay rules for a tenant."""

    regular_start_hour: float = 7.0
    regular_end_hour: float = 15.5
    regular_days: tuple[int, ...] = (0, 1, 2, 3, 4)
    daily_regular_hours: float = 8.0
    call_in_min_hours: float = 3.0
    ot_multiplier: float = 1.5
    sunday_holiday_multiplier: float = 2.0
    standby_flat_hours: float = 2.0
    premiums: dict[str, float] = field(default_factory=lambda: dict(DEFAULT_PREMIUMS))
    statutory_holidays: tuple[str, ...] = field(
        default_factory=lambda: tuple(default_ontario_stat_holidays(datetime.now(UTC).year))
    )
    timezone: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "regular_start_hour": self.regular_start_hour,
            "regular_end_hour": self.regular_end_hour,
            "regular_days": list(self.regular_days),
            "daily_regular_hours": self.daily_regular_hours,
            "call_in_min_hours": self.call_in_min_hours,
            "ot_multiplier": self.ot_multiplier,
            "sunday_holiday_multiplier": self.sunday_holiday_multiplier,
            "standby_flat_hours": self.standby_flat_hours,
            "premiums": dict(self.premiums),
            "statutory_holidays": list(self.statutory_holidays),
            "timezone": self.timezone,
        }


def default_cba_rules(year: int | None = None) -> CbaRules:
    """Northern Ontario municipal CBA defaults for the given (or current) year."""
    target_year = year if year is not None else datetime.now(UTC).year
    return CbaRules(
        regular_start_hour=7.0,
        regular_end_hour=15.5,
        regular_days=(0, 1, 2, 3, 4),
        daily_regular_hours=8.0,
        call_in_min_hours=3.0,
        ot_multiplier=1.5,
        sunday_holiday_multiplier=2.0,
        standby_flat_hours=2.0,
        premiums=dict(DEFAULT_PREMIUMS),
        statutory_holidays=tuple(default_ontario_stat_holidays(target_year)),
        timezone=None,
    )


def resolve_cba_rules(
    tenant_settings: Mapping[str, Any] | None = None,
    *,
    year: int | None = None,
) -> CbaRules:
    """Merge persisted `tenant.settings["cba_rules"]` over Northern Ontario defaults."""
    base = default_cba_rules(year=year)
    raw = (tenant_settings or {}).get("cba_rules")
    if not isinstance(raw, Mapping):
        return base

    premiums = dict(base.premiums)
    if isinstance(raw.get("premiums"), Mapping):
        premiums = {str(k): float(v) for k, v in raw["premiums"].items()}

    regular_days = base.regular_days
    if isinstance(raw.get("regular_days"), list | tuple):
        regular_days = tuple(sorted({int(d) for d in raw["regular_days"] if 0 <= int(d) <= 6}))

    stat_holidays = base.statutory_holidays
    if isinstance(raw.get("statutory_holidays"), list | tuple):
        stat_holidays = tuple(sorted({str(d) for d in raw["statutory_holidays"]}))

    tz = raw.get("timezone", base.timezone)
    if tz is not None and not isinstance(tz, str):
        tz = None

    return CbaRules(
        regular_start_hour=float(raw.get("regular_start_hour", base.regular_start_hour)),
        regular_end_hour=float(raw.get("regular_end_hour", base.regular_end_hour)),
        regular_days=regular_days,
        daily_regular_hours=float(raw.get("daily_regular_hours", base.daily_regular_hours)),
        call_in_min_hours=float(raw.get("call_in_min_hours", base.call_in_min_hours)),
        ot_multiplier=float(raw.get("ot_multiplier", base.ot_multiplier)),
        sunday_holiday_multiplier=float(raw.get("sunday_holiday_multiplier", base.sunday_holiday_multiplier)),
        standby_flat_hours=float(raw.get("standby_flat_hours", base.standby_flat_hours)),
        premiums=premiums,
        statutory_holidays=stat_holidays,
        timezone=tz,
    )


@dataclass(frozen=True)
class ShiftEntry:
    """Single logged time slice within a shift or pay period."""

    started_at: datetime
    ended_at: datetime
    hours_decimal: float | Decimal | None = None
    is_call_in: bool = False
    is_standby: bool = False
    premium_codes: tuple[str, ...] = ()


@dataclass(frozen=True)
class ShiftPayBreakdown:
    """Calculated CBA pay hours and premium summary."""

    actual_hours: float
    regular_hours: float
    ot_1_5x_hours: float
    ot_2_0x_hours: float
    call_in_top_up_hours: float
    standby_hours: float
    premium_hours_by_code: dict[str, float]
    premium_dollars_by_code: dict[str, float]
    total_premium_dollars: float
    total_payable_hours: float

    def to_dict(self) -> dict[str, Any]:
        return {
            "actual_hours": self.actual_hours,
            "regular_hours": self.regular_hours,
            "ot_1_5x_hours": self.ot_1_5x_hours,
            "ot_2_0x_hours": self.ot_2_0x_hours,
            "call_in_top_up_hours": self.call_in_top_up_hours,
            "standby_hours": self.standby_hours,
            "premium_hours_by_code": dict(self.premium_hours_by_code),
            "premium_dollars_by_code": dict(self.premium_dollars_by_code),
            "total_premium_dollars": self.total_premium_dollars,
            "total_payable_hours": self.total_payable_hours,
        }


def _coerce_entry(raw: ShiftEntry | Mapping[str, Any]) -> ShiftEntry:
    if isinstance(raw, ShiftEntry):
        return raw
    started = raw["started_at"]
    ended = raw["ended_at"]
    if isinstance(started, str):
        started = datetime.fromisoformat(started)
    if isinstance(ended, str):
        ended = datetime.fromisoformat(ended)
    codes_raw = raw.get("premium_codes") or ()
    codes = tuple(str(c) for c in codes_raw)
    return ShiftEntry(
        started_at=started,
        ended_at=ended,
        hours_decimal=raw.get("hours_decimal"),
        is_call_in=bool(raw.get("is_call_in", False)),
        is_standby=bool(raw.get("is_standby", False)),
        premium_codes=codes,
    )


def _coerce_rules(rules: CbaRules | Mapping[str, Any] | None) -> CbaRules:
    if rules is None:
        return default_cba_rules()
    if isinstance(rules, CbaRules):
        return rules
    return resolve_cba_rules({"cba_rules": dict(rules)})


def _to_local(dt: datetime, tz: ZoneInfo | None) -> datetime:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    if tz is not None:
        return dt.astimezone(tz)
    return dt


def _hour_to_dt(day: date, hour_float: float, tzinfo: Any) -> datetime:
    """Convert fractional hour (e.g. 15.5 -> 15:30) on `day` to datetime."""
    if hour_float >= 24.0:
        return datetime.combine(day + timedelta(days=1), time(0, 0), tzinfo=tzinfo)
    total_seconds = round(hour_float * 3600)
    hours, rem = divmod(total_seconds, 3600)
    minutes, seconds = divmod(rem, 60)
    return datetime.combine(day, time(hours, minutes, seconds), tzinfo=tzinfo)


def _split_day_segments(start: datetime, end: datetime, rules: CbaRules) -> list[tuple[date, datetime, datetime, bool]]:
    """Split [start, end) at midnights and regular shift window edges.

    Returns tuples of `(local_date, seg_start, seg_end, in_regular_window)`.
    """
    segments: list[tuple[date, datetime, datetime, bool]] = []
    cursor = start
    while cursor < end:
        day = cursor.date()
        tzinfo = cursor.tzinfo
        next_midnight = datetime.combine(day + timedelta(days=1), time(0, 0), tzinfo=tzinfo)
        day_end = min(end, next_midnight)

        win_start = _hour_to_dt(day, rules.regular_start_hour, tzinfo)
        win_end = _hour_to_dt(day, rules.regular_end_hour, tzinfo)

        # Build sorted boundary cut points inside [cursor, day_end]
        points = [cursor, day_end]
        for pt in (win_start, win_end):
            if cursor < pt < day_end:
                points.append(pt)
        points.sort()

        for a, b in pairwise(points):
            if b <= a:
                continue
            in_window = a >= win_start and b <= win_end
            segments.append((day, a, b, in_window))

        cursor = day_end
    return segments


def _resolve_premium_code(code: str, premiums: Mapping[str, float]) -> str | None:
    if code in premiums:
        return code
    alias = _PREMIUM_ALIASES.get(code.lower())
    if alias and alias in premiums:
        return alias
    return None


def calculate_shift_pay(
    entries: Iterable[ShiftEntry | Mapping[str, Any]],
    rules: CbaRules | Mapping[str, Any] | None = None,
) -> ShiftPayBreakdown:
    """Calculate CBA shift pay breakdown for one or more time entries.

    Pure function with zero database or Flask dependencies.
    """
    resolved = _coerce_rules(rules)
    tz = ZoneInfo(resolved.timezone) if resolved.timezone else None
    stat_holidays = set(resolved.statutory_holidays)
    regular_days = set(resolved.regular_days)

    parsed_entries = sorted(
        (_coerce_entry(e) for e in entries),
        key=lambda e: _to_local(e.started_at, tz),
    )

    actual_total = 0.0
    regular_total = 0.0
    ot_1_5_total = 0.0
    ot_2_0_total = 0.0
    call_in_top_up_1_5 = 0.0
    call_in_top_up_2_0 = 0.0
    standby_total = 0.0
    premium_hours: dict[str, float] = {}
    daily_regular_used: dict[date, float] = {}

    for entry in parsed_entries:
        start = _to_local(entry.started_at, tz)
        end = _to_local(entry.ended_at, tz)

        if entry.is_standby:
            standby_total += resolved.standby_flat_hours

        if end <= start:
            # Handle zero-duration standby entries cleanly without counting work hours.
            if entry.hours_decimal is not None and float(entry.hours_decimal) > 0 and not entry.is_standby:
                end = start + timedelta(hours=float(entry.hours_decimal))
            else:
                continue

        entry_hours = (end - start).total_seconds() / 3600.0
        actual_total += entry_hours

        for seg_day, seg_start, seg_end, in_window in _split_day_segments(start, end, resolved):
            seg_hours = (seg_end - seg_start).total_seconds() / 3600.0
            is_holiday_or_sunday = seg_day.isoformat() in stat_holidays or seg_day.weekday() == 6

            if is_holiday_or_sunday:
                ot_2_0_total += seg_hours
            elif seg_day.weekday() not in regular_days:
                ot_1_5_total += seg_hours
            elif in_window:
                used = daily_regular_used.get(seg_day, 0.0)
                remaining_reg = max(0.0, resolved.daily_regular_hours - used)
                reg_slice = min(seg_hours, remaining_reg)
                ot_slice = seg_hours - reg_slice
                regular_total += reg_slice
                ot_1_5_total += ot_slice
                daily_regular_used[seg_day] = used + reg_slice
            else:
                ot_1_5_total += seg_hours

        if entry.is_call_in and resolved.call_in_min_hours > 0 and entry_hours < resolved.call_in_min_hours:
            top_up = resolved.call_in_min_hours - entry_hours
            start_day = start.date()
            if start_day.isoformat() in stat_holidays or start_day.weekday() == 6:
                call_in_top_up_2_0 += top_up
            else:
                call_in_top_up_1_5 += top_up

        seen_codes: set[str] = set()
        for raw_code in entry.premium_codes:
            canonical = _resolve_premium_code(raw_code, resolved.premiums)
            if canonical and canonical not in seen_codes:
                seen_codes.add(canonical)
                premium_hours[canonical] = premium_hours.get(canonical, 0.0) + entry_hours

    call_in_top_up_total = call_in_top_up_1_5 + call_in_top_up_2_0
    total_payable = (
        regular_total
        + (ot_1_5_total + call_in_top_up_1_5) * resolved.ot_multiplier
        + (ot_2_0_total + call_in_top_up_2_0) * resolved.sunday_holiday_multiplier
        + standby_total
    )

    rounded_premium_hours = {k: round(v, 2) for k, v in sorted(premium_hours.items())}
    premium_dollars = {k: round(hours * resolved.premiums.get(k, 0.0), 2) for k, hours in rounded_premium_hours.items()}
    total_premium_dollars = round(sum(premium_dollars.values()), 2)

    return ShiftPayBreakdown(
        actual_hours=round(actual_total, 2),
        regular_hours=round(regular_total, 2),
        ot_1_5x_hours=round(ot_1_5_total, 2),
        ot_2_0x_hours=round(ot_2_0_total, 2),
        call_in_top_up_hours=round(call_in_top_up_total, 2),
        standby_hours=round(standby_total, 2),
        premium_hours_by_code=rounded_premium_hours,
        premium_dollars_by_code=premium_dollars,
        total_premium_dollars=total_premium_dollars,
        total_payable_hours=round(total_payable, 2),
    )
