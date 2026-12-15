from __future__ import annotations

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.api import validate_request as _validate
from app.errors import ConflictError, NotFoundError, ValidationError
from app.extensions import db
from app.models import WoTemplate
from app.schemas.work_order import WoTemplateCreate, WoTemplateRead, WoTemplateUpdate
from app.services.permissions import require_roles

wo_templates_bp = Blueprint("wo_templates", __name__, url_prefix="/api/v1/wo-templates")


def _payload(t: WoTemplate) -> dict:
    return WoTemplateRead.model_validate(t).model_dump(mode="json")


def _get_template(template_id: int) -> WoTemplate:
    template = db.session.scalar(select(WoTemplate).where(WoTemplate.id == template_id))
    if template is None:
        raise NotFoundError(f"work order template {template_id} not found")
    return template


@wo_templates_bp.get("")
@login_required
def list_templates():
    items = db.session.scalars(select(WoTemplate).order_by(WoTemplate.name)).all()
    return jsonify([_payload(t) for t in items])


@wo_templates_bp.get("/<int:template_id>")
@login_required
def get_template(template_id: int):
    return jsonify(_payload(_get_template(template_id)))


@wo_templates_bp.post("")
@login_required
@require_roles("admin")
def create_template():
    data = _validate(WoTemplateCreate, request.get_json(silent=True) or {})
    name = data.name.strip()
    if not name:
        raise ValidationError("template name must not be blank", code="bad_name")

    existing = db.session.scalar(select(WoTemplate).where(WoTemplate.name == name))
    if existing:
        raise ConflictError(f"template {name!r} already exists", code="template_name_taken")

    template = WoTemplate(
        tenant_id=current_user.tenant_id,
        name=name,
        category=data.category,
        default_priority=data.default_priority,
        applies_to_classes=data.applies_to_classes,
        task_template=data.task_template,
        instructions=data.instructions,
    )
    db.session.add(template)
    try:
        db.session.commit()
    except IntegrityError as e:
        db.session.rollback()
        raise ConflictError(f"template {name!r} already exists", code="template_name_taken") from e
    db.session.refresh(template)
    return jsonify(_payload(template)), 201


@wo_templates_bp.patch("/<int:template_id>")
@login_required
@require_roles("admin")
def update_template(template_id: int):
    template = _get_template(template_id)
    data = _validate(WoTemplateUpdate, request.get_json(silent=True) or {})
    fields = data.model_fields_set

    if "name" in fields and data.name is not None:
        name = data.name.strip()
        if not name:
            raise ValidationError("template name must not be blank", code="bad_name")
        conflict = db.session.scalar(select(WoTemplate.id).where(WoTemplate.name == name, WoTemplate.id != template.id))
        if conflict is not None:
            raise ConflictError(f"template {name!r} already exists", code="template_name_taken")
        template.name = name

    if "category" in fields and data.category is not None:
        template.category = data.category
    if "default_priority" in fields and data.default_priority is not None:
        template.default_priority = data.default_priority
    if "applies_to_classes" in fields and data.applies_to_classes is not None:
        template.applies_to_classes = data.applies_to_classes
    if "task_template" in fields and data.task_template is not None:
        template.task_template = data.task_template
    if "instructions" in fields:
        template.instructions = data.instructions

    try:
        db.session.commit()
    except IntegrityError as e:
        db.session.rollback()
        raise ConflictError("template name already exists", code="template_name_taken") from e
    db.session.refresh(template)
    return jsonify(_payload(template))


@wo_templates_bp.delete("/<int:template_id>")
@login_required
@require_roles("admin")
def delete_template(template_id: int):
    template = _get_template(template_id)
    db.session.delete(template)
    db.session.commit()
    return ("", 204)
