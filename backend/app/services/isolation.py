"""Main-break valve isolation network trace.

Given a broken water main (or other water asset), traverses the tenant's
`asset_link` connectivity graph via BFS, stopping whenever it reaches an
operable valve (`WAT_VLV`). Everything reached on the near side of those
valves forms the shutoff isolation zone (valves to close, affected mains,
affected hydrants, and other impacted assets).

When a tenant hasn't entered explicit topology edges for an asset yet, an
optional spatial proximity fallback (`ST_DWithin` on geography) suggests
nearby valves and hydrants within the requested radius (clearly tagged
`mode="spatial_fallback"`).
"""

from __future__ import annotations

import logging
from collections import defaultdict, deque
from dataclasses import dataclass
from typing import Any

from geoalchemy2 import Geography
from sqlalchemy import cast, func, select
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.orm import aliased

from app.extensions import db
from app.models import Asset, AssetLink
from app.services.geometry import wkb_to_geojson

logger = logging.getLogger(__name__)

VALVE_CLASS_CODES: frozenset[str] = frozenset({"WAT_VLV"})
HYDRANT_CLASS_CODES: frozenset[str] = frozenset({"WAT_HYD"})
MAIN_CLASS_CODES: frozenset[str] = frozenset({"WAT_MAIN"})
MAX_TRACE_NODES = 1_000


@dataclass(frozen=True)
class AssetSummary:
    id: int
    asset_uid: str
    class_code: str
    status: str
    address_cached: str | None = None
    condition: int | None = None
    criticality: int | None = None
    diameter_mm: int | None = None
    distance_m: float | None = None
    geometry: dict[str, Any] | None = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "id": self.id,
            "asset_uid": self.asset_uid,
            "class_code": self.class_code,
            "status": self.status,
            "address_cached": self.address_cached,
            "condition": self.condition,
            "criticality": self.criticality,
            "diameter_mm": self.diameter_mm,
        }
        if self.distance_m is not None:
            out["distance_m"] = round(self.distance_m, 1)
        if self.geometry is not None:
            out["geometry"] = self.geometry
        return out


@dataclass(frozen=True)
class IsolationTraceResult:
    mode: str  # "topology" | "spatial_fallback"
    radius_m: float | None
    target: AssetSummary
    isolation_valves: list[AssetSummary]
    affected_hydrants: list[AssetSummary]
    affected_mains: list[AssetSummary]
    other_affected: list[AssetSummary]
    truncated: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "radius_m": self.radius_m,
            "target": self.target.to_dict(),
            "isolation_valves": [a.to_dict() for a in self.isolation_valves],
            "affected_hydrants": [a.to_dict() for a in self.affected_hydrants],
            "affected_mains": [a.to_dict() for a in self.affected_mains],
            "other_affected": [a.to_dict() for a in self.other_affected],
            "truncated": self.truncated,
            "summary": {
                "valves_to_close": len(self.isolation_valves),
                "affected_hydrants": len(self.affected_hydrants),
                "affected_mains": len(self.affected_mains),
                "other_affected": len(self.other_affected),
            },
        }


def trace_isolation_zone(
    *,
    start_asset_id: int,
    edges: list[tuple[int, int]],
    assets_by_id: dict[int, AssetSummary],
    valve_class_codes: frozenset[str] = VALVE_CLASS_CODES,
    max_nodes: int = MAX_TRACE_NODES,
) -> IsolationTraceResult:
    """Pure BFS graph trace stopping at valves. Unit-testable without Postgres."""
    target = assets_by_id[start_asset_id]
    adjacency: dict[int, list[int]] = defaultdict(list)
    for a, b in edges:
        if a in assets_by_id and b in assets_by_id:
            adjacency[a].append(b)
            adjacency[b].append(a)

    visited: set[int] = {start_asset_id}
    queue: deque[int] = deque([start_asset_id])
    valves: dict[int, AssetSummary] = {}
    hydrants: dict[int, AssetSummary] = {}
    mains: dict[int, AssetSummary] = {}
    others: dict[int, AssetSummary] = {}
    truncated = False

    while queue:
        curr = queue.popleft()
        for nxt in adjacency.get(curr, ()):
            if nxt in visited:
                continue
            if len(visited) >= max_nodes:
                truncated = True
                break
            visited.add(nxt)
            meta = assets_by_id[nxt]
            if meta.status != "active":
                continue
            if meta.class_code in valve_class_codes:
                # Boundary valve: close this valve to isolate the break; do not traverse past it.
                valves[nxt] = meta
                continue
            if meta.class_code in HYDRANT_CLASS_CODES:
                hydrants[nxt] = meta
            elif meta.class_code in MAIN_CLASS_CODES:
                mains[nxt] = meta
            else:
                others[nxt] = meta
            queue.append(nxt)
        if truncated:
            break

    return IsolationTraceResult(
        mode="topology",
        radius_m=None,
        target=target,
        isolation_valves=sorted(valves.values(), key=lambda a: a.asset_uid),
        affected_hydrants=sorted(hydrants.values(), key=lambda a: a.asset_uid),
        affected_mains=sorted(mains.values(), key=lambda a: a.asset_uid),
        other_affected=sorted(others.values(), key=lambda a: a.asset_uid),
        truncated=truncated,
    )


def _to_summary(asset: Asset, *, distance_m: float | None = None) -> AssetSummary:
    return AssetSummary(
        id=asset.id,
        asset_uid=asset.asset_uid,
        class_code=asset.class_code,
        status=asset.status,
        address_cached=asset.address_cached,
        condition=asset.condition,
        criticality=asset.criticality,
        diameter_mm=asset.diameter_mm,
        distance_m=distance_m,
        geometry=wkb_to_geojson(asset.geom) if asset.geom is not None else None,
    )


def run_isolation_trace(
    target_asset: Asset,
    *,
    spatial_fallback: bool = True,
    radius_m: float = 150.0,
) -> IsolationTraceResult:
    """Run valve isolation trace for `target_asset` within the active tenant."""
    # Load tenant's asset_link edges (session tenant filter applies automatically).
    # Use a savepoint so if migration 0038_asset_link hasn't been applied yet on a
    # rolling deploy, we log a clear warning and degrade cleanly to spatial proximity
    # instead of aborting the transaction with HTTP 500.
    try:
        with db.session.begin_nested():
            link_rows = db.session.execute(
                select(AssetLink.from_asset_id, AssetLink.to_asset_id).where(
                    AssetLink.link_type.in_(("connected_to", "feeds", "isolates"))
                )
            ).all()
    except ProgrammingError as err:
        sqlstate = getattr(err.orig, "sqlstate", None) or getattr(err.orig, "pgcode", None)
        if sqlstate != "42P01":
            raise
        logger.warning(
            "asset_link table missing (run 'flask --app app.wsgi db upgrade' to apply 0038_asset_link); "
            "falling back to spatial proximity trace"
        )
        link_rows = []
    edges = [(int(r[0]), int(r[1])) for r in link_rows]

    has_direct_links = any(a == target_asset.id or b == target_asset.id for a, b in edges)
    if has_direct_links:
        node_ids: set[int] = {target_asset.id}
        for a, b in edges:
            node_ids.add(a)
            node_ids.add(b)
        assets = db.session.scalars(select(Asset).where(Asset.id.in_(node_ids))).all()
        assets_by_id = {a.id: _to_summary(a) for a in assets}
        return trace_isolation_zone(
            start_asset_id=target_asset.id,
            edges=edges,
            assets_by_id=assets_by_id,
        )

    target_summary = _to_summary(target_asset)
    if not spatial_fallback:
        return IsolationTraceResult(
            mode="topology",
            radius_m=None,
            target=target_summary,
            isolation_valves=[],
            affected_hydrants=[],
            affected_mains=[],
            other_affected=[],
        )

    # Spatial proximity fallback: find nearby active water valves/hydrants/mains within radius_m.
    # Self-join onto Asset so both operands are native PostGIS geometry columns (avoids binding
    # a Python WKBElement directly into CAST(... AS geography)) and prefilter via the GIST index.
    clamped_radius = max(10.0, min(500.0, float(radius_m)))
    radius_deg = clamped_radius / 15_000.0
    geog_type = Geography(geometry_type="GEOMETRY", srid=4326)
    target_alias = aliased(Asset)
    target_geog = cast(target_alias.geom, geog_type)
    asset_geog = cast(Asset.geom, geog_type)
    dist_expr = func.ST_Distance(asset_geog, target_geog).label("distance_m")
    nearby_rows = db.session.execute(
        select(Asset, dist_expr)
        .join(target_alias, target_alias.id == target_asset.id)
        .where(
            Asset.id != target_asset.id,
            Asset.status == "active",
            Asset.class_code.in_(("WAT_VLV", "WAT_HYD", "WAT_MAIN")),
            func.ST_DWithin(Asset.geom, target_alias.geom, radius_deg),
            func.ST_DWithin(asset_geog, target_geog, clamped_radius),
        )
        .order_by(dist_expr.asc())
        .limit(100)
    ).all()

    valves: list[AssetSummary] = []
    hydrants: list[AssetSummary] = []
    mains: list[AssetSummary] = []
    for asset, dist in nearby_rows:
        summary = _to_summary(asset, distance_m=float(dist) if dist is not None else None)
        if asset.class_code in VALVE_CLASS_CODES:
            valves.append(summary)
        elif asset.class_code in HYDRANT_CLASS_CODES:
            hydrants.append(summary)
        elif asset.class_code in MAIN_CLASS_CODES:
            mains.append(summary)

    return IsolationTraceResult(
        mode="spatial_fallback",
        radius_m=clamped_radius,
        target=target_summary,
        isolation_valves=valves,
        affected_hydrants=hydrants,
        affected_mains=mains,
        other_affected=[],
    )
