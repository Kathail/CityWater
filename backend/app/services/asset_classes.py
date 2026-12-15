"""Per-tenant copy-on-customize overrides for the global AssetClass catalog.

Global `asset_class` rows remain immutable shared defaults (so FK constraints
from `asset.class_code` and PostGIS geometry types stay intact across tenants).
Tenant-specific customizations live under `tenant.settings["asset_class_overrides"][code]`
and override `name`, `attribute_schema`, `default_criticality`, `icon`, `color`,
and `is_active` exclusively for that tenant.
"""

from __future__ import annotations

from typing import Any

from flask import has_request_context
from flask_login import current_user

from app.extensions import db
from app.models import AssetClass, Tenant

OVERRIDABLE_FIELDS: tuple[str, ...] = (
    "name",
    "attribute_schema",
    "default_criticality",
    "icon",
    "color",
    "is_active",
)


def resolve_active_tenant(tenant: Tenant | None = None) -> Tenant | None:
    if tenant is not None:
        return tenant
    if not has_request_context():
        return None
    if not getattr(current_user, "is_authenticated", False):
        return None
    tenant_id = getattr(current_user, "tenant_id", None)
    if tenant_id is None:
        return None
    return db.session.get(Tenant, tenant_id)


def get_tenant_overrides(tenant: Tenant | None) -> dict[str, dict[str, Any]]:
    if tenant is None or not isinstance(tenant.settings, dict):
        return {}
    raw = tenant.settings.get("asset_class_overrides")
    if not isinstance(raw, dict):
        return {}
    return {str(k): v for k, v in raw.items() if isinstance(v, dict)}


def merge_asset_class(ac: AssetClass, override: dict[str, Any] | None) -> dict[str, Any]:
    """Return effective AssetClassRead dict with tenant override applied."""
    base: dict[str, Any] = {
        "code": ac.code,
        "domain": ac.domain,
        "name": ac.name,
        "geometry_type": ac.geometry_type,
        "attribute_schema": ac.attribute_schema or {},
        "default_criticality": ac.default_criticality,
        "icon": ac.icon,
        "color": ac.color,
        "is_active": ac.is_active,
        "is_customized": False,
    }
    if not override:
        return base

    customized = False
    for field in OVERRIDABLE_FIELDS:
        if field in override:
            base[field] = override[field]
            customized = True
    base["is_customized"] = customized
    return base


def effective_attribute_schema(ac: AssetClass, *, tenant: Tenant | None = None) -> dict[str, Any]:
    """Return the active tenant's customized attribute_schema, or global default."""
    resolved = resolve_active_tenant(tenant)
    override = get_tenant_overrides(resolved).get(ac.code)
    if override and "attribute_schema" in override and isinstance(override["attribute_schema"], dict):
        return override["attribute_schema"]
    return ac.attribute_schema or {}
