from __future__ import annotations

from flask import Blueprint, current_app, jsonify, request
from flask_login import current_user, login_required
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy.orm.attributes import flag_modified

from app.errors import ForbiddenError, NotFoundError, ValidationError
from app.extensions import db
from app.models import Tenant
from app.schemas.field_ops import CbaRulesRead, CbaRulesUpdate
from app.schemas.tenant import TenantRead, TenantUpdate
from app.services.audit import emit_event
from app.services.cba_rules import resolve_cba_rules
from app.services.permissions import require_roles

tenant_bp = Blueprint("tenant", __name__, url_prefix="/api/v1/tenant")

_GENERAL_SETTINGS_KEYS = frozenset(
    {
        "locale",
        "logo_url",
        "units",
        "citizen_portal_enabled",
    }
)


def _tenant_payload(t: Tenant) -> dict:
    return TenantRead.model_validate(t).model_dump(mode="json")


def _get_current_tenant() -> Tenant:
    tenant = db.session.get(Tenant, current_user.tenant_id)
    if not tenant:
        raise NotFoundError("tenant not found")
    return tenant


def _guard_not_demo_tenant(tenant: Tenant) -> None:
    settings = current_app.config["SETTINGS"]
    demo_slug = (settings.demo_tenant_slug or "").strip().lower()
    if demo_slug and tenant.slug.lower() == demo_slug:
        raise ForbiddenError(
            "tenant settings cannot be modified in the public demo sandbox",
            code="demo_tenant_protected",
        )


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
    _guard_not_demo_tenant(tenant)
    if data.name is not None:
        tenant.name = data.name
    if data.settings is not None:
        # Merge only allowlisted general settings onto existing tenant.settings so
        # managed keys (scada_webhook_secret, scada_auto_intake, asset_class_overrides,
        # cba_rules) are never wiped or overwritten through general settings updates.
        merged_settings = dict(tenant.settings or {})
        for key in _GENERAL_SETTINGS_KEYS:
            if key in data.settings:
                merged_settings[key] = data.settings[key]
        tenant.settings = merged_settings
        flag_modified(tenant, "settings")

    db.session.commit()
    return jsonify(_tenant_payload(tenant))


@tenant_bp.get("/cba-rules")
@login_required
def get_cba_rules():
    """Return resolved CBA shift rules for the authenticated tenant."""
    tenant = _get_current_tenant()
    _guard_not_demo_tenant(tenant)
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
    _guard_not_demo_tenant(tenant)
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
