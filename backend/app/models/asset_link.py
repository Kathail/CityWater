from __future__ import annotations

from sqlalchemy import BigInteger, CheckConstraint, ForeignKey, Identity, Index, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.extensions import Base
from app.models.mixins import AuditableMixin, TenantScopedMixin, TimestampMixin

ASSET_LINK_TYPES: tuple[str, ...] = ("connected_to", "feeds", "isolates", "drains_to")


class AssetLink(Base, TenantScopedMixin, TimestampMixin, AuditableMixin):
    """Topological edge between two assets within a tenant (e.g., water main ↔ valve,
    hydrant ↔ main, manhole ↔ sewer pipe). Powers main-break valve isolation traces."""

    __tablename__ = "asset_link"
    __table_args__ = (
        CheckConstraint("from_asset_id <> to_asset_id", name="ck_asset_link_no_self"),
        CheckConstraint(
            f"link_type IN ({', '.join(repr(v) for v in ASSET_LINK_TYPES)})",
            name="ck_asset_link_type",
        ),
        UniqueConstraint(
            "tenant_id",
            "from_asset_id",
            "to_asset_id",
            "link_type",
            name="uq_asset_link_edge",
        ),
        Index("ix_asset_link_tenant_from", "tenant_id", "from_asset_id"),
        Index("ix_asset_link_tenant_to", "tenant_id", "to_asset_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    from_asset_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("asset.id", ondelete="CASCADE", name="fk_asset_link_from_asset_id_asset"),
        nullable=False,
    )
    to_asset_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("asset.id", ondelete="CASCADE", name="fk_asset_link_to_asset_id_asset"),
        nullable=False,
    )
    link_type: Mapped[str] = mapped_column(
        String(32), nullable=False, default="connected_to", server_default="connected_to"
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
