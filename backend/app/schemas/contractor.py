from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator


def _strip_optional(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned or None


def _strip_required(value: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("must not be blank")
    return cleaned


class ContractorRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    trade: str
    contact_name: str | None = None
    phone: str | None = None
    email: str | None = None
    active_po_number: str | None = None
    contract_ref: str | None = None
    notes: str | None = None
    is_active: bool
    created_at: datetime
    updated_at: datetime


class ContractorListResponse(BaseModel):
    items: list[ContractorRead]
    total: int


class ContractorCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    trade: str = Field(min_length=1, max_length=64)
    contact_name: str | None = Field(default=None, max_length=160)
    phone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=320)
    active_po_number: str | None = Field(default=None, max_length=64)
    contract_ref: str | None = Field(default=None, max_length=128)
    notes: str | None = Field(default=None, max_length=4000)
    is_active: bool = True

    @field_validator("name", "trade")
    @classmethod
    def _clean_required(cls, v: str) -> str:
        return _strip_required(v)

    @field_validator("contact_name", "phone", "active_po_number", "contract_ref", "notes")
    @classmethod
    def _clean_optional(cls, v: str | None) -> str | None:
        return _strip_optional(v)

    @field_validator("email")
    @classmethod
    def _clean_email(cls, v: str | None) -> str | None:
        cleaned = _strip_optional(v)
        if cleaned is not None and ("@" not in cleaned or " " in cleaned):
            raise ValueError("invalid email address")
        return cleaned


class ContractorUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    trade: str | None = Field(default=None, min_length=1, max_length=64)
    contact_name: str | None = Field(default=None, max_length=160)
    phone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=320)
    active_po_number: str | None = Field(default=None, max_length=64)
    contract_ref: str | None = Field(default=None, max_length=128)
    notes: str | None = Field(default=None, max_length=4000)
    is_active: bool | None = None

    @field_validator("name", "trade")
    @classmethod
    def _clean_required_if_present(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _strip_required(v)

    @field_validator("contact_name", "phone", "active_po_number", "contract_ref", "notes")
    @classmethod
    def _clean_optional(cls, v: str | None) -> str | None:
        return _strip_optional(v)

    @field_validator("email")
    @classmethod
    def _clean_email(cls, v: str | None) -> str | None:
        cleaned = _strip_optional(v)
        if cleaned is not None and ("@" not in cleaned or " " in cleaned):
            raise ValueError("invalid email address")
        return cleaned
