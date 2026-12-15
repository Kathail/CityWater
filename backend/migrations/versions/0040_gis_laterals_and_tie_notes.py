"""Tenant-scoped gis_service_laterals, asset.tie_notes, and services_mvt function.

Revision ID: 0040_gis_laterals_and_tie_notes
Revises: 0039_gis_streets_and_addresses
Create Date: 2026-12-15 15:20:00.000000
"""

from __future__ import annotations

import geoalchemy2
import sqlalchemy as sa
from alembic import op

revision = "0040_gis_laterals_and_tie_notes"
down_revision = "0039_gis_streets_and_addresses"
branch_labels = None
depends_on = None

_SERVICES_MVT_SQL = """
CREATE OR REPLACE FUNCTION services_mvt(
    _tenant_id BIGINT,
    z INTEGER,
    x INTEGER,
    y INTEGER
) RETURNS bytea AS $$
DECLARE
    env geometry;
    env_4326 geometry;
    laterals_mvt bytea;
    shutoffs_mvt bytea;
    addresses_mvt bytea;
BEGIN
    env := ST_TileEnvelope(z, x, y);
    env_4326 := ST_Transform(env, 4326);

    SELECT INTO laterals_mvt ST_AsMVT(tile, 'laterals', 4096, 'geom', 'id')
    FROM (
        SELECT
            l.id,
            ST_AsMVTGeom(
                ST_Transform(l.geom, 3857),
                env,
                4096,
                64,
                true
            ) AS geom,
            l.address_id,
            l.service_type,
            l.main_asset_id,
            l.material,
            l.diameter_mm,
            l.tie_notes,
            l.status
        FROM gis_service_laterals l
        WHERE l.tenant_id = _tenant_id
          AND ST_Transform(l.geom, 3857) && env
    ) AS tile
    WHERE tile.geom IS NOT NULL;

    SELECT INTO shutoffs_mvt ST_AsMVT(tile, 'shutoffs', 4096, 'geom', 'id')
    FROM (
        SELECT
            l.id,
            ST_AsMVTGeom(
                ST_Transform(l.shutoff_geom, 3857),
                env,
                4096,
                64,
                true
            ) AS geom,
            l.address_id,
            l.service_type,
            l.material,
            l.diameter_mm,
            l.tie_notes,
            l.status
        FROM gis_service_laterals l
        WHERE l.tenant_id = _tenant_id
          AND l.shutoff_geom IS NOT NULL
          AND l.shutoff_geom && env_4326
    ) AS tile
    WHERE tile.geom IS NOT NULL;

    SELECT INTO addresses_mvt ST_AsMVT(tile, 'addresses', 4096, 'geom', 'id')
    FROM (
        SELECT
            a.id,
            ST_AsMVTGeom(
                ST_Transform(a.geom, 3857),
                env,
                4096,
                64,
                true
            ) AS geom,
            a.civic_num,
            a.full_address,
            a.community,
            a.occupancy_type,
            a.unit_count,
            a.estimated_occupants,
            a.critical_facility_tag
        FROM gis_addresses a
        WHERE a.tenant_id = _tenant_id
          AND a.geom && env_4326
    ) AS tile
    WHERE tile.geom IS NOT NULL;

    RETURN COALESCE(laterals_mvt, ''::bytea)
        || COALESCE(shutoffs_mvt, ''::bytea)
        || COALESCE(addresses_mvt, ''::bytea);
END;
$$ LANGUAGE plpgsql STABLE PARALLEL SAFE;
"""


def upgrade() -> None:
    op.create_table(
        "gis_service_laterals",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="CASCADE", name="fk_gis_service_laterals_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column(
            "address_id",
            sa.BigInteger(),
            sa.ForeignKey(
                "gis_addresses.id",
                ondelete="CASCADE",
                name="fk_gis_service_laterals_address_id_gis_addresses",
            ),
            nullable=False,
        ),
        sa.Column("service_type", sa.String(length=16), nullable=False),
        sa.Column(
            "main_asset_id",
            sa.BigInteger(),
            sa.ForeignKey(
                "asset.id",
                ondelete="SET NULL",
                name="fk_gis_service_laterals_main_asset_id_asset",
            ),
            nullable=True,
        ),
        sa.Column(
            "shutoff_geom",
            geoalchemy2.types.Geometry(
                geometry_type="POINT",
                srid=4326,
                spatial_index=False,
                from_text="ST_GeomFromEWKT",
                name="geometry",
            ),
            nullable=True,
        ),
        sa.Column(
            "geom",
            geoalchemy2.types.Geometry(
                geometry_type="LINESTRING",
                srid=4326,
                spatial_index=False,
                from_text="ST_GeomFromEWKT",
                name="geometry",
            ),
            nullable=False,
        ),
        sa.Column("material", sa.String(length=64), nullable=True),
        sa.Column("diameter_mm", sa.Integer(), nullable=True),
        sa.Column("tie_notes", sa.Text(), nullable=True),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="active"),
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
        sa.PrimaryKeyConstraint("id", name="pk_gis_service_laterals"),
        sa.CheckConstraint(
            "service_type IN ('water', 'sewer')",
            name="ck_gis_service_laterals_service_type",
        ),
    )
    op.create_index("ix_gis_service_laterals_tenant_id", "gis_service_laterals", ["tenant_id"])
    op.create_index("ix_gis_service_laterals_tenant_address", "gis_service_laterals", ["tenant_id", "address_id"])
    op.create_index("ix_gis_service_laterals_tenant_main", "gis_service_laterals", ["tenant_id", "main_asset_id"])
    op.create_index("ix_gis_service_laterals_geom", "gis_service_laterals", ["geom"], postgresql_using="gist")
    op.create_index(
        "ix_gis_service_laterals_shutoff_geom",
        "gis_service_laterals",
        ["shutoff_geom"],
        postgresql_using="gist",
    )
    op.execute(
        "CREATE INDEX ix_gis_service_laterals_geom_3857 ON gis_service_laterals USING gist (ST_Transform(geom, 3857))"
    )

    op.add_column("asset", sa.Column("tie_notes", sa.Text(), nullable=True))

    op.execute(_SERVICES_MVT_SQL)


def downgrade() -> None:
    op.execute("DROP FUNCTION IF EXISTS services_mvt(BIGINT, INTEGER, INTEGER, INTEGER)")

    op.drop_column("asset", "tie_notes")

    op.execute("DROP INDEX IF EXISTS ix_gis_service_laterals_geom_3857")
    op.drop_index("ix_gis_service_laterals_shutoff_geom", table_name="gis_service_laterals")
    op.drop_index("ix_gis_service_laterals_geom", table_name="gis_service_laterals")
    op.drop_index("ix_gis_service_laterals_tenant_main", table_name="gis_service_laterals")
    op.drop_index("ix_gis_service_laterals_tenant_address", table_name="gis_service_laterals")
    op.drop_index("ix_gis_service_laterals_tenant_id", table_name="gis_service_laterals")
    op.drop_table("gis_service_laterals")
