"""sequences table + duplicate spatial index cleanup + SR geography index

Revision ID: 0037_sequences_and_spatial_index_cleanup
Revises: 0036_audit_perf_indexes_and_mvt
Create Date: 2026-12-15 02:00:00.000000

1. Creates `tenant_sequence` for atomic O(1) per-tenant code allocation
   (WO, SR, Inspection, Asset UID).
2. Drops duplicate GeoAlchemy2 auto-generated `idx_*` GIST indexes where
   explicit named `ix_*` GIST indexes already exist.
3. Adds partial geography expression GIST index `ix_service_request_location_geog`
   for `ST_DWithin(location::geography, ...)` duplicate detection queries.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0037_sequences_and_spatial_index_cleanup"
down_revision = "0036_audit_perf_indexes_and_mvt"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "tenant_sequence",
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="CASCADE", name="fk_tenant_sequence_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column("scope_key", sa.String(length=64), nullable=False),
        sa.Column("last_value", sa.Integer(), nullable=False, server_default="0"),
        sa.PrimaryKeyConstraint("tenant_id", "scope_key", name="pk_tenant_sequence"),
    )

    op.execute("DROP INDEX IF EXISTS idx_asset_geom")
    op.execute("DROP INDEX IF EXISTS idx_work_order_location")
    op.execute("DROP INDEX IF EXISTS idx_work_order_attachment_geo")
    op.execute("DROP INDEX IF EXISTS idx_service_request_location")
    op.execute("DROP INDEX IF EXISTS idx_service_area_geom")

    op.execute(
        """
        CREATE INDEX ix_service_request_location_geog
        ON service_request
        USING gist ((location::geography))
        WHERE location IS NOT NULL AND deleted_at IS NULL
        """
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_service_request_location_geog")
    op.execute("CREATE INDEX IF NOT EXISTS idx_service_area_geom ON service_area USING gist (geom)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_service_request_location ON service_request USING gist (location)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_work_order_attachment_geo ON work_order_attachment USING gist (geo)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_work_order_location ON work_order USING gist (location)")
    op.execute("CREATE INDEX IF NOT EXISTS idx_asset_geom ON asset USING gist (geom)")
    op.drop_table("tenant_sequence")
