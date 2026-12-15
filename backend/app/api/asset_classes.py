from __future__ import annotations

from typing import Any

import jsonschema
from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from jsonschema.exceptions import SchemaError as JsonSchemaError
from pydantic import BaseModel, ConfigDict, Field
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy import select
from sqlalchemy.orm.attributes import flag_modified

from app.errors import NotFoundError, ValidationError
from app.extensions import db
from app.models import AssetClass, Tenant
from app.schemas.asset import AssetClassRead
from app.services.asset_classes import OVERRIDABLE_FIELDS, get_tenant_overrides, merge_asset_class
from app.services.audit import emit_event
from app.services.permissions import require_roles

asset_classes_bp = Blueprint("asset_classes", __name__, url_prefix="/api/v1/asset-classes")


class AssetClassUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=200)
    attribute_schema: dict[str, Any] | None = None
    default_criticality: int | None = Field(default=None, ge=1, le=5)
    icon: str | None = Field(default=None, max_length=64)
    color: str | None = Field(default=None, max_length=16)
    is_active: bool | None = None


def _current_tenant() -> Tenant:
    tenant = db.session.get(Tenant, current_user.tenant_id)
    if not tenant:
        raise NotFoundError("tenant not found")
    return tenant


def _payload(ac: AssetClass, override: dict[str, Any] | None) -> dict[str, Any]:
    merged = merge_asset_class(ac, override)
    return AssetClassRead.model_validate(merged).model_dump(mode="json")


@asset_classes_bp.get("")
@login_required
def list_asset_classes():
    items = db.session.scalars(
        # justified: AssetClass is a globally shared reference taxonomy with no tenant_id
        select(AssetClass).order_by(AssetClass.domain, AssetClass.code).execution_options(skip_tenant_filter=True)
    ).all()
    overrides = get_tenant_overrides(_current_tenant())
    return jsonify([_payload(ac, overrides.get(ac.code)) for ac in items])


@asset_classes_bp.get("/<string:code>")
@login_required
def get_asset_class(code: str):
    ac = db.session.get(AssetClass, code)
    if not ac:
        raise NotFoundError(f"asset class {code} not found")
    overrides = get_tenant_overrides(_current_tenant())
    return jsonify(_payload(ac, overrides.get(ac.code)))


@asset_classes_bp.patch("/<string:code>")
@login_required
@require_roles("admin")
def update_asset_class(code: str):
    """Per-tenant copy-on-customize edit for an asset class.

    Writes overrides into `tenant.settings["asset_class_overrides"][code]`
    so each tenant can customize class names, map colors, default criticality,
    active state, and JSON Schema `attribute_schema` without affecting any
    other tenant or mutating the shared `asset_class` catalog.
    """
    ac = db.session.get(AssetClass, code)
    if not ac:
        raise NotFoundError(f"asset class {code} not found")

    try:
        data = AssetClassUpdate.model_validate(request.get_json(silent=True) or {})
    except PydanticValidationError as e:
        raise ValidationError(str(e.errors())) from e

    if data.attribute_schema is not None:
        try:
            jsonschema.Draft202012Validator.check_schema(data.attribute_schema)
        except JsonSchemaError as e:
            raise ValidationError(
                f"attribute_schema is not a valid JSON Schema: {e.message}",
                code="bad_schema",
            ) from e

    tenant = _current_tenant()
    settings = dict(tenant.settings or {})
    all_overrides = dict(get_tenant_overrides(tenant))
    existing = dict(all_overrides.get(ac.code) or {})
    before = merge_asset_class(ac, existing)

    patch = data.model_dump(exclude_unset=True)
    for field in OVERRIDABLE_FIELDS:
        if field in patch:
            existing[field] = patch[field]

    all_overrides[ac.code] = existing
    settings["asset_class_overrides"] = all_overrides
    tenant.settings = settings
    flag_modified(tenant, "settings")

    after = merge_asset_class(ac, existing)
    emit_event(
        action="asset_class_override_update",
        entity_type="AssetClass",
        entity_id=ac.code,
        tenant_id=tenant.id,
        before={k: before[k] for k in OVERRIDABLE_FIELDS},
        after={k: after[k] for k in OVERRIDABLE_FIELDS},
    )
    db.session.commit()
    return jsonify(_payload(ac, existing))


@asset_classes_bp.delete("/<string:code>/override")
@login_required
@require_roles("admin")
def reset_asset_class_override(code: str):
    """Remove this tenant's copy-on-customize override and restore catalog defaults."""
    ac = db.session.get(AssetClass, code)
    if not ac:
        raise NotFoundError(f"asset class {code} not found")

    tenant = _current_tenant()
    settings = dict(tenant.settings or {})
    all_overrides = dict(get_tenant_overrides(tenant))
    removed = all_overrides.pop(ac.code, None)

    if removed is not None:
        if all_overrides:
            settings["asset_class_overrides"] = all_overrides
        else:
            settings.pop("asset_class_overrides", None)
        tenant.settings = settings
        flag_modified(tenant, "settings")
        emit_event(
            action="asset_class_override_reset",
            entity_type="AssetClass",
            entity_id=ac.code,
            tenant_id=tenant.id,
            before=removed,
            after=None,
        )
        db.session.commit()

    return jsonify(_payload(ac, None))
