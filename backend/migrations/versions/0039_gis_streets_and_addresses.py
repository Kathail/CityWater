"""Tenant-scoped PostGIS street & civic address index + streets_mvt function.

Revision ID: 0039_gis_streets_and_addresses
Revises: 0038_asset_link
Create Date: 2026-12-15 06:35:00.000000
"""

from __future__ import annotations

import geoalchemy2
import sqlalchemy as sa
from alembic import op

revision = "0039_gis_streets_and_addresses"
down_revision = "0038_asset_link"
branch_labels = None
depends_on = None

_STREETS_MVT_SQL = """
CREATE OR REPLACE FUNCTION streets_mvt(
    _tenant_id BIGINT,
    z INTEGER,
    x INTEGER,
    y INTEGER
) RETURNS bytea AS $$
DECLARE
    mvt bytea;
BEGIN
    SELECT INTO mvt ST_AsMVT(tile, 'streets', 4096, 'geom', 'id')
    FROM (
        SELECT
            s.id,
            ST_AsMVTGeom(
                ST_Transform(s.geom, 3857),
                ST_TileEnvelope(z, x, y),
                4096,
                64,
                true
            ) AS geom,
            s.source_id,
            s.full_name,
            s.alt_name,
            s.road_class,
            s.l_from_addr,
            s.l_to_addr,
            s.r_from_addr,
            s.r_to_addr
        FROM gis_streets s
        WHERE s.tenant_id = _tenant_id
          AND ST_Transform(s.geom, 3857) && ST_TileEnvelope(z, x, y)
    ) AS tile
    WHERE tile.geom IS NOT NULL;
    RETURN COALESCE(mvt, ''::bytea);
END;
$$ LANGUAGE plpgsql STABLE PARALLEL SAFE;
"""


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS postgis")
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    op.execute("CREATE EXTENSION IF NOT EXISTS unaccent")

    op.create_table(
        "gis_streets",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="CASCADE", name="fk_gis_streets_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column("source_id", sa.String(length=64), nullable=False),
        sa.Column("full_name", sa.Text(), nullable=False),
        sa.Column("alt_name", sa.Text(), nullable=True),
        sa.Column("road_class", sa.String(length=64), nullable=True),
        sa.Column("l_from_addr", sa.Integer(), nullable=True),
        sa.Column("l_to_addr", sa.Integer(), nullable=True),
        sa.Column("r_from_addr", sa.Integer(), nullable=True),
        sa.Column("r_to_addr", sa.Integer(), nullable=True),
        sa.Column("name_norm", sa.Text(), nullable=False),
        sa.Column(
            "geom",
            geoalchemy2.types.Geometry(
                geometry_type="MULTILINESTRING",
                srid=4326,
                spatial_index=False,
                from_text="ST_GeomFromEWKT",
                name="geometry",
            ),
            nullable=False,
        ),
        sa.Column(
            "geom_utm",
            geoalchemy2.types.Geometry(
                geometry_type="MULTILINESTRING",
                srid=26917,
                spatial_index=False,
                from_text="ST_GeomFromEWKT",
                name="geometry",
            ),
            nullable=False,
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
        sa.PrimaryKeyConstraint("id", name="pk_gis_streets"),
        sa.UniqueConstraint("tenant_id", "source_id", name="uq_gis_streets_tenant_source"),
    )
    op.create_index("ix_gis_streets_tenant_id", "gis_streets", ["tenant_id"])
    op.create_index("ix_gis_streets_geom", "gis_streets", ["geom"], postgresql_using="gist")
    op.create_index("ix_gis_streets_geom_utm", "gis_streets", ["geom_utm"], postgresql_using="gist")
    op.execute("CREATE INDEX ix_gis_streets_geom_3857 ON gis_streets USING gist (ST_Transform(geom, 3857))")
    op.execute("CREATE INDEX ix_gis_streets_name_norm_trgm ON gis_streets USING gin (name_norm gin_trgm_ops)")

    op.create_table(
        "gis_addresses",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column(
            "tenant_id",
            sa.BigInteger(),
            sa.ForeignKey("tenant.id", ondelete="CASCADE", name="fk_gis_addresses_tenant_id_tenant"),
            nullable=False,
        ),
        sa.Column("loc_guid", sa.String(length=64), nullable=False),
        sa.Column("civic_num", sa.String(length=32), nullable=True),
        sa.Column("street_name", sa.Text(), nullable=True),
        sa.Column("street_type", sa.String(length=32), nullable=True),
        sa.Column("street_dir", sa.String(length=16), nullable=True),
        sa.Column("unit", sa.String(length=32), nullable=True),
        sa.Column("community", sa.String(length=64), nullable=True),
        sa.Column("postal_code", sa.String(length=16), nullable=True),
        sa.Column("full_address", sa.Text(), nullable=False),
        sa.Column("addr_norm", sa.Text(), nullable=False),
        sa.Column(
            "occupancy_type",
            sa.String(length=32),
            nullable=False,
            server_default="residential",
        ),
        sa.Column("unit_count", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("estimated_occupants", sa.Integer(), nullable=False, server_default="2"),
        sa.Column("critical_facility_tag", sa.String(length=64), nullable=True),
        sa.Column(
            "nearest_street_id",
            sa.BigInteger(),
            sa.ForeignKey(
                "gis_streets.id",
                ondelete="SET NULL",
                name="fk_gis_addresses_nearest_street_id_gis_streets",
            ),
            nullable=True,
        ),
        sa.Column(
            "geom",
            geoalchemy2.types.Geometry(
                geometry_type="POINT",
                srid=4326,
                spatial_index=False,
                from_text="ST_GeomFromEWKT",
                name="geometry",
            ),
            nullable=False,
        ),
        sa.Column(
            "geom_utm",
            geoalchemy2.types.Geometry(
                geometry_type="POINT",
                srid=26917,
                spatial_index=False,
                from_text="ST_GeomFromEWKT",
                name="geometry",
            ),
            nullable=False,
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
        sa.PrimaryKeyConstraint("id", name="pk_gis_addresses"),
        sa.UniqueConstraint("tenant_id", "loc_guid", name="uq_gis_addresses_tenant_loc_guid"),
    )
    op.create_index("ix_gis_addresses_tenant_id", "gis_addresses", ["tenant_id"])
    op.create_index("ix_gis_addresses_tenant_postal", "gis_addresses", ["tenant_id", "postal_code"])
    op.create_index("ix_gis_addresses_nearest_street", "gis_addresses", ["nearest_street_id"])
    op.create_index("ix_gis_addresses_geom", "gis_addresses", ["geom"], postgresql_using="gist")
    op.create_index("ix_gis_addresses_geom_utm", "gis_addresses", ["geom_utm"], postgresql_using="gist")
    op.execute("CREATE INDEX ix_gis_addresses_addr_norm_trgm ON gis_addresses USING gin (addr_norm gin_trgm_ops)")
    op.execute(
        "CREATE INDEX ix_gis_addresses_critical ON gis_addresses (tenant_id, critical_facility_tag) "
        "WHERE critical_facility_tag IS NOT NULL"
    )

    op.execute(_STREETS_MVT_SQL)


def downgrade() -> None:
    op.execute("DROP FUNCTION IF EXISTS streets_mvt(BIGINT, INTEGER, INTEGER, INTEGER)")

    op.execute("DROP INDEX IF EXISTS ix_gis_addresses_critical")
    op.execute("DROP INDEX IF EXISTS ix_gis_addresses_addr_norm_trgm")
    op.drop_index("ix_gis_addresses_geom_utm", table_name="gis_addresses")
    op.drop_index("ix_gis_addresses_geom", table_name="gis_addresses")
    op.drop_index("ix_gis_addresses_nearest_street", table_name="gis_addresses")
    op.drop_index("ix_gis_addresses_tenant_postal", table_name="gis_addresses")
    op.drop_index("ix_gis_addresses_tenant_id", table_name="gis_addresses")
    op.drop_table("gis_addresses")

    op.execute("DROP INDEX IF EXISTS ix_gis_streets_name_norm_trgm")
    op.execute("DROP INDEX IF EXISTS ix_gis_streets_geom_3857")
    op.drop_index("ix_gis_streets_geom_utm", table_name="gis_streets")
    op.drop_index("ix_gis_streets_geom", table_name="gis_streets")
    op.drop_index("ix_gis_streets_tenant_id", table_name="gis_streets")
    op.drop_table("gis_streets")
