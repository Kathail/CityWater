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


_FORBIDDEN_SETTINGS_KEYS = frozenset({"scada_webhook_secret", "scada_auto_intake"})


class TenantRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    slug: str
    settings: dict[str, Any]
    created_at: datetime
    updated_at: datetime

    @field_validator("settings", mode="after")
    @classmethod
    def _redact_secrets(cls, value: dict[str, Any]) -> dict[str, Any]:
        redacted = dict(value or {})
        raw_secret = redacted.pop("scada_webhook_secret", None)
        redacted["scada_webhook_configured"] = bool(raw_secret)
        return redacted


class TenantUpdate(BaseModel):
    name: str | None = None
    settings: dict[str, Any] | None = None

    @field_validator("settings")
    @classmethod
    def _validate_settings(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        if value is None:
            return None
        forbidden = _FORBIDDEN_SETTINGS_KEYS.intersection(value.keys())
        if forbidden:
            keys = ", ".join(sorted(forbidden))
            raise ValueError(
                f"settings keys ({keys}) cannot be modified via general tenant settings; "
                "use POST /api/v1/scada/webhook-secret"
            )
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
        portal_enabled = value.get("citizen_portal_enabled")
        if portal_enabled is not None and not isinstance(portal_enabled, bool):
            raise ValueError("settings.citizen_portal_enabled must be a boolean")
        locale = value.get("locale")
        if locale is not None and not isinstance(locale, str):
            raise ValueError("settings.locale must be a string")
        return value
