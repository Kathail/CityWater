from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any, Literal

from geojson_pydantic import Point
from pydantic import BaseModel, ConfigDict, Field

WoType = Literal["planned", "reactive"]
WoCategory = Literal[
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
WoPriority = Literal["low", "normal", "high", "emergency"]
WoStatus = Literal[
    "draft",
    "open",
    "assigned",
    "in_progress",
    "on_hold",
    "completed",
    "cancelled",
]
AttachmentKind = Literal["photo", "doc", "sketch"]


class TaskRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    sequence: int
    title: str
    description: str | None = None
    is_complete: bool
    completed_at: datetime | None = None


class TimeLogRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int
    started_at: datetime
    ended_at: datetime
    hours_decimal: Decimal
    notes: str | None = None


class MaterialRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    material_code: str | None = None
    description: str
    quantity: Decimal
    unit: str | None = None
    unit_cost: Decimal | None = None


class AttachmentRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    kind: AttachmentKind
    s3_key: str
    content_type: str
    original_filename: str
    size_bytes: int
    taken_at: datetime | None = None
    geo: dict[str, Any] | None = None


class WorkOrderRead(BaseModel):
    id: int
    wo_number: str
    type: WoType
    category: WoCategory
    priority: WoPriority
    status: WoStatus
    title: str
    description: str | None = None
    asset_uid: str | None = None
    location: dict[str, Any] | None = None
    template_id: int | None = None
    scheduled_for: datetime | None = None
    due_by: datetime | None = None
    started_at: datetime | None = None
    completed_at: datetime | None = None
    reported_by: int | None = None
    assigned_to: int | None = None
    crew_id: int | None = None
    resolution: str | None = None
    attrs: dict[str, Any] = Field(default_factory=dict)
    task_definition_code: str | None = None
    task_data: dict[str, Any] = Field(default_factory=dict)
    areas: list[dict[str, Any]] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime
    tasks: list[TaskRead] = Field(default_factory=list)
    time_logs: list[TimeLogRead] = Field(default_factory=list)
    materials: list[MaterialRead] = Field(default_factory=list)
    attachments: list[AttachmentRead] = Field(default_factory=list)
    materials_total: Decimal | None = None


class WorkOrderListItem(BaseModel):
    wo_number: str
    type: WoType
    category: WoCategory
    priority: WoPriority
    status: WoStatus
    title: str
    asset_uid: str | None = None
    assigned_to: int | None = None
    assigned_to_name: str | None = None
    crew_id: int | None = None
    due_by: datetime | None = None
    created_at: datetime


class WorkOrderListResponse(BaseModel):
    items: list[WorkOrderListItem]
    page: int
    page_size: int
    total: int


WoCreateStatus = Literal["draft", "open"]


class WorkOrderCreate(BaseModel):
    type: WoType = "reactive"
    category: WoCategory = "other"
    priority: WoPriority = "normal"
    status: WoCreateStatus = "draft"
    title: str = Field(min_length=1, max_length=200)
    description: str | None = None
    asset_uid: str | None = None
    location: Point | None = None
    from_template_id: int | None = None
    scheduled_for: datetime | None = None
    due_by: datetime | None = None
    assigned_to: int | None = None
    crew_id: int | None = None
    attrs: dict[str, Any] = Field(default_factory=dict)


class WorkOrderUpdate(BaseModel):
    category: WoCategory | None = None
    priority: WoPriority | None = None
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None
    scheduled_for: datetime | None = None
    due_by: datetime | None = None
    assigned_to: int | None = None
    crew_id: int | None = None
    resolution: str | None = None
    attrs: dict[str, Any] | None = None
    task_data: dict[str, Any] | None = None


class WorkOrderTransition(BaseModel):
    to: WoStatus
    note: str | None = None
    emergency_locate_override: bool = False
    override_reason: str | None = Field(default=None, max_length=500)


LocateStatus = Literal["pending", "cleared", "expired"]


class WorkOrderLocateUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    required: bool
    ticket_number: str | None = Field(default=None, max_length=64)
    provider: str | None = Field(default=None, max_length=64)
    status: LocateStatus = "pending"
    expires_at: datetime | None = None
    notes: str | None = Field(default=None, max_length=500)


class WorkOrderBulkAction(BaseModel):
    wo_numbers: list[str] = Field(min_length=1, max_length=100)
    assigned_to: int | None = None
    crew_id: int | None = None
    priority: WoPriority | None = None
    transition_to: WoStatus | None = None
    note: str | None = Field(default=None, max_length=500)


class WorkOrderBulkResultRow(BaseModel):
    wo_number: str
    ok: bool
    status: WoStatus | None = None
    error: str | None = None


class WorkOrderBulkResponse(BaseModel):
    updated: int
    failed: int
    results: list[WorkOrderBulkResultRow]


WoAssetRole = Literal["primary", "affected", "isolated_by", "witness"]


class WoAssetRead(BaseModel):
    asset_uid: str
    class_code: str
    address_cached: str | None = None
    role: WoAssetRole
    sequence: int | None = None
    completed_at: datetime | None = None
    completion_notes: str | None = None
    notes: str | None = None


class WoAssetBulkAdd(BaseModel):
    """Add many assets to a WO in one call. Useful for route-style WOs
    (hydrant flushing across 20 hydrants). Existing memberships are not
    re-added; new ones default to role=`affected` and are appended to
    the end of the sequence."""

    asset_uids: list[str] = Field(min_length=1, max_length=200)
    role: WoAssetRole = "affected"


class WoAssetUpdate(BaseModel):
    role: WoAssetRole | None = None
    sequence: int | None = None
    completed_at: datetime | None = None
    completion_notes: str | None = None
    notes: str | None = None
    # Tri-state for "mark this stop done": True → set completed_at=now,
    # False → clear it. Null → don't touch.
    mark_complete: bool | None = None
    # Per-stop observations (e.g. flush minutes, residual ppm) keyed by
    # the WO's task definition `form` field ids. Frontend renders the
    # task definition's smart_comments against this blob to produce a
    # ready-to-post comment without the operator typing prose.
    task_data: dict[str, Any] | None = None


class TaskCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str | None = None
    sequence: int | None = None


class TaskUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None
    sequence: int | None = None
    is_complete: bool | None = None


class TimeLogCreate(BaseModel):
    started_at: datetime
    ended_at: datetime
    notes: str | None = None


class MaterialCreate(BaseModel):
    description: str = Field(min_length=1, max_length=200)
    quantity: Decimal = Field(ge=0, le=Decimal("10000"))
    material_code: str | None = Field(default=None, max_length=64)
    unit: str | None = Field(default=None, max_length=16)
    unit_cost: Decimal | None = Field(default=None, ge=0, le=Decimal("10000000"))


class CrewMemberRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_uid: str
    full_name: str
    email: str
    employee_number: str | None = None
    is_active: bool


class CrewRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    lead_user_id: int | None = None
    lead_user_name: str | None = None
    is_active: bool
    members: list[CrewMemberRead] = Field(default_factory=list)


class CrewCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    lead_user_id: int | None = None
    member_user_ids: list[int] = Field(default_factory=list)


class CrewUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    lead_user_id: int | None = None
    is_active: bool | None = None


class CrewMembersReplace(BaseModel):
    user_ids: list[int] = Field(default_factory=list, max_length=200)


class CrewMemberAdd(BaseModel):
    user_id: int


class WoTemplateRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    category: WoCategory
    default_priority: WoPriority
    applies_to_classes: list[str] = Field(default_factory=list)
    task_template: list[dict[str, Any]] = Field(default_factory=list)
    instructions: str | None = None


class WoTemplateCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    category: WoCategory
    default_priority: WoPriority = "normal"
    applies_to_classes: list[str] = Field(default_factory=list)
    task_template: list[dict[str, Any]] = Field(default_factory=list)
    instructions: str | None = None


class WoTemplateUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    category: WoCategory | None = None
    default_priority: WoPriority | None = None
    applies_to_classes: list[str] | None = None
    task_template: list[dict[str, Any]] | None = None
    instructions: str | None = None
