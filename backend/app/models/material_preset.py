from __future__ import annotations

from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Identity,
    Numeric,
    String,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.extensions import Base
from app.models.mixins import AuditableMixin, TenantScopedMixin, TimestampMixin


class MaterialPreset(Base, TenantScopedMixin, TimestampMixin, AuditableMixin):
    """Tenant-scoped truck-stock material catalog used for 1-tap quick-complete."""

    __tablename__ = "material_presets"
    __table_args__ = (
        UniqueConstraint("tenant_id", "code", name="uq_material_presets_tenant_code"),
        CheckConstraint("default_qty >= 0", name="ck_material_presets_default_qty_nonneg"),
        CheckConstraint(
            "unit_cost IS NULL OR unit_cost >= 0",
            name="ck_material_presets_unit_cost_nonneg",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    description: Mapped[str] = mapped_column(String(255), nullable=False)
    unit: Mapped[str | None] = mapped_column(String(32), nullable=True)
    default_qty: Mapped[Decimal] = mapped_column(
        Numeric(12, 3),
        nullable=False,
        default=Decimal("1"),
        server_default="1",
    )
    unit_cost: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    work_categories: Mapped[list[str]] = mapped_column(
        JSONB,
        nullable=False,
        default=list,
        server_default="[]",
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
