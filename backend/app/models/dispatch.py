from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.extensions import Base
from app.models.mixins import (
    AuditableMixin,
    SoftDeleteMixin,
    TenantScopedMixin,
    TimestampMixin,
)

VALID_HANDOFF_ENTRY_TYPES: tuple[str, ...] = ("shift_handoff", "on_call_escalation")
VALID_HANDOFF_SEVERITIES: tuple[str, ...] = ("info", "warning", "urgent")
VALID_CALLER_NOTIF_CHANNELS: tuple[str, ...] = ("sms", "email")
VALID_CALLER_NOTIF_STATUSES: tuple[str, ...] = ("sent", "queued", "failed")


def _enum_check(values: tuple[str, ...], column: str) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class DispatchHandoffLog(Base, TenantScopedMixin, TimestampMixin, SoftDeleteMixin, AuditableMixin):
    __tablename__ = "dispatch_handoff_log"
    __table_args__ = (
        CheckConstraint(
            _enum_check(VALID_HANDOFF_ENTRY_TYPES, "entry_type"),
            name="ck_dispatch_handoff_entry_type",
        ),
        CheckConstraint(
            _enum_check(VALID_HANDOFF_SEVERITIES, "severity"),
            name="ck_dispatch_handoff_severity",
        ),
        Index("ix_dispatch_handoff_log_tenant_created", "tenant_id", "created_at"),
        Index("ix_dispatch_handoff_log_tenant_type", "tenant_id", "entry_type"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    entry_type: Mapped[str] = mapped_column(String(24), nullable=False)
    shift_label: Mapped[str | None] = mapped_column(String(64), nullable=True)
    severity: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default="info",
        server_default="info",
    )
    summary: Mapped[str] = mapped_column(Text, nullable=False)
    on_call_user_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("user.id", ondelete="SET NULL", name="fk_dispatch_handoff_on_call_user_id_user"),
        nullable=True,
    )
    service_request_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("service_request.id", ondelete="SET NULL", name="fk_dispatch_handoff_sr_id_service_request"),
        nullable=True,
    )
    work_order_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("work_order.id", ondelete="SET NULL", name="fk_dispatch_handoff_wo_id_work_order"),
        nullable=True,
    )
    created_by: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("user.id", ondelete="RESTRICT", name="fk_dispatch_handoff_created_by_user"),
        nullable=False,
    )
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    acknowledged_by: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("user.id", ondelete="SET NULL", name="fk_dispatch_handoff_acked_by_user"),
        nullable=True,
    )
    meta: Mapped[dict[str, Any]] = mapped_column(
        JSONB,
        nullable=False,
        default=dict,
        server_default=text("'{}'::jsonb"),
    )


class CallerNotificationLog(Base, TenantScopedMixin, TimestampMixin):
    __tablename__ = "caller_notification_log"
    __table_args__ = (
        CheckConstraint(
            _enum_check(VALID_CALLER_NOTIF_CHANNELS, "channel"),
            name="ck_caller_notif_channel",
        ),
        CheckConstraint(
            _enum_check(VALID_CALLER_NOTIF_STATUSES, "status"),
            name="ck_caller_notif_status",
        ),
        Index("ix_caller_notification_log_tenant_sr", "tenant_id", "service_request_id", "sent_at"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    service_request_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("service_request.id", ondelete="CASCADE", name="fk_caller_notif_sr_id_service_request"),
        nullable=False,
    )
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    template_code: Mapped[str] = mapped_column(String(48), nullable=False)
    recipient: Mapped[str] = mapped_column(String(320), nullable=False)
    subject: Mapped[str | None] = mapped_column(String(200), nullable=True)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default="sent",
        server_default="sent",
    )
    sent_by: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("user.id", ondelete="RESTRICT", name="fk_caller_notif_sent_by_user"),
        nullable=False,
    )
    sent_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
