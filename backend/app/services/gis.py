"""Tenant-scoped PostGIS street & civic address search, reverse geocoding,
MVT street tiles, and Redis caching.

All queries enforce strict `tenant_id` isolation (explicitly in SQL and via
SQLAlchemy's `with_loader_criteria`). Redis is used opportunistically when
`SETTINGS.redis_url` is configured and fails open gracefully if unavailable.
"""

from __future__ import annotations

import json
import logging
import math
import re
import unicodedata
from typing import Any

from sqlalchemy import bindparam, func, select, text
from sqlalchemy.exc import ProgrammingError

from app.errors import ValidationError
from app.extensions import db
from app.services.redis_client import get_redis_client

logger = logging.getLogger(__name__)

AUTOCOMPLETE_TTL_SECONDS = 24 * 60 * 60
MVT_TTL_SECONDS = 900
STREETS_MVT_MIN_ZOOM = 10
SERVICES_MVT_MIN_ZOOM = 15
MAX_AUTOCOMPLETE_CACHE_LIMIT = 12
_WHITESPACE_RE = re.compile(r"\s+")
_NON_WORD_RE = re.compile(r"[^\w\s-]|_")


def normalize_gis_text(raw: str) -> str:
    """Accent-fold (NFKD), lowercase, and collapse whitespace for fuzzy GIS lookup.

    Examples:
        "Thériault Blvd" -> "theriault blvd"
        "220 Algonquin Blvd E." -> "220 algonquin blvd e"
    """
    decomposed = unicodedata.normalize("NFKD", raw or "")
    stripped = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
    cleaned = _NON_WORD_RE.sub(" ", stripped.lower())
    return _WHITESPACE_RE.sub(" ", cleaned).strip()


def _get_redis_client() -> Any | None:
    return get_redis_client(decode_responses=False)


def _get_tile_cache_version(client: Any, tenant_id: int, namespace: str) -> int:
    """Return current integer tile cache version for `(tenant_id, namespace)`, defaulting to 0."""
    if client is None:
        return 0
    try:
        raw = client.get(f"cw:gis:{tenant_id}:ver:{namespace}")
        return int(raw) if raw is not None else 0
    except Exception:
        logger.debug("Redis tile version read error for tenant %s (%s)", tenant_id, namespace, exc_info=True)
        return 0


def _bump_tile_cache_version(tenant_id: int, namespace: str) -> int:
    """Atomically increment tile cache version for O(1) invalidation."""
    client = _get_redis_client()
    if client is None:
        return 0
    try:
        return int(client.incr(f"cw:gis:{tenant_id}:ver:{namespace}"))
    except Exception:
        logger.warning("Failed to bump Redis tile version (%s) for tenant %s", namespace, tenant_id, exc_info=True)
        return 0


def purge_tenant_gis_cache(tenant_id: int) -> int:
    """Delete all `cw:gis:{tenant_id}:*` keys in Redis via non-blocking SCAN."""
    return _purge_redis_pattern(f"cw:gis:{tenant_id}:*", tenant_id=tenant_id)


def purge_tenant_services_tile_cache(tenant_id: int) -> int:
    """Bump `cw:gis:{tenant_id}:ver:svc` in O(1) to invalidate service tile cache keys."""
    return _bump_tile_cache_version(tenant_id, "svc")


def purge_tenant_assets_tile_cache(tenant_id: int) -> int:
    """Bump `cw:gis:{tenant_id}:ver:ast` in O(1) to invalidate asset tile cache keys."""
    return _bump_tile_cache_version(tenant_id, "ast")


def _purge_redis_pattern(pattern: str, *, tenant_id: int) -> int:
    client = _get_redis_client()
    if client is None:
        return 0
    deleted = 0
    try:
        batch: list[bytes] = []
        for key in client.scan_iter(match=pattern, count=250):
            batch.append(key)
            if len(batch) >= 250:
                deleted += int(client.delete(*batch))
                batch.clear()
        if batch:
            deleted += int(client.delete(*batch))
    except Exception:
        logger.warning("Failed to purge Redis GIS cache (%s) for tenant %s", pattern, tenant_id, exc_info=True)
    return deleted


def _validate_lat_lng(lat: float, lng: float) -> tuple[float, float]:
    if not math.isfinite(lat) or not (-90.0 <= lat <= 90.0):
        raise ValidationError("lat must be between -90 and 90", code="bad_coordinates")
    if not math.isfinite(lng) or not (-180.0 <= lng <= 180.0):
        raise ValidationError("lng must be between -180 and 180", code="bad_coordinates")
    return float(lat), float(lng)


def autocomplete_gis(*, tenant_id: int, query: str, limit: int = 8) -> list[dict[str, Any]]:
    """Fuzzy + prefix-boosted accent-folded lookup across `gis_addresses` & `gis_streets`."""
    norm_q = normalize_gis_text(query)
    if len(norm_q) < 2:
        return []

    clamped_limit = max(1, min(20, int(limit)))
    cache_key = f"cw:gis:{tenant_id}:ac:{norm_q}"
    client = _get_redis_client()
    if client is not None:
        try:
            cached = client.get(cache_key)
            if cached is not None:
                items = json.loads(cached.decode("utf-8"))
                if isinstance(items, list):
                    return items[:clamped_limit]
        except Exception:
            logger.debug("Redis autocomplete read miss/error for %s", cache_key, exc_info=True)

    tokens = [tok for tok in norm_q.split(" ") if tok]
    fetch_limit = max(clamped_limit, MAX_AUTOCOMPLETE_CACHE_LIMIT)
    starts_with_digit = bool(tokens and tokens[0][0].isdigit())

    # Build safe token LIKE clauses so multi-token queries such as
    # "220 algonquin e" reliably match "220 algonquin blvd e" alongside pg_trgm %.
    addr_token_clauses = []
    street_token_clauses = []
    params: dict[str, Any] = {
        "tenant_id": tenant_id,
        "q": norm_q,
        "prefix": f"{norm_q}%",
        "lim": fetch_limit,
    }
    for idx, tok in enumerate(tokens[:6]):
        pkey = f"tok_{idx}"
        params[pkey] = f"%{tok}%"
        addr_token_clauses.append(f"a.addr_norm LIKE :{pkey}")
        street_token_clauses.append(f"s.name_norm LIKE :{pkey}")

    addr_token_sql = " AND ".join(addr_token_clauses) if addr_token_clauses else "FALSE"
    street_token_sql = " AND ".join(street_token_clauses) if street_token_clauses else "FALSE"

    addr_sql = text(
        f"""
        SELECT
            a.id,
            a.full_address AS label,
            a.community,
            a.postal_code,
            ST_Y(a.geom) AS lat,
            ST_X(a.geom) AS lng,
            (
                CASE WHEN a.addr_norm = :q THEN 2.0 ELSE 0.0 END
                + CASE WHEN a.addr_norm LIKE :prefix THEN 1.0 ELSE 0.0 END
                + CASE WHEN ({addr_token_sql}) THEN 0.5 ELSE 0.0 END
                + similarity(a.addr_norm, :q)
                + CASE WHEN :prefer_addr THEN 0.25 ELSE 0.0 END
            ) AS score
        FROM gis_addresses a
        WHERE a.tenant_id = :tenant_id
          AND (
              a.addr_norm % :q
              OR a.addr_norm LIKE :prefix
              OR ({addr_token_sql})
          )
        ORDER BY score DESC, a.full_address ASC
        LIMIT :lim
        """
    )

    street_sql = text(
        f"""
        SELECT
            s.id,
            s.full_name AS label,
            NULL::text AS community,
            NULL::text AS postal_code,
            ST_Y(ST_PointOnSurface(s.geom)) AS lat,
            ST_X(ST_PointOnSurface(s.geom)) AS lng,
            (
                CASE WHEN s.name_norm = :q THEN 1.8 ELSE 0.0 END
                + CASE WHEN s.name_norm LIKE :prefix THEN 0.9 ELSE 0.0 END
                + CASE WHEN ({street_token_sql}) THEN 0.45 ELSE 0.0 END
                + similarity(s.name_norm, :q)
            ) AS score
        FROM gis_streets s
        WHERE s.tenant_id = :tenant_id
          AND (
              s.name_norm % :q
              OR s.name_norm LIKE :prefix
              OR ({street_token_sql})
          )
        ORDER BY score DESC, s.full_name ASC
        LIMIT :lim
        """
    )

    params["prefer_addr"] = starts_with_digit
    candidates: list[tuple[float, dict[str, Any]]] = []

    try:
        with db.session.begin_nested():
            for row in db.session.execute(addr_sql, params).all():
                candidates.append(
                    (
                        float(row.score or 0.0),
                        {
                            "id": int(row.id),
                            "kind": "address",
                            "label": str(row.label),
                            "community": row.community,
                            "postal_code": row.postal_code,
                            "lat": round(float(row.lat), 6),
                            "lng": round(float(row.lng), 6),
                        },
                    )
                )
            # Deduplicate street names (ORN splits streets into multiple segments).
            seen_streets: set[str] = set()
            for row in db.session.execute(street_sql, params).all():
                key = normalize_gis_text(str(row.label))
                if key in seen_streets:
                    continue
                seen_streets.add(key)
                candidates.append(
                    (
                        float(row.score or 0.0),
                        {
                            "id": int(row.id),
                            "kind": "street",
                            "label": str(row.label),
                            "community": row.community,
                            "postal_code": row.postal_code,
                            "lat": round(float(row.lat), 6),
                            "lng": round(float(row.lng), 6),
                        },
                    )
                )
    except ProgrammingError as err:
        sqlstate = getattr(err.orig, "sqlstate", None) or getattr(err.orig, "pgcode", None)
        if sqlstate == "42P01":
            logger.warning("GIS tables missing (pending migration 0039_gis_streets_and_addresses)")
            return []
        raise

    candidates.sort(key=lambda item: (-item[0], item[1]["label"]))
    results = [item for _, item in candidates[:fetch_limit]]

    if client is not None:
        try:
            client.setex(cache_key, AUTOCOMPLETE_TTL_SECONDS, json.dumps(results).encode("utf-8"))
        except Exception:
            logger.debug("Redis autocomplete write error for %s", cache_key, exc_info=True)

    return results[:clamped_limit]


def reverse_geocode_gis(
    *,
    tenant_id: int,
    lat: float,
    lng: float,
    max_dist_m: float = 1000.0,
) -> dict[str, Any] | None:
    """Find nearest `gis_addresses` point and snapped street name in NAD83/UTM 17N (EPSG:26917)."""
    lat_f, lng_f = _validate_lat_lng(lat, lng)

    addr_sql = text(
        """
        WITH pt AS (
            SELECT ST_Transform(ST_SetSRID(ST_MakePoint(:lng, :lat), 4326), 26917) AS g
        )
        SELECT
            a.id,
            a.loc_guid,
            a.full_address,
            COALESCE(s.full_name, a.street_name) AS street_name,
            a.community,
            a.postal_code,
            ST_Distance(a.geom_utm, pt.g) AS dist_m,
            ST_Y(a.geom) AS lat,
            ST_X(a.geom) AS lng
        FROM gis_addresses a
        CROSS JOIN pt
        LEFT JOIN gis_streets s
            ON s.id = a.nearest_street_id
           AND s.tenant_id = a.tenant_id
        WHERE a.tenant_id = :tenant_id
        ORDER BY a.geom_utm <-> pt.g
        LIMIT 1
        """
    )

    street_sql = text(
        """
        WITH pt AS (
            SELECT ST_Transform(ST_SetSRID(ST_MakePoint(:lng, :lat), 4326), 26917) AS g
        )
        SELECT
            s.id,
            s.full_name AS street_name,
            ST_Distance(s.geom_utm, pt.g) AS dist_m,
            ST_Y(ST_ClosestPoint(s.geom, ST_SetSRID(ST_MakePoint(:lng, :lat), 4326))) AS lat,
            ST_X(ST_ClosestPoint(s.geom, ST_SetSRID(ST_MakePoint(:lng, :lat), 4326))) AS lng
        FROM gis_streets s
        CROSS JOIN pt
        WHERE s.tenant_id = :tenant_id
        ORDER BY s.geom_utm <-> pt.g
        LIMIT 1
        """
    )

    params = {"tenant_id": tenant_id, "lat": lat_f, "lng": lng_f}
    try:
        with db.session.begin_nested():
            row = db.session.execute(addr_sql, params).first()
            if row is not None and row.dist_m is not None and float(row.dist_m) <= max_dist_m:
                street_name = row.street_name
                if not street_name:
                    srow = db.session.execute(street_sql, params).first()
                    if srow is not None:
                        street_name = srow.street_name
                return {
                    "id": int(row.id),
                    "kind": "address",
                    "loc_guid": row.loc_guid,
                    "full_address": str(row.full_address),
                    "street_name": street_name,
                    "community": row.community,
                    "postal_code": row.postal_code,
                    "dist_m": round(float(row.dist_m), 1),
                    "lat": round(float(row.lat), 6),
                    "lng": round(float(row.lng), 6),
                }

            srow = db.session.execute(street_sql, params).first()
            if srow is not None and srow.dist_m is not None and float(srow.dist_m) <= max_dist_m:
                return {
                    "id": int(srow.id),
                    "kind": "street",
                    "loc_guid": None,
                    "full_address": str(srow.street_name),
                    "street_name": str(srow.street_name),
                    "community": None,
                    "postal_code": None,
                    "dist_m": round(float(srow.dist_m), 1),
                    "lat": round(float(srow.lat), 6),
                    "lng": round(float(srow.lng), 6),
                }
    except ProgrammingError as err:
        sqlstate = getattr(err.orig, "sqlstate", None) or getattr(err.orig, "pgcode", None)
        if sqlstate == "42P01":
            logger.warning("GIS tables missing (pending migration 0039_gis_streets_and_addresses)")
            return None
        raise

    return None


def resolve_local_address(
    *,
    tenant_id: int,
    address_text: str | None = None,
    lat: float | None = None,
    lng: float | None = None,
) -> str | None:
    """Resolve an address against local tenant `gis_addresses` / `gis_streets` first.

    1. If `address_text` is provided: exact normalized match, then high-confidence
       `pg_trgm` similarity (>= 0.6).
    2. If `lat`/`lng` are provided: nearest local `gis_addresses` within 250 m
       (or nearest street within 250 m).
    """
    if address_text:
        norm = normalize_gis_text(address_text)
        if len(norm) >= 3:
            try:
                with db.session.begin_nested():
                    exact = db.session.execute(
                        text(
                            """
                            SELECT full_address, community
                            FROM gis_addresses
                            WHERE tenant_id = :tenant_id AND addr_norm = :q
                            LIMIT 1
                            """
                        ),
                        {"tenant_id": tenant_id, "q": norm},
                    ).first()
                    if exact is not None:
                        return (
                            f"{exact.full_address}, {exact.community}" if exact.community else str(exact.full_address)
                        )

                    fuzzy = db.session.execute(
                        text(
                            """
                            SELECT full_address, community, similarity(addr_norm, :q) AS sim
                            FROM gis_addresses
                            WHERE tenant_id = :tenant_id AND addr_norm % :q
                            ORDER BY sim DESC
                            LIMIT 1
                            """
                        ),
                        {"tenant_id": tenant_id, "q": norm},
                    ).first()
                    if fuzzy is not None and float(fuzzy.sim or 0.0) >= 0.6:
                        return (
                            f"{fuzzy.full_address}, {fuzzy.community}" if fuzzy.community else str(fuzzy.full_address)
                        )
            except ProgrammingError as err:
                sqlstate = getattr(err.orig, "sqlstate", None) or getattr(err.orig, "pgcode", None)
                if sqlstate != "42P01":
                    raise

    if lat is not None and lng is not None:
        hit = reverse_geocode_gis(tenant_id=tenant_id, lat=lat, lng=lng, max_dist_m=250.0)
        if hit is not None:
            if hit["kind"] == "address":
                if hit.get("community"):
                    return f"{hit['full_address']}, {hit['community']}"
                return str(hit["full_address"])
            if hit.get("street_name"):
                return f"Near {hit['street_name']}"

    return None


def get_assets_tile_pbf(*, tenant_id: int, z: int, x: int, y: int) -> bytes:
    """Return cached or freshly generated Mapbox Vector Tile for tenant `asset` layer."""
    client = _get_redis_client()
    ver = _get_tile_cache_version(client, tenant_id, "ast")
    cache_key = f"cw:gis:{tenant_id}:ast:v{ver}:{z}:{x}:{y}"
    if client is not None:
        try:
            cached = client.get(cache_key)
            if cached is not None:
                return bytes(cached)
        except Exception:
            logger.debug("Redis assets MVT read error for %s", cache_key, exc_info=True)

    stmt = select(
        func.assets_mvt(
            bindparam("tenant_id", tenant_id),
            bindparam("z", z),
            bindparam("x", x),
            bindparam("y", y),
        )
    )
    row = db.session.execute(stmt).scalar_one()
    body = bytes(row) if row is not None else b""

    if client is not None:
        try:
            client.setex(cache_key, MVT_TTL_SECONDS, body)
        except Exception:
            logger.debug("Redis assets MVT write error for %s", cache_key, exc_info=True)

    return body


def get_streets_tile_pbf(*, tenant_id: int, z: int, x: int, y: int) -> bytes:
    """Return cached or freshly generated Mapbox Vector Tile for tenant `gis_streets`."""
    if z < STREETS_MVT_MIN_ZOOM:
        return b""

    cache_key = f"cw:gis:{tenant_id}:mvt:{z}:{x}:{y}"
    client = _get_redis_client()
    if client is not None:
        try:
            cached = client.get(cache_key)
            if cached is not None:
                return bytes(cached)
        except Exception:
            logger.debug("Redis MVT read error for %s", cache_key, exc_info=True)

    stmt = select(
        func.streets_mvt(
            bindparam("tenant_id", tenant_id),
            bindparam("z", z),
            bindparam("x", x),
            bindparam("y", y),
        )
    )
    row = db.session.execute(stmt).scalar_one()
    body = bytes(row) if row is not None else b""

    if client is not None:
        try:
            client.setex(cache_key, MVT_TTL_SECONDS, body)
        except Exception:
            logger.debug("Redis MVT write error for %s", cache_key, exc_info=True)

    return body


def get_services_tile_pbf(*, tenant_id: int, z: int, x: int, y: int) -> bytes:
    """Return cached or freshly generated MVT for tenant service laterals, shutoffs & addresses."""
    if z < SERVICES_MVT_MIN_ZOOM:
        return b""

    client = _get_redis_client()
    ver = _get_tile_cache_version(client, tenant_id, "svc")
    cache_key = f"cw:gis:{tenant_id}:svc:v{ver}:{z}:{x}:{y}"
    if client is not None:
        try:
            cached = client.get(cache_key)
            if cached is not None:
                return bytes(cached)
        except Exception:
            logger.debug("Redis services MVT read error for %s", cache_key, exc_info=True)

    stmt = select(
        func.services_mvt(
            bindparam("tenant_id", tenant_id),
            bindparam("z", z),
            bindparam("x", x),
            bindparam("y", y),
        )
    )
    row = db.session.execute(stmt).scalar_one()
    body = bytes(row) if row is not None else b""

    if client is not None:
        try:
            client.setex(cache_key, MVT_TTL_SECONDS, body)
        except Exception:
            logger.debug("Redis services MVT write error for %s", cache_key, exc_info=True)

    return body
