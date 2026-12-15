from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from geojson_pydantic import Point
from pydantic import BaseModel, ConfigDict, EmailStr, Field

SrCategory = Literal[
    "low_pressure",
    "no_water",
    "sewer_backup",
    "flooding",
    "odour",
    "damaged_asset",
    "discoloured_water",
    "water_quality",
    "other",
]
SrDomain = Literal["water", "sewer", "storm"]
SrStatus = Literal["new", "triaged", "dispatched", "closed", "duplicate"]
SrPriority = Literal["low", "normal", "high", "emergency"]
SrClosureReason = Literal["resolved", "duplicate", "no_action", "false_alarm", "deferred"]


class ServiceRequestRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    sr_number: str
    category: SrCategory
    domain: SrDomain
    status: SrStatus
    priority: SrPriority
    reported_at: datetime
    caller_name: str | None = None
    caller_phone: str | None = None
    caller_email: str | None = None
    reported_address: str | None = None
    location: dict[str, Any] | None = None
    description: str | None = None
    address_override: str | None = None
    asset_id: int | None = None
    asset_uid: str | None = None
    intake_user_id: int | None = None
    work_order_id: int | None = None
    work_order_number: str | None = None
    closed_at: datetime | None = None
    closure_notes: str | None = None
    closure_reason: SrClosureReason | None = None
    duplicate_of_sr_number: str | None = None
    attrs: dict[str, Any] = Field(default_factory=dict)
    task_definition_code: str | None = None
    task_data: dict[str, Any] = Field(default_factory=dict)
    areas: list[dict[str, Any]] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime


class DuplicateCandidate(BaseModel):
    sr_number: str
    reported_at: datetime
    distance_m: float
    status: SrStatus
    category: SrCategory
    description: str | None = None


class ServiceRequestCreateResponse(BaseModel):
    service_request: ServiceRequestRead
    duplicates: list[DuplicateCandidate] = Field(default_factory=list)


class ServiceRequestListItem(BaseModel):
    sr_number: str
    category: SrCategory
    domain: SrDomain
    status: SrStatus
    priority: SrPriority
    reported_at: datetime
    caller_name: str | None = None
    reported_address: str | None = None
    work_order_number: str | None = None
    created_at: datetime


class ServiceRequestListResponse(BaseModel):
    items: list[ServiceRequestListItem]
    page: int
    page_size: int
    total: int


class ServiceRequestCreate(BaseModel):
    category: SrCategory
    domain: SrDomain
    priority: SrPriority = "normal"
    caller_name: str | None = Field(default=None, max_length=200)
    caller_phone: str | None = Field(default=None, max_length=64)
    caller_email: EmailStr | None = None
    reported_address: str | None = None
    location: Point | None = None
    asset_uid: str | None = None
    description: str | None = None
    reported_at: datetime | None = None
    attrs: dict[str, Any] = Field(default_factory=dict)


class ServiceRequestUpdate(BaseModel):
    category: SrCategory | None = None
    domain: SrDomain | None = None
    priority: SrPriority | None = None
    status: SrStatus | None = None
    caller_name: str | None = Field(default=None, max_length=200)
    caller_phone: str | None = Field(default=None, max_length=64)
    caller_email: EmailStr | None = None
    reported_address: str | None = None
    address_override: str | None = None
    asset_uid: str | None = None
    location: Point | None = None
    description: str | None = None
    closure_notes: str | None = None
    closure_reason: SrClosureReason | None = None
    duplicate_of_sr_number: str | None = None
    attrs: dict[str, Any] | None = None
    task_data: dict[str, Any] | None = None


class WorkOrderDispatchPayload(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str | None = None
    category: Literal[
        "main_break",
        "flushing",
        "valve_exercise",
        "cleaning",
        "inspection",
        "investigation",
        "repair",
        "install",
        "other",
    ] = "other"
    priority: SrPriority | None = None
    asset_uid: str | None = None
    assigned_to: int | None = None
    crew_id: int | None = None
    scheduled_for: datetime | None = None
    due_by: datetime | None = None


class ServiceRequestDispatch(BaseModel):
    work_order: WorkOrderDispatchPayload
    auto_attach_daily: bool = False


class ServiceRequestSplitWo(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None
    category: (
        Literal[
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
        | None
    ) = None
    priority: SrPriority | None = None
    assigned_to: int | None = None
    crew_id: int | None = None
    scheduled_for: datetime | None = None
    due_by: datetime | None = None


class BulkDispatchDefaults(BaseModel):
    """Shared WO defaults for a bulk-dispatch run. Each selected SR
    gets a per-SR auto-generated title; everything else here applies
    uniformly. Priority defaults to 'respect each SR's own' (None);
    assigned_to=None means "auto-route per SR by territory" — pass an
    explicit user_id to override routing for the whole batch."""

    category: Literal[
        "main_break",
        "flushing",
        "valve_exercise",
        "cleaning",
        "inspection",
        "investigation",
        "repair",
        "install",
        "other",
    ] = "investigation"
    priority: SrPriority | None = None
    crew_id: int | None = None
    assigned_to: int | None = None
    scheduled_for: datetime | None = None
    due_by: datetime | None = None


class ServiceRequestBulkDispatch(BaseModel):
    sr_numbers: list[str] = Field(min_length=1, max_length=200)
    defaults: BulkDispatchDefaults = Field(default_factory=BulkDispatchDefaults)


class BulkDispatchResultRow(BaseModel):
    sr_number: str
    wo_number: str | None = None
    assigned_to: int | None = None
    skipped: bool = False
    reason: str | None = None


class ServiceRequestBulkDispatchResponse(BaseModel):
    dispatched: list[BulkDispatchResultRow]
    skipped: list[BulkDispatchResultRow]
