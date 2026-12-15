"""Tenant-scoped water_quality_reading table and out_of_service asset status.

Revision ID: 0043_water_quality_readings
Revises: 0042_shift_profiles_and_material_presets
Create Date: 2026-12-15 16:30:00.000000
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0043_water_quality_readings"
down_revision = "0042_shift_profiles_and_material_presets"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Allow temporary 'out_of_service' status for bagged hydrants and inoperable valves.
    op.drop_constraint("ck_asset_status", "asset", type_="check")
    op.create_check_constraint(
        "ck_asset_status",
        "asset",
        "status IN ('active', 'out_of_service', 'abandoned', 'removed', 'proposed')",
    )

    op.create_table(
        "water_quality_reading",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="RESTRICT", name="fk_water_quality_reading_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column(
            "asset_id",
            sa.BigInteger(),
            sa.ForeignKey("asset.id", ondelete="RESTRICT", name="fk_water_quality_reading_asset_id_asset"),
            nullable=False,
        ),
        sa.Column(
            "work_order_id",
            sa.BigInteger(),
            sa.ForeignKey(
                "work_order.id",
                ondelete="SET NULL",
                name="fk_water_quality_reading_work_order_id_work_order",
            ),
            nullable=True,
        ),
        sa.Column(
            "recorded_by",
            sa.BigInteger(),
            sa.ForeignKey("user.id", ondelete="RESTRICT", name="fk_water_quality_reading_recorded_by_user"),
            nullable=False,
        ),
        sa.Column("sampled_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("free_chlorine_mg_l", sa.Numeric(precision=6, scale=3), nullable=True),
        sa.Column("total_chlorine_mg_l", sa.Numeric(precision=6, scale=3), nullable=True),
        sa.Column("turbidity_ntu", sa.Numeric(precision=7, scale=3), nullable=True),
        sa.Column("temperature_c", sa.Numeric(precision=5, scale=2), nullable=True),
        sa.Column("flush_duration_min", sa.Integer(), nullable=True),
        sa.Column("low_residual_flag", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("oro_reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "oro_reviewed_by",
            sa.BigInteger(),
            sa.ForeignKey("user.id", ondelete="SET NULL", name="fk_water_quality_reading_oro_reviewed_by_user"),
            nullable=True,
        ),
        sa.Column("oro_notes", sa.Text(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_water_quality_reading"),
        sa.CheckConstraint(
            "free_chlorine_mg_l IS NULL OR (free_chlorine_mg_l >= 0 AND free_chlorine_mg_l <= 20)",
            name="ck_wqr_free_chlorine_range",
        ),
        sa.CheckConstraint(
            "total_chlorine_mg_l IS NULL OR (total_chlorine_mg_l >= 0 AND total_chlorine_mg_l <= 20)",
            name="ck_wqr_total_chlorine_range",
        ),
        sa.CheckConstraint(
            "turbidity_ntu IS NULL OR (turbidity_ntu >= 0 AND turbidity_ntu <= 1000)",
            name="ck_wqr_turbidity_range",
        ),
        sa.CheckConstraint(
            "flush_duration_min IS NULL OR flush_duration_min >= 0",
            name="ck_wqr_flush_duration_nonneg",
        ),
    )
    op.create_index("ix_water_quality_reading_tenant_id", "water_quality_reading", ["tenant_id"])
    op.create_index(
        "ix_water_quality_reading_tenant_asset_sampled",
        "water_quality_reading",
        ["tenant_id", "asset_id", "sampled_at"],
    )
    op.create_index(
        "ix_water_quality_reading_tenant_low_residual",
        "water_quality_reading",
        ["tenant_id", "low_residual_flag", "oro_reviewed_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_water_quality_reading_tenant_low_residual", table_name="water_quality_reading")
    op.drop_index("ix_water_quality_reading_tenant_asset_sampled", table_name="water_quality_reading")
    op.drop_index("ix_water_quality_reading_tenant_id", table_name="water_quality_reading")
    op.drop_table("water_quality_reading")

    op.execute("UPDATE asset SET status = 'active' WHERE status = 'out_of_service'")
    op.drop_constraint("ck_asset_status", "asset", type_="check")
    op.create_check_constraint(
        "ck_asset_status",
        "asset",
        "status IN ('active', 'abandoned', 'removed', 'proposed')",
    )
