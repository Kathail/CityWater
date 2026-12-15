from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class WatermainBreakCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    wo_number: str | None = Field(default=None, max_length=32)
    asset_uid: str | None = Field(default=None, max_length=128)
    occurred_at: datetime | None = None
    mecp_category: Literal["cat_1", "cat_2"] | None = None
    break_type: str | None = Field(default=None, max_length=64)
    depressurization_occurred: bool | None = None
    boil_water_advisory: bool | None = None
    excavation_depth_m: float | None = Field(default=None, ge=0, le=50)
    pipe_material: str | None = Field(default=None, max_length=64)
    pipe_diameter_mm: int | None = Field(default=None, ge=1, le=5000)
    repair_method: str | None = Field(default=None, max_length=128)
    chlorine_residual_mg_l: float | None = Field(default=None, ge=0, le=100)
    disinfection_method: str | None = Field(default=None, max_length=128)
    notes: str | None = Field(default=None, max_length=4000)
    finalize: bool = False


class WatermainBreakUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    occurred_at: datetime | None = None
    mecp_category: Literal["cat_1", "cat_2"] | None = None
    break_type: str | None = Field(default=None, max_length=64)
    depressurization_occurred: bool | None = None
    boil_water_advisory: bool | None = None
    excavation_depth_m: float | None = Field(default=None, ge=0, le=50)
    pipe_material: str | None = Field(default=None, max_length=64)
    pipe_diameter_mm: int | None = Field(default=None, ge=1, le=5000)
    repair_method: str | None = Field(default=None, max_length=128)
    chlorine_residual_mg_l: float | None = Field(default=None, ge=0, le=100)
    disinfection_method: str | None = Field(default=None, max_length=128)
    notes: str | None = Field(default=None, max_length=4000)


class SewerBackupCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    wo_number: str | None = Field(default=None, max_length=32)
    asset_uid: str | None = Field(default=None, max_length=128)
    occurred_at: datetime | None = None
    responsibility: Literal["municipal_main", "private_lateral", "undetermined"] | None = None
    blockage_cause: str | None = Field(default=None, max_length=128)
    jetting_passes: int | None = Field(default=None, ge=0, le=100)
    vac_loads: float | None = Field(default=None, ge=0, le=100)
    basement_flooding_reported: bool | None = None
    cleanout_accessible: bool | None = None
    notes: str | None = Field(default=None, max_length=4000)
    finalize: bool = False


class SewerBackupUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    occurred_at: datetime | None = None
    responsibility: Literal["municipal_main", "private_lateral", "undetermined"] | None = None
    blockage_cause: str | None = Field(default=None, max_length=128)
    jetting_passes: int | None = Field(default=None, ge=0, le=100)
    vac_loads: float | None = Field(default=None, ge=0, le=100)
    basement_flooding_reported: bool | None = None
    cleanout_accessible: bool | None = None
    notes: str | None = Field(default=None, max_length=4000)


class SpawnCctvRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    priority: Literal["low", "normal", "high", "emergency"] = "high"
    assigned_to: int | None = None
    crew_id: int | None = None
    scheduled_for: datetime | None = None
    due_by: datetime | None = None
    notes: str | None = Field(default=None, max_length=2000)


class LocateRequestCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: str | None = Field(default=None, max_length=128)
    ticket_number: str | None = Field(default=None, max_length=64)
    locate_priority: Literal["emergency", "standard"] | None = None
    dig_type: str | None = Field(default=None, max_length=128)
    estimated_depth_m: float | None = Field(default=None, ge=0, le=50)
    excavation_extent: str | None = Field(default=None, max_length=256)
    municipality: str | None = Field(default=None, max_length=128)
    street_address: str | None = Field(default=None, max_length=256)
    cross_streets: list[str] | None = Field(default=None, max_length=4)
    caller_name: str | None = Field(default=None, max_length=128)
    caller_phone: str | None = Field(default=None, max_length=64)
    notes: str | None = Field(default=None, max_length=4000)
    expires_at: datetime | None = None
    link_to_wo_gate: bool = True
    finalize: bool = False


class DoorHangerPacketCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    asset_uid: str | None = Field(default=None, max_length=128)
    wo_number: str | None = Field(default=None, max_length=32)
    boil_water_advisory: bool = False
    estimated_restoration_hours: float | None = Field(default=None, ge=0, le=240)
    crew_notes: str | None = Field(default=None, max_length=2000)
    save_snapshot: bool = True
    finalize: bool = False
