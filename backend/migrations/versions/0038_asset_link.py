"""asset_link network connectivity table for water/sewer/storm topology & valve isolation

Revision ID: 0038_asset_link
Revises: 0037_sequences_spatial_cleanup
Create Date: 2026-12-15 04:45:00.000000
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0038_asset_link"
down_revision = "0037_sequences_spatial_cleanup"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "asset_link",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="CASCADE", name="fk_asset_link_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column(
            "from_asset_id",
            sa.BigInteger(),
            sa.ForeignKey("asset.id", ondelete="CASCADE", name="fk_asset_link_from_asset_id_asset"),
            nullable=False,
        ),
        sa.Column(
            "to_asset_id",
            sa.BigInteger(),
            sa.ForeignKey("asset.id", ondelete="CASCADE", name="fk_asset_link_to_asset_id_asset"),
            nullable=False,
        ),
        sa.Column("link_type", sa.String(length=32), nullable=False, server_default="connected_to"),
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
        sa.PrimaryKeyConstraint("id", name="pk_asset_link"),
        sa.CheckConstraint("from_asset_id <> to_asset_id", name="ck_asset_link_no_self"),
        sa.CheckConstraint(
            "link_type IN ('connected_to', 'feeds', 'isolates', 'drains_to')",
            name="ck_asset_link_type",
        ),
        sa.UniqueConstraint(
            "tenant_id",
            "from_asset_id",
            "to_asset_id",
            "link_type",
            name="uq_asset_link_edge",
        ),
    )
    op.create_index("ix_asset_link_tenant_from", "asset_link", ["tenant_id", "from_asset_id"])
    op.create_index("ix_asset_link_tenant_to", "asset_link", ["tenant_id", "to_asset_id"])


def downgrade() -> None:
    op.drop_index("ix_asset_link_tenant_to", table_name="asset_link")
    op.drop_index("ix_asset_link_tenant_from", table_name="asset_link")
    op.drop_table("asset_link")
