"""Pydantic v2 request/response schemas for the Maintenance Planner Workspace."""

from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

RegulatoryFramework = Literal["MECP", "AWWA", "O. Reg. 170/03", "O. Reg. 588/17", "internal"]
WorkCategory = Literal[
    "main_break",
    "flushing",
    "valve_exercise",
    "cleaning",
    "inspection",
    "investigation",
    "repair",
    "install",
    "other",
]
WorkPriority = Literal["low", "normal", "high", "emergency"]

BacklogSourceType = Literal["seized_valve", "frozen_service", "pacp_defect", "deferred_pm", "manual"]
BacklogSeverity = Literal["low", "medium", "high", "critical"]
BacklogStatus = Literal["open", "deferred", "scheduled", "resolved"]

ProgramType = Literal["pacp_cctv", "manhole_condition", "hydrant_flow", "valve_exercise", "custom"]
ProgramStatus = Literal["planned", "active", "completed"]

ClusterStatusFilter = Literal["overdue", "due_this_quarter", "all"]


def _ensure_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt


# ---------------------------------------------------------------------------
# 1. PM Rule Schemas
# ---------------------------------------------------------------------------


class PmRuleCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=160)
    class_code: str = Field(min_length=1, max_length=32)
    attr_match: dict[str, Any] = Field(default_factory=dict)
    interval_days: int = Field(gt=0, le=36500)
    regulatory_framework: RegulatoryFramework | None = None
    work_category: WorkCategory = "flushing"
    priority: WorkPriority = "normal"
    estimated_hours: Decimal = Field(default=Decimal("1.00"), gt=0, le=1000)
    is_active: bool = True
    notes: str | None = Field(default=None, max_length=4000)

    @field_validator("name", "class_code")
    @classmethod
    def _strip_required(cls, v: str) -> str:
        s = v.strip()
        if not s:
            raise ValueError("must not be blank")
        return s


class PmRuleUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=160)
    class_code: str | None = Field(default=None, min_length=1, max_length=32)
    attr_match: dict[str, Any] | None = None
    interval_days: int | None = Field(default=None, gt=0, le=36500)
    regulatory_framework: RegulatoryFramework | None = None
    work_category: WorkCategory | None = None
    priority: WorkPriority | None = None
    estimated_hours: Decimal | None = Field(default=None, gt=0, le=1000)
    is_active: bool | None = None
    notes: str | None = Field(default=None, max_length=4000)

    @field_validator("name", "class_code")
    @classmethod
    def _strip_optional(cls, v: str | None) -> str | None:
        if v is None:
            return None
        s = v.strip()
        if not s:
            raise ValueError("must not be blank")
        return s


# ---------------------------------------------------------------------------
# 3. Spatial Batch Route Clustering Schemas
# ---------------------------------------------------------------------------


class ClusterPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    class_code: str | None = Field(default=None, max_length=32)
    regulatory_framework: RegulatoryFramework | None = None
    status_filter: ClusterStatusFilter = "overdue"
    max_stops_per_route: int = Field(default=15, ge=1, le=200)
    max_radius_m: float = Field(default=1200.0, gt=0, le=50000.0)


class ClusterCommitItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=200)
    asset_ids: list[int] | None = Field(default=None, min_length=1, max_length=200)
    asset_uids: list[str] | None = Field(default=None, min_length=1, max_length=200)
    work_category: WorkCategory = "flushing"
    priority: WorkPriority = "normal"
    scheduled_for: datetime | None = None
    due_by: datetime | None = None
    crew_id: int | None = None
    assigned_to: int | None = None
    estimated_hours: Decimal | None = Field(default=None, gt=0, le=1000)
    notes: str | None = Field(default=None, max_length=4000)

    @field_validator("scheduled_for", "due_by")
    @classmethod
    def _normalize_dt(cls, v: datetime | None) -> datetime | None:
        return _ensure_utc(v)

    @model_validator(mode="after")
    def _require_assets(self) -> ClusterCommitItem:
        if not self.asset_ids and not self.asset_uids:
            raise ValueError("either asset_ids or asset_uids must be provided")
        return self


class ClusterCommitRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    clusters: list[ClusterCommitItem] = Field(min_length=1, max_length=50)
    scheduled_for: datetime | None = None
    due_by: datetime | None = None
    crew_id: int | None = None
    assigned_to: int | None = None

    @field_validator("scheduled_for", "due_by")
    @classmethod
    def _normalize_dt(cls, v: datetime | None) -> datetime | None:
        return _ensure_utc(v)


# ---------------------------------------------------------------------------
# 4. Planner Backlog Schemas
# ---------------------------------------------------------------------------


class BacklogItemCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source_type: BacklogSourceType = "manual"
    asset_id: int | None = None
    asset_uid: str | None = Field(default=None, max_length=64)
    inspection_id: int | None = None
    title: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=4000)
    severity: BacklogSeverity = "medium"
    status: Literal["open", "deferred"] = "open"
    estimated_hours: Decimal = Field(default=Decimal("2.00"), gt=0, le=1000)
    deferred_until: date | None = None
    deferral_reason: str | None = Field(default=None, max_length=2000)
    detected_at: datetime | None = None

    @field_validator("title")
    @classmethod
    def _strip_title(cls, v: str) -> str:
        s = v.strip()
        if not s:
            raise ValueError("title must not be blank")
        return s

    @field_validator("detected_at")
    @classmethod
    def _normalize_dt(cls, v: datetime | None) -> datetime | None:
        return _ensure_utc(v)


class BacklogItemUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=4000)
    severity: BacklogSeverity | None = None
    status: BacklogStatus | None = None
    estimated_hours: Decimal | None = Field(default=None, gt=0, le=1000)
    deferred_until: date | None = None
    deferral_reason: str | None = Field(default=None, max_length=2000)

    @field_validator("title")
    @classmethod
    def _strip_title(cls, v: str | None) -> str | None:
        if v is None:
            return None
        s = v.strip()
        if not s:
            raise ValueError("title must not be blank")
        return s


class BacklogConvertWoRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=200)
    work_category: WorkCategory | None = None
    priority: WorkPriority | None = None
    scheduled_for: datetime | None = None
    due_by: datetime | None = None
    crew_id: int | None = None
    assigned_to: int | None = None
    notes: str | None = Field(default=None, max_length=4000)

    @field_validator("scheduled_for", "due_by")
    @classmethod
    def _normalize_dt(cls, v: datetime | None) -> datetime | None:
        return _ensure_utc(v)


# ---------------------------------------------------------------------------
# 6. Multi-Year Inspection Program Schemas
# ---------------------------------------------------------------------------


class InspectionProgramCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=160)
    program_type: ProgramType
    start_year: int = Field(ge=2000, le=2100)
    end_year: int = Field(ge=2000, le=2100)
    cycle_years: int = Field(default=5, ge=1, le=50)
    target_class_codes: list[str] | None = None
    service_area_ids: list[int] = Field(default_factory=list)
    annual_budget: Decimal | None = Field(default=None, ge=0, le=Decimal("9999999999.99"))
    status: ProgramStatus = "active"
    notes: str | None = Field(default=None, max_length=4000)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str) -> str:
        s = v.strip()
        if not s:
            raise ValueError("name must not be blank")
        return s

    @model_validator(mode="after")
    def _validate_years(self) -> InspectionProgramCreate:
        if self.end_year < self.start_year:
            raise ValueError("end_year must be >= start_year")
        return self


class InspectionProgramUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=160)
    program_type: ProgramType | None = None
    start_year: int | None = Field(default=None, ge=2000, le=2100)
    end_year: int | None = Field(default=None, ge=2000, le=2100)
    cycle_years: int | None = Field(default=None, ge=1, le=50)
    target_class_codes: list[str] | None = None
    service_area_ids: list[int] | None = None
    annual_budget: Decimal | None = Field(default=None, ge=0, le=Decimal("9999999999.99"))
    status: ProgramStatus | None = None
    notes: str | None = Field(default=None, max_length=4000)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        s = v.strip()
        if not s:
            raise ValueError("name must not be blank")
        return s
