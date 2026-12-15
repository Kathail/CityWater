"""Maintenance Planner Workspace tables: pm_rule, planner_backlog_item, inspection_program.

Revision ID: 0047_planner_workspace
Revises: 0044_incident_reports
Create Date: 2026-12-15 17:35:00.000000
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0047_planner_workspace"
down_revision = "0044_incident_reports"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "pm_rule",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="RESTRICT", name="fk_pm_rule_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column(
            "class_code",
            sa.String(length=32),
            sa.ForeignKey("asset_class.code", name="fk_pm_rule_class_code_asset_class"),
            nullable=False,
        ),
        sa.Column(
            "attr_match",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        sa.Column("interval_days", sa.Integer(), nullable=False),
        sa.Column("regulatory_framework", sa.String(length=32), nullable=True),
        sa.Column("work_category", sa.String(length=32), nullable=False, server_default="flushing"),
        sa.Column("priority", sa.String(length=16), nullable=False, server_default="normal"),
        sa.Column("estimated_hours", sa.Numeric(precision=6, scale=2), nullable=False, server_default="1.00"),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_pm_rule"),
        sa.CheckConstraint("interval_days > 0", name="ck_pm_rule_interval_days_pos"),
        sa.CheckConstraint("estimated_hours > 0", name="ck_pm_rule_estimated_hours_pos"),
        sa.CheckConstraint(
            "regulatory_framework IS NULL OR regulatory_framework IN "
            "('MECP', 'AWWA', 'O. Reg. 170/03', 'O. Reg. 588/17', 'internal')",
            name="ck_pm_rule_regulatory_framework",
        ),
        sa.CheckConstraint(
            "work_category IN ('main_break', 'flushing', 'valve_exercise', 'cleaning', "
            "'inspection', 'investigation', 'repair', 'install', 'other')",
            name="ck_pm_rule_work_category",
        ),
        sa.CheckConstraint(
            "priority IN ('low', 'normal', 'high', 'emergency')",
            name="ck_pm_rule_priority",
        ),
    )
    op.create_index("ix_pm_rule_tenant_id", "pm_rule", ["tenant_id"])
    op.create_index("ix_pm_rule_class_code", "pm_rule", ["class_code"])
    op.create_index("ix_pm_rule_tenant_class_active", "pm_rule", ["tenant_id", "class_code", "is_active"])
    op.create_index(
        "ix_pm_rule_attr_match_gin",
        "pm_rule",
        ["attr_match"],
        postgresql_using="gin",
        postgresql_ops={"attr_match": "jsonb_path_ops"},
    )

    op.create_table(
        "planner_backlog_item",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="RESTRICT", name="fk_planner_backlog_item_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column("source_type", sa.String(length=32), nullable=False),
        sa.Column(
            "asset_id",
            sa.BigInteger(),
            sa.ForeignKey("asset.id", ondelete="SET NULL", name="fk_planner_backlog_item_asset_id_asset"),
            nullable=True,
        ),
        sa.Column(
            "inspection_id",
            sa.BigInteger(),
            sa.ForeignKey(
                "inspection.id",
                ondelete="SET NULL",
                name="fk_planner_backlog_item_inspection_id_inspection",
            ),
            nullable=True,
        ),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("severity", sa.String(length=16), nullable=False, server_default="medium"),
        sa.Column("status", sa.String(length=24), nullable=False, server_default="open"),
        sa.Column("estimated_hours", sa.Numeric(precision=6, scale=2), nullable=False, server_default="2.00"),
        sa.Column("deferred_until", sa.Date(), nullable=True),
        sa.Column("deferral_reason", sa.Text(), nullable=True),
        sa.Column(
            "work_order_id",
            sa.BigInteger(),
            sa.ForeignKey(
                "work_order.id",
                ondelete="SET NULL",
                name="fk_planner_backlog_item_work_order_id_work_order",
            ),
            nullable=True,
        ),
        sa.Column("dedup_key", sa.String(length=128), nullable=True),
        sa.Column("detected_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_planner_backlog_item"),
        sa.CheckConstraint(
            "source_type IN ('seized_valve', 'frozen_service', 'pacp_defect', 'deferred_pm', 'manual')",
            name="ck_planner_backlog_item_source_type",
        ),
        sa.CheckConstraint(
            "severity IN ('low', 'medium', 'high', 'critical')",
            name="ck_planner_backlog_item_severity",
        ),
        sa.CheckConstraint(
            "status IN ('open', 'deferred', 'scheduled', 'resolved')",
            name="ck_planner_backlog_item_status",
        ),
        sa.CheckConstraint("estimated_hours > 0", name="ck_planner_backlog_item_est_hours_pos"),
    )
    op.create_index("ix_planner_backlog_item_tenant_id", "planner_backlog_item", ["tenant_id"])
    op.create_index("ix_planner_backlog_tenant_status", "planner_backlog_item", ["tenant_id", "status"])
    op.create_index("ix_planner_backlog_tenant_source", "planner_backlog_item", ["tenant_id", "source_type"])
    op.create_index(
        "uq_planner_backlog_tenant_dedup_key",
        "planner_backlog_item",
        ["tenant_id", "dedup_key"],
        unique=True,
        postgresql_where=sa.text("dedup_key IS NOT NULL AND deleted_at IS NULL"),
    )

    op.create_table(
        "inspection_program",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="RESTRICT", name="fk_inspection_program_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("program_type", sa.String(length=32), nullable=False),
        sa.Column("start_year", sa.Integer(), nullable=False),
        sa.Column("end_year", sa.Integer(), nullable=False),
        sa.Column("cycle_years", sa.Integer(), nullable=False, server_default="5"),
        sa.Column(
            "target_class_codes",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column(
            "service_area_ids",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("annual_budget", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("status", sa.String(length=24), nullable=False, server_default="active"),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_inspection_program"),
        sa.CheckConstraint(
            "program_type IN ('pacp_cctv', 'manhole_condition', 'hydrant_flow', 'valve_exercise', 'custom')",
            name="ck_inspection_program_program_type",
        ),
        sa.CheckConstraint(
            "status IN ('planned', 'active', 'completed')",
            name="ck_inspection_program_status",
        ),
        sa.CheckConstraint("end_year >= start_year", name="ck_inspection_program_year_range"),
        sa.CheckConstraint("cycle_years > 0", name="ck_inspection_program_cycle_years_pos"),
        sa.CheckConstraint(
            "annual_budget IS NULL OR annual_budget >= 0",
            name="ck_inspection_program_annual_budget_nonneg",
        ),
    )
    op.create_index("ix_inspection_program_tenant_id", "inspection_program", ["tenant_id"])
    op.create_index("ix_inspection_program_tenant_status", "inspection_program", ["tenant_id", "status"])


def downgrade() -> None:
    op.drop_index("ix_inspection_program_tenant_status", table_name="inspection_program")
    op.drop_index("ix_inspection_program_tenant_id", table_name="inspection_program")
    op.drop_table("inspection_program")

    op.drop_index("uq_planner_backlog_tenant_dedup_key", table_name="planner_backlog_item")
    op.drop_index("ix_planner_backlog_tenant_source", table_name="planner_backlog_item")
    op.drop_index("ix_planner_backlog_tenant_status", table_name="planner_backlog_item")
    op.drop_index("ix_planner_backlog_item_tenant_id", table_name="planner_backlog_item")
    op.drop_table("planner_backlog_item")

    op.drop_index("ix_pm_rule_attr_match_gin", table_name="pm_rule")
    op.drop_index("ix_pm_rule_tenant_class_active", table_name="pm_rule")
    op.drop_index("ix_pm_rule_class_code", table_name="pm_rule")
    op.drop_index("ix_pm_rule_tenant_id", table_name="pm_rule")
    op.drop_table("pm_rule")
