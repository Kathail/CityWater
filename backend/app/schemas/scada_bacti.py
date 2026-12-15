"""Pydantic v2 schemas for read-only SCADA/AMI telemetry and O. Reg. 170/03 bacti checklists."""

from __future__ import annotations

import math
from datetime import datetime
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ScadaPointType = Literal[
    "zone_pressure",
    "reservoir_level",
    "tank_level",
    "booster_pump",
    "lift_station_wet_well",
]
ScadaPointStatus = Literal["normal", "warning", "alarm"]
ScadaAlarmSeverity = Literal["warning", "alarm", "critical"]
BactiCategory = Literal["cat_1", "cat_2"]
BactiSampleResult = Literal["pending", "clear", "positive"]


class ScadaWebhookSecretRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scada_auto_intake: bool | None = None


class ScadaAlarmIngest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dedup_key: str | None = Field(default=None, min_length=1, max_length=128)
    severity: ScadaAlarmSeverity | None = None
    message: str | None = Field(default=None, min_length=1, max_length=2000)


class ScadaPointIngest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    point_key: str = Field(min_length=1, max_length=96)
    label: str = Field(min_length=1, max_length=160)
    point_type: ScadaPointType
    value: Decimal = Field(ge=Decimal("-999999999.999"), le=Decimal("999999999.999"))
    unit: str = Field(min_length=1, max_length=24)
    status: ScadaPointStatus = "normal"
    asset_uid: str | None = Field(default=None, min_length=1, max_length=128)
    asset_id: int | None = None
    service_area_id: int | None = None
    service_area_code: str | None = Field(default=None, min_length=1, max_length=128)
    lat: float | None = None
    lng: float | None = None
    observed_at: datetime | None = None
    meta: dict[str, Any] = Field(default_factory=dict)
    alarm: ScadaAlarmIngest | None = None
    dedup_key: str | None = Field(default=None, min_length=1, max_length=128)
    severity: ScadaAlarmSeverity | None = None
    message: str | None = Field(default=None, min_length=1, max_length=2000)

    @field_validator("point_key", "label", "unit")
    @classmethod
    def _strip_required(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("value must not be blank")
        return cleaned

    @field_validator("value")
    @classmethod
    def _check_finite_decimal(cls, v: Decimal) -> Decimal:
        if not v.is_finite():
            raise ValueError("value must be finite")
        return v

    @field_validator("lat")
    @classmethod
    def _check_lat(cls, v: float | None) -> float | None:
        if v is None:
            return None
        if not math.isfinite(v) or not (-90.0 <= v <= 90.0):
            raise ValueError("lat must be between -90 and 90")
        return v

    @field_validator("lng")
    @classmethod
    def _check_lng(cls, v: float | None) -> float | None:
        if v is None:
            return None
        if not math.isfinite(v) or not (-180.0 <= v <= 180.0):
            raise ValueError("lng must be between -180 and 180")
        return v

    @model_validator(mode="after")
    def _check_coords_pair(self) -> ScadaPointIngest:
        if (self.lat is None) != (self.lng is None):
            raise ValueError("both lat and lng must be provided together")
        return self


class ScadaIngestBatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    points: list[ScadaPointIngest] = Field(min_length=1, max_length=200)


class BactiChecklistCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    wo_number: str | None = Field(default=None, min_length=1, max_length=32)
    work_order_id: int | None = None
    report_number: str | None = Field(default=None, min_length=1, max_length=32)
    incident_report_id: int | None = None
    asset_uid: str | None = Field(default=None, min_length=1, max_length=128)
    asset_id: int | None = None
    category: BactiCategory = "cat_2"
    break_repaired_at: datetime | None = None


class BactiChecklistUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    break_repaired_at: datetime | None = None
    sample_1_collected_at: datetime | None = None
    sample_1_result: BactiSampleResult | None = None
    sample_1_lab_ref: str | None = Field(default=None, max_length=64)
    sample_2_collected_at: datetime | None = None
    sample_2_result: BactiSampleResult | None = None
    sample_2_lab_ref: str | None = Field(default=None, max_length=64)

    @model_validator(mode="after")
    def _require_any_field(self) -> BactiChecklistUpdate:
        if not self.model_fields_set:
            raise ValueError("at least one updatable field is required")
        return self


class BactiOroClearRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    oro_notes: str | None = Field(default=None, max_length=2000)
    cleared_at: datetime | None = None
