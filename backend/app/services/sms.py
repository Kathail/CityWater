from __future__ import annotations

import logging

import httpx
from flask import current_app

from app.errors import ValidationError

logger = logging.getLogger(__name__)


def _effective_provider_for_tenant(tenant_slug: str | None) -> str:
    """Resolve the effective SMS provider, allowing stdout in the public demo sandbox."""
    settings = current_app.config["SETTINGS"]
    demo_slug = (settings.demo_tenant_slug or "").strip().lower()
    provider = settings.effective_sms_provider
    if provider == "disabled" and tenant_slug and tenant_slug.lower() == demo_slug:
        return "stdout"
    return provider


def is_sms_enabled_for_tenant(tenant_slug: str | None) -> bool:
    """Return True when SMS delivery is active for the given tenant."""
    settings = current_app.config["SETTINGS"]
    provider = _effective_provider_for_tenant(tenant_slug)
    return provider == "stdout" or (
        provider == "webhook" and bool(settings.sms_webhook_url.strip())
    )


def send_caller_update_sms(*, to: str, body: str, tenant_slug: str | None = None) -> None:
    """Send a caller update SMS via the configured driver, or raise ValidationError."""
    settings = current_app.config["SETTINGS"]
    provider = _effective_provider_for_tenant(tenant_slug)

    if provider == "stdout":
        logger.info("sms[stdout] to=%s len=%d", to, len(body))
        return

    webhook_url = settings.sms_webhook_url.strip()
    if provider == "webhook" and webhook_url:
        headers = (
            {"Authorization": f"Bearer {settings.sms_webhook_token}"}
            if settings.sms_webhook_token
            else {}
        )
        httpx.post(
            webhook_url,
            headers=headers,
            json={"to": to, "body": body},
            timeout=10.0,
        ).raise_for_status()
        return

    raise ValidationError(
        "SMS delivery is not configured for this utility; use email notification",
        code="sms_not_configured",
    )
