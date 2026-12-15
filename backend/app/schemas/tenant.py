from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, field_validator

MAX_LOGO_URL_LEN = 700_000
_ALLOWED_LOGO_PREFIXES = (
    "https://",
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
)


class TenantRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    slug: str
    settings: dict[str, Any]
    created_at: datetime
    updated_at: datetime


class TenantUpdate(BaseModel):
    name: str | None = None
    settings: dict[str, Any] | None = None

    @field_validator("settings")
    @classmethod
    def _validate_settings(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        if value is None:
            return None
        logo = value.get("logo_url")
        if logo is not None and logo != "":
            if not isinstance(logo, str):
                raise ValueError("settings.logo_url must be a string")
            if len(logo) > MAX_LOGO_URL_LEN:
                raise ValueError("settings.logo_url exceeds maximum allowed size")
            if not logo.startswith(_ALLOWED_LOGO_PREFIXES):
                raise ValueError(
                    "settings.logo_url must start with https://, data:image/png;base64,, or data:image/jpeg;base64,"
                )
        units = value.get("units")
        if units is not None and units not in {"metric", "imperial"}:
            raise ValueError("settings.units must be 'metric' or 'imperial'")
        return value
