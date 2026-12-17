"""Main-break valve isolation network trace (ORO Grade).

Given a broken water main (or other water asset), traverses the tenant's
`asset_link` connectivity graph via BFS, stopping whenever it reaches an
operable valve (`WAT_VLV`). Inoperable / seized valves are skipped (recorded in
`skipped_valves`) and traversal continues past them to locate outer operable
shutoff valves, reporting the expanded `blast_radius_delta`.

Isolated mains are joined to tenant-scoped `gis_service_laterals` (`service_type='water'`)
and `gis_addresses` to compute affected buildings, units, estimated people affected,
critical facility alerts, out-of-service hydrants, and sorted civic addresses.

When a tenant hasn't entered explicit topology edges for an asset yet, an
optional spatial proximity fallback (`ST_DWithin` on geography) suggests
nearby valves and hydrants within the requested radius (clearly tagged
`mode="spatial_fallback"`).
"""

from __future__ import annotations

import logging
import re
from collections import defaultdict, deque
from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from typing import Any

from geoalchemy2 import Geography
from sqlalchemy import cast, func, select
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.orm import aliased

from app.errors import ValidationError
from app.extensions import db
from app.models import Asset, AssetLink, GisAddress, GisServiceLateral
from app.services.geometry import wkb_to_geojson

logger = logging.getLogger(__name__)

VALVE_CLASS_CODES: frozenset[str] = frozenset({"WAT_VLV"})
HYDRANT_CLASS_CODES: frozenset[str] = frozenset({"WAT_HYD"})
MAIN_CLASS_CODES: frozenset[str] = frozenset({"WAT_MAIN"})
INOPERABLE_VALVE_STATUSES: frozenset[str] = frozenset({"seized", "inoperable", "out_of_service"})
DEAD_ASSET_STATUSES: frozenset[str] = frozenset({"abandoned", "removed", "proposed"})
MAX_TRACE_NODES = 1_000
MAX_BYPASS_VALVE_IDS = 50
_MAX_BIGINT = 9_223_372_036_854_775_807

_CIVIC_LEADING_INT = re.compile(r"^\s*(\d+)")


def parse_bypass_valve_ids(
    raw: str | Iterable[str] | None,
    *,
    max_ids: int = MAX_BYPASS_VALVE_IDS,
) -> frozenset[int]:
    """Parse and validate comma-separated positive valve IDs from query params."""
    if raw is None:
        return frozenset()
    raw_items = [raw] if isinstance(raw, str) else list(raw)
    parsed: set[int] = set()
    for chunk in raw_items:
        for token in chunk.split(","):
            trimmed = token.strip()
            if not trimmed:
                continue
            try:
                val = int(trimmed)
            except ValueError as err:
                raise ValidationError(
                    "bypass_valve_ids must be comma-separated positive integers",
                    status_code=400,
                    code="bad_bypass_valve_ids",
                ) from err
            if val <= 0 or val > _MAX_BIGINT:
                raise ValidationError(
                    "bypass_valve_ids must be comma-separated positive integers",
                    status_code=400,
                    code="bad_bypass_valve_ids",
                )
            parsed.add(val)
            if len(parsed) > max_ids:
                raise ValidationError(
                    f"bypass_valve_ids cannot exceed {max_ids} valve IDs",
                    status_code=400,
                    code="too_many_bypass_valves",
                )
    return frozenset(parsed)


def _resolve_turns_to_close(
    class_code: str,
    diameter_mm: int | None,
    attrs: dict[str, Any] | None,
) -> int | None:
    """Return turns-to-close for a `WAT_VLV` asset from attrs or AWWA diameter estimate."""
    if class_code not in VALVE_CLASS_CODES:
        return None
    attrs_map = attrs or {}
    raw = attrs_map.get("turns_to_close")
    if isinstance(raw, int) and not isinstance(raw, bool) and raw > 0:
        return raw
    if isinstance(diameter_mm, int) and not isinstance(diameter_mm, bool) and diameter_mm > 0:
        return max(6, round(diameter_mm / 25) * 3 + 2)
    return None


def _numeric_civic_key(civic_num: str | None) -> tuple[int, int]:
    """Sort numeric civic numbers ascending ahead of non-numeric/missing ones."""
    if not civic_num:
        return (1, 0)
    match = _CIVIC_LEADING_INT.match(civic_num)
    if not match:
        return (1, 0)
    return (0, int(match.group(1)))


def address_sort_key(entry: dict[str, Any]) -> tuple[str, tuple[int, int], str, int]:
    """Deterministic civic-address ordering: (street_name, numeric civic, civic, id)."""
    return (
        (entry.get("street_name") or "").lower(),
        _numeric_civic_key(entry.get("civic_number")),
        (entry.get("civic_number") or "").lower(),
        int(entry.get("address_id") or 0),
    )


def _valve_inoperability(class_code: str, status: str, attrs: dict[str, Any] | None) -> tuple[bool, str | None]:
    """Return `(is_inoperable, reason)` for a valve asset."""
    if class_code not in VALVE_CLASS_CODES:
        return False, None
    status_norm = (status or "").strip().lower()
    if status_norm in INOPERABLE_VALVE_STATUSES:
        return True, f"status:{status_norm}"
    attrs_map = attrs or {}
    if attrs_map.get("operable") is False:
        return True, "operable:false"
    cond_status = str(attrs_map.get("condition_status", "") or "").strip().lower()
    if cond_status in ("seized", "inoperable"):
        return True, f"condition_status:{cond_status}"
    valve_status = str(attrs_map.get("valve_status", "") or "").strip().lower()
    if valve_status in ("seized", "inoperable"):
        return True, f"valve_status:{valve_status}"
    if bool(attrs_map.get("seized")) is True:
        return True, "seized"
    return False, None


def _is_valve_inoperable(asset: Any) -> bool:
    """Return True when a `WAT_VLV` asset is seized, inoperable, or out of service."""
    class_code = getattr(asset, "class_code", "")
    status = getattr(asset, "status", "")
    attrs = getattr(asset, "attrs", None)
    inop, _ = _valve_inoperability(class_code, status, attrs)
    return inop


def _empty_blast_radius_delta() -> dict[str, Any]:
    return {
        "triggered": False,
        "skipped_valve_count": 0,
        "extra_valves_to_close": 0,
        "extra_mains": 0,
        "extra_hydrants": 0,
        "extra_buildings": 0,
        "extra_units": 0,
        "extra_occupants": 0,
    }


def compute_blast_radius_delta(
    *,
    baseline: IsolationTraceResult,
    expanded: IsolationTraceResult,
    baseline_buildings: int = 0,
    expanded_buildings: int = 0,
    baseline_units: int = 0,
    expanded_units: int = 0,
    baseline_occupants: int = 0,
    expanded_occupants: int = 0,
) -> dict[str, Any]:
    """Compute the expansion caused by bypassing inoperable/seized valves."""
    skipped_count = len(expanded.skipped_valves)
    if skipped_count == 0:
        return _empty_blast_radius_delta()
    return {
        "triggered": True,
        "skipped_valve_count": skipped_count,
        "extra_valves_to_close": max(0, len(expanded.isolation_valves) - len(baseline.isolation_valves)),
        "extra_mains": max(0, len(expanded.affected_mains) - len(baseline.affected_mains)),
        "extra_hydrants": max(0, len(expanded.affected_hydrants) - len(baseline.affected_hydrants)),
        "extra_buildings": max(0, expanded_buildings - baseline_buildings),
        "extra_units": max(0, expanded_units - baseline_units),
        "extra_occupants": max(0, expanded_occupants - baseline_occupants),
    }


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
    tie_notes: str | None = None
    operable: bool = True
    inoperable_reason: str | None = None
    turns_to_close: int | None = None
    bagged: bool = False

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
            "tie_notes": self.tie_notes,
            "operable": self.operable,
            "inoperable_reason": self.inoperable_reason,
            "turns_to_close": self.turns_to_close,
            "bagged": self.bagged,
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
    skipped_valves: list[AssetSummary] = field(default_factory=list)
    affected_addresses: list[dict[str, Any]] = field(default_factory=list)
    critical_facilities: list[dict[str, Any]] = field(default_factory=list)
    blast_radius_delta: dict[str, Any] = field(default_factory=_empty_blast_radius_delta)

    @property
    def impact(self) -> dict[str, Any]:
        return {
            "estimated_people_affected": sum(int(a.get("estimated_occupants") or 0) for a in self.affected_addresses),
            "buildings_affected": len(self.affected_addresses),
            "units_affected": sum(int(a.get("unit_count") or 0) for a in self.affected_addresses),
            "out_of_service_hydrants": len(self.affected_hydrants),
            "critical_facility_count": len(self.critical_facilities),
            "blast_radius_delta": dict(self.blast_radius_delta),
        }

    def to_dict(self) -> dict[str, Any]:
        impact_dict = self.impact
        return {
            "mode": self.mode,
            "radius_m": self.radius_m,
            "target": self.target.to_dict(),
            "isolation_valves": [a.to_dict() for a in self.isolation_valves],
            "skipped_valves": [a.to_dict() for a in self.skipped_valves],
            "affected_hydrants": [a.to_dict() for a in self.affected_hydrants],
            "affected_mains": [a.to_dict() for a in self.affected_mains],
            "other_affected": [a.to_dict() for a in self.other_affected],
            "affected_addresses": list(self.affected_addresses),
            "critical_facilities": list(self.critical_facilities),
            "impact": impact_dict,
            "truncated": self.truncated,
            "summary": {
                "valves_to_close": len(self.isolation_valves),
                "skipped_valves": len(self.skipped_valves),
                "affected_hydrants": len(self.affected_hydrants),
                "affected_mains": len(self.affected_mains),
                "other_affected": len(self.other_affected),
                "buildings_affected": impact_dict["buildings_affected"],
                "units_affected": impact_dict["units_affected"],
                "estimated_people_affected": impact_dict["estimated_people_affected"],
                "critical_facilities": impact_dict["critical_facility_count"],
            },
        }


def _summary_is_inoperable_valve(meta: AssetSummary, valve_class_codes: frozenset[str]) -> bool:
    if meta.class_code not in valve_class_codes:
        return False
    return (not meta.operable) or (meta.status.strip().lower() in INOPERABLE_VALVE_STATUSES)


def trace_isolation_zone(
    *,
    start_asset_id: int,
    edges: list[tuple[int, int]],
    assets_by_id: dict[int, AssetSummary],
    valve_class_codes: frozenset[str] = VALVE_CLASS_CODES,
    max_nodes: int = MAX_TRACE_NODES,
    skip_inoperable_valves: bool = True,
    bypass_valve_ids: frozenset[int] | set[int] | None = None,
) -> IsolationTraceResult:
    """Pure BFS graph trace stopping at operable valves. Unit-testable without Postgres.

    When `skip_inoperable_valves=True` (default), seized/inoperable valves are
    recorded in `skipped_valves` and traversal continues past them to locate outer
    operable shutoff valves, computing `blast_radius_delta` against a baseline
    trace where every live valve stops flow. Any valve ID in `bypass_valve_ids`
    is interactively treated as seized (`inoperable_reason="seized_override"` if
    not already inoperable) and bypassed the same way.
    """
    bypass_set: frozenset[int] = frozenset(int(vid) for vid in bypass_valve_ids) if bypass_valve_ids else frozenset()
    target = assets_by_id[start_asset_id]
    adjacency: dict[int, list[int]] = defaultdict(list)
    for a, b in edges:
        if a in assets_by_id and b in assets_by_id:
            adjacency[a].append(b)
            adjacency[b].append(a)

    visited: set[int] = {start_asset_id}
    queue: deque[int] = deque([start_asset_id])
    valves: dict[int, AssetSummary] = {}
    skipped: dict[int, AssetSummary] = {}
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
            if meta.status.strip().lower() in DEAD_ASSET_STATUSES:
                continue
            if meta.class_code in valve_class_codes:
                is_naturally_inop = _summary_is_inoperable_valve(meta, valve_class_codes)
                is_override_bypassed = nxt in bypass_set
                if (skip_inoperable_valves and is_naturally_inop) or is_override_bypassed:
                    # Seized / inoperable valve (or interactive bypass override): record and continue BFS past it.
                    skipped_meta = (
                        meta
                        if is_naturally_inop
                        else replace(meta, operable=False, inoperable_reason="seized_override")
                    )
                    skipped[nxt] = skipped_meta
                    queue.append(nxt)
                    continue
                # Operable boundary valve (or baseline mode): close this valve; do not traverse past it.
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

    result = IsolationTraceResult(
        mode="topology",
        radius_m=None,
        target=target,
        isolation_valves=sorted(valves.values(), key=lambda a: a.asset_uid),
        skipped_valves=sorted(skipped.values(), key=lambda a: a.asset_uid),
        affected_hydrants=sorted(hydrants.values(), key=lambda a: a.asset_uid),
        affected_mains=sorted(mains.values(), key=lambda a: a.asset_uid),
        other_affected=sorted(others.values(), key=lambda a: a.asset_uid),
        truncated=truncated,
    )

    if skipped:
        baseline = trace_isolation_zone(
            start_asset_id=start_asset_id,
            edges=edges,
            assets_by_id=assets_by_id,
            valve_class_codes=valve_class_codes,
            max_nodes=max_nodes,
            skip_inoperable_valves=False,
            bypass_valve_ids=None,
        )
        delta = compute_blast_radius_delta(baseline=baseline, expanded=result)
        return IsolationTraceResult(
            mode=result.mode,
            radius_m=result.radius_m,
            target=result.target,
            isolation_valves=result.isolation_valves,
            skipped_valves=result.skipped_valves,
            affected_hydrants=result.affected_hydrants,
            affected_mains=result.affected_mains,
            other_affected=result.other_affected,
            truncated=result.truncated,
            blast_radius_delta=delta,
        )

    return result


def _to_summary(asset: Asset, *, distance_m: float | None = None) -> AssetSummary:
    attrs = asset.attrs if isinstance(asset.attrs, dict) else {}
    inop, reason = _valve_inoperability(asset.class_code, asset.status, attrs)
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
        tie_notes=asset.tie_notes,
        operable=not inop,
        inoperable_reason=reason,
        turns_to_close=_resolve_turns_to_close(asset.class_code, asset.diameter_mm, attrs),
        bagged=bool(attrs.get("bagged")),
    )


def _light_summary_from_row(row: Any) -> AssetSummary:
    """Build an AssetSummary without querying or deserializing geometry."""
    attrs = row.attrs if isinstance(row.attrs, dict) else {}
    inop, reason = _valve_inoperability(row.class_code, row.status, attrs)
    return AssetSummary(
        id=row.id,
        asset_uid=row.asset_uid,
        class_code=row.class_code,
        status=row.status,
        address_cached=row.address_cached,
        condition=row.condition,
        criticality=row.criticality,
        diameter_mm=row.diameter_mm,
        distance_m=None,
        geometry=None,
        tie_notes=row.tie_notes,
        operable=not inop,
        inoperable_reason=reason,
        turns_to_close=_resolve_turns_to_close(row.class_code, row.diameter_mm, attrs),
        bagged=bool(attrs.get("bagged")),
    )


def _attach_geometries(
    result: IsolationTraceResult,
    geom_by_id: dict[int, dict[str, Any] | None],
) -> IsolationTraceResult:
    """Attach hydrated GeoJSON geometries only to reached trace nodes."""
    return replace(
        result,
        target=replace(result.target, geometry=geom_by_id.get(result.target.id)),
        isolation_valves=[replace(s, geometry=geom_by_id.get(s.id)) for s in result.isolation_valves],
        skipped_valves=[replace(s, geometry=geom_by_id.get(s.id)) for s in result.skipped_valves],
        affected_hydrants=[
            replace(s, geometry=geom_by_id.get(s.id)) for s in result.affected_hydrants
        ],
        affected_mains=[replace(s, geometry=geom_by_id.get(s.id)) for s in result.affected_mains],
        other_affected=[replace(s, geometry=geom_by_id.get(s.id)) for s in result.other_affected],
    )


def _isolated_water_main_ids(result: IsolationTraceResult) -> list[int]:
    ids: list[int] = []
    if result.target.class_code in MAIN_CLASS_CODES:
        ids.append(result.target.id)
    for m in result.affected_mains:
        if m.id not in ids:
            ids.append(m.id)
    return ids


def _fetch_affected_water_addresses(main_ids: list[int]) -> list[dict[str, Any]]:
    """Join tenant-scoped water laterals on `main_ids` to `gis_addresses`."""
    if not main_ids:
        return []
    try:
        with db.session.begin_nested():
            rows = db.session.execute(
                select(
                    GisServiceLateral,
                    GisAddress,
                    func.ST_Y(GisAddress.geom).label("addr_lat"),
                    func.ST_X(GisAddress.geom).label("addr_lng"),
                )
                .join(GisAddress, GisAddress.id == GisServiceLateral.address_id)
                .where(
                    GisServiceLateral.service_type == "water",
                    GisServiceLateral.main_asset_id.in_(main_ids),
                    GisServiceLateral.status.notin_(("abandoned", "removed")),
                )
                .order_by(GisServiceLateral.id.asc())
            ).all()
    except ProgrammingError as err:
        sqlstate = getattr(err.orig, "sqlstate", None) or getattr(err.orig, "pgcode", None)
        if sqlstate != "42P01":
            raise
        logger.warning("gis_service_laterals/gis_addresses table missing; skipping address impact enrichment")
        return []

    seen_addr_ids: set[int] = set()
    entries: list[dict[str, Any]] = []
    for lat, addr, addr_lat, addr_lng in rows:
        addr_id = int(addr.id)
        if addr_id in seen_addr_ids:
            continue
        seen_addr_ids.add(addr_id)
        crit_tag = addr.critical_facility_tag
        entries.append(
            {
                "address_id": addr_id,
                "civic_number": addr.civic_num,
                "street_name": addr.street_name,
                "full_address": addr.full_address,
                "occupancy_type": addr.occupancy_type,
                "unit_count": int(addr.unit_count or 1),
                "estimated_occupants": int(addr.estimated_occupants or 0),
                "is_critical_facility": bool(crit_tag),
                "critical_facility_type": crit_tag,
                "lateral_id": int(lat.id),
                "curb_stop_tie_notes": lat.tie_notes,
                "main_asset_id": int(lat.main_asset_id) if lat.main_asset_id is not None else None,
                "lat": round(float(addr_lat), 7) if addr_lat is not None else None,
                "lng": round(float(addr_lng), 7) if addr_lng is not None else None,
                "lateral_geometry": wkb_to_geojson(lat.geom) if lat.geom is not None else None,
            }
        )

    entries.sort(key=address_sort_key)
    return entries


def _build_critical_facility_alerts(addresses: list[dict[str, Any]]) -> list[dict[str, Any]]:
    alerts: list[dict[str, Any]] = []
    for entry in addresses:
        if not entry.get("is_critical_facility"):
            continue
        facility_type = entry.get("critical_facility_type") or "critical_facility"
        alerts.append(
            {
                **entry,
                "alert": (
                    f"Critical facility impacted ({facility_type}): "
                    f"{entry['full_address']} (~{entry['estimated_occupants']} occupants)"
                ),
            }
        )
    return alerts


def run_isolation_trace(
    target_asset: Asset,
    *,
    spatial_fallback: bool = True,
    radius_m: float = 150.0,
    skip_inoperable_valves: bool = True,
    bypass_valve_ids: frozenset[int] | set[int] | None = None,
) -> IsolationTraceResult:
    """Run ORO valve isolation trace for `target_asset` within the active tenant."""
    bypass_set: frozenset[int] = frozenset(int(vid) for vid in bypass_valve_ids) if bypass_valve_ids else frozenset()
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
        light_rows = db.session.execute(
            select(
                Asset.id,
                Asset.asset_uid,
                Asset.class_code,
                Asset.status,
                Asset.address_cached,
                Asset.condition,
                Asset.criticality,
                Asset.diameter_mm,
                Asset.tie_notes,
                Asset.attrs,
            ).where(Asset.id.in_(node_ids))
        ).all()
        assets_by_id = {row.id: _light_summary_from_row(row) for row in light_rows}

        expanded = trace_isolation_zone(
            start_asset_id=target_asset.id,
            edges=edges,
            assets_by_id=assets_by_id,
            skip_inoperable_valves=skip_inoperable_valves,
            bypass_valve_ids=bypass_set,
        )
        reached_ids: set[int] = {expanded.target.id}
        for group in (
            expanded.isolation_valves,
            expanded.skipped_valves,
            expanded.affected_hydrants,
            expanded.affected_mains,
            expanded.other_affected,
        ):
            for s in group:
                reached_ids.add(s.id)

        geom_rows = db.session.execute(
            select(Asset.id, Asset.geom).where(Asset.id.in_(reached_ids))
        ).all()
        geom_by_id = {
            row.id: (wkb_to_geojson(row.geom) if row.geom is not None else None)
            for row in geom_rows
        }
        expanded = _attach_geometries(expanded, geom_by_id)
        affected_addresses = _fetch_affected_water_addresses(_isolated_water_main_ids(expanded))
        critical_facilities = _build_critical_facility_alerts(affected_addresses)

        delta = _empty_blast_radius_delta()
        if expanded.skipped_valves:
            baseline = trace_isolation_zone(
                start_asset_id=target_asset.id,
                edges=edges,
                assets_by_id=assets_by_id,
                skip_inoperable_valves=False,
                bypass_valve_ids=None,
            )
            baseline_addresses = _fetch_affected_water_addresses(_isolated_water_main_ids(baseline))
            delta = compute_blast_radius_delta(
                baseline=baseline,
                expanded=expanded,
                baseline_buildings=len(baseline_addresses),
                expanded_buildings=len(affected_addresses),
                baseline_units=sum(int(a["unit_count"]) for a in baseline_addresses),
                expanded_units=sum(int(a["unit_count"]) for a in affected_addresses),
                baseline_occupants=sum(int(a["estimated_occupants"]) for a in baseline_addresses),
                expanded_occupants=sum(int(a["estimated_occupants"]) for a in affected_addresses),
            )

        return IsolationTraceResult(
            mode=expanded.mode,
            radius_m=expanded.radius_m,
            target=expanded.target,
            isolation_valves=expanded.isolation_valves,
            skipped_valves=expanded.skipped_valves,
            affected_hydrants=expanded.affected_hydrants,
            affected_mains=expanded.affected_mains,
            other_affected=expanded.other_affected,
            truncated=expanded.truncated,
            affected_addresses=affected_addresses,
            critical_facilities=critical_facilities,
            blast_radius_delta=delta,
        )

    target_summary = _to_summary(target_asset)
    if not spatial_fallback:
        empty = IsolationTraceResult(
            mode="topology",
            radius_m=None,
            target=target_summary,
            isolation_valves=[],
            affected_hydrants=[],
            affected_mains=[],
            other_affected=[],
        )
        affected_addresses = _fetch_affected_water_addresses(_isolated_water_main_ids(empty))
        return IsolationTraceResult(
            mode="topology",
            radius_m=None,
            target=target_summary,
            isolation_valves=[],
            affected_hydrants=[],
            affected_mains=[],
            other_affected=[],
            affected_addresses=affected_addresses,
            critical_facilities=_build_critical_facility_alerts(affected_addresses),
        )

    # Spatial proximity fallback: find nearby live water valves/hydrants/mains within radius_m.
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
            Asset.status.notin_(tuple(DEAD_ASSET_STATUSES)),
            Asset.class_code.in_(("WAT_VLV", "WAT_HYD", "WAT_MAIN")),
            func.ST_DWithin(Asset.geom, target_alias.geom, radius_deg),
            func.ST_DWithin(asset_geog, target_geog, clamped_radius),
        )
        .order_by(dist_expr.asc())
        .limit(100)
    ).all()

    valves: list[AssetSummary] = []
    skipped_valves: list[AssetSummary] = []
    hydrants: list[AssetSummary] = []
    mains: list[AssetSummary] = []
    for asset, dist in nearby_rows:
        summary = _to_summary(asset, distance_m=float(dist) if dist is not None else None)
        if asset.class_code in VALVE_CLASS_CODES:
            is_override = asset.id in bypass_set
            if (skip_inoperable_valves and not summary.operable) or is_override:
                if summary.operable and is_override:
                    summary = replace(summary, operable=False, inoperable_reason="seized_override")
                skipped_valves.append(summary)
            else:
                valves.append(summary)
        elif asset.class_code in HYDRANT_CLASS_CODES:
            hydrants.append(summary)
        elif asset.class_code in MAIN_CLASS_CODES:
            mains.append(summary)

    fallback = IsolationTraceResult(
        mode="spatial_fallback",
        radius_m=clamped_radius,
        target=target_summary,
        isolation_valves=valves,
        skipped_valves=skipped_valves,
        affected_hydrants=hydrants,
        affected_mains=mains,
        other_affected=[],
    )
    affected_addresses = _fetch_affected_water_addresses(_isolated_water_main_ids(fallback))
    critical_facilities = _build_critical_facility_alerts(affected_addresses)
    delta = _empty_blast_radius_delta()
    if skipped_valves:
        delta["triggered"] = True
        delta["skipped_valve_count"] = len(skipped_valves)

    return IsolationTraceResult(
        mode="spatial_fallback",
        radius_m=clamped_radius,
        target=target_summary,
        isolation_valves=valves,
        skipped_valves=skipped_valves,
        affected_hydrants=hydrants,
        affected_mains=mains,
        other_affected=[],
        affected_addresses=affected_addresses,
        critical_facilities=critical_facilities,
        blast_radius_delta=delta,
    )
