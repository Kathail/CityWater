from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from app.models.asset import Asset

from geoalchemy2 import Geometry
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
    String,
    Text,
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

VALID_TYPES: tuple[str, ...] = ("planned", "reactive")
VALID_CATEGORIES: tuple[str, ...] = (
    "main_break",
    "flushing",
    "valve_exercise",
    "cleaning",
    "inspection",
    "investigation",  # added in 0026 for the discoloured-water task
    "repair",
    "install",
    "other",
)
VALID_PRIORITIES: tuple[str, ...] = ("low", "normal", "high", "emergency")
VALID_STATUSES: tuple[str, ...] = (
    "draft",
    "open",
    "assigned",
    "in_progress",
    "on_hold",
    "completed",
    "cancelled",
)
VALID_ATTACHMENT_KINDS: tuple[str, ...] = ("photo", "doc", "sketch")


def _enum_check(values: tuple[str, ...], column: str) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class WorkOrder(Base, TenantScopedMixin, TimestampMixin, SoftDeleteMixin, AuditableMixin):
    __tablename__ = "work_order"
    __table_args__ = (
        UniqueConstraint("tenant_id", "wo_number", name="uq_work_order_tenant_id_wo_number"),
        CheckConstraint(_enum_check(VALID_TYPES, "type"), name="ck_work_order_type"),
        CheckConstraint(_enum_check(VALID_CATEGORIES, "category"), name="ck_work_order_category"),
        CheckConstraint(_enum_check(VALID_PRIORITIES, "priority"), name="ck_work_order_priority"),
        CheckConstraint(_enum_check(VALID_STATUSES, "status"), name="ck_work_order_status"),
        CheckConstraint("quoted_cost IS NULL OR quoted_cost >= 0", name="quoted_cost_nonneg"),
        CheckConstraint("invoiced_cost IS NULL OR invoiced_cost >= 0", name="invoiced_cost_nonneg"),
        Index("ix_work_order_tenant_contractor", "tenant_id", "contractor_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    wo_number: Mapped[str] = mapped_column(String(32), nullable=False)
    type: Mapped[str] = mapped_column(String(16), nullable=False)
    category: Mapped[str] = mapped_column(String(32), nullable=False)
    priority: Mapped[str] = mapped_column(String(16), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="draft", server_default="draft")
    title: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    asset_id: Mapped[int | None] = mapped_column(BigInteger, ForeignKey("asset.id", ondelete="SET NULL"), nullable=True)
    location: Mapped[Any | None] = mapped_column(
        Geometry(geometry_type="POINT", srid=4326, spatial_index=False), nullable=True
    )
    # FK lives in migration 0015 with a deferred name to dodge the
    # 0010↔0015 circular dependency. Declaring it here keeps autogenerate
    # honest and lets relationships flow through `wo_template`.
    template_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("wo_template.id", ondelete="SET NULL", name="fk_work_order_template_id_wo_template"),
        nullable=True,
    )
    service_request_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("service_request.id", ondelete="SET NULL"),
        nullable=True,
    )
    schedule_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("schedule.id", ondelete="SET NULL"),
        nullable=True,
    )
    scheduled_for: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    due_by: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reported_by: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("user.id", ondelete="SET NULL"), nullable=True
    )
    assigned_to: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("user.id", ondelete="SET NULL"), nullable=True
    )
    crew_id: Mapped[int | None] = mapped_column(BigInteger, ForeignKey("crew.id", ondelete="SET NULL"), nullable=True)
    contractor_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("contractor.id", ondelete="SET NULL", name="fk_work_order_contractor_id_contractor"),
        nullable=True,
    )
    po_number: Mapped[str | None] = mapped_column(String(64), nullable=True)
    quoted_cost: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    invoiced_cost: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    contractor_signed_off_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    contractor_signed_off_by: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("user.id", ondelete="SET NULL", name="fk_work_order_contractor_signed_off_by_user"),
        nullable=True,
    )
    resolution: Mapped[str | None] = mapped_column(Text, nullable=True)
    attrs: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    # Free-text override populated when the operator's address differs
    # from the linked asset's `address_cached`. Empty/null = no override.
    address_override: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Task-driven UI: the task definition governing this WO's form,
    # procedure, and completion contract. NULL for ad-hoc / legacy WOs.
    task_definition_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("task_definition.id", ondelete="SET NULL"),
        nullable=True,
    )
    # Operator answers to the task's form fields. Separate from `attrs`
    # (asset-class schema payload) and from raw columns like priority.
    task_data: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")

    # Eager-loaded so the resolver can read through without round-trips.
    asset_obj: Mapped[Asset | None] = relationship(  # type: ignore[name-defined]  # forward-ref
        "Asset", foreign_keys=[asset_id], lazy="joined"
    )

    tasks: Mapped[list[WorkOrderTask]] = relationship(
        "WorkOrderTask",
        cascade="all, delete-orphan",
        order_by="WorkOrderTask.sequence, WorkOrderTask.id",
        lazy="select",
    )
    time_logs: Mapped[list[WorkOrderTimeLog]] = relationship(
        "WorkOrderTimeLog",
        cascade="all, delete-orphan",
        lazy="select",
    )
    materials: Mapped[list[WorkOrderMaterial]] = relationship(
        "WorkOrderMaterial",
        cascade="all, delete-orphan",
        lazy="select",
    )
    attachments: Mapped[list[WorkOrderAttachment]] = relationship(
        "WorkOrderAttachment",
        cascade="all, delete-orphan",
        lazy="select",
    )


class WorkOrderTask(Base, TimestampMixin, AuditableMixin):
    __tablename__ = "work_order_task"

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    work_order_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("work_order.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    sequence: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    title: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_complete: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_by: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("user.id", ondelete="SET NULL"), nullable=True
    )


class WorkOrderTimeLog(Base, TenantScopedMixin, TimestampMixin, AuditableMixin):
    """Per-user labour log on a WO.

    `tenant_id` was denormalised onto this table in migration
    `0030_time_log_tenant_id` so the session-level tenant filter
    listener applies directly. Without it, dashboard queries that
    select straight from `work_order_time_log` summed hours across
    every tenant in the database. See WO-P0-7.
    """

    __tablename__ = "work_order_time_log"
    __table_args__ = (
        CheckConstraint("ended_at >= started_at", name="ck_work_order_time_log_order"),
        CheckConstraint("hours_decimal >= 0", name="ck_work_order_time_log_nonneg"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    work_order_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("work_order.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("user.id", ondelete="RESTRICT"), nullable=False)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ended_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    hours_decimal: Mapped[Decimal] = mapped_column(Numeric(7, 2), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)


class WorkOrderMaterial(Base, TimestampMixin, AuditableMixin):
    __tablename__ = "work_order_material"
    __table_args__ = (CheckConstraint("quantity >= 0", name="ck_work_order_material_qty_nonneg"),)

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    work_order_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("work_order.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    material_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    description: Mapped[str] = mapped_column(String, nullable=False)
    quantity: Mapped[Decimal] = mapped_column(Numeric(12, 3), nullable=False)
    unit: Mapped[str | None] = mapped_column(String(16), nullable=True)
    unit_cost: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)


class WorkOrderAttachment(Base, TimestampMixin, AuditableMixin):
    __tablename__ = "work_order_attachment"
    __table_args__ = (
        CheckConstraint(
            _enum_check(VALID_ATTACHMENT_KINDS, "kind"),
            name="ck_work_order_attachment_kind",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    work_order_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("work_order.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    s3_key: Mapped[str] = mapped_column(String, nullable=False)
    content_type: Mapped[str] = mapped_column(String(128), nullable=False)
    original_filename: Mapped[str] = mapped_column(String, nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    taken_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    geo: Mapped[Any | None] = mapped_column(
        Geometry(geometry_type="POINT", srid=4326, spatial_index=False), nullable=True
    )
    uploaded_by: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("user.id", ondelete="SET NULL"), nullable=True
    )
