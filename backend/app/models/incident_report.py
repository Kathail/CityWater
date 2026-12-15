from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Any

import sqlalchemy as sa
from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    String,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.extensions import Base
from app.models.mixins import (
    AuditableMixin,
    SoftDeleteMixin,
    TenantScopedMixin,
    TimestampMixin,
)

if TYPE_CHECKING:
    from app.models.asset import Asset
    from app.models.work_order import WorkOrder

VALID_INCIDENT_REPORT_TYPES: tuple[str, ...] = (
    "watermain_break",
    "sewer_backup",
    "locate_request",
    "door_hanger_packet",
)

VALID_INCIDENT_REPORT_STATUSES: tuple[str, ...] = ("draft", "finalized")


def _enum_check(values: tuple[str, ...], column: str) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class IncidentReport(Base, TenantScopedMixin, TimestampMixin, SoftDeleteMixin, AuditableMixin):
    """Auto-populated, immutable-when-finalized municipal incident / field report."""

    __tablename__ = "incident_report"
    __table_args__ = (
        UniqueConstraint("tenant_id", "report_number", name="uq_incident_report_tenant_id_report_number"),
        CheckConstraint(
            _enum_check(VALID_INCIDENT_REPORT_TYPES, "report_type"),
            name="ck_incident_report_report_type",
        ),
        CheckConstraint(
            _enum_check(VALID_INCIDENT_REPORT_STATUSES, "status"),
            name="ck_incident_report_status",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    report_number: Mapped[str] = mapped_column(String(32), nullable=False)
    report_type: Mapped[str] = mapped_column(String(32), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="draft", server_default="draft")
    work_order_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("work_order.id", ondelete="SET NULL", name="fk_incident_report_work_order_id_work_order"),
        nullable=True,
    )
    asset_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("asset.id", ondelete="SET NULL", name="fk_incident_report_asset_id_asset"),
        nullable=True,
    )
    occurred_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    finalized_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    finalized_by: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("user.id", ondelete="SET NULL", name="fk_incident_report_finalized_by_user"),
        nullable=True,
    )
    created_by: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("user.id", ondelete="RESTRICT", name="fk_incident_report_created_by_user"),
        nullable=False,
    )
    report_snapshot: Mapped[dict[str, Any]] = mapped_column(
        JSONB,
        nullable=False,
        default=dict,
        server_default=sa.text("'{}'::jsonb"),
    )

    work_order_obj: Mapped[WorkOrder | None] = relationship(
        "WorkOrder",
        foreign_keys=[work_order_id],
        lazy="select",
    )
    asset_obj: Mapped[Asset | None] = relationship(
        "Asset",
        foreign_keys=[asset_id],
        lazy="select",
    )
