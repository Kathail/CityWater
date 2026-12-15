"""CLI commands to seed a realistic static utility network and per-house laterals for Timmins, ON.

Commands:
    flask --app app.wsgi seed-timmins-network --tenant <slug> [--seed 42] [--max-mains N]
    flask --app app.wsgi generate-timmins-laterals --tenant <slug> [--seed 42] [--radius-m 80]

Prerequisites:
    `gis_streets` and `gis_addresses` must already be populated for the tenant
    (via `flask --app app.wsgi import-timmins-gis --tenant <slug> ...`).

Creates:
    1. Six real Timmins Service Areas (Timmins Central, Schumacher, South Porcupine,
       Porcupine, Mountjoy, Connaught) across `maintenance`, `water_system`,
       `sewer_system`, and `storm_system`.
    2. Full-coverage water (`WAT_MAIN`, `WAT_VLV`, `WAT_HYD`), sanitary sewer
       (`SAN_MAIN`, `SAN_MH`, `SAN_LFT`), and storm drainage (`STM_MAIN`, `STM_CB`)
       assets snapped along every populated `gis_streets` segment (within 80 m of
       at least one `gis_addresses` point) with Northern Ontario tie notes and
       cached Timmins civic addresses.
    3. Connected `asset_link` graph topology:
       - Undirected water network (`isolates`, `connected_to`, `feeds`) ready for
         BFS valve isolation traces.
       - Directed gravity sanitary sewer flow (`drains_to`: upstream manhole ->
         sanitary main -> downstream manhole -> lift station).
       - Directed storm catch-basin links (`drains_to`: catch basin -> storm main).
    4. Parallel per-house water & sewer `gis_service_laterals` for 100% of
       addresses within 80 m of water/sanitary mains computed via PostGIS
       `ST_ClosestPoint` with a 1.5 m parallel offset and curb stop / cleanout
       shutoff geometries.
"""

from __future__ import annotations

import json
import math
import random
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from itertools import pairwise
from typing import Any

import click
from flask import Flask
from flask.cli import with_appcontext
from sqlalchemy import delete, func, insert, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.cli.timmins_gis import _resolve_tenant, infer_timmins_community
from app.extensions import db
from app.models import (
    Asset,
    GisAddress,
    GisServiceLateral,
    GisStreet,
    Tenant,
    TenantSequence,
)
from app.services.asset_uid import derive_prefix
from app.services.gis import purge_tenant_gis_cache

# ---------------------------------------------------------------------------
# Geographic definitions: 6 Timmins clusters & 15 realistic lift stations
# ---------------------------------------------------------------------------

TIMMINS_CLUSTERS: list[dict[str, Any]] = [
    {
        "slug": "TIMMINS-CENTRAL",
        "name": "Timmins Central",
        "polygon": [
            [-81.360, 48.458],
            [-81.308, 48.458],
            [-81.308, 48.498],
            [-81.335, 48.502],
            [-81.360, 48.496],
            [-81.360, 48.458],
        ],
    },
    {
        "slug": "SCHUMACHER",
        "name": "Schumacher",
        "polygon": [
            [-81.308, 48.460],
            [-81.258, 48.460],
            [-81.258, 48.492],
            [-81.285, 48.495],
            [-81.308, 48.492],
            [-81.308, 48.460],
        ],
    },
    {
        "slug": "SOUTH-PORCUPINE",
        "name": "South Porcupine",
        "polygon": [
            [-81.242, 48.464],
            [-81.182, 48.464],
            [-81.182, 48.496],
            [-81.212, 48.499],
            [-81.242, 48.494],
            [-81.242, 48.464],
        ],
    },
    {
        "slug": "PORCUPINE",
        "name": "Porcupine",
        "polygon": [
            [-81.182, 48.482],
            [-81.125, 48.482],
            [-81.125, 48.518],
            [-81.158, 48.520],
            [-81.182, 48.514],
            [-81.182, 48.482],
        ],
    },
    {
        "slug": "MOUNTJOY",
        "name": "Mountjoy",
        "polygon": [
            [-81.420, 48.458],
            [-81.360, 48.458],
            [-81.360, 48.502],
            [-81.392, 48.505],
            [-81.420, 48.498],
            [-81.420, 48.458],
        ],
    },
    {
        "slug": "CONNAUGHT",
        "name": "Connaught",
        "polygon": [
            [-80.995, 48.596],
            [-80.892, 48.596],
            [-80.892, 48.648],
            [-80.945, 48.652],
            [-80.995, 48.645],
            [-80.995, 48.596],
        ],
    },
]

SERVICE_AREA_KINDS: tuple[tuple[str, str, str, str], ...] = (
    # (kind, code_prefix, name_suffix, color)
    ("maintenance", "MAINT", "", "#fbbf24"),
    ("water_system", "WAT", " Water System", "#22d3ee"),
    ("sewer_system", "SAN", " Sewer System", "#34d399"),
    ("storm_system", "STM", " Storm System", "#a78bfa"),
)

# 15 realistic Timmins lift station locations near low-elevation river/lake corridors
TIMMINS_LIFT_STATIONS: list[tuple[str, float, float, str]] = [
    ("Mattagami River North LS-01", -81.3485, 48.4882, "Timmins"),
    ("Algonquin Bridge LS-02", -81.3430, 48.4770, "Timmins"),
    ("Pine Street South LS-03", -81.3312, 48.4655, "Timmins"),
    ("Melrose Park LS-04", -81.3208, 48.4898, "Timmins"),
    ("Ross Ave Hospital LS-05", -81.3182, 48.4835, "Timmins"),
    ("Gillies Lake Outfall LS-06", -81.3125, 48.4792, "Timmins"),
    ("Pearl Lake West LS-07", -81.3015, 48.4748, "Schumacher"),
    ("Father Costello LS-08", -81.2920, 48.4712, "Schumacher"),
    ("McIntyre Creek LS-09", -81.2810, 48.4785, "Schumacher"),
    ("South Porcupine Lakefront LS-10", -81.2085, 48.4828, "South Porcupine"),
    ("Golden Ave East LS-11", -81.1965, 48.4775, "South Porcupine"),
    ("Whitney Creek LS-12", -81.1745, 48.4945, "Porcupine"),
    ("Porcupine Mall LS-13", -81.1610, 48.5015, "Porcupine"),
    ("Mountjoy Riverfront LS-14", -81.3665, 48.4745, "Mountjoy"),
    ("Connaught Crossing LS-15", -80.9415, 48.6220, "Connaught"),
]

# Default full-coverage asset targets (`None` = unlimited across every populated street).
DEFAULT_TARGETS: dict[str, int | None] = {
    "water_mains": None,
    "hydrants": None,
    "valves": None,
    "sanitary_mains": None,
    "manholes": None,
    "lift_stations": 15,
    "storm_mains": 200,
    "catch_basins": 350,
}

# Legacy bounded targets used when `--no-full-coverage` is explicitly requested.
LEGACY_TARGETS: dict[str, int] = {
    "water_mains": 350,
    "hydrants": 400,
    "valves": 450,
    "sanitary_mains": 250,
    "manholes": 300,
    "lift_stations": 15,
    "storm_mains": 200,
    "catch_basins": 350,
}

DEFAULT_LATERAL_RADIUS_M = 80.0
HYDRANT_SPACING_M = 120.0

# ---------------------------------------------------------------------------
# Pure-Python geometry & Northern Ontario tie-note helpers (unit-testable)
# ---------------------------------------------------------------------------

_METERS_PER_DEG_LAT = 111_320.0


def _meters_per_deg_lon(lat: float) -> float:
    return _METERS_PER_DEG_LAT * math.cos(math.radians(lat))


def line_length_meters(coords: list[tuple[float, float]]) -> float:
    """Compute approximate length of a WGS84 polyline in meters."""
    if len(coords) < 2:
        return 0.0
    total = 0.0
    for (lon1, lat1), (lon2, lat2) in pairwise(coords):
        mid_lat = 0.5 * (lat1 + lat2)
        dx = (lon2 - lon1) * _meters_per_deg_lon(mid_lat)
        dy = (lat2 - lat1) * _METERS_PER_DEG_LAT
        total += math.hypot(dx, dy)
    return total


def interpolate_point_along_line(
    coords: list[tuple[float, float]],
    fraction: float,
) -> tuple[float, float, float, float]:
    """Interpolate `(lon, lat, tangent_ux, tangent_uy)` at `fraction` in `[0, 1]`."""
    if not coords:
        raise ValueError("coords must not be empty")
    if len(coords) == 1:
        return coords[0][0], coords[0][1], 1.0, 0.0

    f = max(0.0, min(1.0, float(fraction)))
    seg_lengths: list[float] = []
    total = 0.0
    for (lon1, lat1), (lon2, lat2) in pairwise(coords):
        mid_lat = 0.5 * (lat1 + lat2)
        dx = (lon2 - lon1) * _meters_per_deg_lon(mid_lat)
        dy = (lat2 - lat1) * _METERS_PER_DEG_LAT
        seg_len = math.hypot(dx, dy)
        seg_lengths.append(seg_len)
        total += seg_len

    if total <= 1e-9:
        return coords[0][0], coords[0][1], 1.0, 0.0

    target_d = total * f
    accum = 0.0
    for idx, seg_len in enumerate(seg_lengths):
        lon1, lat1 = coords[idx]
        lon2, lat2 = coords[idx + 1]
        if accum + seg_len >= target_d or idx == len(seg_lengths) - 1:
            local_t = 0.0 if seg_len <= 1e-9 else max(0.0, min(1.0, (target_d - accum) / seg_len))
            lon = lon1 + (lon2 - lon1) * local_t
            lat = lat1 + (lat2 - lat1) * local_t
            mid_lat = 0.5 * (lat1 + lat2)
            dx = (lon2 - lon1) * _meters_per_deg_lon(mid_lat)
            dy = (lat2 - lat1) * _METERS_PER_DEG_LAT
            norm = math.hypot(dx, dy) or 1.0
            return lon, lat, dx / norm, dy / norm
        accum += seg_len

    lon, lat = coords[-1]
    return lon, lat, 1.0, 0.0


def offset_point_meters(
    lon: float,
    lat: float,
    tangent_ux: float,
    tangent_uy: float,
    offset_m: float,
) -> tuple[float, float]:
    """Offset a point perpendicular to `(tangent_ux, tangent_uy)` by `offset_m` meters."""
    perp_x = -tangent_uy * offset_m
    perp_y = tangent_ux * offset_m
    dlon = perp_x / max(_meters_per_deg_lon(lat), 1.0)
    dlat = perp_y / _METERS_PER_DEG_LAT
    return round(lon + dlon, 7), round(lat + dlat, 7)


def line_substring(
    coords: list[tuple[float, float]],
    start_frac: float,
    end_frac: float,
) -> list[tuple[float, float]]:
    """Return a clean polyline slice between `start_frac` and `end_frac`."""
    if len(coords) < 2:
        return list(coords)
    s_f = max(0.0, min(1.0, float(start_frac)))
    e_f = max(s_f, min(1.0, float(end_frac)))
    if e_f - s_f <= 1e-6:
        p = interpolate_point_along_line(coords, s_f)
        return [(p[0], p[1]), (p[0], p[1])]

    seg_lengths: list[float] = []
    total = 0.0
    for (lon1, lat1), (lon2, lat2) in pairwise(coords):
        mid_lat = 0.5 * (lat1 + lat2)
        seg_len = math.hypot((lon2 - lon1) * _meters_per_deg_lon(mid_lat), (lat2 - lat1) * _METERS_PER_DEG_LAT)
        seg_lengths.append(seg_len)
        total += seg_len

    if total <= 1e-9:
        return list(coords)

    start_d = total * s_f
    end_d = total * e_f
    out: list[tuple[float, float]] = []

    p_start = interpolate_point_along_line(coords, s_f)
    out.append((round(p_start[0], 7), round(p_start[1], 7)))

    accum = 0.0
    for idx, seg_len in enumerate(seg_lengths):
        accum += seg_len
        if start_d < accum < end_d:
            vx, vy = coords[idx + 1]
            out.append((round(vx, 7), round(vy, 7)))

    p_end = interpolate_point_along_line(coords, e_f)
    end_pt = (round(p_end[0], 7), round(p_end[1], 7))
    if out[-1] != end_pt:
        out.append(end_pt)
    if len(out) < 2:
        out.append(end_pt)
    return out


def snap_node_key(lon: float, lat: float) -> tuple[int, int]:
    """Quantize WGS84 coordinates onto a ~12m grid so real street intersections share a node key."""
    return (round(lon / 0.00016), round(lat / 0.00011))


def compute_parallel_lateral_utm(
    hx: float,
    hy: float,
    tx: float,
    ty: float,
    *,
    offset_m: float,
    shutoff_frac: float,
) -> tuple[tuple[float, float], tuple[float, float], tuple[float, float]]:
    """Compute `(start_utm, end_utm, shutoff_utm)` offset perpendicularly by `offset_m` meters.

    When the house point sits almost directly on the main centerline (`dist < 1.0m`),
    synthesizes a 6m perpendicular stub so the resulting LINESTRING is always valid.
    """
    dx = tx - hx
    dy = ty - hy
    dist = math.hypot(dx, dy)
    if dist < 1.0:
        tx = hx
        ty = hy + 6.0
        dx = 0.0
        dy = 6.0
        dist = 6.0

    px = -dy / dist
    py = dx / dist
    x1 = hx + px * offset_m
    y1 = hy + py * offset_m
    x2 = tx + px * offset_m
    y2 = ty + py * offset_m
    sx = x1 + (x2 - x1) * shutoff_frac
    sy = y1 + (y2 - y1) * shutoff_frac
    return (x1, y1), (x2, y2), (sx, sy)


def generate_tie_note(rng: random.Random, kind: str, street_name: str | None, community: str | None = None) -> str:
    """Produce realistic Northern Ontario municipal tie-card measurements."""
    st = (street_name or "main corridor").strip()
    d1 = round(rng.uniform(0.9, 6.8), 1)
    d2 = round(rng.uniform(1.1, 8.5), 1)
    dir1 = rng.choice(("N", "S", "E", "W"))
    dir2 = rng.choice(("E", "W") if dir1 in {"N", "S"} else ("N", "S"))
    pole_no = rng.randint(102, 894)

    if kind == "valve":
        ref = rng.choice(
            (
                f"hydro pole #{pole_no}",
                "catch basin grate",
                "stop sign post",
                "SW curb return",
                "NE property pin",
            )
        )
        return f"{d1}m {dir1} of curb on {st}, {d2}m {dir2} of {ref}; 2.4m frost bury"
    if kind == "hydrant":
        aux_d = round(rng.uniform(1.2, 2.4), 1)
        return f"{d1}m {dir1} of curb on {st}, {d2}m {dir2} of driveway apron; aux valve {aux_d}m {dir1}"
    if kind == "manhole":
        lane = rng.choice(("centerline", "northbound lane", "southbound lane", "eastbound lane", "westbound lane"))
        return f"{lane.capitalize()} of {st}, {d1}m {dir1} of intersection stop bar; rim flush"
    if kind == "water_lateral":
        ref = rng.choice(("driveway edge", "front walk", "property line", "porch corner"))
        return f"Curb stop {d1}m {dir1} of {ref}, {d2}m {dir2} of curb; 2.4m bury"
    if kind == "sewer_lateral":
        ref = rng.choice(("front steps", "foundation wall", "driveway apron", "walkway edge"))
        return f"Cleanout {d1}m {dir1} of {ref}, {d2}m {dir2} of property line"
    area_tag = f" ({community})" if community else ""
    return f"{d1}m {dir1} of {st} curb{area_tag}"


def build_service_area_specs() -> list[dict[str, Any]]:
    """Return the 24 Timmins ServiceArea specs (6 clusters × 4 operational kinds)."""
    specs: list[dict[str, Any]] = []
    for cluster in TIMMINS_CLUSTERS:
        ring = cluster["polygon"]
        multipoly = {"type": "MultiPolygon", "coordinates": [[ring]]}
        for kind, prefix, suffix, color in SERVICE_AREA_KINDS:
            specs.append(
                {
                    "code": f"{prefix}-{cluster['slug']}",
                    "name": f"{cluster['name']}{suffix}",
                    "kind": kind,
                    "color": color,
                    "geojson": multipoly,
                }
            )
    return specs


# ---------------------------------------------------------------------------
# Database seeding implementation
# ---------------------------------------------------------------------------


@dataclass
class _StreetSegment:
    street_id: int
    full_name: str
    road_class: str | None
    coords: list[tuple[float, float]]
    length_m: float
    address_count: int


def _seed_service_areas(tenant_id: int) -> int:
    specs = build_service_area_specs()
    rows = [
        {
            "tenant_id": tenant_id,
            "code": s["code"],
            "name": s["name"],
            "kind": s["kind"],
            "color": s["color"],
            "geojson": json.dumps(s["geojson"]),
        }
        for s in specs
    ]
    sql = text(
        """
        INSERT INTO service_area (tenant_id, code, name, kind, color, geom, attrs)
        VALUES (
            :tenant_id,
            :code,
            :name,
            :kind,
            :color,
            ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(:geojson), 4326)),
            '{}'::jsonb
        )
        ON CONFLICT (tenant_id, code) DO UPDATE SET
            name = EXCLUDED.name,
            kind = EXCLUDED.kind,
            color = EXCLUDED.color,
            geom = EXCLUDED.geom,
            deleted_at = NULL,
            updated_at = now()
        """
    )
    db.session.execute(sql, rows)
    db.session.commit()
    return len(rows)


def _load_candidate_segments(
    tenant_id: int,
    target_count: int | None = None,
    *,
    radius_m: float = DEFAULT_LATERAL_RADIUS_M,
    populated_only: bool = True,
) -> list[_StreetSegment]:
    """Load street segments for main generation.

    When `populated_only=True`, returns every `gis_streets` segment that has at least
    one `gis_addresses` point within `radius_m` (default 80 m) in EPSG:26917, with no
    artificial row cap unless `target_count` is explicitly set. Falls back to all
    `gis_streets` segments if no address sits within `radius_m`.
    """
    limit_clause = "LIMIT :lim" if target_count is not None else ""
    params: dict[str, Any] = {"tenant_id": tenant_id, "radius_m": float(radius_m)}
    if target_count is not None:
        params["lim"] = max(int(target_count) * 2, 800)

    rows: list[Any] = []
    if populated_only:
        rows = db.session.execute(
            text(
                f"""
                WITH populated AS (
                    SELECT s.id, COUNT(ga.id) AS addr_count
                    FROM gis_streets s
                    JOIN gis_addresses ga
                      ON ga.tenant_id = s.tenant_id
                     AND ST_DWithin(ga.geom_utm, s.geom_utm, :radius_m)
                    WHERE s.tenant_id = :tenant_id
                      AND ST_NumGeometries(s.geom) >= 1
                      AND ST_Length(s.geom_utm) >= 5.0
                    GROUP BY s.id
                )
                SELECT
                    s.id,
                    s.full_name,
                    s.road_class,
                    ST_AsGeoJSON((d).geom) AS geojson,
                    ST_Length(ST_Transform((d).geom, 26917)) AS length_m,
                    p.addr_count
                FROM populated p
                JOIN gis_streets s ON s.id = p.id
                CROSS JOIN LATERAL ST_Dump(s.geom) AS d
                WHERE ST_Length(ST_Transform((d).geom, 26917)) >= 5.0
                ORDER BY
                    p.addr_count DESC,
                    CASE WHEN s.full_name NOT LIKE 'Unnamed %' THEN 0 ELSE 1 END,
                    ST_Length(ST_Transform((d).geom, 26917)) DESC,
                    s.id ASC
                {limit_clause}
                """
            ),
            params,
        ).all()

    if not rows:
        rows = db.session.execute(
            text(
                f"""
                SELECT
                    s.id,
                    s.full_name,
                    s.road_class,
                    ST_AsGeoJSON((d).geom) AS geojson,
                    ST_Length(ST_Transform((d).geom, 26917)) AS length_m,
                    COALESCE(ac.cnt, 0) AS addr_count
                FROM gis_streets s
                CROSS JOIN LATERAL ST_Dump(s.geom) AS d
                LEFT JOIN (
                    SELECT nearest_street_id, COUNT(*) AS cnt
                    FROM gis_addresses
                    WHERE tenant_id = :tenant_id
                      AND nearest_street_id IS NOT NULL
                    GROUP BY nearest_street_id
                ) ac ON ac.nearest_street_id = s.id
                WHERE s.tenant_id = :tenant_id
                  AND ST_NumGeometries(s.geom) >= 1
                  AND ST_Length(ST_Transform((d).geom, 26917)) >= 5.0
                ORDER BY
                    COALESCE(ac.cnt, 0) DESC,
                    CASE WHEN s.full_name NOT LIKE 'Unnamed %' THEN 0 ELSE 1 END,
                    ST_Length(ST_Transform((d).geom, 26917)) DESC,
                    s.id ASC
                {limit_clause}
                """
            ),
            params,
        ).all()

    base_segments: list[_StreetSegment] = []
    for r in rows:
        geom = json.loads(r.geojson)
        raw_coords = geom.get("coordinates") or []
        if len(raw_coords) < 2:
            continue
        coords = [(float(pt[0]), float(pt[1])) for pt in raw_coords]
        length_m = float(r.length_m or line_length_meters(coords))
        if length_m < 5.0:
            continue
        base_segments.append(
            _StreetSegment(
                street_id=int(r.id),
                full_name=str(r.full_name),
                road_class=r.road_class,
                coords=coords,
                length_m=length_m,
                address_count=int(r.addr_count or 0),
            )
        )

    # Split long arterials/streets (> 260m) into block-length pipe segments so
    # isolation blocks and manhole runs match real municipal spacing (~120-240m).
    expanded: list[_StreetSegment] = []
    for seg in base_segments:
        if seg.length_m > 260.0:
            parts = min(8, max(2, round(seg.length_m / 180.0)))
            for idx in range(parts):
                sub_coords = line_substring(seg.coords, idx / parts, (idx + 1) / parts)
                sub_len = line_length_meters(sub_coords)
                if sub_len >= 5.0:
                    expanded.append(
                        _StreetSegment(
                            street_id=seg.street_id,
                            full_name=seg.full_name,
                            road_class=seg.road_class,
                            coords=sub_coords,
                            length_m=sub_len,
                            address_count=seg.address_count,
                        )
                    )
        else:
            expanded.append(seg)
    return expanded


class _UidAllocator:
    """Fast in-memory sequential UID allocator synchronized back to `tenant_sequence`."""

    def __init__(self, tenant_id: int) -> None:
        self.tenant_id = tenant_id
        self.counters: dict[str, int] = {}

    def _init_prefix(self, prefix: str) -> int:
        scope_key = f"asset:{prefix}"[:64]
        existing = db.session.scalar(
            select(TenantSequence.last_value)
            .where(TenantSequence.tenant_id == self.tenant_id, TenantSequence.scope_key == scope_key)
            # justified: CLI allocator scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        return int(existing or 0)

    def next_uid(self, class_code: str) -> str:
        prefix = derive_prefix(class_code)
        if prefix not in self.counters:
            self.counters[prefix] = self._init_prefix(prefix)
        self.counters[prefix] += 1
        return f"{prefix}-{self.counters[prefix]:05d}"

    def flush_sequences(self) -> None:
        for prefix, last_val in self.counters.items():
            scope_key = f"asset:{prefix}"[:64]
            stmt = (
                pg_insert(TenantSequence)
                .values(tenant_id=self.tenant_id, scope_key=scope_key, last_value=last_val)
                .on_conflict_do_update(
                    index_elements=[TenantSequence.tenant_id, TenantSequence.scope_key],
                    set_={"last_value": func.greatest(TenantSequence.last_value, last_val)},
                )
            )
            db.session.execute(stmt)


def _bulk_insert_assets(rows: list[dict[str, Any]]) -> list[tuple[int, str]]:
    """Insert asset rows in batches via PostGIS GeoJSON -> geometry and return `(id, asset_uid)` pairs."""
    if not rows:
        return []
    inserted: list[tuple[int, str]] = []
    batch_size = 250
    for i in range(0, len(rows), batch_size):
        chunk = rows[i : i + batch_size]
        values = [
            {
                "tenant_id": r["tenant_id"],
                "asset_uid": r["asset_uid"],
                "class_code": r["class_code"],
                "geom": func.ST_SetSRID(func.ST_GeomFromGeoJSON(r["geojson"]), 4326),
                "install_date": r["install_date"],
                "material": r["material"],
                "diameter_mm": r["diameter_mm"],
                "length_m": r["length_m"],
                "depth_m": r["depth_m"],
                "manufacturer": r["manufacturer"],
                "model": r["model"],
                "condition": r["condition"],
                "criticality": r["criticality"],
                "status": r["status"],
                "attrs": json.loads(r["attrs_json"]),
                "notes": r["notes"],
                "tie_notes": r["tie_notes"],
            }
            for r in chunk
        ]
        res = db.session.execute(insert(Asset).values(values).returning(Asset.id, Asset.asset_uid)).all()
        inserted.extend((int(row.id), str(row.asset_uid)) for row in res)
    return inserted


def _bulk_insert_links(tenant_id: int, links: list[tuple[int, int, str, str | None]]) -> int:
    """Insert deduplicated `asset_link` edges for `tenant_id`."""
    if not links:
        return 0
    seen: set[tuple[int, int, str]] = set()
    rows: list[dict[str, Any]] = []
    for from_id, to_id, link_type, notes in links:
        if from_id == to_id:
            continue
        key = (from_id, to_id, link_type)
        if key in seen:
            continue
        seen.add(key)
        rows.append(
            {
                "tenant_id": tenant_id,
                "from_asset_id": from_id,
                "to_asset_id": to_id,
                "link_type": link_type,
                "notes": notes,
            }
        )
    if not rows:
        return 0

    sql = text(
        """
        INSERT INTO asset_link (tenant_id, from_asset_id, to_asset_id, link_type, notes)
        VALUES (:tenant_id, :from_asset_id, :to_asset_id, :link_type, :notes)
        ON CONFLICT (tenant_id, from_asset_id, to_asset_id, link_type) DO NOTHING
        """
    )
    total = 0
    for i in range(0, len(rows), 500):
        res = db.session.execute(sql, rows[i : i + 500])
        total += int(res.rowcount or 0)
    return total


def _populate_asset_cached_addresses(tenant_id: int) -> int:
    """Populate `asset.address_cached` using a CTE + LATERAL KNN join against local Timmins GIS."""
    res = db.session.execute(
        text(
            """
            WITH matched AS (
                SELECT
                    a.id AS asset_id,
                    COALESCE(
                        CASE
                            WHEN addr.full_address IS NOT NULL AND addr.community IS NOT NULL
                                THEN addr.full_address || ', ' || addr.community
                            WHEN addr.full_address IS NOT NULL
                                THEN addr.full_address
                            ELSE NULL
                        END,
                        CASE
                            WHEN st.full_name IS NOT NULL THEN 'Near ' || st.full_name
                            ELSE NULL
                        END
                    ) AS resolved_address
                FROM asset a
                LEFT JOIN LATERAL (
                    SELECT ga.full_address, ga.community
                    FROM gis_addresses ga
                    WHERE ga.tenant_id = :tenant_id
                      AND ga.geom && ST_Expand(ST_Centroid(a.geom), 0.003)
                      AND ST_DWithin(ga.geom_utm, ST_Transform(ST_Centroid(a.geom), 26917), 150.0)
                    ORDER BY ga.geom_utm <-> ST_Transform(ST_Centroid(a.geom), 26917)
                    LIMIT 1
                ) addr ON TRUE
                LEFT JOIN LATERAL (
                    SELECT gs.full_name
                    FROM gis_streets gs
                    WHERE gs.tenant_id = :tenant_id
                      AND gs.geom && ST_Expand(ST_Centroid(a.geom), 0.005)
                    ORDER BY gs.geom_utm <-> ST_Transform(ST_Centroid(a.geom), 26917)
                    LIMIT 1
                ) st ON TRUE
                WHERE a.tenant_id = :tenant_id
                  AND a.deleted_at IS NULL
            )
            UPDATE asset a
            SET address_cached = matched.resolved_address,
                address_cached_at = now()
            FROM matched
            WHERE a.id = matched.asset_id
              AND a.tenant_id = :tenant_id
              AND matched.resolved_address IS NOT NULL
            """
        ),
        {"tenant_id": tenant_id},
    )
    # Clear redundant geocode_queue rows for assets we just resolved locally.
    db.session.execute(
        text(
            """
            DELETE FROM geocode_queue
            WHERE asset_id IN (
                SELECT id FROM asset WHERE tenant_id = :tenant_id AND address_cached IS NOT NULL
            )
            """
        ),
        {"tenant_id": tenant_id},
    )
    return int(res.rowcount or 0)


def _seed_service_laterals(
    tenant_id: int,
    rng: random.Random,
    *,
    radius_m: float = DEFAULT_LATERAL_RADIUS_M,
) -> dict[str, int]:
    """Generate parallel water (-0.75m) & sewer (+0.75m) service laterals via PostGIS ST_ClosestPoint.

    Covers 100% of `gis_addresses` within `radius_m` (default 80 m) of a water main
    and 100% within `radius_m` of a sanitary main, with zero artificial row cap.
    """
    db.session.execute(delete(GisServiceLateral).where(GisServiceLateral.tenant_id == tenant_id))

    counts = {"water": 0, "sewer": 0}
    configs = (
        ("water", "WAT_MAIN", -0.75, 0.72),
        ("sewer", "SAN_MAIN", 0.75, 0.25),
    )
    expand_deg = max(0.002, (float(radius_m) / 65_000.0) + 0.0005)

    candidate_sql = text(
        """
        SELECT
            addr.id AS address_id,
            addr.occupancy_type,
            addr.community,
            addr.street_name,
            m.id AS main_asset_id,
            ST_X(addr.geom_utm) AS hx,
            ST_Y(addr.geom_utm) AS hy,
            ST_X(ST_ClosestPoint(ST_Transform(m.geom, 26917), addr.geom_utm)) AS tx,
            ST_Y(ST_ClosestPoint(ST_Transform(m.geom, 26917), addr.geom_utm)) AS ty
        FROM gis_addresses addr
        JOIN LATERAL (
            SELECT a.id, a.geom
            FROM asset a
            WHERE a.tenant_id = :tenant_id
              AND a.deleted_at IS NULL
              AND a.class_code = :class_code
              AND a.geom && ST_Expand(addr.geom, :expand_deg)
              AND ST_DWithin(ST_Transform(a.geom, 26917), addr.geom_utm, :radius_m)
            ORDER BY ST_Transform(a.geom, 26917) <-> addr.geom_utm
            LIMIT 1
        ) m ON TRUE
        WHERE addr.tenant_id = :tenant_id
        ORDER BY addr.id ASC
        """
    )

    insert_sql = text(
        """
        INSERT INTO gis_service_laterals (
            tenant_id, address_id, service_type, main_asset_id,
            shutoff_geom, geom, material, diameter_mm, tie_notes, status
        )
        VALUES (
            :tenant_id, :address_id, :service_type, :main_asset_id,
            ST_Transform(ST_SetSRID(ST_MakePoint(:sx, :sy), 26917), 4326),
            ST_Transform(ST_SetSRID(ST_MakeLine(ST_MakePoint(:x1, :y1), ST_MakePoint(:x2, :y2)), 26917), 4326),
            :material, :diameter_mm, :tie_notes, 'active'
        )
        """
    )

    for service_type, main_class_code, offset_m, shutoff_frac in configs:
        rows = db.session.execute(
            candidate_sql,
            {
                "tenant_id": tenant_id,
                "class_code": main_class_code,
                "radius_m": float(radius_m),
                "expand_deg": expand_deg,
            },
        ).all()
        batch: list[dict[str, Any]] = []
        for r in rows:
            (x1, y1), (x2, y2), (sx, sy) = compute_parallel_lateral_utm(
                float(r.hx),
                float(r.hy),
                float(r.tx),
                float(r.ty),
                offset_m=offset_m,
                shutoff_frac=shutoff_frac,
            )
            occ = str(r.occupancy_type or "residential")
            comm = str(r.community or "Timmins")
            if service_type == "water":
                if occ in {"institutional", "industrial"}:
                    mat = rng.choice(("copper", "ductile iron", "HDPE"))
                    diam = rng.choice((50, 100))
                elif occ in {"commercial", "multi_unit"}:
                    mat = rng.choice(("copper", "HDPE"))
                    diam = rng.choice((38, 50))
                else:
                    # Realistic legacy Timmins housing stock: mostly copper/HDPE, ~8% lead/galvanized
                    roll = rng.random()
                    if comm in {"Timmins", "Schumacher"} and roll < 0.08:
                        mat = "lead"
                    elif roll < 0.14:
                        mat = "galvanized"
                    elif roll < 0.68:
                        mat = "copper"
                    else:
                        mat = "HDPE"
                    diam = rng.choice((19, 25))
                tie_note = generate_tie_note(rng, "water_lateral", r.street_name, comm)
            else:
                if occ in {"institutional", "industrial", "multi_unit"}:
                    mat = rng.choice(("PVC SDR28", "ductile iron"))
                    diam = 150
                else:
                    mat = rng.choice(("PVC SDR28", "PVC SDR28", "vitrified clay", "cast iron"))
                    diam = 100
                tie_note = generate_tie_note(rng, "sewer_lateral", r.street_name, comm)

            batch.append(
                {
                    "tenant_id": tenant_id,
                    "address_id": int(r.address_id),
                    "service_type": service_type,
                    "main_asset_id": int(r.main_asset_id),
                    "x1": x1,
                    "y1": y1,
                    "x2": x2,
                    "y2": y2,
                    "sx": sx,
                    "sy": sy,
                    "material": mat,
                    "diameter_mm": diam,
                    "tie_notes": tie_note,
                }
            )
            if len(batch) >= 500:
                db.session.execute(insert_sql, batch)
                counts[service_type] += len(batch)
                batch.clear()
        if batch:
            db.session.execute(insert_sql, batch)
            counts[service_type] += len(batch)

    return counts


def _compute_network_coverage_stats(tenant_id: int) -> dict[str, Any]:
    """Compute exact post-seed coverage counts and percentage of addresses with both laterals."""
    gis_streets = int(
        db.session.scalar(
            select(func.count(GisStreet.id))
            .where(GisStreet.tenant_id == tenant_id)
            # justified: CLI coverage summary scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        or 0
    )
    gis_addresses = int(
        db.session.scalar(
            select(func.count(GisAddress.id))
            .where(GisAddress.tenant_id == tenant_id)
            # justified: CLI coverage summary scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        or 0
    )
    wat_mains = int(
        db.session.scalar(
            select(func.count(Asset.id))
            .where(Asset.tenant_id == tenant_id, Asset.class_code == "WAT_MAIN", Asset.deleted_at.is_(None))
            # justified: CLI coverage summary scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        or 0
    )
    san_mains = int(
        db.session.scalar(
            select(func.count(Asset.id))
            .where(Asset.tenant_id == tenant_id, Asset.class_code == "SAN_MAIN", Asset.deleted_at.is_(None))
            # justified: CLI coverage summary scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        or 0
    )
    water_laterals = int(
        db.session.scalar(
            select(func.count(GisServiceLateral.id))
            .where(GisServiceLateral.tenant_id == tenant_id, GisServiceLateral.service_type == "water")
            # justified: CLI coverage summary scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        or 0
    )
    sewer_laterals = int(
        db.session.scalar(
            select(func.count(GisServiceLateral.id))
            .where(GisServiceLateral.tenant_id == tenant_id, GisServiceLateral.service_type == "sewer")
            # justified: CLI coverage summary scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        or 0
    )
    addresses_with_both = int(
        db.session.scalar(
            text(
                """
                SELECT COUNT(*)
                FROM (
                    SELECT address_id
                    FROM gis_service_laterals
                    WHERE tenant_id = :tenant_id
                    GROUP BY address_id
                    HAVING COUNT(DISTINCT service_type) >= 2
                ) sub
                """
            ),
            {"tenant_id": tenant_id},
        )
        or 0
    )
    both_pct = round((100.0 * addresses_with_both) / gis_addresses, 2) if gis_addresses > 0 else 0.0
    return {
        "gis_streets": gis_streets,
        "gis_addresses": gis_addresses,
        "WAT_MAIN": wat_mains,
        "SAN_MAIN": san_mains,
        "water_laterals": water_laterals,
        "sewer_laterals": sewer_laterals,
        "addresses_with_both_laterals": addresses_with_both,
        "both_laterals_pct": both_pct,
    }


def generate_timmins_laterals(
    tenant: Tenant,
    *,
    seed: int = 42,
    radius_m: float = DEFAULT_LATERAL_RADIUS_M,
) -> dict[str, Any]:
    """Idempotently generate/refresh water & sewer service laterals for 100% of addresses within `radius_m`."""
    tid = tenant.id
    rng = random.Random(seed)
    _seed_service_laterals(tid, rng, radius_m=radius_m)
    db.session.commit()
    flushed = purge_tenant_gis_cache(tid)
    stats = _compute_network_coverage_stats(tid)
    stats["redis_keys_flushed"] = flushed
    return stats


def seed_timmins_network(
    tenant: Tenant,
    *,
    seed: int = 42,
    targets: dict[str, int | None] | None = None,
    max_mains: int | None = None,
    full_coverage: bool = True,
    lateral_radius_m: float = DEFAULT_LATERAL_RADIUS_M,
) -> dict[str, Any]:
    """Deterministically seed Timmins service areas, snapped utility assets, topology & laterals.

    By default (`full_coverage=True`), every `gis_streets` segment with at least one
    `gis_addresses` point within `lateral_radius_m` (80 m) receives a `WAT_MAIN` and
    `SAN_MAIN`, intersection isolation valves, fire hydrants (~every 120 m), gravity
    manholes, and parallel per-house water & sewer laterals (zero artificial caps).
    Pass `max_mains` or explicit `targets` to bound counts for smaller fixtures.
    """
    tid = tenant.id
    rng = random.Random(seed)
    base_targets: dict[str, int | None] = dict(DEFAULT_TARGETS if full_coverage else LEGACY_TARGETS)
    if max_mains is not None:
        base_targets["water_mains"] = int(max_mains)
        base_targets["sanitary_mains"] = int(max_mains)
        if base_targets["storm_mains"] is not None:
            base_targets["storm_mains"] = min(int(base_targets["storm_mains"]), int(max_mains))
    cfg: dict[str, int | None] = {**base_targets, **(targets or {})}

    street_count = db.session.scalar(
        select(func.count(GisStreet.id))
        .where(GisStreet.tenant_id == tid)
        # justified: CLI precondition check scoped explicitly to target tenant_id
        .execution_options(skip_tenant_filter=True)
    )
    addr_count = db.session.scalar(
        select(func.count(GisAddress.id))
        .where(GisAddress.tenant_id == tid)
        # justified: CLI precondition check scoped explicitly to target tenant_id
        .execution_options(skip_tenant_filter=True)
    )
    if not street_count or not addr_count:
        raise ValueError(
            f"Tenant {tenant.slug!r} requires gis_streets and gis_addresses before seeding network "
            f"(found gis_streets={street_count or 0}, gis_addresses={addr_count or 0}). "
            "Run `flask --app app.wsgi import-timmins-gis` first."
        )

    service_areas_seeded = _seed_service_areas(tid)
    main_caps = [cfg["water_mains"], cfg["sanitary_mains"], cfg["storm_mains"]]
    segment_limit = max(c for c in main_caps if c is not None) if all(c is not None for c in main_caps) else None
    segments = _load_candidate_segments(
        tid,
        target_count=segment_limit,
        radius_m=lateral_radius_m,
        populated_only=True,
    )
    if not segments:
        raise ValueError(f"Tenant {tenant.slug!r} has no usable street segments >= 5m in gis_streets.")

    allocator = _UidAllocator(tid)
    links: list[tuple[int, int, str, str | None]] = []
    counts: dict[str, Any] = {
        "service_areas": service_areas_seeded,
        "WAT_MAIN": 0,
        "WAT_VLV": 0,
        "WAT_HYD": 0,
        "SAN_MAIN": 0,
        "SAN_MH": 0,
        "SAN_LFT": 0,
        "STM_MAIN": 0,
        "STM_CB": 0,
        "asset_links": 0,
        "water_laterals": 0,
        "sewer_laterals": 0,
    }

    # -----------------------------------------------------------------------
    # 1. WATER DISTRIBUTION NETWORK (WAT_MAIN, WAT_VLV, WAT_HYD)
    # -----------------------------------------------------------------------
    wat_cap = cfg["water_mains"]
    water_segs = segments if wat_cap is None else segments[: min(wat_cap, len(segments))]
    wat_main_rows: list[dict[str, Any]] = []
    for seg in water_segs:
        is_arterial = (seg.road_class or "").lower() in {"arterial", "collector", "expressway / highway"}
        diam = rng.choice((250, 300)) if is_arterial else rng.choice((150, 200))
        install_yr = rng.randint(1958, 2022)
        mat = "cast iron" if install_yr < 1978 else rng.choice(("ductile iron", "PVC C900"))
        mid_lon, mid_lat, _, _ = interpolate_point_along_line(seg.coords, 0.5)
        comm, _ = infer_timmins_community(mid_lat, mid_lon)
        wat_main_rows.append(
            {
                "tenant_id": tid,
                "asset_uid": allocator.next_uid("WAT_MAIN"),
                "class_code": "WAT_MAIN",
                "geojson": json.dumps({"type": "LineString", "coordinates": [list(p) for p in seg.coords]}),
                "install_date": date(install_yr, rng.randint(5, 10), rng.randint(1, 28)),
                "material": mat,
                "diameter_mm": diam,
                "length_m": Decimal(str(round(seg.length_m, 2))),
                "depth_m": Decimal(str(round(rng.uniform(2.2, 2.7), 2))),
                "manufacturer": None,
                "model": None,
                "condition": rng.choices([2, 3, 4, 5], weights=[10, 30, 40, 20])[0],
                "criticality": 4 if is_arterial else 3,
                "status": "active",
                "attrs_json": json.dumps({"pressure_zone": comm, "frost_bury_m": 2.4}),
                "notes": f"Watermain along {seg.full_name}",
                "tie_notes": None,
            }
        )

    wat_main_inserted = _bulk_insert_assets(wat_main_rows)
    counts["WAT_MAIN"] = len(wat_main_inserted)

    # Index endpoints by snapped intersection node key for connected valve topology.
    water_node_mains: dict[tuple[int, int], list[tuple[int, _StreetSegment, tuple[float, float]]]] = defaultdict(list)
    for (main_id, _uid), seg in zip(wat_main_inserted, water_segs, strict=True):
        start_pt = seg.coords[0]
        end_pt = seg.coords[-1]
        water_node_mains[snap_node_key(*start_pt)].append((main_id, seg, start_pt))
        water_node_mains[snap_node_key(*end_pt)].append((main_id, seg, end_pt))

    # Place isolation valves at snapped intersections & endpoints.
    # Leave ~15% of degree-2 junctions as direct main-to-main `connected_to` links
    # so some breaks span 2 blocks, while guaranteeing every water main connects
    # to at least 1 isolation valve for BFS topology trace.
    valve_cap = cfg["valves"]
    valve_target: int | None = None if valve_cap is None else min(valve_cap, max(len(water_segs) * 2, 2))
    sorted_nodes = sorted(water_node_mains.items(), key=lambda kv: (-len(kv[1]), kv[0]))
    main_has_valve: set[int] = set()
    valve_rows: list[dict[str, Any]] = []
    valve_node_links: list[list[int]] = []

    for node_idx, (_nkey, entries) in enumerate(sorted_nodes):
        main_ids = list({m_id for m_id, _, _ in entries})
        # Occasionally leave a 2-way mid-corridor junction without a valve for multi-segment blocks
        if len(main_ids) == 2 and node_idx % 7 == 3 and all(m in main_has_valve for m in main_ids):
            links.append((main_ids[0], main_ids[1], "connected_to", "Continuous block main junction"))
            continue
        if valve_target is not None and len(valve_rows) >= valve_target and all(m in main_has_valve for m in main_ids):
            if len(main_ids) >= 2:
                for a_id, b_id in pairwise(main_ids):
                    links.append((a_id, b_id, "connected_to", "Unvalved junction"))
            continue

        _m0, seg0, pt0 = entries[0]
        comm, _ = infer_timmins_community(pt0[1], pt0[0])
        is_seized = rng.random() < 0.05
        diam = 250 if (seg0.road_class or "").lower() in {"arterial", "collector"} else 150
        install_yr = rng.randint(1964, 2023)
        valve_rows.append(
            {
                "tenant_id": tid,
                "asset_uid": allocator.next_uid("WAT_VLV"),
                "class_code": "WAT_VLV",
                "geojson": json.dumps({"type": "Point", "coordinates": [round(pt0[0], 7), round(pt0[1], 7)]}),
                "install_date": date(install_yr, rng.randint(5, 10), rng.randint(1, 28)),
                "material": "ductile iron",
                "diameter_mm": diam,
                "length_m": None,
                "depth_m": Decimal(str(round(rng.uniform(2.1, 2.6), 2))),
                "manufacturer": rng.choice(("Mueller", "Clow", "AVK", "Canada Valve")),
                "model": rng.choice(("A-2361", "Resilient Wedge", "Gate 250")),
                "condition": 2 if is_seized else rng.choices([3, 4, 5], weights=[25, 50, 25])[0],
                "criticality": 4 if len(main_ids) >= 3 else 3,
                "status": "active",
                "attrs_json": json.dumps(
                    {
                        "valve_type": "gate",
                        "open_direction": "left",
                        "turns_to_close": 18 if diam <= 150 else 28,
                        "valve_state": "seized" if is_seized else "operable",
                        "operable": not is_seized,
                    }
                ),
                "notes": f"Isolation valve on {seg0.full_name}",
                "tie_notes": generate_tie_note(rng, "valve", seg0.full_name, comm),
            }
        )
        valve_node_links.append(main_ids)
        main_has_valve.update(main_ids)

    # Top up with mid-block / secondary isolation valves on long mains when bounded target has headroom.
    if valve_target is not None and len(valve_rows) < valve_target:
        long_mains = [
            (m_id, seg)
            for (m_id, _uid), seg in zip(wat_main_inserted, water_segs, strict=True)
            if seg.length_m >= 120.0
        ]
        for main_id, seg in long_mains:
            if len(valve_rows) >= valve_target:
                break
            lon, lat, _, _ = interpolate_point_along_line(seg.coords, 0.5)
            comm, _ = infer_timmins_community(lat, lon)
            is_seized = rng.random() < 0.05
            valve_rows.append(
                {
                    "tenant_id": tid,
                    "asset_uid": allocator.next_uid("WAT_VLV"),
                    "class_code": "WAT_VLV",
                    "geojson": json.dumps({"type": "Point", "coordinates": [round(lon, 7), round(lat, 7)]}),
                    "install_date": date(rng.randint(1972, 2023), rng.randint(5, 10), rng.randint(1, 28)),
                    "material": "ductile iron",
                    "diameter_mm": 150,
                    "length_m": None,
                    "depth_m": Decimal("2.40"),
                    "manufacturer": rng.choice(("Mueller", "Clow", "AVK")),
                    "model": "Resilient Wedge",
                    "condition": 2 if is_seized else rng.choice((3, 4, 5)),
                    "criticality": 3,
                    "status": "active",
                    "attrs_json": json.dumps(
                        {
                            "valve_type": "gate",
                            "open_direction": "left",
                            "turns_to_close": 18,
                            "valve_state": "seized" if is_seized else "operable",
                            "operable": not is_seized,
                        }
                    ),
                    "notes": f"Mid-block isolation valve on {seg.full_name}",
                    "tie_notes": generate_tie_note(rng, "valve", seg.full_name, comm),
                }
            )
            valve_node_links.append([main_id])

    valve_inserted = _bulk_insert_assets(valve_rows)
    counts["WAT_VLV"] = len(valve_inserted)
    for (vlv_id, _uid), connected_mains in zip(valve_inserted, valve_node_links, strict=True):
        for main_id in connected_mains:
            links.append((vlv_id, main_id, "isolates", "Valve isolates watermain"))

    # Fire hydrants: ~every 120 m along every water main (or bounded by explicit `targets["hydrants"]`).
    hyd_cap = cfg["hydrants"]
    hyd_target: int | None = None if hyd_cap is None else min(hyd_cap, max(len(water_segs) * 2, 1))
    hyd_rows: list[dict[str, Any]] = []
    hyd_parent_mains: list[int] = []
    for (main_id, _uid), seg in zip(wat_main_inserted, water_segs, strict=True):
        if hyd_target is not None and len(hyd_rows) >= hyd_target:
            break
        if hyd_target is None:
            n_hyd = max(1, round(seg.length_m / HYDRANT_SPACING_M))
            fracs: tuple[float, ...] = tuple((idx + 0.5) / n_hyd for idx in range(n_hyd))
        else:
            fracs = (0.32, 0.72) if seg.length_m >= 150.0 and len(hyd_rows) + 2 <= hyd_target else (0.5,)
        for f_idx, frac in enumerate(fracs):
            if hyd_target is not None and len(hyd_rows) >= hyd_target:
                break
            lon, lat, ux, uy = interpolate_point_along_line(seg.coords, frac)
            side = 4.2 if f_idx % 2 == 0 else -4.2
            hlon, hlat = offset_point_meters(lon, lat, ux, uy, side)
            comm, _ = infer_timmins_community(hlat, hlon)
            hyd_rows.append(
                {
                    "tenant_id": tid,
                    "asset_uid": allocator.next_uid("WAT_HYD"),
                    "class_code": "WAT_HYD",
                    "geojson": json.dumps({"type": "Point", "coordinates": [hlon, hlat]}),
                    "install_date": date(rng.randint(1968, 2023), rng.randint(5, 10), rng.randint(1, 28)),
                    "material": "ductile iron",
                    "diameter_mm": 150,
                    "length_m": None,
                    "depth_m": None,
                    "manufacturer": rng.choice(("Canada Valve", "McAvity", "Mueller", "Clow")),
                    "model": rng.choice(("Century", "M-67", "Super Centurion 250", "Brigadier")),
                    "condition": rng.choices([2, 3, 4, 5], weights=[8, 28, 42, 22])[0],
                    "criticality": 4,
                    "status": "active",
                    "attrs_json": json.dumps({"nozzle_count": 3, "bury_depth_m": 2.4, "auxiliary_valve": True}),
                    "notes": f"Fire hydrant on {seg.full_name}",
                    "tie_notes": generate_tie_note(rng, "hydrant", seg.full_name, comm),
                }
            )
            hyd_parent_mains.append(main_id)

    hyd_inserted = _bulk_insert_assets(hyd_rows)
    counts["WAT_HYD"] = len(hyd_inserted)
    for (hyd_id, _uid), main_id in zip(hyd_inserted, hyd_parent_mains, strict=True):
        links.append((main_id, hyd_id, "feeds", "Watermain feeds hydrant"))

    # -----------------------------------------------------------------------
    # 2. SANITARY SEWER GRAVITY NETWORK (SAN_LFT, SAN_MAIN, SAN_MH)
    # -----------------------------------------------------------------------
    san_cap = cfg["sanitary_mains"]
    san_segs = segments if san_cap is None else segments[: min(san_cap, len(segments))]
    lift_cap = cfg["lift_stations"] if cfg["lift_stations"] is not None else len(TIMMINS_LIFT_STATIONS)
    lift_count = min(lift_cap, len(TIMMINS_LIFT_STATIONS))
    if len(san_segs) < 30:
        lift_count = min(lift_count, max(1, len(san_segs) // 2))

    # Pick lift stations closest to actual seeded streets when scaled down.
    lift_specs = TIMMINS_LIFT_STATIONS[:lift_count]
    lift_rows: list[dict[str, Any]] = []
    for ls_name, ls_lon, ls_lat, ls_comm in lift_specs:
        lift_rows.append(
            {
                "tenant_id": tid,
                "asset_uid": allocator.next_uid("SAN_LFT"),
                "class_code": "SAN_LFT",
                "geojson": json.dumps({"type": "Point", "coordinates": [ls_lon, ls_lat]}),
                "install_date": date(rng.randint(1975, 2020), rng.randint(5, 10), rng.randint(1, 28)),
                "material": "reinforced concrete",
                "diameter_mm": None,
                "length_m": None,
                "depth_m": Decimal(str(round(rng.uniform(4.8, 7.2), 2))),
                "manufacturer": rng.choice(("Flygt", "Xylem", "Gorman-Rupp")),
                "model": rng.choice(("NP 3153", "NP 3202", "Super T-Series")),
                "condition": rng.choice((3, 4, 5)),
                "criticality": 5,
                "status": "active",
                "attrs_json": json.dumps({"station_name": ls_name, "pump_count": 2, "backup_generator": True}),
                "notes": f"{ls_name} ({ls_comm})",
                "tie_notes": f"Wet well hatch on north apron of {ls_name}; backup gen pad 4.5m E",
            }
        )

    lift_inserted = _bulk_insert_assets(lift_rows)
    counts["SAN_LFT"] = len(lift_inserted)
    lift_coords: list[tuple[int, float, float]] = [
        (lid, spec[1], spec[2]) for (lid, _uid), spec in zip(lift_inserted, lift_specs, strict=True)
    ]

    def _nearest_lift(lon: float, lat: float) -> tuple[int, float]:
        best_id, best_d2 = lift_coords[0][0], float("inf")
        for lid, llon, llat in lift_coords:
            d2 = (lon - llon) ** 2 + (lat - llat) ** 2
            if d2 < best_d2:
                best_d2 = d2
                best_id = lid
        return best_id, best_d2

    # Orient each sanitary main downhill toward its nearest lift station.
    oriented_san_segs: list[tuple[_StreetSegment, list[tuple[float, float]], int]] = []
    san_main_rows: list[dict[str, Any]] = []
    for seg in san_segs:
        p0 = seg.coords[0]
        p1 = seg.coords[-1]
        ls_id_0, d0 = _nearest_lift(*p0)
        ls_id_1, d1 = _nearest_lift(*p1)
        if d0 < d1:
            coords = list(reversed(seg.coords))
            target_ls = ls_id_0
        else:
            coords = list(seg.coords)
            target_ls = ls_id_1
        oriented_san_segs.append((seg, coords, target_ls))

        is_trunk = (seg.road_class or "").lower() in {"arterial", "collector"}
        install_yr = rng.randint(1956, 2021)
        mat = "vitrified clay" if install_yr < 1976 else rng.choice(("PVC SDR35", "concrete"))
        diam = rng.choice((300, 375, 450)) if is_trunk else rng.choice((200, 250))
        san_main_rows.append(
            {
                "tenant_id": tid,
                "asset_uid": allocator.next_uid("SAN_MAIN"),
                "class_code": "SAN_MAIN",
                "geojson": json.dumps({"type": "LineString", "coordinates": [list(p) for p in coords]}),
                "install_date": date(install_yr, rng.randint(5, 10), rng.randint(1, 28)),
                "material": mat,
                "diameter_mm": diam,
                "length_m": Decimal(str(round(seg.length_m, 2))),
                "depth_m": Decimal(str(round(rng.uniform(2.4, 4.8), 2))),
                "manufacturer": None,
                "model": None,
                "condition": rng.choices([1, 2, 3, 4, 5], weights=[5, 15, 35, 30, 15])[0],
                "criticality": 4 if is_trunk else 3,
                "status": "active",
                "attrs_json": json.dumps({"slope_pct": round(rng.uniform(0.35, 1.4), 2)}),
                "notes": f"Gravity sanitary main along {seg.full_name}",
                "tie_notes": None,
            }
        )

    san_main_inserted = _bulk_insert_assets(san_main_rows)
    counts["SAN_MAIN"] = len(san_main_inserted)

    # Deduplicate endpoints into Sanitary Manholes (SAN_MH) and wire directed `drains_to` flow.
    mh_nodes: dict[tuple[int, int], tuple[float, float, str, int]] = {}
    san_main_endpoints: list[tuple[int, tuple[int, int], tuple[int, int], int]] = []
    out_degree: dict[tuple[int, int], int] = defaultdict(int)

    for (main_id, _uid), (seg, coords, target_ls) in zip(san_main_inserted, oriented_san_segs, strict=True):
        up_pt = coords[0]
        dn_pt = coords[-1]
        up_key = snap_node_key(*up_pt)
        dn_key = snap_node_key(*dn_pt)
        if up_key == dn_key:
            # Force distinct keys on very short segments
            dn_key = (dn_key[0] + 1, dn_key[1])
        mh_nodes.setdefault(up_key, (up_pt[0], up_pt[1], seg.full_name, target_ls))
        mh_nodes.setdefault(dn_key, (dn_pt[0], dn_pt[1], seg.full_name, target_ls))
        san_main_endpoints.append((main_id, up_key, dn_key, target_ls))
        out_degree[up_key] += 1

    mh_keys = list(mh_nodes.keys())
    mh_rows: list[dict[str, Any]] = []
    for nkey in mh_keys:
        mlon, mlat, st_name, _ls = mh_nodes[nkey]
        comm, _ = infer_timmins_community(mlat, mlon)
        is_sink = out_degree.get(nkey, 0) == 0
        depth = Decimal(str(round(rng.uniform(3.6, 5.4) if is_sink else rng.uniform(2.1, 3.8), 2)))
        mh_rows.append(
            {
                "tenant_id": tid,
                "asset_uid": allocator.next_uid("SAN_MH"),
                "class_code": "SAN_MH",
                "geojson": json.dumps({"type": "Point", "coordinates": [round(mlon, 7), round(mlat, 7)]}),
                "install_date": date(rng.randint(1960, 2022), rng.randint(5, 10), rng.randint(1, 28)),
                "material": "precast concrete",
                "diameter_mm": 1200,
                "length_m": None,
                "depth_m": depth,
                "manufacturer": None,
                "model": "OPSD 701.010",
                "condition": rng.choices([2, 3, 4, 5], weights=[12, 33, 38, 17])[0],
                "criticality": 4 if is_sink else 3,
                "status": "active",
                "attrs_json": json.dumps({"cover_type": "heavy_duty_cast", "drop_structure": is_sink}),
                "notes": f"Sanitary manhole on {st_name}",
                "tie_notes": generate_tie_note(rng, "manhole", st_name, comm),
            }
        )

    mh_inserted = _bulk_insert_assets(mh_rows)
    counts["SAN_MH"] = len(mh_inserted)
    mh_id_by_key: dict[tuple[int, int], int] = {
        nkey: mh_id for nkey, (mh_id, _uid) in zip(mh_keys, mh_inserted, strict=True)
    }

    # Wire directed gravity flow: upstream_mh -> san_main -> downstream_mh -> (if sink) lift_station
    for main_id, up_key, dn_key, _ls in san_main_endpoints:
        up_mh_id = mh_id_by_key[up_key]
        dn_mh_id = mh_id_by_key[dn_key]
        links.append((up_mh_id, main_id, "drains_to", "Upstream manhole drains into sanitary main"))
        links.append((main_id, dn_mh_id, "drains_to", "Sanitary main drains to downstream manhole"))

    for nkey, mh_id in mh_id_by_key.items():
        if out_degree.get(nkey, 0) == 0:
            target_ls = mh_nodes[nkey][3]
            links.append((mh_id, target_ls, "drains_to", "Gravity trunk drains to lift station"))

    # -----------------------------------------------------------------------
    # 3. STORM DRAINAGE NETWORK (STM_MAIN, STM_CB)
    # -----------------------------------------------------------------------
    stm_cap = cfg["storm_mains"]
    storm_segs = segments if stm_cap is None else segments[: min(stm_cap, len(segments))]
    stm_main_rows: list[dict[str, Any]] = []
    for seg in storm_segs:
        is_arterial = (seg.road_class or "").lower() in {"arterial", "collector"}
        install_yr = rng.randint(1965, 2023)
        diam = rng.choice((600, 750, 900)) if is_arterial else rng.choice((375, 450, 525))
        mat = rng.choice(("reinforced concrete", "HDPE"))
        stm_main_rows.append(
            {
                "tenant_id": tid,
                "asset_uid": allocator.next_uid("STM_MAIN"),
                "class_code": "STM_MAIN",
                "geojson": json.dumps({"type": "LineString", "coordinates": [list(p) for p in seg.coords]}),
                "install_date": date(install_yr, rng.randint(5, 10), rng.randint(1, 28)),
                "material": mat,
                "diameter_mm": diam,
                "length_m": Decimal(str(round(seg.length_m, 2))),
                "depth_m": Decimal(str(round(rng.uniform(1.6, 3.2), 2))),
                "manufacturer": None,
                "model": None,
                "condition": rng.choices([2, 3, 4, 5], weights=[10, 30, 42, 18])[0],
                "criticality": 3 if is_arterial else 2,
                "status": "active",
                "attrs_json": json.dumps({"spring_thaw_priority": is_arterial}),
                "notes": f"Storm sewer along {seg.full_name}",
                "tie_notes": None,
            }
        )

    stm_main_inserted = _bulk_insert_assets(stm_main_rows)
    counts["STM_MAIN"] = len(stm_main_inserted)

    cb_cap = cfg["catch_basins"]
    cb_target: int | None = None if cb_cap is None else min(cb_cap, max(len(storm_segs) * 2, 1))
    cb_rows: list[dict[str, Any]] = []
    cb_parent_mains: list[int] = []
    for (main_id, _uid), seg in zip(stm_main_inserted, storm_segs, strict=True):
        if cb_target is not None and len(cb_rows) >= cb_target:
            break
        fracs = (0.28, 0.72) if (cb_target is None or len(cb_rows) + 2 <= cb_target) else (0.5,)
        for f_idx, frac in enumerate(fracs):
            if cb_target is not None and len(cb_rows) >= cb_target:
                break
            lon, lat, ux, uy = interpolate_point_along_line(seg.coords, frac)
            side = 4.5 if f_idx % 2 == 0 else -4.5
            clon, clat = offset_point_meters(lon, lat, ux, uy, side)
            cb_rows.append(
                {
                    "tenant_id": tid,
                    "asset_uid": allocator.next_uid("STM_CB"),
                    "class_code": "STM_CB",
                    "geojson": json.dumps({"type": "Point", "coordinates": [clon, clat]}),
                    "install_date": date(rng.randint(1972, 2023), rng.randint(5, 10), rng.randint(1, 28)),
                    "material": "precast concrete",
                    "diameter_mm": 600,
                    "length_m": None,
                    "depth_m": Decimal(str(round(rng.uniform(1.4, 2.2), 2))),
                    "manufacturer": None,
                    "model": "OPSD 705.010",
                    "condition": rng.choices([2, 3, 4, 5], weights=[12, 32, 38, 18])[0],
                    "criticality": 2,
                    "status": "active",
                    "attrs_json": json.dumps({"grate_type": "curb_inlet", "sump_depth_m": 0.6}),
                    "notes": f"Catch basin on {seg.full_name}",
                    "tie_notes": None,
                }
            )
            cb_parent_mains.append(main_id)

    cb_inserted = _bulk_insert_assets(cb_rows)
    counts["STM_CB"] = len(cb_inserted)
    for (cb_id, _uid), main_id in zip(cb_inserted, cb_parent_mains, strict=True):
        links.append((cb_id, main_id, "drains_to", "Catch basin drains to storm main"))

    # Flush sequence counters & topology links
    allocator.flush_sequences()
    counts["asset_links"] = _bulk_insert_links(tid, links)

    # Populate cached civic addresses on all seeded assets
    counts["addresses_cached"] = _populate_asset_cached_addresses(tid)

    # Generate parallel per-house water & sewer service laterals via PostGIS ST_ClosestPoint
    lat_counts = _seed_service_laterals(tid, rng, radius_m=lateral_radius_m)
    counts["water_laterals"] = lat_counts["water"]
    counts["sewer_laterals"] = lat_counts["sewer"]

    db.session.commit()
    counts["redis_keys_flushed"] = purge_tenant_gis_cache(tid)
    counts["total_assets"] = (
        counts["WAT_MAIN"]
        + counts["WAT_VLV"]
        + counts["WAT_HYD"]
        + counts["SAN_MAIN"]
        + counts["SAN_MH"]
        + counts["SAN_LFT"]
        + counts["STM_MAIN"]
        + counts["STM_CB"]
    )
    cov = _compute_network_coverage_stats(tid)
    counts["gis_streets"] = cov["gis_streets"]
    counts["gis_addresses"] = cov["gis_addresses"]
    counts["addresses_with_both_laterals"] = cov["addresses_with_both_laterals"]
    counts["both_laterals_pct"] = cov["both_laterals_pct"]
    return counts


def register(app: Flask) -> None:
    @app.cli.command("seed-timmins-network")
    @click.option("--tenant", "tenant_slug", required=True, help="Target tenant slug.")
    @click.option("--seed", "seed_val", default=42, show_default=True, type=int, help="Deterministic RNG seed.")
    @click.option(
        "--full-coverage/--no-full-coverage",
        default=True,
        show_default=True,
        help="Generate water & sanitary mains on every populated street segment with no artificial cap.",
    )
    @click.option(
        "--max-mains",
        default=None,
        type=int,
        help="Optional cap on water/sanitary main segments (default unlimited in full-coverage mode).",
    )
    @click.option(
        "--radius-m",
        "radius_m",
        default=DEFAULT_LATERAL_RADIUS_M,
        show_default=True,
        type=float,
        help="Maximum distance (meters) between addresses and street/mains.",
    )
    @with_appcontext
    def seed_timmins_network_cmd(
        tenant_slug: str,
        seed_val: int,
        full_coverage: bool,
        max_mains: int | None,
        radius_m: float,
    ) -> None:
        """Seed Timmins service areas, snapped utility assets, topology links, and house laterals."""
        tenant = _resolve_tenant(tenant_slug)
        click.echo(
            f"Seeding Timmins utility network for tenant {tenant.slug!r} "
            f"(seed={seed_val}, full_coverage={full_coverage}, max_mains={max_mains})…"
        )
        try:
            counts = seed_timmins_network(
                tenant,
                seed=seed_val,
                max_mains=max_mains,
                full_coverage=full_coverage,
                lateral_radius_m=radius_m,
            )
        except ValueError as err:
            raise click.ClickException(str(err)) from err

        click.echo("Done:")
        for key, val in counts.items():
            click.echo(f"  {key}: {val}")

    @app.cli.command("generate-timmins-laterals")
    @click.option("--tenant", "tenant_slug", required=True, help="Target tenant slug.")
    @click.option("--seed", "seed_val", default=42, show_default=True, type=int, help="Deterministic RNG seed.")
    @click.option(
        "--radius-m",
        "radius_m",
        default=DEFAULT_LATERAL_RADIUS_M,
        show_default=True,
        type=float,
        help="Maximum distance (meters) from address to main for lateral snapping.",
    )
    @with_appcontext
    def generate_timmins_laterals_cmd(tenant_slug: str, seed_val: int, radius_m: float) -> None:
        """Idempotently generate/refresh water & sewer service laterals for 100% of addresses within radius."""
        tenant = _resolve_tenant(tenant_slug)
        click.echo(
            f"Generating Timmins service laterals for tenant {tenant.slug!r} (seed={seed_val}, radius_m={radius_m})…"
        )
        stats = generate_timmins_laterals(tenant, seed=seed_val, radius_m=radius_m)
        click.echo("Done:")
        for key, val in stats.items():
            click.echo(f"  {key}: {val}")
