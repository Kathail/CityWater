from __future__ import annotations

from sqlalchemy import BigInteger, Boolean, Identity, Index, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.extensions import Base
from app.models.mixins import (
    AuditableMixin,
    SoftDeleteMixin,
    TenantScopedMixin,
    TimestampMixin,
)

CONTRACTOR_TRADES: tuple[str, ...] = (
    "paving_restoration",
    "hydrovac",
    "cctv_cipp",
    "electrical",
    "excavation",
    "general",
)


class Contractor(Base, TenantScopedMixin, TimestampMixin, SoftDeleteMixin, AuditableMixin):
    """Tenant-scoped external contractor / vendor directory entry."""

    __tablename__ = "contractor"
    __table_args__ = (
        UniqueConstraint("tenant_id", "name", name="uq_contractor_tenant_name"),
        Index("ix_contractor_tenant_trade", "tenant_id", "trade"),
        Index("ix_contractor_tenant_active", "tenant_id", "is_active"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    trade: Mapped[str] = mapped_column(String(64), nullable=False)
    contact_name: Mapped[str | None] = mapped_column(String(160), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(40), nullable=True)
    email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    active_po_number: Mapped[str | None] = mapped_column(String(64), nullable=True)
    contract_ref: Mapped[str | None] = mapped_column(String(128), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
