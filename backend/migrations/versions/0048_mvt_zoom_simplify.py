"""MVT zoom cutoffs, low-zoom simplification, buffered envelopes & drop tie_notes from services_mvt.

Revision ID: 0048_mvt_zoom_simplify
Revises: 0047_planner_workspace
Create Date: 2026-12-15 18:45:00.000000

1. Upgrades `assets_mvt`:
   - Uses buffered `ST_TileEnvelope(z, x, y, margin => 64.0 / 4096.0)` in the
     SRID-4326 GiST `&&` predicate so tile-edge points/lines inside the 64-unit
     MVT buffer are never clipped.
   - Filters `a.geom IS NOT NULL` and `WHERE tile.geom IS NOT NULL`.
   - Enforces server-side zoom cutoffs matching client map styles:
     - `z < 12`: only trunk mains (`WAT_MAIN`, `SAN_MAIN`, `SAN_FM`, `STM_MAIN`,
       `STR_MAIN`) and major facilities (`WAT_PMP`, `WAT_PRV`, `WAT_RES`,
       `SAN_LFT`, `STR_POND`).
     - `z < 15`: excludes fine lot fixtures (`WAT_SVC`, `SAN_LAT`, `WAT_MTR`,
       `SAN_CO`, `SAN_GT`).
   - Applies mild `ST_Simplify` at low zoom (`z <= 12`) before `ST_AsMVTGeom`
     (with `COALESCE` fallback so short trunk segments never vanish).
2. Upgrades `services_mvt`:
   - Short-circuits immediately (`RETURN ''::bytea`) when `z < 15`.
   - Uses buffered `ST_TileEnvelope(z, x, y, margin => 64.0 / 4096.0)` in
     SRID-4326 GiST predicates for `laterals`, `shutoffs`, and `addresses`.
   - Removes unbounded `l.tie_notes` TEXT from MVT payloads (fetched on click
     via `/api/v1/gis/addresses/<id>/services`).
3. Upgrades `streets_mvt`:
   - Short-circuits immediately (`RETURN ''::bytea`) when `z < 10`.
   - Uses buffered SRID-4326 GiST predicate and mild `ST_Simplify` for `z <= 12`.
"""

from __future__ import annotations

from alembic import op

revision = "0048_mvt_zoom_simplify"
down_revision = "0047_planner_workspace"
branch_labels = None
depends_on = None

_ASSETS_MVT_UPGRADE_SQL = """
CREATE OR REPLACE FUNCTION assets_mvt(
    _tenant_id BIGINT,
    z INTEGER,
    x INTEGER,
    y INTEGER
) RETURNS bytea AS $$
DECLARE
    env geometry;
    env_buf_4326 geometry;
    mvt bytea;
BEGIN
    env := ST_TileEnvelope(z, x, y);
    env_buf_4326 := ST_Transform(ST_TileEnvelope(z, x, y, margin => 64.0 / 4096.0), 4326);

    SELECT INTO mvt ST_AsMVT(tile, 'assets', 4096, 'geom')
    FROM (
        SELECT
            ST_AsMVTGeom(
                CASE
                    WHEN z <= 12 THEN
                        COALESCE(
                            ST_Simplify(
                                ST_Transform(a.geom, 3857),
                                CASE WHEN z <= 10 THEN 15.0 ELSE 4.0 END
                            ),
                            ST_Transform(a.geom, 3857)
                        )
                    ELSE ST_Transform(a.geom, 3857)
                END,
                env,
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
          AND a.geom IS NOT NULL
          AND a.geom && env_buf_4326
          AND (
              z >= 12
              OR a.class_code IN (
                  'WAT_MAIN', 'SAN_MAIN', 'SAN_FM', 'STM_MAIN', 'STR_MAIN',
                  'WAT_PMP', 'WAT_PRV', 'WAT_RES', 'SAN_LFT', 'STR_POND'
              )
          )
          AND (
              z >= 15
              OR a.class_code NOT IN ('WAT_SVC', 'SAN_LAT', 'WAT_MTR', 'SAN_CO', 'SAN_GT')
          )
    ) AS tile
    WHERE tile.geom IS NOT NULL;
    RETURN COALESCE(mvt, ''::bytea);
END;
$$ LANGUAGE plpgsql STABLE PARALLEL SAFE;
"""

_SERVICES_MVT_UPGRADE_SQL = """
CREATE OR REPLACE FUNCTION services_mvt(
    _tenant_id BIGINT,
    z INTEGER,
    x INTEGER,
    y INTEGER
) RETURNS bytea AS $$
DECLARE
    env geometry;
    env_buf_4326 geometry;
    laterals_mvt bytea;
    shutoffs_mvt bytea;
    addresses_mvt bytea;
BEGIN
    IF z < 15 THEN
        RETURN ''::bytea;
    END IF;

    env := ST_TileEnvelope(z, x, y);
    env_buf_4326 := ST_Transform(ST_TileEnvelope(z, x, y, margin => 64.0 / 4096.0), 4326);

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
            l.status
        FROM gis_service_laterals l
        WHERE l.tenant_id = _tenant_id
          AND l.geom && env_buf_4326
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
            l.status
        FROM gis_service_laterals l
        WHERE l.tenant_id = _tenant_id
          AND l.shutoff_geom IS NOT NULL
          AND l.shutoff_geom && env_buf_4326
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
          AND a.geom && env_buf_4326
    ) AS tile
    WHERE tile.geom IS NOT NULL;

    RETURN COALESCE(laterals_mvt, ''::bytea)
        || COALESCE(shutoffs_mvt, ''::bytea)
        || COALESCE(addresses_mvt, ''::bytea);
END;
$$ LANGUAGE plpgsql STABLE PARALLEL SAFE;
"""

_STREETS_MVT_UPGRADE_SQL = """
CREATE OR REPLACE FUNCTION streets_mvt(
    _tenant_id BIGINT,
    z INTEGER,
    x INTEGER,
    y INTEGER
) RETURNS bytea AS $$
DECLARE
    env geometry;
    env_buf_4326 geometry;
    mvt bytea;
BEGIN
    IF z < 10 THEN
        RETURN ''::bytea;
    END IF;

    env := ST_TileEnvelope(z, x, y);
    env_buf_4326 := ST_Transform(ST_TileEnvelope(z, x, y, margin => 64.0 / 4096.0), 4326);

    SELECT INTO mvt ST_AsMVT(tile, 'streets', 4096, 'geom', 'id')
    FROM (
        SELECT
            s.id,
            ST_AsMVTGeom(
                CASE
                    WHEN z <= 12 THEN
                        COALESCE(
                            ST_Simplify(
                                ST_Transform(s.geom, 3857),
                                CASE WHEN z <= 10 THEN 15.0 ELSE 4.0 END
                            ),
                            ST_Transform(s.geom, 3857)
                        )
                    ELSE ST_Transform(s.geom, 3857)
                END,
                env,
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
          AND s.geom && env_buf_4326
    ) AS tile
    WHERE tile.geom IS NOT NULL;
    RETURN COALESCE(mvt, ''::bytea);
END;
$$ LANGUAGE plpgsql STABLE PARALLEL SAFE;
"""

# Exact 0036 / 0039 / 0040 definitions for clean downgrade reversibility
_ASSETS_MVT_DOWNGRADE_SQL = """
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

_STREETS_MVT_DOWNGRADE_SQL = """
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

_SERVICES_MVT_DOWNGRADE_SQL = """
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
    op.execute(_ASSETS_MVT_UPGRADE_SQL)
    op.execute(_SERVICES_MVT_UPGRADE_SQL)
    op.execute(_STREETS_MVT_UPGRADE_SQL)


def downgrade() -> None:
    op.execute(_ASSETS_MVT_DOWNGRADE_SQL)
    op.execute(_SERVICES_MVT_DOWNGRADE_SQL)
    op.execute(_STREETS_MVT_DOWNGRADE_SQL)
