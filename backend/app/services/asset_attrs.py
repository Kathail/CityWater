from __future__ import annotations

from typing import Any

import jsonschema

from app.errors import ValidationError
from app.models import AssetClass, Tenant
from app.services.asset_classes import effective_attribute_schema


def validate_attrs_against_class(
    attrs: dict[str, Any],
    asset_class: AssetClass,
    *,
    tenant: Tenant | None = None,
) -> None:
    """Validate `attrs` against the effective JSON Schema (tenant override if present,
    falling back to global `asset_class.attribute_schema`). Empty schema accepts anything."""
    schema = effective_attribute_schema(asset_class, tenant=tenant)
    if not schema:
        return
    try:
        jsonschema.validate(attrs, schema)
    except jsonschema.ValidationError as exc:
        raise ValidationError(
            f"attrs failed schema validation: {exc.message}",
            code="attrs_invalid",
        ) from exc
