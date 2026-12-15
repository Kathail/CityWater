from __future__ import annotations

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy.orm.attributes import flag_modified

from app.errors import NotFoundError, ValidationError
from app.extensions import db
from app.models import Tenant
from app.schemas.field_ops import CbaRulesRead, CbaRulesUpdate
from app.schemas.tenant import TenantRead, TenantUpdate
from app.services.audit import emit_event
from app.services.cba_rules import resolve_cba_rules
from app.services.permissions import require_roles

tenant_bp = Blueprint("tenant", __name__, url_prefix="/api/v1/tenant")


def _tenant_payload(t: Tenant) -> dict:
    return TenantRead.model_validate(t).model_dump(mode="json")


def _get_current_tenant() -> Tenant:
    tenant = db.session.get(Tenant, current_user.tenant_id)
    if not tenant:
        raise NotFoundError("tenant not found")
    return tenant


@tenant_bp.get("")
@login_required
def get_tenant():
    return jsonify(_tenant_payload(_get_current_tenant()))


@tenant_bp.patch("")
@login_required
@require_roles("admin")
def update_tenant():
    try:
        data = TenantUpdate.model_validate(request.get_json(silent=True) or {})
    except PydanticValidationError as e:
        raise ValidationError(str(e.errors())) from e

    tenant = _get_current_tenant()
    if data.name is not None:
        tenant.name = data.name
    if data.settings is not None:
        # Preserve managed per-tenant AssetClass overrides and CBA rules so
        # general tenant settings updates never clobber or bypass schema validation on them.
        existing_overrides = (tenant.settings or {}).get("asset_class_overrides")
        existing_cba = (tenant.settings or {}).get("cba_rules")
        merged_settings = {k: v for k, v in data.settings.items() if k not in {"asset_class_overrides", "cba_rules"}}
        if existing_overrides is not None:
            merged_settings["asset_class_overrides"] = existing_overrides
        if existing_cba is not None:
            merged_settings["cba_rules"] = existing_cba
        tenant.settings = merged_settings

    db.session.commit()
    return jsonify(_tenant_payload(tenant))


@tenant_bp.get("/cba-rules")
@login_required
def get_cba_rules():
    """Return resolved CBA shift rules for the authenticated tenant."""
    tenant = _get_current_tenant()
    rules = resolve_cba_rules(tenant.settings)
    return jsonify(CbaRulesRead.model_validate(rules.to_dict()).model_dump(mode="json"))


@tenant_bp.patch("/cba-rules")
@login_required
@require_roles("admin")
def update_cba_rules():
    """Update per-tenant CBA shift pay rules (stored under tenant.settings['cba_rules'])."""
    try:
        data = CbaRulesUpdate.model_validate(request.get_json(silent=True) or {})
    except PydanticValidationError as e:
        raise ValidationError(str(e.errors())) from e

    tenant = _get_current_tenant()
    before = resolve_cba_rules(tenant.settings).to_dict()
    merged = dict(before)

    for field_name in data.model_fields_set:
        val = getattr(data, field_name)
        if field_name == "timezone":
            merged["timezone"] = val
        elif val is not None:
            merged[field_name] = val

    if merged["regular_end_hour"] <= merged["regular_start_hour"]:
        raise ValidationError(
            "regular_end_hour must be greater than regular_start_hour",
            code="bad_shift_window",
        )

    settings_copy = dict(tenant.settings or {})
    settings_copy["cba_rules"] = merged
    tenant.settings = settings_copy
    flag_modified(tenant, "settings")

    after = resolve_cba_rules(tenant.settings).to_dict()
    emit_event(
        action="cba_rules_update",
        entity_type="Tenant",
        entity_id=str(tenant.id),
        tenant_id=tenant.id,
        before=before,
        after=after,
    )
    db.session.commit()
    return jsonify(CbaRulesRead.model_validate(after).model_dump(mode="json"))
