from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

SearchEntityGroup = Literal["assets", "work_orders", "service_requests", "inspections", "locations"]


class SearchLocationHit(BaseModel):
    id: int
    kind: Literal["address", "street"]
    label: str
    community: str | None = None
    postal_code: str | None = None
    lat: float
    lng: float


class SearchAssetHit(BaseModel):
    asset_uid: str
    class_code: str
    status: str
    address_cached: str | None = None


class SearchWorkOrderHit(BaseModel):
    wo_number: str
    title: str
    status: str
    priority: str
    category: str
    asset_uid: str | None = None


class SearchServiceRequestHit(BaseModel):
    sr_number: str
    category: str
    domain: str
    status: str
    priority: str
    reported_address: str | None = None
    caller_name: str | None = None
    description: str | None = None


class SearchInspectionHit(BaseModel):
    inspection_number: str
    kind: str
    status: str
    overall_condition: int | None = None
    performed_at: datetime
    asset_uid: str | None = None


class GlobalSearchResponse(BaseModel):
    query: str
    assets: list[SearchAssetHit] = Field(default_factory=list)
    work_orders: list[SearchWorkOrderHit] = Field(default_factory=list)
    service_requests: list[SearchServiceRequestHit] = Field(default_factory=list)
    inspections: list[SearchInspectionHit] = Field(default_factory=list)
    locations: list[SearchLocationHit] = Field(default_factory=list)
