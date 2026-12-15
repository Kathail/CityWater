from __future__ import annotations

import re
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.work_order import VALID_CATEGORIES

ShiftPattern = Literal["day", "afternoon", "night", "on_call"]
_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_CODE_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")


def _validate_iso_date_str(val: str) -> str:
    if not _ISO_DATE_RE.match(val):
        raise ValueError(f"invalid ISO date {val!r}; expected YYYY-MM-DD")
    date.fromisoformat(val)
    return val


class CbaRulesRead(BaseModel):
    regular_start_hour: float
    regular_end_hour: float
    regular_days: list[int]
    daily_regular_hours: float
    call_in_min_hours: float
    ot_multiplier: float
    sunday_holiday_multiplier: float
    standby_flat_hours: float
    premiums: dict[str, float]
    statutory_holidays: list[str]
    timezone: str | None = None


class CbaRulesUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    regular_start_hour: float | None = Field(default=None, ge=0.0, lt=24.0)
    regular_end_hour: float | None = Field(default=None, gt=0.0, le=24.0)
    regular_days: list[int] | None = Field(default=None, max_length=7)
    daily_regular_hours: float | None = Field(default=None, gt=0.0, le=24.0)
    call_in_min_hours: float | None = Field(default=None, ge=0.0, le=12.0)
    ot_multiplier: float | None = Field(default=None, ge=1.0, le=5.0)
    sunday_holiday_multiplier: float | None = Field(default=None, ge=1.0, le=5.0)
    standby_flat_hours: float | None = Field(default=None, ge=0.0, le=24.0)
    premiums: dict[str, float] | None = None
    statutory_holidays: list[str] | None = Field(default=None, max_length=60)
    timezone: str | None = Field(default=None, max_length=64)

    @field_validator("regular_days")
    @classmethod
    def _validate_regular_days(cls, v: list[int] | None) -> list[int] | None:
        if v is None:
            return None
        for d in v:
            if not 0 <= d <= 6:
                raise ValueError("regular_days entries must be integers between 0 (Mon) and 6 (Sun)")
        return sorted(set(v))

    @field_validator("premiums")
    @classmethod
    def _validate_premiums(cls, v: dict[str, float] | None) -> dict[str, float] | None:
        if v is None:
            return None
        if len(v) > 32:
            raise ValueError("at most 32 premium codes allowed")
        cleaned: dict[str, float] = {}
        for k, rate in v.items():
            if not _CODE_RE.match(k):
                raise ValueError(f"invalid premium code {k!r}")
            if rate < 0 or rate > 500:
                raise ValueError(f"premium rate for {k!r} must be between 0 and 500")
            cleaned[k] = round(float(rate), 2)
        return cleaned

    @field_validator("statutory_holidays")
    @classmethod
    def _validate_holidays(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        return sorted({_validate_iso_date_str(item) for item in v})

    @field_validator("timezone")
    @classmethod
    def _validate_timezone(cls, v: str | None) -> str | None:
        if v is None or v == "":
            return None
        try:
            ZoneInfo(v)
        except ZoneInfoNotFoundError as e:
            raise ValueError(f"unknown IANA timezone {v!r}") from e
        return v

    @model_validator(mode="after")
    def _validate_window(self) -> CbaRulesUpdate:
        if (
            self.regular_start_hour is not None
            and self.regular_end_hour is not None
            and self.regular_end_hour <= self.regular_start_hour
        ):
            raise ValueError("regular_end_hour must be greater than regular_start_hour")
        return self


class ShiftProfileUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    assigned_vehicle: str | None = Field(default=None, max_length=64)
    home_crew_id: int | None = None
    default_labor_code: str | None = Field(default=None, max_length=64)
    shift_pattern: ShiftPattern | None = None
    spare_vehicle: str | None = Field(default=None, max_length=64)
    spare_vehicle_date: str | None = Field(default=None, max_length=10)

    @field_validator("spare_vehicle_date")
    @classmethod
    def _validate_spare_date(cls, v: str | None) -> str | None:
        if v is None or v == "":
            return None
        return _validate_iso_date_str(v)


class ShiftProfileRead(BaseModel):
    user_uid: str
    full_name: str
    employee_number: str | None = None
    assigned_vehicle: str | None = None
    home_crew_id: int | None = None
    home_crew_name: str | None = None
    default_labor_code: str | None = None
    shift_pattern: ShiftPattern = "day"
    spare_vehicle: str | None = None
    spare_vehicle_date: str | None = None
    active_vehicle: str | None = None
    using_spare_vehicle: bool = False


class MaterialPresetRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    code: str
    description: str
    unit: str | None = None
    default_qty: Decimal
    unit_cost: Decimal | None = None
    work_categories: list[str] = Field(default_factory=list)
    is_active: bool
    created_at: datetime
    updated_at: datetime


class MaterialPresetCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = Field(min_length=1, max_length=64)
    description: str = Field(min_length=1, max_length=255)
    unit: str | None = Field(default=None, max_length=32)
    default_qty: Decimal = Field(default=Decimal("1"), ge=0, le=Decimal("10000"))
    unit_cost: Decimal | None = Field(default=None, ge=0, le=Decimal("10000000"))
    work_categories: list[str] = Field(default_factory=list, max_length=20)
    is_active: bool = True

    @field_validator("code")
    @classmethod
    def _validate_code(cls, v: str) -> str:
        cleaned = v.strip()
        if not _CODE_RE.match(cleaned):
            raise ValueError("code must be 1-64 alphanumeric, underscore, dot, or hyphen characters")
        return cleaned

    @field_validator("work_categories")
    @classmethod
    def _validate_categories(cls, v: list[str]) -> list[str]:
        invalid = [c for c in v if c not in VALID_CATEGORIES]
        if invalid:
            raise ValueError(f"invalid work_categories: {', '.join(invalid)}")
        return sorted(set(v))


class MaterialPresetUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str | None = Field(default=None, min_length=1, max_length=64)
    description: str | None = Field(default=None, min_length=1, max_length=255)
    unit: str | None = Field(default=None, max_length=32)
    default_qty: Decimal | None = Field(default=None, ge=0, le=Decimal("10000"))
    unit_cost: Decimal | None = Field(default=None, ge=0, le=Decimal("10000000"))
    work_categories: list[str] | None = Field(default=None, max_length=20)
    is_active: bool | None = None

    @field_validator("code")
    @classmethod
    def _validate_code(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        if not _CODE_RE.match(cleaned):
            raise ValueError("code must be 1-64 alphanumeric, underscore, dot, or hyphen characters")
        return cleaned

    @field_validator("work_categories")
    @classmethod
    def _validate_categories(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        invalid = [c for c in v if c not in VALID_CATEGORIES]
        if invalid:
            raise ValueError(f"invalid work_categories: {', '.join(invalid)}")
        return sorted(set(v))


class WoAssetQuickComplete(BaseModel):
    model_config = ConfigDict(extra="forbid")

    notes: str | None = Field(default=None, max_length=2000)
    task_data: dict[str, Any] | None = None
    preset_codes: list[str] = Field(default_factory=list, max_length=50)
    preset_quantities: dict[str, Decimal] = Field(default_factory=dict)

    @field_validator("preset_quantities")
    @classmethod
    def _validate_quantities(cls, v: dict[str, Decimal]) -> dict[str, Decimal]:
        for code, qty in v.items():
            if qty < 0 or qty > Decimal("10000"):
                raise ValueError(f"quantity for preset {code!r} must be between 0 and 10000")
        return v
