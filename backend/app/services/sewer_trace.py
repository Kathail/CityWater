"""Sewer main clearing manhole trace (directed gravity flow).

Given a blocked sanitary or storm sewer main (or manhole), traverses the tenant's
directed `asset_link` (`drains_to` / `feeds`) graph to identify:
  - `setup_manhole`: Downstream manhole where the vac/jetter truck sets up
    and jets upstream toward the blockage.
  - `check_manhole`: Upstream manhole where the crew checks flow / clearing.
  - `upstream_mains`: All upstream sewer mains feeding the blocked segment.
  - `upstream_surcharge_risk_homes`: Sorted civic addresses connected via sewer
    laterals (`gis_service_laterals`, `service_type='sewer'`) on the target and
    upstream mains, with cleanout tie notes and critical facility flags.
  - `pacp_defects`: Latest CCTV / PACP inspections recorded on the target and
    upstream sewer mains.
"""

from __future__ import annotations

import logging
from collections import defaultdict, deque
from dataclasses import dataclass, field, replace
from typing import Any

from geoalchemy2 import Geography
from sqlalchemy import cast, func, select
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.orm import aliased

from app.extensions import db
from app.models import Asset, AssetLink, GisAddress, GisServiceLateral, Inspection
from app.services.geometry import wkb_to_geojson
from app.services.isolation import (
    DEAD_ASSET_STATUSES,
    MAX_TRACE_NODES,
    AssetSummary,
    _light_summary_from_row,
    _to_summary,
    address_sort_key,
)

logger = logging.getLogger(__name__)

MANHOLE_CLASS_CODES: frozenset[str] = frozenset({"SAN_MH", "SEW_MH", "STM_MH"})
SEWER_MAIN_CLASS_CODES: frozenset[str] = frozenset({"SAN_MAIN", "SEW_MAIN", "STM_MAIN", "SAN_FM"})
SEWER_FLOW_LINK_TYPES: tuple[str, ...] = ("drains_to", "feeds")


@dataclass(frozen=True)
class SewerTraceResult:
    mode: str  # "topology" | "spatial_fallback"
    radius_m: float | None
    target: AssetSummary
    setup_manhole: AssetSummary | None = None
    check_manhole: AssetSummary | None = None
    downstream_manholes: list[AssetSummary] = field(default_factory=list)
    upstream_manholes: list[AssetSummary] = field(default_factory=list)
    upstream_mains: list[AssetSummary] = field(default_factory=list)
    upstream_surcharge_risk_homes: list[dict[str, Any]] = field(default_factory=list)
    pacp_defects: list[dict[str, Any]] = field(default_factory=list)
    truncated: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "radius_m": self.radius_m,
            "target": self.target.to_dict(),
            "setup_manhole": self.setup_manhole.to_dict() if self.setup_manhole is not None else None,
            "check_manhole": self.check_manhole.to_dict() if self.check_manhole is not None else None,
            "downstream_manholes": [a.to_dict() for a in self.downstream_manholes],
            "upstream_manholes": [a.to_dict() for a in self.upstream_manholes],
            "upstream_mains": [a.to_dict() for a in self.upstream_mains],
            "upstream_surcharge_risk_homes": list(self.upstream_surcharge_risk_homes),
            "pacp_defects": list(self.pacp_defects),
            "truncated": self.truncated,
            "summary": {
                "has_setup_manhole": self.setup_manhole is not None,
                "has_check_manhole": self.check_manhole is not None,
                "upstream_mains_count": len(self.upstream_mains),
                "surcharge_risk_buildings": len(self.upstream_surcharge_risk_homes),
                "surcharge_risk_units": sum(int(h.get("unit_count") or 0) for h in self.upstream_surcharge_risk_homes),
                "surcharge_risk_occupants": sum(
                    int(h.get("estimated_occupants") or 0) for h in self.upstream_surcharge_risk_homes
                ),
                "critical_facility_count": sum(
                    1 for h in self.upstream_surcharge_risk_homes if h.get("is_critical_facility")
                ),
                "pacp_defect_count": sum(int(d.get("defect_count") or 0) for d in self.pacp_defects),
            },
        }


def trace_sewer_clearing(
    *,
    start_asset_id: int,
    directed_edges: list[tuple[int, int]],
    assets_by_id: dict[int, AssetSummary],
    manhole_class_codes: frozenset[str] = MANHOLE_CLASS_CODES,
    main_class_codes: frozenset[str] = SEWER_MAIN_CLASS_CODES,
    max_nodes: int = MAX_TRACE_NODES,
) -> SewerTraceResult:
    """Pure directed gravity-flow trace for sewer main clearing. Unit-testable without Postgres.

    Edge direction `(u, v)` means `u` drains_to / feeds `v`:
      - Outgoing BFS (`u -> v`) finds downstream manholes; the first manhole reached
        is `setup_manhole` (vac/jetter truck setup point).
      - Incoming BFS (`v <- u`) finds upstream manholes (`check_manhole` is the first
        upstream manhole reached) and `upstream_mains`.
    """
    target = assets_by_id[start_asset_id]
    outgoing: dict[int, list[int]] = defaultdict(list)
    incoming: dict[int, list[int]] = defaultdict(list)
    for src, dst in directed_edges:
        if src in assets_by_id and dst in assets_by_id:
            outgoing[src].append(dst)
            incoming[dst].append(src)

    for adj in (outgoing, incoming):
        for nid in adj:
            adj[nid].sort(key=lambda x: (assets_by_id[x].asset_uid, x))

    truncated = False

    # 1. Downstream BFS along outgoing edges -> setup_manhole + downstream_manholes
    down_visited: set[int] = {start_asset_id}
    down_queue: deque[int] = deque([start_asset_id])
    downstream_mhs: list[AssetSummary] = []

    while down_queue:
        curr = down_queue.popleft()
        for nxt in outgoing.get(curr, ()):
            if nxt in down_visited:
                continue
            if len(down_visited) >= max_nodes:
                truncated = True
                break
            down_visited.add(nxt)
            meta = assets_by_id[nxt]
            if meta.status.strip().lower() in DEAD_ASSET_STATUSES:
                continue
            if meta.class_code in manhole_class_codes:
                downstream_mhs.append(meta)
            down_queue.append(nxt)
        if truncated:
            break

    # 2. Upstream BFS along incoming edges -> check_manhole + upstream_manholes + upstream_mains
    up_visited: set[int] = {start_asset_id}
    up_queue: deque[int] = deque([start_asset_id])
    upstream_mhs: list[AssetSummary] = []
    upstream_mains: list[AssetSummary] = []

    while up_queue:
        curr = up_queue.popleft()
        for prev in incoming.get(curr, ()):
            if prev in up_visited:
                continue
            if len(up_visited) >= max_nodes:
                truncated = True
                break
            up_visited.add(prev)
            meta = assets_by_id[prev]
            if meta.status.strip().lower() in DEAD_ASSET_STATUSES:
                continue
            if meta.class_code in manhole_class_codes:
                upstream_mhs.append(meta)
            elif meta.class_code in main_class_codes:
                upstream_mains.append(meta)
            up_queue.append(prev)
        if truncated:
            break

    setup_mh = downstream_mhs[0] if downstream_mhs else None
    check_mh = upstream_mhs[0] if upstream_mhs else None

    return SewerTraceResult(
        mode="topology",
        radius_m=None,
        target=target,
        setup_manhole=setup_mh,
        check_manhole=check_mh,
        downstream_manholes=downstream_mhs,
        upstream_manholes=upstream_mhs,
        upstream_mains=upstream_mains,
        truncated=truncated,
    )


def _surcharge_main_ids(result: SewerTraceResult) -> list[int]:
    ids: list[int] = []
    if result.target.class_code in SEWER_MAIN_CLASS_CODES:
        ids.append(result.target.id)
    for m in result.upstream_mains:
        if m.id not in ids:
            ids.append(m.id)
    return ids


def _fetch_surcharge_risk_homes(main_ids: list[int]) -> list[dict[str, Any]]:
    """Join tenant-scoped sewer laterals on `main_ids` to `gis_addresses`."""
    if not main_ids:
        return []
    try:
        with db.session.begin_nested():
            rows = db.session.execute(
                select(GisServiceLateral, GisAddress)
                .join(GisAddress, GisAddress.id == GisServiceLateral.address_id)
                .where(
                    GisServiceLateral.service_type == "sewer",
                    GisServiceLateral.main_asset_id.in_(main_ids),
                    GisServiceLateral.status.notin_(("abandoned", "removed")),
                )
                .order_by(GisServiceLateral.id.asc())
            ).all()
    except ProgrammingError as err:
        sqlstate = getattr(err.orig, "sqlstate", None) or getattr(err.orig, "pgcode", None)
        if sqlstate != "42P01":
            raise
        logger.warning("gis_service_laterals/gis_addresses table missing; skipping surcharge home lookup")
        return []

    seen_addr_ids: set[int] = set()
    homes: list[dict[str, Any]] = []
    for lat, addr in rows:
        addr_id = int(addr.id)
        if addr_id in seen_addr_ids:
            continue
        seen_addr_ids.add(addr_id)
        crit_tag = addr.critical_facility_tag
        homes.append(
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
                "cleanout_tie_notes": lat.tie_notes,
                "main_asset_id": int(lat.main_asset_id) if lat.main_asset_id is not None else None,
            }
        )

    homes.sort(key=address_sort_key)
    return homes


def _extract_pacp_summary(insp: Inspection, asset_uid_by_id: dict[int, str]) -> dict[str, Any]:
    data = insp.data if isinstance(insp.data, dict) else {}
    task_data = insp.task_data if isinstance(insp.task_data, dict) else {}
    attrs = insp.attrs if isinstance(insp.attrs, dict) else {}

    ratings = data.get("ratings") or task_data.get("ratings") or attrs.get("ratings") or {}
    if not isinstance(ratings, dict):
        ratings = {}

    structural_rating = (
        ratings.get("structural_qr")
        or ratings.get("structural_quick_rating")
        or ratings.get("structural_peak")
        or data.get("structural_rating")
        or task_data.get("structural_rating")
        or attrs.get("structural_rating")
    )
    om_rating = (
        ratings.get("om_qr")
        or ratings.get("om_quick_rating")
        or ratings.get("om_peak")
        or data.get("om_rating")
        or task_data.get("om_rating")
        or attrs.get("om_rating")
    )

    raw_obs = (
        data.get("observations")
        or task_data.get("observations")
        or task_data.get("defects")
        or attrs.get("defects")
        or attrs.get("observations")
        or []
    )
    defects: list[dict[str, Any]] = []
    if isinstance(raw_obs, list):
        for obs in raw_obs:
            if isinstance(obs, dict):
                defects.append(
                    {
                        "code": obs.get("code"),
                        "distance_m": obs.get("distance_m"),
                        "severity": obs.get("severity"),
                        "clock_from": obs.get("clock_from"),
                        "clock_to": obs.get("clock_to"),
                        "remarks": obs.get("remarks"),
                    }
                )

    return {
        "inspection_number": insp.inspection_number,
        "asset_id": insp.asset_id,
        "asset_uid": asset_uid_by_id.get(insp.asset_id) if insp.asset_id is not None else None,
        "inspected_at": insp.performed_at.isoformat(),
        "status": insp.status,
        "overall_condition": insp.overall_condition,
        "structural_rating": structural_rating,
        "om_rating": om_rating,
        "ratings": ratings,
        "defect_count": len(defects),
        "defects": defects,
        "notes": insp.notes,
    }


def _fetch_latest_pacp_defects(asset_ids: list[int], asset_uid_by_id: dict[int, str]) -> list[dict[str, Any]]:
    """Return latest CCTV/PACP inspection per sewer main in `asset_ids`."""
    if not asset_ids:
        return []
    inspections = db.session.scalars(
        select(Inspection)
        .where(
            Inspection.kind == "cctv",
            Inspection.asset_id.in_(asset_ids),
        )
        .order_by(Inspection.performed_at.desc(), Inspection.id.desc())
    ).all()

    latest_by_asset: dict[int, Inspection] = {}
    for insp in inspections:
        if insp.asset_id is not None and insp.asset_id not in latest_by_asset:
            latest_by_asset[insp.asset_id] = insp

    # Preserve deterministic order matching `asset_ids` (target first, then upstream mains).
    ordered: list[dict[str, Any]] = []
    for aid in asset_ids:
        insp = latest_by_asset.get(aid)
        if insp is not None:
            ordered.append(_extract_pacp_summary(insp, asset_uid_by_id))
    return ordered


def run_sewer_trace(
    target_asset: Asset,
    *,
    spatial_fallback: bool = True,
    radius_m: float = 150.0,
) -> SewerTraceResult:
    """Run directed gravity-flow sewer clearing trace for `target_asset` within the active tenant."""
    try:
        with db.session.begin_nested():
            link_rows = db.session.execute(
                select(AssetLink.from_asset_id, AssetLink.to_asset_id).where(
                    AssetLink.link_type.in_(SEWER_FLOW_LINK_TYPES)
                )
            ).all()
    except ProgrammingError as err:
        sqlstate = getattr(err.orig, "sqlstate", None) or getattr(err.orig, "pgcode", None)
        if sqlstate != "42P01":
            raise
        logger.warning("asset_link table missing; falling back to spatial proximity sewer trace")
        link_rows = []
    directed_edges = [(int(r[0]), int(r[1])) for r in link_rows]

    has_direct_links = any(a == target_asset.id or b == target_asset.id for a, b in directed_edges)
    if has_direct_links:
        node_ids: set[int] = {target_asset.id}
        for a, b in directed_edges:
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
        base = trace_sewer_clearing(
            start_asset_id=target_asset.id,
            directed_edges=directed_edges,
            assets_by_id=assets_by_id,
        )
        reached_ids: set[int] = {base.target.id}
        if base.setup_manhole is not None:
            reached_ids.add(base.setup_manhole.id)
        if base.check_manhole is not None:
            reached_ids.add(base.check_manhole.id)
        for group in (base.downstream_manholes, base.upstream_manholes, base.upstream_mains):
            for s in group:
                reached_ids.add(s.id)

        geom_rows = db.session.execute(
            select(Asset.id, Asset.geom).where(Asset.id.in_(reached_ids))
        ).all()
        geom_by_id = {
            row.id: (wkb_to_geojson(row.geom) if row.geom is not None else None)
            for row in geom_rows
        }
        base = replace(
            base,
            target=replace(base.target, geometry=geom_by_id.get(base.target.id)),
            setup_manhole=(
                replace(base.setup_manhole, geometry=geom_by_id.get(base.setup_manhole.id))
                if base.setup_manhole is not None
                else None
            ),
            check_manhole=(
                replace(base.check_manhole, geometry=geom_by_id.get(base.check_manhole.id))
                if base.check_manhole is not None
                else None
            ),
            downstream_manholes=[
                replace(s, geometry=geom_by_id.get(s.id)) for s in base.downstream_manholes
            ],
            upstream_manholes=[
                replace(s, geometry=geom_by_id.get(s.id)) for s in base.upstream_manholes
            ],
            upstream_mains=[
                replace(s, geometry=geom_by_id.get(s.id)) for s in base.upstream_mains
            ],
        )
        main_ids = _surcharge_main_ids(base)
        uid_map = {aid: s.asset_uid for aid, s in assets_by_id.items()}
        homes = _fetch_surcharge_risk_homes(main_ids)
        pacp = _fetch_latest_pacp_defects(main_ids or [target_asset.id], uid_map)
        return SewerTraceResult(
            mode=base.mode,
            radius_m=base.radius_m,
            target=base.target,
            setup_manhole=base.setup_manhole,
            check_manhole=base.check_manhole,
            downstream_manholes=base.downstream_manholes,
            upstream_manholes=base.upstream_manholes,
            upstream_mains=base.upstream_mains,
            upstream_surcharge_risk_homes=homes,
            pacp_defects=pacp,
            truncated=base.truncated,
        )

    target_summary = _to_summary(target_asset)
    if not spatial_fallback:
        main_ids = [target_asset.id] if target_asset.class_code in SEWER_MAIN_CLASS_CODES else []
        homes = _fetch_surcharge_risk_homes(main_ids)
        pacp = _fetch_latest_pacp_defects(main_ids or [target_asset.id], {target_asset.id: target_asset.asset_uid})
        return SewerTraceResult(
            mode="topology",
            radius_m=None,
            target=target_summary,
            upstream_surcharge_risk_homes=homes,
            pacp_defects=pacp,
        )

    # Spatial proximity fallback: locate nearby live manholes and sewer mains within radius_m.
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
            Asset.class_code.in_(tuple(MANHOLE_CLASS_CODES | SEWER_MAIN_CLASS_CODES)),
            func.ST_DWithin(Asset.geom, target_alias.geom, radius_deg),
            func.ST_DWithin(asset_geog, target_geog, clamped_radius),
        )
        .order_by(dist_expr.asc())
        .limit(100)
    ).all()

    nearby_mh_pairs: list[tuple[Asset, AssetSummary]] = []
    nearby_mains: list[AssetSummary] = []
    uid_map: dict[int, str] = {target_asset.id: target_asset.asset_uid}
    for asset, dist in nearby_rows:
        summary = _to_summary(asset, distance_m=float(dist) if dist is not None else None)
        uid_map[asset.id] = asset.asset_uid
        if asset.class_code in MANHOLE_CLASS_CODES:
            nearby_mh_pairs.append((asset, summary))
        elif asset.class_code in SEWER_MAIN_CLASS_CODES:
            nearby_mains.append(summary)

    # In spatial fallback, if 2+ manholes are nearby, prefer the deeper invert as downstream setup MH.
    setup_mh: AssetSummary | None = None
    check_mh: AssetSummary | None = None
    if len(nearby_mh_pairs) == 1:
        setup_mh = nearby_mh_pairs[0][1]
    elif len(nearby_mh_pairs) >= 2:
        top_two = nearby_mh_pairs[:2]
        d0 = float(top_two[0][0].depth_m) if top_two[0][0].depth_m is not None else -1.0
        d1 = float(top_two[1][0].depth_m) if top_two[1][0].depth_m is not None else -1.0
        if d1 > d0:
            setup_mh, check_mh = top_two[1][1], top_two[0][1]
        else:
            setup_mh, check_mh = top_two[0][1], top_two[1][1]

    downstream_mhs = [setup_mh] if setup_mh is not None else []
    upstream_mhs = [check_mh] if check_mh is not None else []
    main_ids = [target_asset.id] if target_asset.class_code in SEWER_MAIN_CLASS_CODES else []
    for m in nearby_mains:
        if m.id not in main_ids:
            main_ids.append(m.id)

    homes = _fetch_surcharge_risk_homes(main_ids)
    pacp = _fetch_latest_pacp_defects(main_ids or [target_asset.id], uid_map)

    return SewerTraceResult(
        mode="spatial_fallback",
        radius_m=clamped_radius,
        target=target_summary,
        setup_manhole=setup_mh,
        check_manhole=check_mh,
        downstream_manholes=downstream_mhs,
        upstream_manholes=upstream_mhs,
        upstream_mains=nearby_mains,
        upstream_surcharge_risk_homes=homes,
        pacp_defects=pacp,
    )
