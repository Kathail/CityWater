"""Admin endpoints for viewing and managing audit log retention.

Per SPEC §8 NFRs, the default audit retention is 7 years (~2555 days). The
cleanup endpoint is invoked from a runbook (or a scheduled CronJob in
production) to delete records older than the configured window — admin-only,
audited as a single `audit_retention_cleanup` event so the deletion itself
stays discoverable.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required
from sqlalchemy import delete, func, select

from app.api.search import escape_like
from app.errors import ValidationError
from app.extensions import db
from app.models import AuditLog, User
from app.services.audit import emit_event
from app.services.permissions import require_roles

admin_audit_bp = Blueprint("admin_audit", __name__, url_prefix="/api/v1/admin/audit-log")

DEFAULT_RETENTION_DAYS = 2555  # ~7 years


def _parse_iso_ts(raw: str, *, name: str) -> datetime:
    try:
        dt = datetime.fromisoformat(raw)
    except ValueError as e:
        raise ValidationError(f"{name} must be an ISO-8601 timestamp", code="bad_timestamp") from e
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt


@admin_audit_bp.get("")
@login_required
@require_roles("admin")
def list_audit_log():
    page = max(1, request.args.get("page", 1, type=int))
    page_size = min(200, max(1, request.args.get("page_size", 50, type=int)))

    # AuditLog is not TenantScopedMixin — filter explicitly by tenant_id.
    stmt = (
        select(AuditLog, User.user_uid, User.full_name)
        .outerjoin(User, AuditLog.user_id == User.id)
        .where(AuditLog.tenant_id == current_user.tenant_id)
        .execution_options(include_deleted=True)
    )

    entity_type = (request.args.get("entity_type") or "").strip()
    if entity_type:
        stmt = stmt.where(AuditLog.entity_type == entity_type)

    action = (request.args.get("action") or "").strip()
    if action:
        stmt = stmt.where(AuditLog.action == action)

    user_uid = (request.args.get("user_uid") or "").strip()
    if user_uid:
        stmt = stmt.where(User.user_uid == user_uid)

    since_raw = (request.args.get("since") or "").strip()
    if since_raw:
        stmt = stmt.where(AuditLog.occurred_at >= _parse_iso_ts(since_raw, name="since"))

    until_raw = (request.args.get("until") or "").strip()
    if until_raw:
        stmt = stmt.where(AuditLog.occurred_at <= _parse_iso_ts(until_raw, name="until"))

    q = (request.args.get("q") or "").strip()
    if q:
        like = f"%{escape_like(q)}%"
        stmt = stmt.where(
            AuditLog.entity_type.ilike(like, escape="\\")
            | AuditLog.action.ilike(like, escape="\\")
            | AuditLog.entity_id.ilike(like, escape="\\")
            | User.full_name.ilike(like, escape="\\")
            | User.user_uid.ilike(like, escape="\\")
        )

    total = db.session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.session.execute(
        stmt.order_by(AuditLog.occurred_at.desc(), AuditLog.id.desc()).offset((page - 1) * page_size).limit(page_size)
    ).all()

    items = [
        {
            "id": entry.id,
            "occurred_at": entry.occurred_at.isoformat(),
            "entity_type": entry.entity_type,
            "entity_id": entry.entity_id,
            "action": entry.action,
            "before": entry.before,
            "after": entry.after,
            "user_id": entry.user_id,
            "user_uid": user_uid,
            "user_full_name": full_name,
            "ip": str(entry.ip) if entry.ip is not None else None,
            "user_agent": entry.user_agent,
        }
        for entry, user_uid, full_name in rows
    ]

    return jsonify(
        {
            "items": items,
            "page": page,
            "page_size": page_size,
            "total": int(total),
        }
    )


@admin_audit_bp.post("/cleanup")
@login_required
@require_roles("admin")
def cleanup() -> tuple:
    raw = request.args.get("older_than_days") or str(DEFAULT_RETENTION_DAYS)
    try:
        days = int(raw)
    except ValueError as e:
        raise ValidationError("older_than_days must be an integer", code="bad_days") from e
    if days < 30:
        raise ValidationError(
            "minimum retention window is 30 days; refusing to delete anything more recent",
            code="too_aggressive",
        )

    cutoff = datetime.now(UTC) - timedelta(days=days)
    # Only purge events for the caller's tenant — cross-tenant cleanup is
    # not allowed even for admins. Tenant-null events (e.g. failed logins
    # before the user is bound) are left alone.
    candidates = db.session.execute(
        select(func.count(AuditLog.id)).where(
            AuditLog.tenant_id == current_user.tenant_id,
            AuditLog.occurred_at < cutoff,
        )
    ).scalar_one()

    result = db.session.execute(
        delete(AuditLog).where(
            AuditLog.tenant_id == current_user.tenant_id,
            AuditLog.occurred_at < cutoff,
        )
    )
    deleted = int(result.rowcount or 0)

    emit_event(
        action="audit_retention_cleanup",
        entity_type="AuditLog",
        entity_id="*",
        tenant_id=current_user.tenant_id,
        after={
            "older_than_days": days,
            "cutoff": cutoff.isoformat(),
            "deleted": deleted,
        },
    )
    db.session.commit()

    return (
        jsonify(
            {
                "older_than_days": days,
                "cutoff": cutoff.isoformat(),
                "matched": int(candidates),
                "deleted": deleted,
            }
        ),
        200,
    )
