"""Maintenance Planner Workspace ORM models.

Tables introduced in migration ``0047_planner_workspace``:
- ``pm_rule`` — conditional JSONB PM interval rules per asset class & attributes.
- ``planner_backlog_item`` — closed-loop defect intake and deferred-PM aging queue.
- ``inspection_program`` — multi-year inspection cycle programs (PACP, manhole, etc.).
"""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Integer,
    Numeric,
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
from app.models.work_order import VALID_CATEGORIES as WO_VALID_CATEGORIES
from app.models.work_order import VALID_PRIORITIES as WO_VALID_PRIORITIES

PM_REGULATORY_FRAMEWORKS: tuple[str, ...] = (
    "MECP",
    "AWWA",
    "O. Reg. 170/03",
    "O. Reg. 588/17",
    "internal",
)

BACKLOG_SOURCE_TYPES: tuple[str, ...] = (
    "seized_valve",
    "frozen_service",
    "pacp_defect",
    "deferred_pm",
    "manual",
)

BACKLOG_SEVERITIES: tuple[str, ...] = (
    "low",
    "medium",
    "high",
    "critical",
)

BACKLOG_STATUSES: tuple[str, ...] = (
    "open",
    "deferred",
    "scheduled",
    "resolved",
)

INSPECTION_PROGRAM_TYPES: tuple[str, ...] = (
    "pacp_cctv",
    "manhole_condition",
    "hydrant_flow",
    "valve_exercise",
    "custom",
)

INSPECTION_PROGRAM_STATUSES: tuple[str, ...] = (
    "planned",
    "active",
    "completed",
)


def _enum_check(values: tuple[str, ...], column: str) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


class PmRule(Base, TenantScopedMixin, TimestampMixin, SoftDeleteMixin, AuditableMixin):
    """Conditional JSONB preventative-maintenance interval rule.

    A rule applies to active tenant assets of ``class_code`` whose JSONB ``attrs``
    contain every key/value pair in ``attr_match`` (Postgres ``@>`` semantics).
    The most specific matching rule (most matching JSONB keys, shortest interval
    tie-breaker) governs the asset.
    """

    __tablename__ = "pm_rule"
    __table_args__ = (
        CheckConstraint("interval_days > 0", name="ck_pm_rule_interval_days_pos"),
        CheckConstraint("estimated_hours > 0", name="ck_pm_rule_estimated_hours_pos"),
        CheckConstraint(
            f"regulatory_framework IS NULL OR {_enum_check(PM_REGULATORY_FRAMEWORKS, 'regulatory_framework')}",
            name="ck_pm_rule_regulatory_framework",
        ),
        CheckConstraint(
            _enum_check(WO_VALID_CATEGORIES, "work_category"),
            name="ck_pm_rule_work_category",
        ),
        CheckConstraint(
            _enum_check(WO_VALID_PRIORITIES, "priority"),
            name="ck_pm_rule_priority",
        ),
        Index("ix_pm_rule_tenant_class_active", "tenant_id", "class_code", "is_active"),
        Index(
            "ix_pm_rule_attr_match_gin",
            "attr_match",
            postgresql_using="gin",
            postgresql_ops={"attr_match": "jsonb_path_ops"},
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    class_code: Mapped[str] = mapped_column(
        String(32),
        ForeignKey("asset_class.code", name="fk_pm_rule_class_code_asset_class"),
        nullable=False,
        index=True,
    )
    attr_match: Mapped[dict[str, Any]] = mapped_column(
        JSONB,
        nullable=False,
        default=dict,
        server_default=text("'{}'::jsonb"),
    )
    interval_days: Mapped[int] = mapped_column(Integer, nullable=False)
    regulatory_framework: Mapped[str | None] = mapped_column(String(32), nullable=True)
    work_category: Mapped[str] = mapped_column(
        String(32), nullable=False, default="flushing", server_default="flushing"
    )
    priority: Mapped[str] = mapped_column(String(16), nullable=False, default="normal", server_default="normal")
    estimated_hours: Mapped[Decimal] = mapped_column(
        Numeric(6, 2),
        nullable=False,
        default=Decimal("1.00"),
        server_default="1.00",
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)


class PlannerBacklogItem(Base, TenantScopedMixin, TimestampMixin, SoftDeleteMixin, AuditableMixin):
    """Closed-loop defect intake & deferred-PM aging backlog item."""

    __tablename__ = "planner_backlog_item"
    __table_args__ = (
        CheckConstraint(
            _enum_check(BACKLOG_SOURCE_TYPES, "source_type"),
            name="ck_planner_backlog_item_source_type",
        ),
        CheckConstraint(
            _enum_check(BACKLOG_SEVERITIES, "severity"),
            name="ck_planner_backlog_item_severity",
        ),
        CheckConstraint(
            _enum_check(BACKLOG_STATUSES, "status"),
            name="ck_planner_backlog_item_status",
        ),
        CheckConstraint("estimated_hours > 0", name="ck_planner_backlog_item_est_hours_pos"),
        Index("ix_planner_backlog_tenant_status", "tenant_id", "status"),
        Index("ix_planner_backlog_tenant_source", "tenant_id", "source_type"),
        Index(
            "uq_planner_backlog_tenant_dedup_key",
            "tenant_id",
            "dedup_key",
            unique=True,
            postgresql_where=text("dedup_key IS NOT NULL AND deleted_at IS NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    source_type: Mapped[str] = mapped_column(String(32), nullable=False)
    asset_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("asset.id", ondelete="SET NULL", name="fk_planner_backlog_item_asset_id_asset"),
        nullable=True,
    )
    inspection_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("inspection.id", ondelete="SET NULL", name="fk_planner_backlog_item_inspection_id_inspection"),
        nullable=True,
    )
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    severity: Mapped[str] = mapped_column(String(16), nullable=False, default="medium", server_default="medium")
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="open", server_default="open")
    estimated_hours: Mapped[Decimal] = mapped_column(
        Numeric(6, 2),
        nullable=False,
        default=Decimal("2.00"),
        server_default="2.00",
    )
    deferred_until: Mapped[date | None] = mapped_column(Date, nullable=True)
    deferral_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    work_order_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("work_order.id", ondelete="SET NULL", name="fk_planner_backlog_item_work_order_id_work_order"),
        nullable=True,
    )
    dedup_key: Mapped[str | None] = mapped_column(String(128), nullable=True)
    detected_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


class InspectionProgram(Base, TenantScopedMixin, TimestampMixin, SoftDeleteMixin, AuditableMixin):
    """Multi-year capital/operational inspection cycle program (PACP CCTV, manhole, etc.)."""

    __tablename__ = "inspection_program"
    __table_args__ = (
        CheckConstraint(
            _enum_check(INSPECTION_PROGRAM_TYPES, "program_type"),
            name="ck_inspection_program_program_type",
        ),
        CheckConstraint(
            _enum_check(INSPECTION_PROGRAM_STATUSES, "status"),
            name="ck_inspection_program_status",
        ),
        CheckConstraint("end_year >= start_year", name="ck_inspection_program_year_range"),
        CheckConstraint("cycle_years > 0", name="ck_inspection_program_cycle_years_pos"),
        CheckConstraint(
            "annual_budget IS NULL OR annual_budget >= 0",
            name="ck_inspection_program_annual_budget_nonneg",
        ),
        Index("ix_inspection_program_tenant_status", "tenant_id", "status"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=False), primary_key=True)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    program_type: Mapped[str] = mapped_column(String(32), nullable=False)
    start_year: Mapped[int] = mapped_column(Integer, nullable=False)
    end_year: Mapped[int] = mapped_column(Integer, nullable=False)
    cycle_years: Mapped[int] = mapped_column(Integer, nullable=False, default=5, server_default="5")
    target_class_codes: Mapped[list[str]] = mapped_column(
        JSONB,
        nullable=False,
        default=list,
        server_default=text("'[]'::jsonb"),
    )
    service_area_ids: Mapped[list[int]] = mapped_column(
        JSONB,
        nullable=False,
        default=list,
        server_default=text("'[]'::jsonb"),
    )
    annual_budget: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="active", server_default="active")
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
