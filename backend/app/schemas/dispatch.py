from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from geojson_pydantic import Point
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.work_order import CrewMemberRead, WoCategory, WoPriority

DispatchStatus = Literal["available", "en_route", "on_site", "out_of_service"]
HandoffEntryType = Literal["shift_handoff", "on_call_escalation"]
HandoffSeverity = Literal["info", "warning", "urgent"]
CallerNotifChannel = Literal["sms", "email"]
CallerNotifStatus = Literal["sent", "queued", "failed"]
SlaState = Literal["ok", "at_risk", "breached"]


class CrewDispatchStatusUpdate(BaseModel):
    dispatch_status: DispatchStatus | None = None
    equipment_kits: list[str] | None = Field(default=None, max_length=50)
    location: Point | None = None
    active_work_order_id: int | None = None

    @field_validator("equipment_kits")
    @classmethod
    def _clean_kits(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        cleaned: list[str] = []
        seen: set[str] = set()
        for item in v:
            s = item.strip()
            if not s:
                continue
            if len(s) > 64:
                raise ValueError("each equipment kit label must be <= 64 characters")
            key = s.lower()
            if key not in seen:
                seen.add(key)
                cleaned.append(s)
        return cleaned


class AssignNearestCrewRequest(BaseModel):
    crew_id: int | None = None
    title: str | None = Field(default=None, min_length=1, max_length=200)
    priority: WoPriority | None = None
    category: WoCategory | None = None
    auto_set_en_route: bool = True


class CallerNotifyRequest(BaseModel):
    channel: CallerNotifChannel
    template_code: str = Field(min_length=1, max_length=48)
    recipient: str | None = Field(default=None, max_length=320)
    subject: str | None = Field(default=None, max_length=200)
    body: str | None = Field(default=None, max_length=4000)
    eta_minutes: int | None = Field(default=None, ge=0, le=1440)
    crew_name: str | None = Field(default=None, max_length=200)


class DispatchHandoffCreate(BaseModel):
    entry_type: HandoffEntryType
    shift_label: str | None = Field(default=None, max_length=64)
    severity: HandoffSeverity = "info"
    summary: str = Field(min_length=1, max_length=4000)
    on_call_user_id: int | None = None
    sr_number: str | None = Field(default=None, max_length=32)
    wo_number: str | None = Field(default=None, max_length=32)
    meta: dict[str, Any] = Field(default_factory=dict)

    @field_validator("summary")
    @classmethod
    def _strip_summary(cls, v: str) -> str:
        s = v.strip()
        if not s:
            raise ValueError("summary must not be blank")
        return s


class SlaStatusRead(BaseModel):
    sla_target_minutes: int
    elapsed_minutes: float
    remaining_minutes: float
    sla_state: SlaState


class NearestCrewRead(BaseModel):
    crew_id: int
    crew_name: str
    dispatch_status: DispatchStatus
    distance_km: float | None = None
    equipment_kits: list[str] = Field(default_factory=list)


class CrewDispatchRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    lead_user_id: int | None = None
    lead_user_name: str | None = None
    is_active: bool
    dispatch_status: DispatchStatus
    clocked_in: bool
    equipment_kits: list[str] = Field(default_factory=list)
    current_location: dict[str, Any] | None = None
    status_updated_at: datetime | None = None
    active_work_order_id: int | None = None
    active_work_order_number: str | None = None
    active_work_order_title: str | None = None
    members: list[CrewMemberRead] = Field(default_factory=list)


class IncomingQueueItemRead(BaseModel):
    id: int
    sr_number: str
    category: str
    domain: str
    status: str
    priority: str
    reported_at: datetime
    created_at: datetime
    caller_name: str | None = None
    caller_phone: str | None = None
    caller_email: str | None = None
    reported_address: str | None = None
    address_override: str | None = None
    description: str | None = None
    asset_uid: str | None = None
    location: dict[str, Any] | None = None
    sla: SlaStatusRead
    nearest_crews: list[NearestCrewRead] = Field(default_factory=list)
    notifications_count: int = 0


class ActiveWorkOrderRead(BaseModel):
    id: int
    wo_number: str
    title: str
    category: str
    priority: str
    status: str
    crew_id: int | None = None
    crew_name: str | None = None
    assigned_to: int | None = None
    assigned_to_name: str | None = None
    service_request_id: int | None = None
    address: str | None = None
    location: dict[str, Any] | None = None
    due_by: datetime | None = None
    started_at: datetime | None = None
    created_at: datetime


class CallerTemplateRead(BaseModel):
    code: str
    label: str
    default_subject: str
    sms_template: str
    email_template: str


class CallerNotificationRead(BaseModel):
    id: int
    service_request_id: int
    sr_number: str
    channel: CallerNotifChannel
    template_code: str
    recipient: str
    subject: str | None = None
    body: str
    status: CallerNotifStatus
    sent_by: int
    sent_by_name: str | None = None
    sent_at: datetime
    created_at: datetime


class DispatchHandoffRead(BaseModel):
    id: int
    entry_type: HandoffEntryType
    shift_label: str | None = None
    severity: HandoffSeverity
    summary: str
    on_call_user_id: int | None = None
    on_call_user_name: str | None = None
    service_request_id: int | None = None
    sr_number: str | None = None
    work_order_id: int | None = None
    wo_number: str | None = None
    created_by: int
    created_by_name: str | None = None
    acknowledged_at: datetime | None = None
    acknowledged_by: int | None = None
    acknowledged_by_name: str | None = None
    meta: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime


class DispatchBoardSummary(BaseModel):
    crews_total: int
    crews_available: int
    crews_en_route: int
    crews_on_site: int
    crews_out_of_service: int
    queue_total: int
    queue_emergency: int
    queue_high: int
    sla_at_risk: int
    sla_breached: int
    active_work_orders_total: int
    unacknowledged_handoffs: int
    unacknowledged_escalations: int


class DispatchBoardRead(BaseModel):
    crews: list[CrewDispatchRead]
    incoming_queue: list[IncomingQueueItemRead]
    active_work_orders: list[ActiveWorkOrderRead]
    handoff_logs: list[DispatchHandoffRead]
    summary: DispatchBoardSummary
