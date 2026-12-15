"""Tenant-scoped incident_report table for auto-populated reports and locate packets.

Revision ID: 0044_incident_reports
Revises: 0040_gis_laterals_and_tie_notes
Create Date: 2026-12-15 16:30:00.000000
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0044_incident_reports"
down_revision = "0040_gis_laterals_and_tie_notes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "incident_report",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="RESTRICT", name="fk_incident_report_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column("report_number", sa.String(length=32), nullable=False),
        sa.Column("report_type", sa.String(length=32), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="draft"),
        sa.Column(
            "work_order_id",
            sa.BigInteger(),
            sa.ForeignKey(
                "work_order.id",
                ondelete="SET NULL",
                name="fk_incident_report_work_order_id_work_order",
            ),
            nullable=True,
        ),
        sa.Column(
            "asset_id",
            sa.BigInteger(),
            sa.ForeignKey(
                "asset.id",
                ondelete="SET NULL",
                name="fk_incident_report_asset_id_asset",
            ),
            nullable=True,
        ),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finalized_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "finalized_by",
            sa.BigInteger(),
            sa.ForeignKey("user.id", ondelete="SET NULL", name="fk_incident_report_finalized_by_user"),
            nullable=True,
        ),
        sa.Column(
            "created_by",
            sa.BigInteger(),
            sa.ForeignKey("user.id", ondelete="RESTRICT", name="fk_incident_report_created_by_user"),
            nullable=False,
        ),
        sa.Column(
            "report_snapshot",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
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
        sa.PrimaryKeyConstraint("id", name="pk_incident_report"),
        sa.UniqueConstraint("tenant_id", "report_number", name="uq_incident_report_tenant_id_report_number"),
        sa.CheckConstraint(
            "report_type IN ('watermain_break', 'sewer_backup', 'locate_request', 'door_hanger_packet')",
            name="ck_incident_report_report_type",
        ),
        sa.CheckConstraint(
            "status IN ('draft', 'finalized')",
            name="ck_incident_report_status",
        ),
    )
    op.create_index("ix_incident_report_tenant_id", "incident_report", ["tenant_id"])
    op.create_index(
        "ix_incident_report_tenant_type_occurred",
        "incident_report",
        ["tenant_id", "report_type", "occurred_at"],
    )
    op.create_index("ix_incident_report_tenant_work_order", "incident_report", ["tenant_id", "work_order_id"])
    op.create_index("ix_incident_report_tenant_asset", "incident_report", ["tenant_id", "asset_id"])
    op.create_index("ix_incident_report_tenant_status", "incident_report", ["tenant_id", "status"])


def downgrade() -> None:
    op.drop_index("ix_incident_report_tenant_status", table_name="incident_report")
    op.drop_index("ix_incident_report_tenant_asset", table_name="incident_report")
    op.drop_index("ix_incident_report_tenant_work_order", table_name="incident_report")
    op.drop_index("ix_incident_report_tenant_type_occurred", table_name="incident_report")
    op.drop_index("ix_incident_report_tenant_id", table_name="incident_report")
    op.drop_table("incident_report")
