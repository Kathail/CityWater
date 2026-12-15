from __future__ import annotations

from datetime import datetime
from typing import Any

from geoalchemy2 import Geometry
from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    String,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.extensions import Base
from app.models.mixins import AuditableMixin, TenantScopedMixin, TimestampMixin

VALID_DISPATCH_STATUSES: tuple[str, ...] = (
    "available",
    "en_route",
    "on_site",
    "out_of_service",
)


def _enum_check(values: tuple[str, ...], column: str) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class Crew(Base, TenantScopedMixin, TimestampMixin, AuditableMixin):
    __tablename__ = "crew"
    __table_args__ = (
        CheckConstraint(_enum_check(VALID_DISPATCH_STATUSES, "dispatch_status"), name="ck_crew_dispatch_status"),
        Index("ix_crew_current_location_gist", "current_location", postgresql_using="gist"),
        Index("ix_crew_active_wo", "active_work_order_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
    lead_user_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("user.id", ondelete="SET NULL"),
        nullable=True,
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    dispatch_status: Mapped[str] = mapped_column(
        String(24),
        nullable=False,
        default="available",
        server_default="available",
    )
    equipment_kits: Mapped[list[str]] = mapped_column(
        JSONB,
        nullable=False,
        default=list,
        server_default=text("'[]'::jsonb"),
    )
    current_location: Mapped[Any | None] = mapped_column(
        Geometry(geometry_type="POINT", srid=4326, spatial_index=False),
        nullable=True,
    )
    status_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    active_work_order_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("work_order.id", ondelete="SET NULL", name="fk_crew_active_work_order_id_work_order"),
        nullable=True,
    )


class CrewMember(Base):
    __tablename__ = "crew_member"

    crew_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("crew.id", ondelete="CASCADE"),
        primary_key=True,
    )
    user_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("user.id", ondelete="CASCADE"),
        primary_key=True,
    )
