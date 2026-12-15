"""Tenant-scoped water quality readings (O. Reg. 170/03 free chlorine & turbidity logs)."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import TYPE_CHECKING

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Integer,
    Numeric,
    Text,
)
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
    from app.models.user import User
    from app.models.work_order import WorkOrder


class WaterQualityReading(Base, TenantScopedMixin, TimestampMixin, SoftDeleteMixin, AuditableMixin):
    """Field chlorine residual & turbidity sample logged against a hydrant or sample station.

    Under Ontario Regulation 170/03, free chlorine residuals below 0.05 mg/L in a
    distribution system trigger immediate ORO review (`low_residual_flag = True`).
    """

    __tablename__ = "water_quality_reading"
    __table_args__ = (
        CheckConstraint(
            "free_chlorine_mg_l IS NULL OR (free_chlorine_mg_l >= 0 AND free_chlorine_mg_l <= 20)",
            name="ck_wqr_free_chlorine_range",
        ),
        CheckConstraint(
            "total_chlorine_mg_l IS NULL OR (total_chlorine_mg_l >= 0 AND total_chlorine_mg_l <= 20)",
            name="ck_wqr_total_chlorine_range",
        ),
        CheckConstraint(
            "turbidity_ntu IS NULL OR (turbidity_ntu >= 0 AND turbidity_ntu <= 1000)",
            name="ck_wqr_turbidity_range",
        ),
        CheckConstraint(
            "flush_duration_min IS NULL OR flush_duration_min >= 0",
            name="ck_wqr_flush_duration_nonneg",
        ),
        Index(
            "ix_water_quality_reading_tenant_asset_sampled",
            "tenant_id",
            "asset_id",
            "sampled_at",
        ),
        Index(
            "ix_water_quality_reading_tenant_low_residual",
            "tenant_id",
            "low_residual_flag",
            "oro_reviewed_at",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    asset_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("asset.id", ondelete="RESTRICT", name="fk_water_quality_reading_asset_id_asset"),
        nullable=False,
    )
    work_order_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("work_order.id", ondelete="SET NULL", name="fk_water_quality_reading_work_order_id_work_order"),
        nullable=True,
    )
    recorded_by: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("user.id", ondelete="RESTRICT", name="fk_water_quality_reading_recorded_by_user"),
        nullable=False,
    )
    sampled_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    free_chlorine_mg_l: Mapped[Decimal | None] = mapped_column(Numeric(6, 3), nullable=True)
    total_chlorine_mg_l: Mapped[Decimal | None] = mapped_column(Numeric(6, 3), nullable=True)
    turbidity_ntu: Mapped[Decimal | None] = mapped_column(Numeric(7, 3), nullable=True)
    temperature_c: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
    flush_duration_min: Mapped[int | None] = mapped_column(Integer, nullable=True)
    low_residual_flag: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    oro_reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    oro_reviewed_by: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("user.id", ondelete="SET NULL", name="fk_water_quality_reading_oro_reviewed_by_user"),
        nullable=True,
    )
    oro_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    asset_obj: Mapped[Asset] = relationship("Asset", foreign_keys=[asset_id], lazy="select")
    work_order_obj: Mapped[WorkOrder | None] = relationship("WorkOrder", foreign_keys=[work_order_id], lazy="select")
    recorded_by_user: Mapped[User] = relationship("User", foreign_keys=[recorded_by], lazy="select")
    oro_reviewed_by_user: Mapped[User | None] = relationship("User", foreign_keys=[oro_reviewed_by], lazy="select")
