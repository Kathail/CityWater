"""Contractors directory table and WorkOrder contracting columns.

Revision ID: 0041_contractors_and_wo_contracting
Revises: 0040_gis_laterals_and_tie_notes
Create Date: 2026-12-15 15:30:00.000000
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0041_contractors_and_wo_contracting"
down_revision = "0040_gis_laterals_and_tie_notes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "contractor",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="CASCADE", name="fk_contractor_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("trade", sa.String(length=64), nullable=False),
        sa.Column("contact_name", sa.String(length=160), nullable=True),
        sa.Column("phone", sa.String(length=40), nullable=True),
        sa.Column("email", sa.String(length=320), nullable=True),
        sa.Column("active_po_number", sa.String(length=64), nullable=True),
        sa.Column("contract_ref", sa.String(length=128), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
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
        sa.PrimaryKeyConstraint("id", name="pk_contractor"),
        sa.UniqueConstraint("tenant_id", "name", name="uq_contractor_tenant_name"),
    )
    op.create_index("ix_contractor_tenant_id", "contractor", ["tenant_id"])
    op.create_index("ix_contractor_tenant_trade", "contractor", ["tenant_id", "trade"])
    op.create_index("ix_contractor_tenant_active", "contractor", ["tenant_id", "is_active"])

    op.add_column("work_order", sa.Column("contractor_id", sa.BigInteger(), nullable=True))
    op.add_column("work_order", sa.Column("po_number", sa.String(length=64), nullable=True))
    op.add_column("work_order", sa.Column("quoted_cost", sa.Numeric(precision=12, scale=2), nullable=True))
    op.add_column("work_order", sa.Column("invoiced_cost", sa.Numeric(precision=12, scale=2), nullable=True))
    op.add_column(
        "work_order",
        sa.Column("contractor_signed_off_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column("work_order", sa.Column("contractor_signed_off_by", sa.BigInteger(), nullable=True))

    op.create_foreign_key(
        "fk_work_order_contractor_id_contractor",
        "work_order",
        "contractor",
        ["contractor_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_foreign_key(
        "fk_work_order_contractor_signed_off_by_user",
        "work_order",
        "user",
        ["contractor_signed_off_by"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(
        "ix_work_order_tenant_contractor",
        "work_order",
        ["tenant_id", "contractor_id"],
    )
    op.create_check_constraint(
        "quoted_cost_nonneg",
        "work_order",
        "quoted_cost IS NULL OR quoted_cost >= 0",
    )
    op.create_check_constraint(
        "invoiced_cost_nonneg",
        "work_order",
        "invoiced_cost IS NULL OR invoiced_cost >= 0",
    )


def downgrade() -> None:
    op.drop_constraint("invoiced_cost_nonneg", "work_order", type_="check")
    op.drop_constraint("quoted_cost_nonneg", "work_order", type_="check")
    op.drop_index("ix_work_order_tenant_contractor", table_name="work_order")
    op.drop_constraint("fk_work_order_contractor_signed_off_by_user", "work_order", type_="foreignkey")
    op.drop_constraint("fk_work_order_contractor_id_contractor", "work_order", type_="foreignkey")

    op.drop_column("work_order", "contractor_signed_off_by")
    op.drop_column("work_order", "contractor_signed_off_at")
    op.drop_column("work_order", "invoiced_cost")
    op.drop_column("work_order", "quoted_cost")
    op.drop_column("work_order", "po_number")
    op.drop_column("work_order", "contractor_id")

    op.drop_index("ix_contractor_tenant_active", table_name="contractor")
    op.drop_index("ix_contractor_tenant_trade", table_name="contractor")
    op.drop_index("ix_contractor_tenant_id", table_name="contractor")
    op.drop_table("contractor")
