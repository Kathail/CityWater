"""Add operator shift_profile JSONB column on user and tenant-scoped material_presets table.

Revision ID: 0042_shift_profiles_and_material_presets
Revises: 0041_contractors_and_wo_contracting
Create Date: 2026-12-15 15:30:00.000000
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0042_shift_profiles_and_material_presets"
down_revision = "0041_contractors_and_wo_contracting"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "user",
        sa.Column(
            "shift_profile",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
    )

    op.create_table(
        "material_presets",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), primary_key=True),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="CASCADE", name="fk_material_presets_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column("code", sa.String(length=64), nullable=False),
        sa.Column("description", sa.String(length=255), nullable=False),
        sa.Column("unit", sa.String(length=32), nullable=True),
        sa.Column("default_qty", sa.Numeric(12, 3), nullable=False, server_default=sa.text("1")),
        sa.Column("unit_cost", sa.Numeric(12, 2), nullable=True),
        sa.Column(
            "work_categories",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.UniqueConstraint("tenant_id", "code", name="uq_material_presets_tenant_code"),
        sa.CheckConstraint("default_qty >= 0", name="ck_material_presets_default_qty_nonneg"),
        sa.CheckConstraint(
            "unit_cost IS NULL OR unit_cost >= 0",
            name="ck_material_presets_unit_cost_nonneg",
        ),
    )
    op.create_index("ix_material_presets_tenant_id", "material_presets", ["tenant_id"])
    op.create_index("ix_material_presets_tenant_active", "material_presets", ["tenant_id", "is_active"])
    op.create_index(
        "ix_material_presets_work_categories_gin",
        "material_presets",
        ["work_categories"],
        postgresql_using="gin",
        postgresql_ops={"work_categories": "jsonb_path_ops"},
    )


def downgrade() -> None:
    op.drop_index("ix_material_presets_work_categories_gin", table_name="material_presets")
    op.drop_index("ix_material_presets_tenant_active", table_name="material_presets")
    op.drop_index("ix_material_presets_tenant_id", table_name="material_presets")
    op.drop_table("material_presets")
    op.drop_column("user", "shift_profile")
