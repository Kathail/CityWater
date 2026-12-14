"""audit performance: fix assets_mvt spatial predicate + add missing indexes

Revision ID: 0036_audit_perf_indexes_and_mvt
Revises: 0035_inspection_status
Create Date: 2026-12-14 10:45:00.000000

1. Updates `assets_mvt` to filter `a.geom && ST_Transform(ST_TileEnvelope(z, x, y), 4326)`
   so Postgres uses the SRID-4326 GIST index `ix_asset_geom` instead of sequential scans.
2. Adds missing GIST index on `work_order_attachment.geo` and composite tenant indexes
   on hot query predicates for `work_order`, `inspection`, `work_order_asset`, and
   `work_order_time_log`.
"""

from __future__ import annotations

from alembic import op

revision = "0036_audit_perf_indexes_and_mvt"
down_revision = "0035_inspection_status"
branch_labels = None
depends_on = None

_MVT_UPGRADE_SQL = """
CREATE OR REPLACE FUNCTION assets_mvt(
    _tenant_id BIGINT,
    z INTEGER,
    x INTEGER,
    y INTEGER
) RETURNS bytea AS $$
DECLARE
    mvt bytea;
BEGIN
    SELECT INTO mvt ST_AsMVT(tile, 'assets', 4096, 'geom')
    FROM (
        SELECT
            ST_AsMVTGeom(
                ST_Transform(a.geom, 3857),
                ST_TileEnvelope(z, x, y),
                4096,
                64,
                true
            ) AS geom,
            a.asset_uid,
            a.class_code,
            ac.domain,
            a.status,
            a.condition,
            a.criticality
        FROM asset a
        JOIN asset_class ac ON ac.code = a.class_code
        WHERE a.tenant_id = _tenant_id
          AND a.deleted_at IS NULL
          AND a.geom && ST_Transform(ST_TileEnvelope(z, x, y), 4326)
    ) AS tile;
    RETURN COALESCE(mvt, ''::bytea);
END;
$$ LANGUAGE plpgsql STABLE PARALLEL SAFE;
"""

_MVT_DOWNGRADE_SQL = """
CREATE OR REPLACE FUNCTION assets_mvt(
    _tenant_id BIGINT,
    z INTEGER,
    x INTEGER,
    y INTEGER
) RETURNS bytea AS $$
DECLARE
    mvt bytea;
BEGIN
    SELECT INTO mvt ST_AsMVT(tile, 'assets', 4096, 'geom')
    FROM (
        SELECT
            ST_AsMVTGeom(
                ST_Transform(a.geom, 3857),
                ST_TileEnvelope(z, x, y),
                4096,
                64,
                true
            ) AS geom,
            a.asset_uid,
            a.class_code,
            ac.domain,
            a.status,
            a.condition,
            a.criticality
        FROM asset a
        JOIN asset_class ac ON ac.code = a.class_code
        WHERE a.tenant_id = _tenant_id
          AND a.deleted_at IS NULL
          AND ST_Transform(a.geom, 3857) && ST_TileEnvelope(z, x, y)
    ) AS tile;
    RETURN COALESCE(mvt, ''::bytea);
END;
$$ LANGUAGE plpgsql STABLE PARALLEL SAFE;
"""


def upgrade() -> None:
    op.execute(_MVT_UPGRADE_SQL)

    op.create_index(
        "ix_wo_attachment_geo",
        "work_order_attachment",
        ["geo"],
        postgresql_using="gist",
    )
    op.create_index(
        "ix_work_order_tenant_created",
        "work_order",
        ["tenant_id", "created_at"],
    )
    op.create_index(
        "ix_work_order_tenant_asset",
        "work_order",
        ["tenant_id", "asset_id"],
    )
    op.create_index(
        "ix_work_order_tenant_completed",
        "work_order",
        ["tenant_id", "completed_at"],
    )
    op.create_index(
        "ix_work_order_tenant_due",
        "work_order",
        ["tenant_id", "due_by"],
    )
    op.create_index(
        "ix_inspection_tenant_performed",
        "inspection",
        ["tenant_id", "performed_at"],
    )
    op.create_index(
        "ix_inspection_tenant_wo",
        "inspection",
        ["tenant_id", "work_order_id"],
    )
    op.create_index(
        "ix_inspection_tenant_by",
        "inspection",
        ["tenant_id", "performed_by"],
    )
    op.create_index(
        "ix_wo_asset_tenant_asset",
        "work_order_asset",
        ["tenant_id", "asset_id"],
    )
    op.create_index(
        "ix_wo_asset_tenant_completed",
        "work_order_asset",
        ["tenant_id", "completed_at"],
    )
    op.create_index(
        "ix_wo_time_log_tenant_started",
        "work_order_time_log",
        ["tenant_id", "started_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_wo_time_log_tenant_started", table_name="work_order_time_log")
    op.drop_index("ix_wo_asset_tenant_completed", table_name="work_order_asset")
    op.drop_index("ix_wo_asset_tenant_asset", table_name="work_order_asset")
    op.drop_index("ix_inspection_tenant_by", table_name="inspection")
    op.drop_index("ix_inspection_tenant_wo", table_name="inspection")
    op.drop_index("ix_inspection_tenant_performed", table_name="inspection")
    op.drop_index("ix_work_order_tenant_due", table_name="work_order")
    op.drop_index("ix_work_order_tenant_completed", table_name="work_order")
    op.drop_index("ix_work_order_tenant_asset", table_name="work_order")
    op.drop_index("ix_work_order_tenant_created", table_name="work_order")
    op.drop_index("ix_wo_attachment_geo", table_name="work_order_attachment")

    op.execute(_MVT_DOWNGRADE_SQL)
