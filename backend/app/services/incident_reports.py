"""Auto-populated incident reports, locate request packets, and door-hanger field packets."""

from __future__ import annotations

import logging
import re
from collections.abc import Sequence
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from geoalchemy2 import Geography
from geoalchemy2.shape import from_shape, to_shape
from sqlalchemy import cast, func, or_, select
from sqlalchemy.orm.attributes import flag_modified

from app.errors import ConflictError, ValidationError
from app.extensions import db
from app.models import (
    Asset,
    AssetLink,
    Crew,
    EntityLink,
    GisAddress,
    GisServiceLateral,
    GisStreet,
    IncidentReport,
    Inspection,
    Tenant,
    User,
    WorkOrder,
    WorkOrderAsset,
    WorkOrderAttachment,
)
from app.schemas.incident_report import (
    LocateRequestCreate,
    SewerBackupCreate,
    SewerBackupUpdate,
    SpawnCctvRequest,
    WatermainBreakCreate,
    WatermainBreakUpdate,
)
from app.services.audit import emit_event
from app.services.geometry import wkb_to_geojson
from app.services.isolation import run_isolation_trace
from app.services.locates import get_locate_info
from app.services.sequences import next_sequence_value
from app.services.wo_number import next_wo_number

logger = logging.getLogger(__name__)

REPORT_PREFIXES: dict[str, str] = {
    "watermain_break": "WMB",
    "sewer_backup": "SBK",
    "locate_request": "LOC",
    "door_hanger_packet": "DHP",
}

_SUFFIX_RE = re.compile(r"-(\d+)$")
_FILENAME_CLEAN_RE = re.compile(r"[^A-Za-z0-9._-]+")
_FILENAME_ALLOW_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\.[a-z0-9]{1,8}$")
_CIVIC_INT_RE = re.compile(r"^(\d+)")

_IMAGE_MIMES = frozenset({"image/jpeg", "image/png", "image/webp"})
_BEFORE_HINTS = ("before", "pre_", "pre-", "initial", "arrival", "prior")
_AFTER_HINTS = ("after", "post_", "post-", "final", "repaired", "complete", "restored")

_DIG_TYPE_BY_CATEGORY: dict[str, str] = {
    "main_break": "Emergency watermain break excavation & repair",
    "repair": "Underground utility repair excavation",
    "install": "New utility installation / service connection",
    "cleaning": "Sewer / storm main access & clearing",
    "inspection": "Utility structure inspection & excavation",
    "investigation": "Subsurface utility investigation",
}


# ---------------------------------------------------------------------------
# Pure helpers (unit-testable without Postgres)
# ---------------------------------------------------------------------------


def safe_content_disposition_filename(stem: str, ext: str) -> str:
    """Build and allowlist-validate a safe filename for Content-Disposition."""
    clean_ext = re.sub(r"[^a-z0-9]+", "", ext.lower()) or "bin"
    clean_stem = _FILENAME_CLEAN_RE.sub("-", stem).strip(".-")
    clean_stem = re.sub(r"-{2,}", "-", clean_stem)[:80]
    if not clean_stem:
        clean_stem = "report"
    filename = f"{clean_stem}.{clean_ext}"
    if not _FILENAME_ALLOW_RE.match(filename):
        return f"report.{clean_ext}"
    return filename


def infer_mecp_category(
    *,
    mecp_category: str | None,
    depressurization_occurred: bool,
    boil_water_advisory: bool,
) -> str:
    """Resolve Ontario MECP Watermain Disinfection Procedure category (cat_1 | cat_2)."""
    if mecp_category in {"cat_1", "cat_2"}:
        return mecp_category
    if depressurization_occurred or boil_water_advisory:
        return "cat_2"
    return "cat_1"


def classify_photo_phase(original_filename: str, index: int, total: int) -> str:
    """Classify a WO photo into before / after / during using filename hints or order."""
    lower = (original_filename or "").lower()
    if any(hint in lower for hint in _BEFORE_HINTS):
        return "before"
    if any(hint in lower for hint in _AFTER_HINTS):
        return "after"
    if total <= 1 or index == 0:
        return "before"
    if index == total - 1:
        return "after"
    return "during"


def extract_wo_photos(attachments: Sequence[WorkOrderAttachment]) -> dict[str, Any]:
    """Extract safe raster photo metadata grouped by before/after/during phase."""
    candidates = [
        att
        for att in attachments
        if (att.kind == "photo" or att.content_type in _IMAGE_MIMES) and att.content_type in _IMAGE_MIMES
    ]
    candidates.sort(
        key=lambda a: (
            a.taken_at or a.created_at or datetime.min.replace(tzinfo=UTC),
            a.id or 0,
        )
    )
    total = len(candidates)
    before: list[dict[str, Any]] = []
    after: list[dict[str, Any]] = []
    during: list[dict[str, Any]] = []
    all_photos: list[dict[str, Any]] = []

    for idx, att in enumerate(candidates):
        phase = classify_photo_phase(att.original_filename, idx, total)
        entry = {
            "attachment_id": att.id,
            "s3_key": att.s3_key,
            "content_type": att.content_type,
            "original_filename": att.original_filename,
            "size_bytes": att.size_bytes,
            "taken_at": att.taken_at.isoformat() if att.taken_at else None,
            "phase": phase,
            "geo": wkb_to_geojson(att.geo) if att.geo is not None else None,
        }
        all_photos.append(entry)
        if phase == "before":
            before.append(entry)
        elif phase == "after":
            after.append(entry)
        else:
            during.append(entry)

    return {
        "before": before,
        "after": after,
        "during": during,
        "all": all_photos,
    }


def _civic_sort_key(addr: dict[str, Any]) -> tuple[str, int, str, str]:
    street = str(addr.get("street_name") or "").lower()
    civic_raw = str(addr.get("civic_num") or "")
    m = _CIVIC_INT_RE.match(civic_raw.strip())
    civic_num = int(m.group(1)) if m else 999_999_999
    full = str(addr.get("full_address") or "").lower()
    return (street, civic_num, civic_raw.lower(), full)


def sort_civic_addresses(addresses: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Sort civic addresses naturally by street name and numeric house number."""
    return sorted(addresses, key=_civic_sort_key)


def summarize_isolation_impact(
    trace_dict: dict[str, Any],
    affected_addresses: list[dict[str, Any]],
    critical_facilities: list[dict[str, Any]],
) -> dict[str, Any]:
    """Compute a consistent ORO impact summary whether or not Phase 2 populated `impact`."""
    existing = trace_dict.get("impact") if isinstance(trace_dict.get("impact"), dict) else {}
    buildings = existing.get("buildings_affected")
    if buildings is None:
        buildings = len(affected_addresses)
    units = existing.get("units_affected")
    if units is None:
        units = sum(int(a.get("unit_count") or 1) for a in affected_addresses)
    people = existing.get("estimated_people_affected")
    if people is None:
        people = sum(int(a.get("estimated_occupants") or 2) for a in affected_addresses)

    return {
        "valves_to_close": len(trace_dict.get("isolation_valves") or []),
        "hydrants_out_of_service": len(trace_dict.get("affected_hydrants") or []),
        "mains_isolated": len(trace_dict.get("affected_mains") or []),
        "buildings_affected": int(buildings),
        "units_affected": int(units),
        "estimated_people_affected": int(people),
        "critical_facilities_count": len(critical_facilities),
        "skipped_valves_count": len(trace_dict.get("skipped_valves") or []),
    }


def format_locate_request_text(packet: dict[str, Any]) -> str:
    """Render a clean, copy-ready Ontario One Call / 811 plain-text ticket packet."""
    gps = packet.get("gps") or {}
    lat = gps.get("lat")
    lon = gps.get("lon")
    gps_str = f"{lat:.6f}, {lon:.6f}" if isinstance(lat, int | float) and isinstance(lon, int | float) else "N/A"
    cross_streets = packet.get("cross_streets") or []
    cross_str = " / ".join(cross_streets) if cross_streets else "Nearest intersection to be verified on site"
    depth = packet.get("estimated_depth_m")
    depth_str = f"{depth} m" if depth is not None else "2.4 m (typical)"
    clearance = packet.get("locate_clearance") or {}

    lines = [
        "=== UNDERGROUND UTILITY LOCATE REQUEST (ONTARIO ONE CALL / 811) ===",
        f"Provider:          {packet.get('provider') or 'Ontario One Call'}",
        f"Priority:          {str(packet.get('locate_priority') or 'standard').upper()}",
        f"Work Order #:      {packet.get('wo_number') or 'N/A'}",
        f"Ticket #:          {packet.get('ticket_number') or clearance.get('ticket_number') or 'PENDING ASSIGNMENT'}",
        f"Clearance Status:  {clearance.get('status') or 'pending'}",
        "",
        "--- EXCAVATION SITE ---",
        f"Municipality:      {packet.get('municipality') or 'N/A'}",
        f"Street Address:    {packet.get('street_address') or 'N/A'}",
        f"Cross Street(s):   {cross_str}",
        f"GPS (WGS84):       {gps_str}",
        f"Primary Asset:     {packet.get('asset_uid') or 'N/A'} ({packet.get('asset_class') or 'N/A'})",
        "",
        "--- EXCAVATION DETAILS ---",
        f"Dig Type:          {packet.get('dig_type') or 'Utility excavation'}",
        f"Estimated Depth:   {depth_str}",
        f"Excavation Extent: {packet.get('excavation_extent') or 'Roadway / boulevard cut around asset'}",
        f"Scheduled / Start: {packet.get('scheduled_for') or 'Immediate / TBD'}",
        "",
        "--- CALLER / UTILITY CONTACT ---",
        f"Utility:           {packet.get('utility_name') or 'N/A'}",
        f"Caller Name:       {packet.get('caller_name') or 'N/A'}",
        f"Caller Email:      {packet.get('caller_email') or 'N/A'}",
        f"Caller Phone:      {packet.get('caller_phone') or 'N/A'}",
    ]
    if packet.get("notes"):
        lines.extend(["", "--- NOTES ---", str(packet["notes"])])
    lines.append("===================================================================")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# Atomic report number allocation
# ---------------------------------------------------------------------------


def _bootstrap_max_report_number(tenant_id: int, prefix: str) -> int:
    rows = db.session.scalars(
        select(IncidentReport.report_number)
        .where(
            IncidentReport.tenant_id == tenant_id,
            IncidentReport.report_number.like(f"{prefix}%"),
        )
        # justified: explicitly scoped by IncidentReport.tenant_id == tenant_id; allows CLI/worker calls
        .execution_options(skip_tenant_filter=True, include_deleted=True)
    ).all()
    max_num = 0
    for num in rows:
        m = _SUFFIX_RE.search(num)
        if m:
            val = int(m.group(1))
            if val > max_num:
                max_num = val
    return max_num


def next_report_number(tenant_id: int, report_type: str) -> str:
    """Atomically allocate e.g. WMB-2026-0001, SBK-2026-0001, LOC-2026-0001, DHP-2026-0001."""
    code = REPORT_PREFIXES.get(report_type)
    if code is None:
        raise ValidationError(f"unsupported report_type: {report_type}", code="bad_report_type")
    year = datetime.now(UTC).year
    prefix = f"{code}-{year}-"
    seq = next_sequence_value(
        tenant_id,
        f"incident:{code}:{year}",
        lambda: _bootstrap_max_report_number(tenant_id, prefix),
    )
    return f"{prefix}{seq:04d}"


# ---------------------------------------------------------------------------
# Spatial & relational context helpers
# ---------------------------------------------------------------------------


def _extract_lon_lat(geom: Any) -> tuple[float, float] | None:
    if geom is None:
        return None
    try:
        shape = to_shape(geom)
        if shape.is_empty:
            return None
        pt = shape.centroid
        return (round(float(pt.x), 6), round(float(pt.y), 6))
    except Exception:
        return None


def _point_wkb_from_geom(geom: Any) -> Any | None:
    if geom is None:
        return None
    try:
        shape = to_shape(geom)
        if shape.is_empty:
            return None
        return from_shape(shape.centroid, srid=4326)
    except Exception:
        return None


def _enrich_assets_with_tie_notes(items: list[dict[str, Any]], tenant_id: int) -> list[dict[str, Any]]:
    ids = [int(i["id"]) for i in items if isinstance(i, dict) and i.get("id") is not None]
    if not ids:
        return items
    rows = db.session.execute(
        select(Asset.id, Asset.tie_notes, Asset.material, Asset.address_cached).where(
            Asset.tenant_id == tenant_id,
            Asset.id.in_(ids),
        )
    ).all()
    by_id = {int(r[0]): {"tie_notes": r[1], "material": r[2], "address_cached": r[3]} for r in rows}
    enriched: list[dict[str, Any]] = []
    for item in items:
        copy = dict(item)
        meta = by_id.get(int(copy["id"])) if copy.get("id") is not None else None
        if meta:
            if not copy.get("tie_notes") and meta["tie_notes"]:
                copy["tie_notes"] = meta["tie_notes"]
            if not copy.get("material") and meta["material"]:
                copy["material"] = meta["material"]
            if not copy.get("address_cached") and meta["address_cached"]:
                copy["address_cached"] = meta["address_cached"]
        enriched.append(copy)
    return enriched


def _query_affected_addresses_for_mains(
    main_ids: set[int],
    *,
    service_type: str,
    tenant_id: int,
) -> list[dict[str, Any]]:
    if not main_ids:
        return []
    rows = db.session.execute(
        select(GisServiceLateral, GisAddress)
        .join(GisAddress, GisAddress.id == GisServiceLateral.address_id)
        .where(
            GisServiceLateral.tenant_id == tenant_id,
            GisAddress.tenant_id == tenant_id,
            GisServiceLateral.service_type == service_type,
            GisServiceLateral.status == "active",
            GisServiceLateral.main_asset_id.in_(main_ids),
        )
    ).all()

    seen: dict[int, dict[str, Any]] = {}
    for lat, addr in rows:
        if addr.id in seen:
            continue
        seen[addr.id] = {
            "address_id": addr.id,
            "full_address": addr.full_address,
            "civic_num": addr.civic_num,
            "street_name": addr.street_name,
            "community": addr.community,
            "occupancy_type": addr.occupancy_type,
            "unit_count": addr.unit_count,
            "estimated_occupants": addr.estimated_occupants,
            "critical_facility_tag": addr.critical_facility_tag,
            "tie_notes": lat.tie_notes,
            "lateral_material": lat.material,
            "lateral_diameter_mm": lat.diameter_mm,
        }
    return sort_civic_addresses(list(seen.values()))


def _normalize_trace_result(raw: Any) -> dict[str, Any]:
    if raw is None:
        return {}
    if isinstance(raw, dict):
        return dict(raw)
    if hasattr(raw, "to_dict"):
        return dict(raw.to_dict())
    return {}


def build_isolation_context(
    asset: Asset | None,
    tenant_id: int,
    *,
    bypass_valve_ids: frozenset[int] | set[int] | None = None,
) -> dict[str, Any]:
    """Run valve isolation trace and enrich with tie notes, civic addresses, and impact."""
    if asset is None:
        return {
            "mode": None,
            "radius_m": None,
            "isolation_valves": [],
            "affected_hydrants": [],
            "affected_mains": [],
            "other_affected": [],
            "skipped_valves": [],
            "blast_radius_delta": None,
            "affected_addresses": [],
            "critical_facilities": [],
            "impact": {
                "valves_to_close": 0,
                "hydrants_out_of_service": 0,
                "mains_isolated": 0,
                "buildings_affected": 0,
                "units_affected": 0,
                "estimated_people_affected": 0,
                "critical_facilities_count": 0,
                "skipped_valves_count": 0,
            },
        }

    trace_dict = _normalize_trace_result(run_isolation_trace(asset, bypass_valve_ids=bypass_valve_ids))
    valves = _enrich_assets_with_tie_notes(list(trace_dict.get("isolation_valves") or []), tenant_id)
    hydrants = _enrich_assets_with_tie_notes(list(trace_dict.get("affected_hydrants") or []), tenant_id)
    mains = _enrich_assets_with_tie_notes(list(trace_dict.get("affected_mains") or []), tenant_id)
    other_affected = list(trace_dict.get("other_affected") or [])
    skipped_valves = _enrich_assets_with_tie_notes(list(trace_dict.get("skipped_valves") or []), tenant_id)
    blast_radius_delta = trace_dict.get("blast_radius_delta")

    raw_addresses = trace_dict.get("affected_addresses")
    if isinstance(raw_addresses, list):
        affected_addresses = sort_civic_addresses([dict(a) for a in raw_addresses])
    else:
        isolated_main_ids: set[int] = {asset.id}
        for m in mains:
            if m.get("id") is not None:
                isolated_main_ids.add(int(m["id"]))
        affected_addresses = _query_affected_addresses_for_mains(
            isolated_main_ids,
            service_type="water",
            tenant_id=tenant_id,
        )

    raw_critical = trace_dict.get("critical_facilities")
    if isinstance(raw_critical, list):
        critical_facilities = [dict(c) for c in raw_critical]
    else:
        critical_facilities = [a for a in affected_addresses if a.get("critical_facility_tag")]

    merged_trace = {
        **trace_dict,
        "isolation_valves": valves,
        "affected_hydrants": hydrants,
        "affected_mains": mains,
        "other_affected": other_affected,
        "skipped_valves": skipped_valves,
    }
    impact = summarize_isolation_impact(merged_trace, affected_addresses, critical_facilities)

    return {
        "mode": trace_dict.get("mode"),
        "radius_m": trace_dict.get("radius_m"),
        "truncated": bool(trace_dict.get("truncated", False)),
        "isolation_valves": valves,
        "affected_hydrants": hydrants,
        "affected_mains": mains,
        "other_affected": other_affected,
        "skipped_valves": skipped_valves,
        "blast_radius_delta": blast_radius_delta,
        "affected_addresses": affected_addresses,
        "critical_facilities": critical_facilities,
        "impact": impact,
    }


def _asset_brief(asset: Asset | None) -> dict[str, Any] | None:
    if asset is None:
        return None
    lon_lat = _extract_lon_lat(asset.geom)
    return {
        "id": asset.id,
        "asset_uid": asset.asset_uid,
        "class_code": asset.class_code,
        "status": asset.status,
        "material": asset.material,
        "diameter_mm": asset.diameter_mm,
        "length_m": float(asset.length_m) if asset.length_m is not None else None,
        "depth_m": float(asset.depth_m) if asset.depth_m is not None else None,
        "install_date": asset.install_date.isoformat() if asset.install_date else None,
        "condition": asset.condition,
        "criticality": asset.criticality,
        "address_cached": asset.address_cached,
        "tie_notes": asset.tie_notes,
        "gps": {"lat": lon_lat[1], "lon": lon_lat[0]} if lon_lat else None,
    }


def _wo_summary_block(wo: WorkOrder | None, tenant_id: int) -> dict[str, Any] | None:
    if wo is None:
        return None
    assignee_name: str | None = None
    assignee_emp: str | None = None
    if wo.assigned_to is not None:
        assignee = db.session.scalar(select(User).where(User.id == wo.assigned_to, User.tenant_id == tenant_id))
        if assignee is not None:
            assignee_name = assignee.full_name
            assignee_emp = assignee.employee_number

    crew_name: str | None = None
    if wo.crew_id is not None:
        crew = db.session.scalar(select(Crew).where(Crew.id == wo.crew_id, Crew.tenant_id == tenant_id))
        if crew is not None:
            crew_name = crew.name

    time_logs: list[dict[str, Any]] = []
    total_hours = Decimal("0")
    for tl in wo.time_logs:
        hrs = tl.hours_decimal or Decimal("0")
        total_hours += hrs
        time_logs.append(
            {
                "id": tl.id,
                "user_id": tl.user_id,
                "started_at": tl.started_at.isoformat() if tl.started_at else None,
                "ended_at": tl.ended_at.isoformat() if tl.ended_at else None,
                "hours_decimal": float(hrs),
                "notes": tl.notes,
            }
        )

    materials: list[dict[str, Any]] = []
    materials_cost = Decimal("0")
    has_cost = False
    for mat in wo.materials:
        qty = mat.quantity or Decimal("0")
        line_cost: float | None = None
        if mat.unit_cost is not None:
            c = qty * mat.unit_cost
            materials_cost += c
            has_cost = True
            line_cost = float(round(c, 2))
        materials.append(
            {
                "id": mat.id,
                "material_code": mat.material_code,
                "description": mat.description,
                "quantity": float(qty),
                "unit": mat.unit,
                "unit_cost": float(mat.unit_cost) if mat.unit_cost is not None else None,
                "line_cost": line_cost,
            }
        )

    return {
        "id": wo.id,
        "wo_number": wo.wo_number,
        "title": wo.title,
        "description": wo.description,
        "status": wo.status,
        "priority": wo.priority,
        "category": wo.category,
        "address_override": wo.address_override,
        "started_at": wo.started_at.isoformat() if wo.started_at else None,
        "completed_at": wo.completed_at.isoformat() if wo.completed_at else None,
        "created_at": wo.created_at.isoformat() if wo.created_at else None,
        "resolution": wo.resolution,
        "assigned_to": wo.assigned_to,
        "assignee_full_name": assignee_name,
        "assignee_employee_number": assignee_emp,
        "crew_id": wo.crew_id,
        "crew_name": crew_name,
        "time_logs": time_logs,
        "total_hours": float(round(total_hours, 2)),
        "materials": materials,
        "materials_total_cost": float(round(materials_cost, 2)) if has_cost else None,
    }


def build_sewer_trace_context(
    asset: Asset | None,
    wo: WorkOrder | None,
    tenant_id: int,
) -> dict[str, Any]:
    """Capture sewer clearing trace via Phase 2 `sewer_trace` if available, else fallback."""
    run_sewer_trace = None
    try:
        from app.services.sewer_trace import run_sewer_trace as _phase2_sewer_trace

        run_sewer_trace = _phase2_sewer_trace
    except ImportError:
        run_sewer_trace = None

    if run_sewer_trace is not None and asset is not None:
        try:
            trace = _normalize_trace_result(run_sewer_trace(asset))
            if trace:
                return {
                    "mode": trace.get("mode") or "sewer_trace",
                    "setup_manhole": trace.get("setup_manhole"),
                    "check_manhole": trace.get("check_manhole"),
                    "upstream_surcharge_risk_homes": list(trace.get("upstream_surcharge_risk_homes") or []),
                    "pacp_defects": list(trace.get("pacp_defects") or []),
                    "affected_mains": list(trace.get("affected_mains") or []),
                }
        except Exception:
            logger.warning("sewer_trace failed; degrading to fallback context", exc_info=True)

    # Standalone fallback: WO route assets + AssetLink neighbors + sewer laterals + latest inspections.
    related_assets: list[Asset] = []
    seen_ids: set[int] = set()

    if asset is not None:
        related_assets.append(asset)
        seen_ids.add(asset.id)

    if wo is not None:
        wo_asset_rows = db.session.scalars(
            select(Asset)
            .join(WorkOrderAsset, WorkOrderAsset.asset_id == Asset.id)
            .where(
                WorkOrderAsset.tenant_id == tenant_id,
                WorkOrderAsset.work_order_id == wo.id,
                Asset.tenant_id == tenant_id,
            )
            .order_by(WorkOrderAsset.sequence.asc().nullslast(), Asset.asset_uid.asc())
        ).all()
        for a in wo_asset_rows:
            if a.id not in seen_ids:
                related_assets.append(a)
                seen_ids.add(a.id)

    if asset is not None:
        link_rows = db.session.execute(
            select(AssetLink.from_asset_id, AssetLink.to_asset_id).where(
                AssetLink.tenant_id == tenant_id,
                or_(AssetLink.from_asset_id == asset.id, AssetLink.to_asset_id == asset.id),
            )
        ).all()
        neighbor_ids = {int(r[0]) if int(r[1]) == asset.id else int(r[1]) for r in link_rows} - seen_ids
        if neighbor_ids:
            neighbors = db.session.scalars(
                select(Asset)
                .where(Asset.tenant_id == tenant_id, Asset.id.in_(neighbor_ids))
                .order_by(Asset.asset_uid.asc())
            ).all()
            for n in neighbors:
                related_assets.append(n)
                seen_ids.add(n.id)

    manholes = [a for a in related_assets if a.class_code in {"SAN_MH", "SEW_MH", "STM_MH"}]
    mains = [a for a in related_assets if a.class_code in {"SAN_MAIN", "SAN_FM", "SEW_MAIN", "STM_MAIN"}]

    setup_manhole = _asset_brief(manholes[0]) if len(manholes) >= 1 else None
    check_manhole = _asset_brief(manholes[1]) if len(manholes) >= 2 else None

    sewer_main_ids = {m.id for m in mains}
    if asset is not None:
        sewer_main_ids.add(asset.id)
    upstream_homes = _query_affected_addresses_for_mains(
        sewer_main_ids,
        service_type="sewer",
        tenant_id=tenant_id,
    )

    inspect_asset_ids = sewer_main_ids | {m.id for m in manholes}
    pacp_defects: list[dict[str, Any]] = []
    if inspect_asset_ids:
        inspections = db.session.scalars(
            select(Inspection)
            .where(
                Inspection.tenant_id == tenant_id,
                Inspection.asset_id.in_(inspect_asset_ids),
            )
            .order_by(Inspection.performed_at.desc(), Inspection.id.desc())
            .limit(5)
        ).all()
        for ins in inspections:
            payload = ins.data if isinstance(ins.data, dict) else {}
            ratings = payload.get("ratings") if isinstance(payload.get("ratings"), dict) else {}
            observations = payload.get("observations") if isinstance(payload.get("observations"), list) else []
            pacp_defects.append(
                {
                    "inspection_number": ins.inspection_number,
                    "kind": ins.kind,
                    "asset_uid": ins.asset_obj.asset_uid if ins.asset_obj else None,
                    "performed_at": ins.performed_at.isoformat() if ins.performed_at else None,
                    "overall_condition": ins.overall_condition,
                    "structural_qr": ratings.get("structural_qr"),
                    "om_qr": ratings.get("om_qr"),
                    "defect_count": len(observations),
                    "observations": observations[:15],
                }
            )

    return {
        "mode": "fallback",
        "setup_manhole": setup_manhole,
        "check_manhole": check_manhole,
        "upstream_surcharge_risk_homes": upstream_homes,
        "pacp_defects": pacp_defects,
        "affected_mains": [_asset_brief(m) for m in mains],
    }


# ---------------------------------------------------------------------------
# Snapshot builders
# ---------------------------------------------------------------------------


def build_watermain_break_snapshot(
    *,
    tenant: Tenant,
    wo: WorkOrder | None,
    asset: Asset | None,
    overrides: WatermainBreakCreate,
) -> dict[str, Any]:
    depressurization = (
        bool(overrides.depressurization_occurred) if overrides.depressurization_occurred is not None else False
    )
    bwa = bool(overrides.boil_water_advisory) if overrides.boil_water_advisory is not None else False
    mecp_cat = infer_mecp_category(
        mecp_category=overrides.mecp_category,
        depressurization_occurred=depressurization,
        boil_water_advisory=bwa,
    )

    pipe_material = overrides.pipe_material or (asset.material if asset else None)
    pipe_diameter_mm = overrides.pipe_diameter_mm or (asset.diameter_mm if asset else None)
    excavation_depth_m = (
        overrides.excavation_depth_m
        if overrides.excavation_depth_m is not None
        else (float(asset.depth_m) if asset and asset.depth_m is not None else None)
    )
    address = (wo.address_override if wo and wo.address_override else None) or (asset.address_cached if asset else None)
    occurred = (
        overrides.occurred_at or (wo.started_at if wo else None) or (wo.created_at if wo else None) or datetime.now(UTC)
    )

    isolation = build_isolation_context(asset, tenant.id)
    photos = (
        extract_wo_photos(wo.attachments) if wo is not None else {"before": [], "after": [], "during": [], "all": []}
    )

    return {
        "schema_version": 1,
        "report_type": "watermain_break",
        "tenant_name": tenant.name,
        "occurred_at": occurred.isoformat(),
        "address": address,
        "mecp_awwa": {
            "mecp_category": mecp_cat,
            "break_type": overrides.break_type,
            "depressurization_occurred": depressurization,
            "boil_water_advisory": bwa,
            "excavation_depth_m": excavation_depth_m,
            "pipe_material": pipe_material,
            "pipe_diameter_mm": pipe_diameter_mm,
            "repair_method": overrides.repair_method,
            "chlorine_residual_mg_l": overrides.chlorine_residual_mg_l,
            "disinfection_method": overrides.disinfection_method,
            "notes": overrides.notes,
        },
        "asset": _asset_brief(asset),
        "work_order": _wo_summary_block(wo, tenant.id),
        "isolation": isolation,
        "photos": photos,
    }


def build_sewer_backup_snapshot(
    *,
    tenant: Tenant,
    wo: WorkOrder | None,
    asset: Asset | None,
    overrides: SewerBackupCreate,
) -> dict[str, Any]:
    address = (wo.address_override if wo and wo.address_override else None) or (asset.address_cached if asset else None)
    occurred = (
        overrides.occurred_at or (wo.started_at if wo else None) or (wo.created_at if wo else None) or datetime.now(UTC)
    )
    sewer_trace = build_sewer_trace_context(asset, wo, tenant.id)
    photos = (
        extract_wo_photos(wo.attachments) if wo is not None else {"before": [], "after": [], "during": [], "all": []}
    )

    return {
        "schema_version": 1,
        "report_type": "sewer_backup",
        "tenant_name": tenant.name,
        "occurred_at": occurred.isoformat(),
        "address": address,
        "sewer_backup": {
            "responsibility": overrides.responsibility or "undetermined",
            "blockage_cause": overrides.blockage_cause,
            "jetting_passes": overrides.jetting_passes,
            "vac_loads": overrides.vac_loads,
            "basement_flooding_reported": (
                bool(overrides.basement_flooding_reported)
                if overrides.basement_flooding_reported is not None
                else False
            ),
            "cleanout_accessible": overrides.cleanout_accessible,
            "notes": overrides.notes,
            "cctv_followup_wo_number": None,
        },
        "asset": _asset_brief(asset),
        "work_order": _wo_summary_block(wo, tenant.id),
        "sewer_trace": sewer_trace,
        "photos": photos,
    }


def _nearest_gis_context(
    lon: float,
    lat: float,
    *,
    tenant_id: int,
) -> tuple[GisAddress | None, list[str]]:
    """Find nearest civic address and nearby distinct streets via PostGIS GIST index."""
    pt_4326 = func.ST_SetSRID(func.ST_MakePoint(lon, lat), 4326)
    geog_type = Geography(geometry_type="GEOMETRY", srid=4326)

    addr_dist = func.ST_Distance(cast(GisAddress.geom, geog_type), cast(pt_4326, geog_type)).label("dist_m")
    nearest_addr_row = db.session.execute(
        select(GisAddress, addr_dist)
        .where(
            GisAddress.tenant_id == tenant_id,
            func.ST_DWithin(GisAddress.geom, pt_4326, 0.005),
        )
        .order_by(addr_dist.asc())
        .limit(1)
    ).first()
    nearest_addr: GisAddress | None = nearest_addr_row[0] if nearest_addr_row else None

    st_dist = func.ST_Distance(cast(GisStreet.geom, geog_type), cast(pt_4326, geog_type)).label("dist_m")
    street_rows = db.session.execute(
        select(GisStreet.full_name, st_dist)
        .where(
            GisStreet.tenant_id == tenant_id,
            func.ST_DWithin(GisStreet.geom, pt_4326, 0.005),
        )
        .order_by(st_dist.asc())
        .limit(12)
    ).all()

    distinct_streets: list[str] = []
    seen_norm: set[str] = set()
    for name, _ in street_rows:
        norm = (name or "").strip().lower()
        if norm and norm not in seen_norm:
            seen_norm.add(norm)
            distinct_streets.append(name.strip())
    return nearest_addr, distinct_streets


def build_locate_request_packet(
    *,
    tenant: Tenant,
    wo: WorkOrder,
    user: User,
    overrides: LocateRequestCreate | None = None,
) -> dict[str, Any]:
    """Auto-populate an Ontario One Call / 811 locate request packet from WO + Asset + GIS."""
    asset = wo.asset_obj
    if asset is None and wo.asset_id is not None:
        asset = db.session.scalar(select(Asset).where(Asset.id == wo.asset_id, Asset.tenant_id == tenant.id))

    lon_lat = _extract_lon_lat(wo.location) or (_extract_lon_lat(asset.geom) if asset is not None else None)

    nearest_addr: GisAddress | None = None
    nearby_streets: list[str] = []
    if lon_lat is not None:
        nearest_addr, nearby_streets = _nearest_gis_context(lon_lat[0], lon_lat[1], tenant_id=tenant.id)

    locate_clearance = get_locate_info(wo.attrs)
    primary_street = (nearest_addr.street_name if nearest_addr and nearest_addr.street_name else None) or (
        nearby_streets[0] if nearby_streets else None
    )
    inferred_cross: list[str] = []
    for st in nearby_streets:
        if primary_street and st.lower() == primary_street.lower():
            continue
        inferred_cross.append(st)
        if len(inferred_cross) >= 2:
            break

    municipality = (
        (overrides.municipality if overrides and overrides.municipality else None)
        or (nearest_addr.community if nearest_addr and nearest_addr.community else None)
        or (tenant.settings or {}).get("municipality")
        or tenant.name
    )
    street_address = (
        (overrides.street_address if overrides and overrides.street_address else None)
        or wo.address_override
        or (nearest_addr.full_address if nearest_addr else None)
        or (asset.address_cached if asset else None)
        or primary_street
        or "See GPS coordinates"
    )
    cross_streets = (
        overrides.cross_streets if overrides is not None and overrides.cross_streets is not None else inferred_cross
    )
    default_priority = "emergency" if (wo.priority == "emergency" or wo.category == "main_break") else "standard"
    locate_priority = (
        overrides.locate_priority if overrides and overrides.locate_priority else None
    ) or default_priority
    provider = (
        (overrides.provider if overrides and overrides.provider else None)
        or locate_clearance.get("provider")
        or "Ontario One Call"
    )
    dig_type = (overrides.dig_type if overrides and overrides.dig_type else None) or _DIG_TYPE_BY_CATEGORY.get(
        wo.category, "Municipal utility excavation"
    )
    estimated_depth_m = (
        overrides.estimated_depth_m
        if overrides is not None and overrides.estimated_depth_m is not None
        else (float(asset.depth_m) if asset and asset.depth_m is not None else 2.4)
    )
    excavation_extent = (
        overrides.excavation_extent if overrides and overrides.excavation_extent else None
    ) or "3m x 4m roadway / boulevard excavation centered on utility asset"
    caller_name = (overrides.caller_name if overrides and overrides.caller_name else None) or user.full_name
    caller_phone = (
        (overrides.caller_phone if overrides and overrides.caller_phone else None)
        or (tenant.settings or {}).get("dispatch_phone")
        or (tenant.settings or {}).get("phone")
    )
    ticket_number = (
        overrides.ticket_number.strip() if overrides and overrides.ticket_number else None
    ) or locate_clearance.get("ticket_number")
    notes = (
        overrides.notes
        if overrides is not None and overrides.notes is not None
        else (locate_clearance.get("notes") or wo.description)
    )

    packet: dict[str, Any] = {
        "schema_version": 1,
        "report_type": "locate_request",
        "generated_at": datetime.now(UTC).isoformat(),
        "wo_number": wo.wo_number,
        "wo_title": wo.title,
        "wo_category": wo.category,
        "wo_priority": wo.priority,
        "asset_uid": asset.asset_uid if asset else None,
        "asset_class": asset.class_code if asset else None,
        "provider": provider,
        "ticket_number": ticket_number,
        "locate_priority": locate_priority,
        "municipality": municipality,
        "street_address": street_address,
        "postal_code": nearest_addr.postal_code if nearest_addr else None,
        "cross_streets": cross_streets,
        "gps": {"lat": lon_lat[1], "lon": lon_lat[0]} if lon_lat else None,
        "dig_type": dig_type,
        "estimated_depth_m": estimated_depth_m,
        "excavation_extent": excavation_extent,
        "scheduled_for": wo.scheduled_for.isoformat() if wo.scheduled_for else None,
        "utility_name": tenant.name,
        "caller_name": caller_name,
        "caller_email": user.email,
        "caller_phone": caller_phone,
        "notes": notes,
        "locate_clearance": locate_clearance,
    }
    return packet


def build_door_hanger_snapshot(
    *,
    tenant: Tenant,
    asset: Asset | None,
    wo: WorkOrder | None,
    boil_water_advisory: bool = False,
    estimated_restoration_hours: float | None = None,
    crew_notes: str | None = None,
    bypass_valve_ids: frozenset[int] | set[int] | None = None,
) -> dict[str, Any]:
    isolation = build_isolation_context(asset, tenant.id, bypass_valve_ids=bypass_valve_ids)
    address = (wo.address_override if wo and wo.address_override else None) or (asset.address_cached if asset else None)
    return {
        "schema_version": 1,
        "report_type": "door_hanger_packet",
        "generated_at": datetime.now(UTC).isoformat(),
        "tenant_name": tenant.name,
        "address": address,
        "boil_water_advisory": boil_water_advisory,
        "estimated_restoration_hours": estimated_restoration_hours,
        "crew_notes": crew_notes,
        "asset": _asset_brief(asset),
        "work_order": _wo_summary_block(wo, tenant.id),
        "isolation": isolation,
    }


# ---------------------------------------------------------------------------
# Mutations, immutability enforcement, finalization, CCTV spawn
# ---------------------------------------------------------------------------


def require_draft_report(report: IncidentReport) -> None:
    if report.status == "finalized":
        raise ConflictError(
            f"incident report {report.report_number} is finalized and immutable",
            code="report_finalized",
        )


def apply_watermain_break_patch(report: IncidentReport, data: WatermainBreakUpdate) -> IncidentReport:
    require_draft_report(report)
    snapshot = dict(report.report_snapshot or {})
    section = dict(snapshot.get("mecp_awwa") or {})
    fields = data.model_dump(exclude_unset=True)

    if "occurred_at" in fields:
        report.occurred_at = data.occurred_at
        snapshot["occurred_at"] = data.occurred_at.isoformat() if data.occurred_at else None

    for key in (
        "mecp_category",
        "break_type",
        "depressurization_occurred",
        "boil_water_advisory",
        "excavation_depth_m",
        "pipe_material",
        "pipe_diameter_mm",
        "repair_method",
        "chlorine_residual_mg_l",
        "disinfection_method",
        "notes",
    ):
        if key in fields:
            section[key] = fields[key]

    if "mecp_category" not in fields and ("depressurization_occurred" in fields or "boil_water_advisory" in fields):
        section["mecp_category"] = infer_mecp_category(
            mecp_category=None,
            depressurization_occurred=bool(section.get("depressurization_occurred")),
            boil_water_advisory=bool(section.get("boil_water_advisory")),
        )

    snapshot["mecp_awwa"] = section
    report.report_snapshot = snapshot
    flag_modified(report, "report_snapshot")
    return report


def apply_sewer_backup_patch(report: IncidentReport, data: SewerBackupUpdate) -> IncidentReport:
    require_draft_report(report)
    snapshot = dict(report.report_snapshot or {})
    section = dict(snapshot.get("sewer_backup") or {})
    fields = data.model_dump(exclude_unset=True)

    if "occurred_at" in fields:
        report.occurred_at = data.occurred_at
        snapshot["occurred_at"] = data.occurred_at.isoformat() if data.occurred_at else None

    for key in (
        "responsibility",
        "blockage_cause",
        "jetting_passes",
        "vac_loads",
        "basement_flooding_reported",
        "cleanout_accessible",
        "notes",
    ):
        if key in fields:
            section[key] = fields[key]

    snapshot["sewer_backup"] = section
    report.report_snapshot = snapshot
    flag_modified(report, "report_snapshot")
    return report


def finalize_incident_report(report: IncidentReport, *, user: User) -> IncidentReport:
    """Freeze a draft IncidentReport so report_snapshot is permanently immutable."""
    if report.status == "finalized":
        raise ConflictError(
            f"incident report {report.report_number} is already finalized",
            code="already_finalized",
        )
    now = datetime.now(UTC)
    report.status = "finalized"
    report.finalized_at = now
    report.finalized_by = user.id

    snapshot = dict(report.report_snapshot or {})
    snapshot["finalized_at"] = now.isoformat()
    snapshot["finalized_by"] = {
        "user_id": user.id,
        "full_name": user.full_name,
        "email": user.email,
    }
    report.report_snapshot = snapshot
    flag_modified(report, "report_snapshot")

    emit_event(
        action="incident_report.finalized",
        entity_type="IncidentReport",
        entity_id=str(report.id),
        tenant_id=report.tenant_id,
        user_id=user.id,
        before={"status": "draft"},
        after={
            "status": "finalized",
            "report_number": report.report_number,
            "report_type": report.report_type,
            "finalized_at": now.isoformat(),
        },
    )
    return report


def spawn_cctv_followup_wo(
    report: IncidentReport,
    *,
    user: User,
    data: SpawnCctvRequest,
) -> tuple[WorkOrder, EntityLink | None]:
    """Create a linked follow-up CCTV inspection WO from a sewer backup report."""
    tenant_id = report.tenant_id

    if data.assigned_to is not None:
        assignee = db.session.scalar(select(User.id).where(User.id == data.assigned_to, User.tenant_id == tenant_id))
        if assignee is None:
            raise ValidationError(f"user {data.assigned_to} not found", code="unknown_assignee")

    if data.crew_id is not None:
        crew = db.session.scalar(select(Crew.id).where(Crew.id == data.crew_id, Crew.tenant_id == tenant_id))
        if crew is None:
            raise ValidationError(f"crew {data.crew_id} not found", code="unknown_crew")

    snapshot = report.report_snapshot or {}
    trace = snapshot.get("sewer_trace") if isinstance(snapshot.get("sewer_trace"), dict) else {}
    sb_section = snapshot.get("sewer_backup") if isinstance(snapshot.get("sewer_backup"), dict) else {}

    # Resolve primary sewer main asset (prefer affected_mains, then report.asset_id).
    primary_asset: Asset | None = None
    affected_mains = trace.get("affected_mains") if isinstance(trace.get("affected_mains"), list) else []
    if affected_mains and isinstance(affected_mains[0], dict) and affected_mains[0].get("id"):
        primary_asset = db.session.scalar(
            select(Asset).where(
                Asset.id == int(affected_mains[0]["id"]),
                Asset.tenant_id == tenant_id,
            )
        )
    if primary_asset is None and report.asset_id is not None:
        primary_asset = db.session.scalar(
            select(Asset).where(Asset.id == report.asset_id, Asset.tenant_id == tenant_id)
        )

    manhole_assets: list[Asset] = []
    for mh_key in ("setup_manhole", "check_manhole"):
        mh_info = trace.get(mh_key)
        if isinstance(mh_info, dict) and mh_info.get("id"):
            mh = db.session.scalar(select(Asset).where(Asset.id == int(mh_info["id"]), Asset.tenant_id == tenant_id))
            if (
                mh is not None
                and (primary_asset is None or mh.id != primary_asset.id)
                and all(existing.id != mh.id for existing in manhole_assets)
            ):
                manhole_assets.append(mh)

    wo_number = next_wo_number(tenant_id)
    target_label = primary_asset.asset_uid if primary_asset else report.report_number
    desc_parts = [f"Follow-up CCTV inspection spawned from sewer backup report {report.report_number}."]
    if sb_section.get("blockage_cause"):
        desc_parts.append(f"Reported blockage cause: {sb_section['blockage_cause']}.")
    if trace.get("setup_manhole") and isinstance(trace["setup_manhole"], dict):
        desc_parts.append(f"Setup MH: {trace['setup_manhole'].get('asset_uid')}.")
    if trace.get("check_manhole") and isinstance(trace["check_manhole"], dict):
        desc_parts.append(f"Check MH: {trace['check_manhole'].get('asset_uid')}.")
    if data.notes:
        desc_parts.append(data.notes)

    new_wo = WorkOrder(
        tenant_id=tenant_id,
        wo_number=wo_number,
        type="reactive",
        category="inspection",
        priority=data.priority,
        status="assigned" if (data.assigned_to or data.crew_id) else "open",
        title=f"CCTV Follow-Up Inspection — {target_label}",
        description=" ".join(desc_parts),
        asset_id=primary_asset.id if primary_asset else None,
        location=_point_wkb_from_geom(primary_asset.geom) if primary_asset else None,
        address_override=snapshot.get("address"),
        scheduled_for=data.scheduled_for,
        due_by=data.due_by,
        reported_by=user.id,
        assigned_to=data.assigned_to,
        crew_id=data.crew_id,
        attrs={
            "cctv_followup": True,
            "source_incident_report": report.report_number,
        },
    )
    db.session.add(new_wo)
    db.session.flush()

    seq = 1
    if primary_asset is not None:
        db.session.add(
            WorkOrderAsset(
                tenant_id=tenant_id,
                work_order_id=new_wo.id,
                asset_id=primary_asset.id,
                role="primary",
                sequence=seq,
            )
        )
        seq += 1
    for mh in manhole_assets:
        db.session.add(
            WorkOrderAsset(
                tenant_id=tenant_id,
                work_order_id=new_wo.id,
                asset_id=mh.id,
                role="affected",
                sequence=seq,
            )
        )
        seq += 1

    entity_link: EntityLink | None = None
    if report.work_order_id is not None and report.work_order_id != new_wo.id:
        entity_link = EntityLink(
            tenant_id=tenant_id,
            source_type="work_order",
            source_id=report.work_order_id,
            target_type="work_order",
            target_id=new_wo.id,
            kind="related",
            note=f"CCTV follow-up spawned from {report.report_number}",
            created_by=user.id,
        )
        db.session.add(entity_link)
        db.session.flush()

    # Preserve immutability: only update report_snapshot if still draft.
    if report.status == "draft":
        updated_snapshot = dict(snapshot)
        updated_sb = dict(sb_section)
        updated_sb["cctv_followup_wo_number"] = new_wo.wo_number
        updated_snapshot["sewer_backup"] = updated_sb
        report.report_snapshot = updated_snapshot
        flag_modified(report, "report_snapshot")

    emit_event(
        action="sewer_backup.cctv_spawned",
        entity_type="IncidentReport",
        entity_id=str(report.id),
        tenant_id=tenant_id,
        user_id=user.id,
        after={
            "report_number": report.report_number,
            "cctv_followup_wo_number": new_wo.wo_number,
            "cctv_followup_wo_id": new_wo.id,
            "entity_link_id": entity_link.id if entity_link else None,
        },
    )
    return new_wo, entity_link


# ---------------------------------------------------------------------------
# Serialization & tabular export helpers
# ---------------------------------------------------------------------------


def serialize_incident_report(report: IncidentReport, *, include_snapshot: bool = True) -> dict[str, Any]:
    snap = report.report_snapshot or {}
    wo_info = snap.get("work_order") if isinstance(snap.get("work_order"), dict) else {}
    asset_info = snap.get("asset") if isinstance(snap.get("asset"), dict) else {}
    ma = snap.get("mecp_awwa") if isinstance(snap.get("mecp_awwa"), dict) else {}
    sb = snap.get("sewer_backup") if isinstance(snap.get("sewer_backup"), dict) else {}
    iso = snap.get("isolation") if isinstance(snap.get("isolation"), dict) else {}
    impact = iso.get("impact") if isinstance(iso.get("impact"), dict) else {}
    trace = snap.get("sewer_trace") if isinstance(snap.get("sewer_trace"), dict) else {}
    setup_mh = trace.get("setup_manhole") if isinstance(trace.get("setup_manhole"), dict) else {}
    check_mh = trace.get("check_manhole") if isinstance(trace.get("check_manhole"), dict) else {}
    out: dict[str, Any] = {
        "id": report.id,
        "report_number": report.report_number,
        "report_type": report.report_type,
        "status": report.status,
        "work_order_id": report.work_order_id,
        "wo_number": wo_info.get("wo_number") or snap.get("wo_number"),
        "asset_id": report.asset_id,
        "asset_uid": asset_info.get("asset_uid") or snap.get("asset_uid"),
        "address": snap.get("address"),
        "district": snap.get("district") or asset_info.get("service_area"),
        "occurred_at": report.occurred_at.isoformat() if report.occurred_at else None,
        "finalized_at": report.finalized_at.isoformat() if report.finalized_at else None,
        "finalized_by": report.finalized_by,
        "created_by": report.created_by,
        "created_at": report.created_at.isoformat() if report.created_at else None,
        "updated_at": report.updated_at.isoformat() if report.updated_at else None,
    }
    if include_snapshot:
        out["report_snapshot"] = snap
    if report.report_type == "watermain_break":
        out.update(
            {
                "mecp_category": ma.get("mecp_category"),
                "break_type": ma.get("break_type"),
                "pipe_material": ma.get("pipe_material"),
                "pipe_diameter_mm": ma.get("pipe_diameter_mm"),
                "excavation_depth_m": ma.get("excavation_depth_m"),
                "repair_method": ma.get("repair_method"),
                "disinfection_method": ma.get("disinfection_method"),
                "depressurization_occurred": ma.get("depressurization_occurred"),
                "boil_water_advisory": ma.get("boil_water_advisory"),
                "chlorine_residual_mg_l": ma.get("chlorine_residual_mg_l"),
                "turbidity_ntu": ma.get("turbidity_ntu"),
                "valves_closed_count": impact.get("valves_to_close"),
                "affected_buildings_count": impact.get("buildings_affected"),
                "estimated_people_affected": impact.get("estimated_people_affected"),
                "notes": ma.get("notes"),
            }
        )
    elif report.report_type == "sewer_backup":
        out.update(
            {
                "responsibility": sb.get("responsibility"),
                "blockage_cause": sb.get("blockage_cause"),
                "jetting_passes": sb.get("jetting_passes"),
                "vac_truck_loads": sb.get("vac_truck_loads"),
                "vac_loads": sb.get("vac_truck_loads"),
                "basement_flooding": sb.get("basement_flooding"),
                "basement_flooding_reported": sb.get("basement_flooding"),
                "cleanout_accessible": sb.get("cleanout_accessible"),
                "cctv_followup_required": sb.get("cctv_followup_required"),
                "setup_manhole_uid": setup_mh.get("asset_uid"),
                "check_manhole_uid": check_mh.get("asset_uid"),
                "upstream_risk_homes": trace.get("upstream_surcharge_risk_homes"),
                "notes": sb.get("notes"),
            }
        )
    return out


def watermain_breaks_table(reports: Sequence[IncidentReport]) -> tuple[list[str], list[list[Any]]]:
    headers = [
        "Report #",
        "Status",
        "Occurred",
        "WO #",
        "Asset UID",
        "Address",
        "MECP Cat",
        "Break Type",
        "Material",
        "Diameter (mm)",
        "Depressurized",
        "BWA",
        "Chlorine (mg/L)",
        "Valves Closed",
        "Est. People",
        "Notes",
    ]
    rows: list[list[Any]] = []
    for r in reports:
        snap = r.report_snapshot or {}
        ma = snap.get("mecp_awwa") if isinstance(snap.get("mecp_awwa"), dict) else {}
        wo = snap.get("work_order") if isinstance(snap.get("work_order"), dict) else {}
        asset = snap.get("asset") if isinstance(snap.get("asset"), dict) else {}
        iso = snap.get("isolation") if isinstance(snap.get("isolation"), dict) else {}
        impact = iso.get("impact") if isinstance(iso.get("impact"), dict) else {}
        rows.append(
            [
                r.report_number,
                r.status,
                r.occurred_at.date().isoformat() if r.occurred_at else "",
                wo.get("wo_number") or "",
                asset.get("asset_uid") or "",
                snap.get("address") or "",
                ma.get("mecp_category") or "",
                ma.get("break_type") or "",
                ma.get("pipe_material") or "",
                ma.get("pipe_diameter_mm") if ma.get("pipe_diameter_mm") is not None else "",
                "Yes" if ma.get("depressurization_occurred") else "No",
                "Yes" if ma.get("boil_water_advisory") else "No",
                ma.get("chlorine_residual_mg_l") if ma.get("chlorine_residual_mg_l") is not None else "",
                impact.get("valves_to_close", 0),
                impact.get("estimated_people_affected", 0),
                ma.get("notes") or "",
            ]
        )
    return headers, rows


def sewer_backups_table(reports: Sequence[IncidentReport]) -> tuple[list[str], list[list[Any]]]:
    headers = [
        "Report #",
        "Status",
        "Occurred",
        "WO #",
        "Asset UID",
        "Address",
        "Responsibility",
        "Blockage Cause",
        "Setup MH",
        "Check MH",
        "Jetting Passes",
        "Vac Loads",
        "Basement Flooding",
        "Upstream Risk Homes",
        "Notes",
    ]
    rows: list[list[Any]] = []
    for r in reports:
        snap = r.report_snapshot or {}
        sb = snap.get("sewer_backup") if isinstance(snap.get("sewer_backup"), dict) else {}
        wo = snap.get("work_order") if isinstance(snap.get("work_order"), dict) else {}
        asset = snap.get("asset") if isinstance(snap.get("asset"), dict) else {}
        trace = snap.get("sewer_trace") if isinstance(snap.get("sewer_trace"), dict) else {}
        setup_mh = trace.get("setup_manhole") if isinstance(trace.get("setup_manhole"), dict) else {}
        check_mh = trace.get("check_manhole") if isinstance(trace.get("check_manhole"), dict) else {}
        risk_homes = trace.get("upstream_surcharge_risk_homes")
        rows.append(
            [
                r.report_number,
                r.status,
                r.occurred_at.date().isoformat() if r.occurred_at else "",
                wo.get("wo_number") or "",
                asset.get("asset_uid") or "",
                snap.get("address") or "",
                sb.get("responsibility") or "",
                sb.get("blockage_cause") or "",
                setup_mh.get("asset_uid") or "",
                check_mh.get("asset_uid") or "",
                sb.get("jetting_passes") if sb.get("jetting_passes") is not None else "",
                sb.get("vac_loads") if sb.get("vac_loads") is not None else "",
                "Yes" if sb.get("basement_flooding_reported") else "No",
                len(risk_homes) if isinstance(risk_homes, list) else 0,
                sb.get("notes") or "",
            ]
        )
    return headers, rows
