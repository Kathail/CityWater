"""Pydantic v2 schemas for hydrant bagging and O. Reg. 170/03 water quality readings."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class HydrantBagRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(default="Out of service", min_length=1, max_length=500)
    fire_dept_notified: bool = True
    fire_dept_notified_at: datetime | None = None
    fire_dept_contact: str | None = Field(default=None, max_length=200)
    fire_dept_reference: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=2000)


class HydrantUnbagRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fire_dept_notified: bool = True
    fire_dept_return_notified_at: datetime | None = None
    fire_dept_contact: str | None = Field(default=None, max_length=200)
    fire_dept_reference: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=2000)


class WaterQualityReadingCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    asset_uid: str | None = Field(default=None, min_length=1, max_length=128)
    work_order_id: int | None = None
    wo_number: str | None = Field(default=None, min_length=1, max_length=32)
    sampled_at: datetime | None = None
    free_chlorine_mg_l: Decimal | None = Field(default=None, ge=Decimal("0"), le=Decimal("20"))
    total_chlorine_mg_l: Decimal | None = Field(default=None, ge=Decimal("0"), le=Decimal("20"))
    turbidity_ntu: Decimal | None = Field(default=None, ge=Decimal("0"), le=Decimal("1000"))
    temperature_c: Decimal | None = Field(default=None, ge=Decimal("-10"), le=Decimal("60"))
    flush_duration_min: int | None = Field(default=None, ge=0, le=1440)
    notes: str | None = Field(default=None, max_length=2000)

    @model_validator(mode="after")
    def _require_at_least_one_metric(self) -> WaterQualityReadingCreate:
        if (
            self.free_chlorine_mg_l is None
            and self.total_chlorine_mg_l is None
            and self.turbidity_ntu is None
            and self.temperature_c is None
        ):
            raise ValueError(
                "at least one measurement (free_chlorine_mg_l, total_chlorine_mg_l, "
                "turbidity_ntu, or temperature_c) is required"
            )
        return self


class OroReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    oro_notes: str | None = Field(default=None, max_length=2000)
    reviewed_at: datetime | None = None
