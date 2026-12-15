"""CLI commands for wiping synthetic demo data and importing real Timmins, ON GIS data.

Commands:
    flask --app app.wsgi wipe-demo-data --tenant demo --yes
    flask --app app.wsgi import-timmins-gis --tenant <slug> [--nar-dir <path>] [--osm-fallback]
"""

from __future__ import annotations

import csv
import glob
import json
import logging
import math
import os
from typing import Any

import click
import httpx
from flask import Flask, current_app, has_app_context
from flask.cli import with_appcontext
from sqlalchemy import delete, func, select, text, update

from app.extensions import db
from app.models import (
    Asset,
    AssetLink,
    AuditLog,
    BactiSampleChecklist,
    CallerNotificationLog,
    Comment,
    Contractor,
    Crew,
    CrewMember,
    DailyAssignment,
    DispatchHandoffLog,
    EntityLink,
    GeocodeQueue,
    GisAddress,
    GisServiceLateral,
    GisStreet,
    IncidentReport,
    Inspection,
    InspectionProgram,
    Invitation,
    MaterialPreset,
    PlannerBacklogItem,
    PmRule,
    Role,
    ScadaAlarm,
    ScadaTelemetryPoint,
    Schedule,
    ServiceArea,
    ServiceRequest,
    TaskDefinition,
    Tenant,
    TenantSequence,
    User,
    UserRole,
    WaterQualityReading,
    WorkOrder,
    WorkOrderAsset,
    WorkOrderAttachment,
    WorkOrderMaterial,
    WorkOrderTask,
    WorkOrderTimeLog,
    WoTemplate,
)
from app.services.gis import normalize_gis_text, purge_tenant_gis_cache

logger = logging.getLogger(__name__)

# Only the public `/try-demo` sandbox tenant may be wiped by default.
DEMO_TENANT_SLUG = "demo"

# Timmins, Ontario (StatCan CSD 3556027) bounding box & community centroids
TIMMINS_CSD_CODE = "3556027"
TIMMINS_BBOX = (-81.75, 48.20, -80.85, 48.75)  # (min_lon, min_lat, max_lon, max_lat)

ORN_QUERY_URL = (
    "https://services1.arcgis.com/TJH5KDher0W13Kgo/arcgis/rest/services/"
    "Ontario_Road_Network_Composite_Service/FeatureServer/5/query"
)
OVERPASS_URLS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
)

TIMMINS_COMMUNITIES: list[tuple[str, float, float, str]] = [
    # (name, lat, lon, default_fsa)
    ("Timmins", 48.4758, -81.3305, "P4N"),
    ("Schumacher", 48.4730, -81.2980, "P0N"),
    ("South Porcupine", 48.4810, -81.2040, "P0N"),
    ("Porcupine", 48.4970, -81.1680, "P0N"),
    ("Mountjoy", 48.4760, -81.3680, "P4R"),
    ("Connaught", 48.6220, -80.9420, "P0N"),
]


def _resolve_tenant(slug: str) -> Tenant:
    tenant = db.session.scalar(
        # justified: CLI resolves target tenant by slug before scoping all operations
        select(Tenant).where(Tenant.slug == slug).execution_options(skip_tenant_filter=True)
    )
    if tenant is None:
        raise click.ClickException(f"Tenant {slug!r} not found.")
    return tenant


def infer_timmins_community(lat: float, lng: float, raw_city: str | None = None) -> tuple[str, str]:
    """Return `(community_name, default_fsa)` for a point inside Timmins CSD 3556027."""
    if raw_city:
        norm = normalize_gis_text(raw_city)
        for name, _clat, _clon, fsa in TIMMINS_COMMUNITIES:
            if normalize_gis_text(name) == norm:
                return name, fsa
    best_name, _, _, best_fsa = TIMMINS_COMMUNITIES[0]
    best_d2 = float("inf")
    for name, clat, clon, fsa in TIMMINS_COMMUNITIES:
        d2 = (lat - clat) ** 2 + (lng - clon) ** 2
        if d2 < best_d2:
            best_d2 = d2
            best_name = name
            best_fsa = fsa
    return best_name, best_fsa


def _safe_int(val: Any) -> int | None:
    if val is None or val == "":
        return None
    try:
        n = int(float(val))
        return n if n > 0 else None
    except (TypeError, ValueError):
        return None


def wipe_tenant_operational_data(
    tenant: Tenant,
    *,
    keep_email: str | None = None,
    allow_non_demo: bool | None = None,
) -> dict[str, int]:
    """Delete all synthetic operational data for `tenant` in FK-safe order while
    preserving the tenant row, roles, and primary admin login.

    Safeguard: non-`demo` tenants require `allow_non_demo=True` outside the
    `test` environment (and when explicitly set to `False`).
    """
    if tenant.slug != DEMO_TENANT_SLUG:
        if allow_non_demo is None:
            settings = current_app.config.get("SETTINGS") if has_app_context() else None
            env = getattr(settings, "environment", "") if settings else ""
            allowed = env == "test"
        else:
            allowed = bool(allow_non_demo)
        if not allowed:
            raise ValueError(
                f"Refusing to wipe non-demo tenant {tenant.slug!r}. "
                "Pass allow_non_demo=True explicitly to wipe a non-demo tenant."
            )
    tid = tenant.id

    # Identify primary admin user to preserve.
    admin_role_id = db.session.scalar(
        # justified: CLI wipe scoped explicitly to target tenant_id
        select(Role.id).where(Role.tenant_id == tid, Role.code == "admin").execution_options(skip_tenant_filter=True)
    )
    keep_user_id: int | None = None
    if keep_email:
        keep_user_id = db.session.scalar(
            select(User.id)
            .where(User.tenant_id == tid, User.email == keep_email.strip().lower())
            # justified: CLI wipe scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
    if keep_user_id is None and admin_role_id is not None:
        keep_user_id = db.session.scalar(
            select(User.id)
            .join(UserRole, UserRole.user_id == User.id)
            .where(User.tenant_id == tid, UserRole.role_id == admin_role_id, User.is_active.is_(True))
            .order_by(User.id.asc())
            .limit(1)
            # justified: CLI wipe scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )

    counts: dict[str, int] = {}

    def _del(label: str, stmt: Any) -> None:
        res = db.session.execute(stmt)
        counts[label] = int(res.rowcount or 0)

    # Clear user default_area_id and shift_profile so service_area/crew rows can be deleted cleanly.
    db.session.execute(update(User).where(User.tenant_id == tid).values(default_area_id=None, shift_profile={}))

    wo_ids_subq = select(WorkOrder.id).where(WorkOrder.tenant_id == tid)
    asset_ids_subq = select(Asset.id).where(Asset.tenant_id == tid)
    crew_ids_subq = select(Crew.id).where(Crew.tenant_id == tid)

    _del("entity_link", delete(EntityLink).where(EntityLink.tenant_id == tid))
    _del("comment", delete(Comment).where(Comment.tenant_id == tid))
    _del("caller_notification_log", delete(CallerNotificationLog).where(CallerNotificationLog.tenant_id == tid))
    _del("dispatch_handoff_log", delete(DispatchHandoffLog).where(DispatchHandoffLog.tenant_id == tid))
    _del("scada_alarm", delete(ScadaAlarm).where(ScadaAlarm.tenant_id == tid))
    _del("scada_telemetry_point", delete(ScadaTelemetryPoint).where(ScadaTelemetryPoint.tenant_id == tid))
    _del("bacti_sample_checklist", delete(BactiSampleChecklist).where(BactiSampleChecklist.tenant_id == tid))
    _del("planner_backlog_item", delete(PlannerBacklogItem).where(PlannerBacklogItem.tenant_id == tid))
    _del("pm_rule", delete(PmRule).where(PmRule.tenant_id == tid))
    _del("inspection_program", delete(InspectionProgram).where(InspectionProgram.tenant_id == tid))
    _del("incident_report", delete(IncidentReport).where(IncidentReport.tenant_id == tid))
    _del("water_quality_reading", delete(WaterQualityReading).where(WaterQualityReading.tenant_id == tid))
    _del("geocode_queue", delete(GeocodeQueue).where(GeocodeQueue.asset_id.in_(asset_ids_subq)))
    _del("work_order_attachment", delete(WorkOrderAttachment).where(WorkOrderAttachment.work_order_id.in_(wo_ids_subq)))
    _del("work_order_material", delete(WorkOrderMaterial).where(WorkOrderMaterial.work_order_id.in_(wo_ids_subq)))
    _del("work_order_time_log", delete(WorkOrderTimeLog).where(WorkOrderTimeLog.tenant_id == tid))
    _del("work_order_task", delete(WorkOrderTask).where(WorkOrderTask.work_order_id.in_(wo_ids_subq)))
    _del("work_order_asset", delete(WorkOrderAsset).where(WorkOrderAsset.tenant_id == tid))
    _del("inspection", delete(Inspection).where(Inspection.tenant_id == tid))

    # Break self-referencing SR duplicate links, Crew active WO links, and WO links before deleting.
    db.session.execute(update(Crew).where(Crew.tenant_id == tid).values(active_work_order_id=None))
    db.session.execute(
        update(ServiceRequest)
        .where(ServiceRequest.tenant_id == tid)
        .values(duplicate_of_id=None, work_order_id=None, asset_id=None)
    )
    db.session.execute(
        update(WorkOrder)
        .where(WorkOrder.tenant_id == tid)
        .values(
            service_request_id=None,
            schedule_id=None,
            template_id=None,
            asset_id=None,
            contractor_id=None,
            contractor_signed_off_by=None,
        )
    )
    _del("service_request", delete(ServiceRequest).where(ServiceRequest.tenant_id == tid))
    _del("work_order", delete(WorkOrder).where(WorkOrder.tenant_id == tid))
    _del("contractor", delete(Contractor).where(Contractor.tenant_id == tid))
    _del("material_presets", delete(MaterialPreset).where(MaterialPreset.tenant_id == tid))
    _del("schedule", delete(Schedule).where(Schedule.tenant_id == tid))
    _del("daily_assignment", delete(DailyAssignment).where(DailyAssignment.tenant_id == tid))
    _del("asset_link", delete(AssetLink).where(AssetLink.tenant_id == tid))
    _del("gis_service_lateral", delete(GisServiceLateral).where(GisServiceLateral.tenant_id == tid))
    _del("asset", delete(Asset).where(Asset.tenant_id == tid))
    db.session.execute(update(ServiceArea).where(ServiceArea.tenant_id == tid).values(parent_id=None))
    _del("service_area", delete(ServiceArea).where(ServiceArea.tenant_id == tid))
    _del("wo_template", delete(WoTemplate).where(WoTemplate.tenant_id == tid))
    _del("task_definition", delete(TaskDefinition).where(TaskDefinition.tenant_id == tid))
    _del("invitation", delete(Invitation).where(Invitation.tenant_id == tid))
    _del("crew_member", delete(CrewMember).where(CrewMember.crew_id.in_(crew_ids_subq)))
    _del("crew", delete(Crew).where(Crew.tenant_id == tid))

    if keep_user_id is not None:
        del_users_subq = select(User.id).where(User.tenant_id == tid, User.id != keep_user_id)
        _del("user_role", delete(UserRole).where(UserRole.user_id.in_(del_users_subq)))
        _del("user", delete(User).where(User.tenant_id == tid, User.id != keep_user_id))
    else:
        counts["user_role"] = 0
        counts["user"] = 0

    _del("audit_log", delete(AuditLog).where(AuditLog.tenant_id == tid))
    _del("tenant_sequence", delete(TenantSequence).where(TenantSequence.tenant_id == tid))

    # Clear any tenant-level overrides/CBA config so simulator starts clean.
    settings = dict(tenant.settings or {})
    settings.pop("asset_class_overrides", None)
    settings.pop("cba_rules", None)
    tenant.settings = settings

    db.session.commit()
    counts["redis_keys_flushed"] = purge_tenant_gis_cache(tid)
    return counts


def _to_multilinestring_geojson(geom: dict[str, Any]) -> dict[str, Any] | None:
    gtype = geom.get("type")
    coords = geom.get("coordinates")
    if not coords:
        return None
    if gtype == "LineString":
        if len(coords) < 2:
            return None
        return {"type": "MultiLineString", "coordinates": [coords]}
    if gtype == "MultiLineString":
        valid = [line for line in coords if isinstance(line, list) and len(line) >= 2]
        if not valid:
            return None
        return {"type": "MultiLineString", "coordinates": valid}
    return None


def _upsert_street_batch(tenant_id: int, rows: list[dict[str, Any]]) -> int:
    if not rows:
        return 0
    sql = text(
        """
        INSERT INTO gis_streets (
            tenant_id, source_id, full_name, alt_name, road_class,
            l_from_addr, l_to_addr, r_from_addr, r_to_addr,
            name_norm, geom, geom_utm
        )
        VALUES (
            :tenant_id, :source_id, :full_name, :alt_name, :road_class,
            :l_from_addr, :l_to_addr, :r_from_addr, :r_to_addr,
            :name_norm,
            ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(:geojson), 4326)),
            ST_Transform(ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(:geojson), 4326)), 26917)
        )
        ON CONFLICT (tenant_id, source_id) DO UPDATE SET
            full_name = EXCLUDED.full_name,
            alt_name = EXCLUDED.alt_name,
            road_class = EXCLUDED.road_class,
            l_from_addr = EXCLUDED.l_from_addr,
            l_to_addr = EXCLUDED.l_to_addr,
            r_from_addr = EXCLUDED.r_from_addr,
            r_to_addr = EXCLUDED.r_to_addr,
            name_norm = EXCLUDED.name_norm,
            geom = EXCLUDED.geom,
            geom_utm = EXCLUDED.geom_utm,
            updated_at = now()
        """
    )
    db.session.execute(sql, rows)
    db.session.commit()
    return len(rows)


def _upsert_address_batch(tenant_id: int, rows: list[dict[str, Any]]) -> int:
    if not rows:
        return 0
    for row in rows:
        row.setdefault("occupancy_type", "residential")
        row.setdefault("unit_count", 1)
        row.setdefault("estimated_occupants", 2)
        row.setdefault("critical_facility_tag", None)
    sql = text(
        """
        INSERT INTO gis_addresses (
            tenant_id, loc_guid, civic_num, street_name, street_type, street_dir,
            unit, community, postal_code, full_address, addr_norm,
            occupancy_type, unit_count, estimated_occupants, critical_facility_tag,
            geom, geom_utm
        )
        VALUES (
            :tenant_id, :loc_guid, :civic_num, :street_name, :street_type, :street_dir,
            :unit, :community, :postal_code, :full_address, :addr_norm,
            :occupancy_type, :unit_count, :estimated_occupants, :critical_facility_tag,
            ST_SetSRID(ST_MakePoint(:lng, :lat), 4326),
            ST_Transform(ST_SetSRID(ST_MakePoint(:lng, :lat), 4326), 26917)
        )
        ON CONFLICT (tenant_id, loc_guid) DO UPDATE SET
            civic_num = EXCLUDED.civic_num,
            street_name = EXCLUDED.street_name,
            street_type = EXCLUDED.street_type,
            street_dir = EXCLUDED.street_dir,
            unit = EXCLUDED.unit,
            community = EXCLUDED.community,
            postal_code = EXCLUDED.postal_code,
            full_address = EXCLUDED.full_address,
            addr_norm = EXCLUDED.addr_norm,
            occupancy_type = EXCLUDED.occupancy_type,
            unit_count = EXCLUDED.unit_count,
            estimated_occupants = EXCLUDED.estimated_occupants,
            critical_facility_tag = EXCLUDED.critical_facility_tag,
            geom = EXCLUDED.geom,
            geom_utm = EXCLUDED.geom_utm,
            updated_at = now()
        """
    )
    db.session.execute(sql, rows)
    db.session.commit()
    return len(rows)


def import_orn_streets(tenant_id: int, *, page_size: int = 1000) -> int:
    """Paginate Ontario Road Network Composite FeatureServer clipped to Timmins bbox."""
    min_lon, min_lat, max_lon, max_lat = TIMMINS_BBOX
    geom_filter = f"{min_lon},{min_lat},{max_lon},{max_lat}"
    offset = 0
    total_upserted = 0

    with httpx.Client(timeout=60.0, follow_redirects=True) as client:
        while True:
            params = {
                "where": "1=1",
                "geometry": geom_filter,
                "geometryType": "esriGeometryEnvelope",
                "inSR": "4326",
                "spatialRel": "esriSpatialRelIntersects",
                "outFields": "*",
                "outSR": "4326",
                "f": "geojson",
                "resultOffset": str(offset),
                "resultRecordCount": str(page_size),
            }
            resp = client.get(ORN_QUERY_URL, params=params)
            resp.raise_for_status()
            payload = resp.json()
            features = payload.get("features") or []
            if not features:
                break

            batch: list[dict[str, Any]] = []
            for feat in features:
                props = feat.get("properties") or {}
                geom = _to_multilinestring_geojson(feat.get("geometry") or {})
                if geom is None:
                    continue
                raw_source_id = (
                    props.get("ROAD_NET_ELEMENT_ID") or props.get("OGF_ID") or props.get("OBJECTID") or feat.get("id")
                )
                if raw_source_id is None:
                    continue
                # Assemble clean mixed-case name from ORN components when available
                # (ORN FULL_STREET_NAME is ALL CAPS).
                comp_parts = [
                    str(props.get(k) or "").strip()
                    for k in (
                        "DIRECTIONAL_PREFIX",
                        "STREET_TYPE_PREFIX",
                        "STREET_NAME_BODY",
                        "STREET_TYPE_SUFFIX",
                        "DIRECTIONAL_SUFFIX",
                    )
                ]
                composed = " ".join(p for p in comp_parts if p)
                full_name = (
                    composed
                    or props.get("OFFICIAL_STREET_NAME")
                    or props.get("FULL_STREET_NAME")
                    or props.get("STREET_NAME")
                    or props.get("SHIELD_ROUTE_NAME")
                    or props.get("ROUTE_NAME")
                    or ""
                )
                full_name = str(full_name).strip()
                if full_name.isupper():
                    full_name = full_name.title()
                if not full_name:
                    road_cls = str(props.get("ROAD_CLASS") or "Local").strip()
                    full_name = f"Unnamed {road_cls} #{raw_source_id}"
                alt_raw = (
                    props.get("ALTERNATE_STREET_NAME")
                    or props.get("ALT_STREET_NAME")
                    or props.get("ABBREVIATED_STREET_NAME")
                )
                alt_name = str(alt_raw).strip() if alt_raw else None
                if alt_name and alt_name.isupper():
                    alt_name = alt_name.title()
                road_class = str(props.get("ROAD_CLASS") or "").strip() or None
                batch.append(
                    {
                        "tenant_id": tenant_id,
                        "source_id": f"ORN-{raw_source_id}",
                        "full_name": full_name,
                        "alt_name": alt_name,
                        "road_class": road_class,
                        "l_from_addr": _safe_int(
                            props.get("L_FIRST_HOUSE_NUMBER")
                            or props.get("L_FIRST_HOUSE_NUM")
                            or props.get("LEFT_FROM_ADDRESS")
                            or props.get("FROM_LEFT")
                        ),
                        "l_to_addr": _safe_int(
                            props.get("L_LAST_HOUSE_NUMBER")
                            or props.get("L_LAST_HOUSE_NUM")
                            or props.get("LEFT_TO_ADDRESS")
                            or props.get("TO_LEFT")
                        ),
                        "r_from_addr": _safe_int(
                            props.get("R_FIRST_HOUSE_NUMBER")
                            or props.get("R_FIRST_HOUSE_NUM")
                            or props.get("RIGHT_FROM_ADDRESS")
                            or props.get("FROM_RIGHT")
                        ),
                        "r_to_addr": _safe_int(
                            props.get("R_LAST_HOUSE_NUMBER")
                            or props.get("R_LAST_HOUSE_NUM")
                            or props.get("RIGHT_TO_ADDRESS")
                            or props.get("TO_RIGHT")
                        ),
                        "name_norm": normalize_gis_text(full_name),
                        "geojson": json.dumps(geom),
                    }
                )
                if len(batch) >= 500:
                    total_upserted += _upsert_street_batch(tenant_id, batch)
                    batch.clear()

            if batch:
                total_upserted += _upsert_street_batch(tenant_id, batch)

            exceeded = bool(payload.get("exceededTransferLimit")) or len(features) >= page_size
            if not exceeded:
                break
            offset += len(features)

    return total_upserted


def import_nar_addresses(tenant_id: int, nar_dir: str) -> int:
    """Stream StatCan NAR Locations*.csv + Addresses*.csv filtered to CSD 3556027."""
    loc_files = sorted(glob.glob(os.path.join(nar_dir, "Locations*.csv")))
    addr_files = sorted(glob.glob(os.path.join(nar_dir, "Addresses*.csv")))
    if not loc_files or not addr_files:
        raise click.ClickException(f"No Locations*.csv / Addresses*.csv found in {nar_dir!r}.")

    locations: dict[str, tuple[float, float, str | None, str | None]] = {}
    for path in loc_files:
        with open(path, encoding="utf-8-sig", newline="") as fh:
            for row in csv.DictReader(fh):
                csd = (row.get("CSD_CODE") or row.get("CSD_ENG_NAME") or "").strip()
                if csd != TIMMINS_CSD_CODE:
                    continue
                guid = (row.get("LOC_GUID") or "").strip()
                if not guid:
                    continue
                try:
                    lat = float(row.get("BG_LATITUDE") or row.get("LATITUDE") or "")
                    lng = float(row.get("BG_LONGITUDE") or row.get("LONGITUDE") or "")
                except ValueError:
                    continue
                if not (math.isfinite(lat) and math.isfinite(lng)):
                    continue
                locations[guid] = (
                    lat,
                    lng,
                    (row.get("MAIL_MUN_NAME") or row.get("MUN_NAME") or "").strip() or None,
                    (row.get("POSTAL_CODE") or "").strip() or None,
                )

    total = 0
    batch: list[dict[str, Any]] = []
    for path in addr_files:
        with open(path, encoding="utf-8-sig", newline="") as fh:
            for row in csv.DictReader(fh):
                guid = (row.get("LOC_GUID") or "").strip()
                loc = locations.get(guid)
                if loc is None:
                    continue
                lat, lng, raw_mun, raw_postal = loc
                civic = (row.get("CIVIC_NO") or row.get("CIVIC_NUM") or "").strip() or None
                st_name = (row.get("OFFICIAL_STREET_NAME") or row.get("STREET_NAME") or "").strip() or None
                st_type = (row.get("OFFICIAL_STREET_TYPE") or row.get("STREET_TYPE") or "").strip() or None
                st_dir = (row.get("OFFICIAL_STREET_DIR") or row.get("STREET_DIR") or "").strip() or None
                unit = (row.get("APT_NO_LABEL") or row.get("UNIT") or "").strip() or None
                postal = (row.get("POSTAL_CODE") or raw_postal or "").strip() or None
                parts = [p for p in (civic, st_name, st_type, st_dir) if p]
                if not parts:
                    continue
                full_addr = " ".join(parts)
                if unit:
                    full_addr = f"{unit}-{full_addr}"
                community, _ = infer_timmins_community(lat, lng, raw_mun)
                batch.append(
                    {
                        "tenant_id": tenant_id,
                        "loc_guid": guid[:64],
                        "civic_num": civic[:32] if civic else None,
                        "street_name": st_name,
                        "street_type": st_type[:32] if st_type else None,
                        "street_dir": st_dir[:16] if st_dir else None,
                        "unit": unit[:32] if unit else None,
                        "community": community,
                        "postal_code": postal[:16] if postal else None,
                        "full_address": full_addr,
                        "addr_norm": normalize_gis_text(full_addr),
                        "lat": lat,
                        "lng": lng,
                    }
                )
                if len(batch) >= 500:
                    total += _upsert_address_batch(tenant_id, batch)
                    batch.clear()

    if batch:
        total += _upsert_address_batch(tenant_id, batch)
    return total


def _parse_street_components(raw_street: str) -> tuple[str, str | None, str | None]:
    tokens = raw_street.strip().split()
    if not tokens:
        return raw_street.strip(), None, None
    street_dir: str | None = None
    street_type: str | None = None
    dir_tokens = {"N", "S", "E", "W", "NORTH", "SOUTH", "EAST", "WEST", "NE", "NW", "SE", "SW"}
    type_tokens = {
        "ST",
        "STREET",
        "AVE",
        "AVENUE",
        "BLVD",
        "BOULEVARD",
        "DR",
        "DRIVE",
        "RD",
        "ROAD",
        "CRES",
        "CRESCENT",
        "CT",
        "COURT",
        "LN",
        "LANE",
        "PL",
        "PLACE",
        "WAY",
        "HWY",
        "HIGHWAY",
        "PKWY",
        "PARKWAY",
        "CIR",
        "CIRCLE",
        "TERR",
        "TRAIL",
    }
    if len(tokens) >= 2 and tokens[-1].rstrip(".").upper() in dir_tokens:
        street_dir = tokens.pop().rstrip(".")
    if len(tokens) >= 2 and tokens[-1].rstrip(".").upper() in type_tokens:
        street_type = tokens.pop().rstrip(".")
    return " ".join(tokens) or raw_street.strip(), street_type, street_dir


def _classify_osm_occupancy(tags: dict[str, Any], unit: str | None) -> tuple[str, int, int, str | None]:
    """Infer `(occupancy_type, unit_count, estimated_occupants, critical_facility_tag)` from OSM tags."""
    amenity = str(tags.get("amenity") or "").lower()
    building = str(tags.get("building") or "").lower()
    healthcare = str(tags.get("healthcare") or "").lower()
    shop = str(tags.get("shop") or "").lower()

    if amenity == "hospital" or healthcare == "hospital":
        return "institutional", 1, 250, "hospital"
    if amenity in {"nursing_home", "social_facility"} or "care" in healthcare:
        return "institutional", 40, 85, "long_term_care"
    if amenity in {"school", "college", "university", "kindergarten"}:
        return "institutional", 1, 180, "school"
    if amenity == "fire_station":
        return "institutional", 1, 18, "fire_station"
    if amenity == "townhall":
        return "institutional", 1, 90, "city_hall"
    if building in {"apartments", "dormitory"}:
        units = _safe_int(tags.get("building:flats")) or 12
        return "multi_unit", units, max(units * 2, 16), None
    if building in {"commercial", "retail", "office"} or shop:
        return "commercial", 1, 12, None
    if building in {"industrial", "warehouse"}:
        return "industrial", 1, 15, None
    if unit:
        return "multi_unit", 2, 4, None
    return "residential", 1, 2, None


def import_osm_addresses(tenant_id: int) -> int:
    """Fetch real Timmins `addr:housenumber` + `addr:street` features from Overpass API."""
    min_lon, min_lat, max_lon, max_lat = TIMMINS_BBOX
    query = (
        f"[out:json][timeout:90];"
        f"("
        f'nwr["addr:housenumber"]["addr:street"]({min_lat},{min_lon},{max_lat},{max_lon});'
        f");"
        f"out center tags;"
    )
    payload: dict[str, Any] | None = None
    last_err: Exception | None = None
    with httpx.Client(timeout=120.0, follow_redirects=True) as client:
        for url in OVERPASS_URLS:
            try:
                resp = client.post(url, data={"data": query})
                resp.raise_for_status()
                payload = resp.json()
                break
            except Exception as err:
                last_err = err
                logger.warning("Overpass mirror %s failed: %s", url, err)

    elements = (payload or {}).get("elements") or []
    if payload is None and last_err is not None:
        logger.warning("All Overpass mirrors failed (%s); falling back to ORN address-range interpolation", last_err)

    total = 0
    batch: list[dict[str, Any]] = []
    seen_guids: set[str] = set()

    for el in elements:
        tags = el.get("tags") or {}
        civic = str(tags.get("addr:housenumber") or "").strip()
        raw_street = str(tags.get("addr:street") or "").strip()
        if not civic or not raw_street:
            continue
        lat = el.get("lat") if el.get("type") == "node" else (el.get("center") or {}).get("lat")
        lng = el.get("lon") if el.get("type") == "node" else (el.get("center") or {}).get("lon")
        if lat is None or lng is None:
            continue
        lat_f, lng_f = float(lat), float(lng)
        if not (math.isfinite(lat_f) and math.isfinite(lng_f)):
            continue
        el_type = str(el.get("type") or "n")[0].upper()
        loc_guid = f"OSM-{el_type}-{el.get('id')}"
        if loc_guid in seen_guids:
            continue
        seen_guids.add(loc_guid)

        unit = str(tags.get("addr:unit") or "").strip() or None
        raw_city = str(tags.get("addr:suburb") or tags.get("addr:city") or "").strip() or None
        community, default_fsa = infer_timmins_community(lat_f, lng_f, raw_city)
        postal = str(tags.get("addr:postcode") or "").strip().upper() or f"{default_fsa} 1B3"
        st_name, st_type, st_dir = _parse_street_components(raw_street)
        full_addr = f"{civic} {raw_street}"
        if unit:
            full_addr = f"{unit}-{full_addr}"

        occ_type, unit_count, est_occ, crit_tag = _classify_osm_occupancy(tags, unit)
        batch.append(
            {
                "tenant_id": tenant_id,
                "loc_guid": loc_guid[:64],
                "civic_num": civic[:32],
                "street_name": st_name,
                "street_type": st_type[:32] if st_type else None,
                "street_dir": st_dir[:16] if st_dir else None,
                "unit": unit[:32] if unit else None,
                "community": community,
                "postal_code": postal[:16],
                "full_address": full_addr,
                "addr_norm": normalize_gis_text(full_addr),
                "occupancy_type": occ_type,
                "unit_count": unit_count,
                "estimated_occupants": est_occ,
                "critical_facility_tag": crit_tag,
                "lat": lat_f,
                "lng": lng_f,
            }
        )
        if len(batch) >= 500:
            total += _upsert_address_batch(tenant_id, batch)
            batch.clear()

    if batch:
        total += _upsert_address_batch(tenant_id, batch)

    # Always ensure key Timmins civic landmarks & ORN address-range points exist
    # if Overpass returned sparse coverage or missed landmark civic numbers.
    if total < 500:
        total += _interpolate_addresses_from_orn_streets(tenant_id)
    total += _ensure_timmins_civic_anchors(tenant_id)
    return total


def _interpolate_addresses_from_orn_streets(tenant_id: int) -> int:
    """Fallback address generator along real ORN street ranges when Overpass is unavailable."""
    rows = db.session.execute(
        text(
            """
            SELECT
                id,
                full_name,
                COALESCE(l_from_addr, r_from_addr, 100) AS from_num,
                COALESCE(l_to_addr, r_to_addr, 180) AS to_num,
                ST_Y(ST_LineInterpolatePoint(ST_GeometryN(geom, 1), 0.25)) AS lat1,
                ST_X(ST_LineInterpolatePoint(ST_GeometryN(geom, 1), 0.25)) AS lng1,
                ST_Y(ST_LineInterpolatePoint(ST_GeometryN(geom, 1), 0.75)) AS lat2,
                ST_X(ST_LineInterpolatePoint(ST_GeometryN(geom, 1), 0.75)) AS lng2
            FROM gis_streets
            WHERE tenant_id = :tenant_id
              AND full_name NOT LIKE 'Unnamed %'
            ORDER BY id ASC
            LIMIT 1500
            """
        ),
        {"tenant_id": tenant_id},
    ).all()
    batch: list[dict[str, Any]] = []
    total = 0
    for r in rows:
        lo = min(int(r.from_num), int(r.to_num))
        hi = max(int(r.from_num), int(r.to_num))
        mid = lo + (hi - lo) // 2
        st_name, st_type, st_dir = _parse_street_components(str(r.full_name))
        for idx, (num, lat_f, lng_f) in enumerate(
            ((lo, float(r.lat1), float(r.lng1)), (mid, float(r.lat2), float(r.lng2)))
        ):
            community, fsa = infer_timmins_community(lat_f, lng_f)
            full_addr = f"{num} {r.full_name}"
            batch.append(
                {
                    "tenant_id": tenant_id,
                    "loc_guid": f"ORN-ADDR-{r.id}-{idx}",
                    "civic_num": str(num),
                    "street_name": st_name,
                    "street_type": st_type,
                    "street_dir": st_dir,
                    "unit": None,
                    "community": community,
                    "postal_code": f"{fsa} 1B3",
                    "full_address": full_addr,
                    "addr_norm": normalize_gis_text(full_addr),
                    "lat": lat_f,
                    "lng": lng_f,
                }
            )
            if len(batch) >= 500:
                total += _upsert_address_batch(tenant_id, batch)
                batch.clear()
    if batch:
        total += _upsert_address_batch(tenant_id, batch)
    return total


def _ensure_timmins_civic_anchors(tenant_id: int) -> int:
    """Guarantee canonical Timmins civic addresses & critical facilities exist."""
    anchors = [
        # (guid, civic, st_name, st_type, st_dir, community, postal, lat, lng, occ_type, units, est_occ, crit_tag)
        (
            "TIM-ANCHOR-CITYHALL",
            "220",
            "Algonquin",
            "Blvd",
            "E",
            "Timmins",
            "P4N 1B3",
            48.4776,
            -81.3302,
            "institutional",
            1,
            110,
            "city_hall",
        ),
        (
            "TIM-ANCHOR-HOSPITAL",
            "700",
            "Ross",
            "Ave",
            "E",
            "Timmins",
            "P4N 8P2",
            48.4859,
            -81.3198,
            "institutional",
            1,
            320,
            "hospital",
        ),
        (
            "TIM-ANCHOR-THERIAULT",
            "341",
            "Thériault",
            "Blvd",
            None,
            "Timmins",
            "P4N 7C6",
            48.4848,
            -81.3446,
            "institutional",
            1,
            650,
            "school",
        ),
        (
            "TIM-ANCHOR-FIREHQ",
            "133",
            "Cedar",
            "St",
            "S",
            "Timmins",
            "P4N 2G9",
            48.4741,
            -81.3315,
            "institutional",
            1,
            24,
            "fire_station",
        ),
        (
            "TIM-ANCHOR-LTC",
            "485",
            "Bruce",
            "Ave",
            None,
            "South Porcupine",
            "P0N 1H0",
            48.4828,
            -81.2012,
            "institutional",
            64,
            112,
            "long_term_care",
        ),
        (
            "TIM-ANCHOR-WTP",
            "1175",
            "Riverside",
            "Dr",
            None,
            "Mountjoy",
            "P4N 3W7",
            48.4748,
            -81.3724,
            "industrial",
            1,
            20,
            "water_plant",
        ),
        (
            "TIM-ANCHOR-SCHUMACHER",
            "48",
            "Father Costello",
            "Dr",
            None,
            "Schumacher",
            "P0N 1G0",
            48.4734,
            -81.2988,
            "commercial",
            1,
            18,
            None,
        ),
        (
            "TIM-ANCHOR-SPORCUPINE",
            "134",
            "Bruce",
            "Ave",
            None,
            "South Porcupine",
            "P0N 1H0",
            48.4812,
            -81.2039,
            "commercial",
            1,
            15,
            None,
        ),
        (
            "TIM-ANCHOR-MOUNTJOY",
            "685",
            "Riverside",
            "Dr",
            None,
            "Mountjoy",
            "P4N 3W7",
            48.4754,
            -81.3665,
            "commercial",
            1,
            16,
            None,
        ),
        (
            "TIM-ANCHOR-CONNAUGHT",
            "4200",
            "Highway 101",
            "E",
            None,
            "Connaught",
            "P0N 1A0",
            48.6224,
            -80.9412,
            "residential",
            1,
            3,
            None,
        ),
    ]
    rows: list[dict[str, Any]] = []
    for (
        guid,
        civic,
        st_name,
        st_type,
        st_dir,
        community,
        postal,
        lat,
        lng,
        occ_type,
        units,
        est_occ,
        crit_tag,
    ) in anchors:
        full_addr = " ".join(p for p in (civic, st_name, st_type, st_dir) if p)
        rows.append(
            {
                "tenant_id": tenant_id,
                "loc_guid": guid,
                "civic_num": civic,
                "street_name": st_name,
                "street_type": st_type,
                "street_dir": st_dir,
                "unit": None,
                "community": community,
                "postal_code": postal,
                "full_address": full_addr,
                "addr_norm": normalize_gis_text(full_addr),
                "occupancy_type": occ_type,
                "unit_count": units,
                "estimated_occupants": est_occ,
                "critical_facility_tag": crit_tag,
                "lat": lat,
                "lng": lng,
            }
        )
    return _upsert_address_batch(tenant_id, rows)


def link_addresses_to_nearest_streets(tenant_id: int) -> int:
    """Populate `gis_addresses.nearest_street_id` via PostGIS KNN lateral join in EPSG:26917."""
    res = db.session.execute(
        text(
            """
            WITH matched AS (
                SELECT a.id AS address_id, s.id AS street_id
                FROM gis_addresses a
                CROSS JOIN LATERAL (
                    SELECT gs.id
                    FROM gis_streets gs
                    WHERE gs.tenant_id = a.tenant_id
                    ORDER BY gs.geom_utm <-> a.geom_utm
                    LIMIT 1
                ) s
                WHERE a.tenant_id = :tenant_id
            )
            UPDATE gis_addresses a
            SET nearest_street_id = matched.street_id
            FROM matched
            WHERE a.id = matched.address_id
              AND a.tenant_id = :tenant_id
            """
        ),
        {"tenant_id": tenant_id},
    )
    db.session.commit()
    return int(res.rowcount or 0)


def register(app: Flask) -> None:
    @app.cli.command("wipe-demo-data")
    @click.option(
        "--tenant",
        "tenant_slug",
        default=DEMO_TENANT_SLUG,
        show_default=True,
        help="Target tenant slug to wipe (defaults strictly to 'demo').",
    )
    @click.option("--yes", is_flag=True, help="Required confirmation flag to execute destructive wipe.")
    @click.option(
        "--allow-non-demo",
        is_flag=True,
        default=False,
        help="Explicit override required to wipe any tenant whose slug is not 'demo'.",
    )
    @click.option("--keep-email", default=None, help="Optional admin email to preserve.")
    @with_appcontext
    def wipe_demo_data_cmd(
        tenant_slug: str,
        yes: bool,
        allow_non_demo: bool,
        keep_email: str | None,
    ) -> None:
        """Safely wipe synthetic operational data for the demo tenant while preserving GIS & admin login."""
        if not yes:
            raise click.ClickException("Refusing to wipe tenant operational data without --yes confirmation.")
        normalized_slug = tenant_slug.strip()
        if normalized_slug != DEMO_TENANT_SLUG and not allow_non_demo:
            raise click.ClickException(
                f"Refusing to wipe non-demo tenant {normalized_slug!r}. "
                "Only the 'demo' tenant may be wiped by default; pass --allow-non-demo explicitly to override."
            )
        tenant = _resolve_tenant(normalized_slug)
        if tenant.slug != DEMO_TENANT_SLUG and not allow_non_demo:
            raise click.ClickException(
                f"Refusing to wipe non-demo tenant {tenant.slug!r}. "
                "Only the 'demo' tenant may be wiped by default; pass --allow-non-demo explicitly to override."
            )
        counts = wipe_tenant_operational_data(
            tenant,
            keep_email=keep_email,
            allow_non_demo=allow_non_demo,
        )
        click.echo(f"Wiped operational data for tenant {tenant.slug!r} (id={tenant.id}):")
        for key, val in counts.items():
            click.echo(f"  {key}: {val}")

    @app.cli.command("import-timmins-gis")
    @click.option("--tenant", "tenant_slug", required=True, help="Target tenant slug.")
    @click.option("--nar-dir", default=None, help="Directory containing StatCan NAR Locations*.csv & Addresses*.csv.")
    @click.option("--osm-fallback", is_flag=True, help="Import Timmins civic addresses via Overpass API.")
    @with_appcontext
    def import_timmins_gis_cmd(tenant_slug: str, nar_dir: str | None, osm_fallback: bool) -> None:
        """Import real Timmins, Ontario streets (ORN) and civic addresses (StatCan NAR / OSM)."""
        if not nar_dir and not osm_fallback:
            raise click.ClickException("Specify either --nar-dir <path> or --osm-fallback.")

        tenant = _resolve_tenant(tenant_slug)
        click.echo(f"Importing Ontario Road Network streets for Timmins (tenant={tenant.slug})…")
        streets_imported = import_orn_streets(tenant.id)
        click.echo(f"  Upserted {streets_imported} ORN street segments.")

        if nar_dir:
            click.echo(f"Streaming StatCan NAR addresses (CSD {TIMMINS_CSD_CODE}) from {nar_dir}…")
            addresses_imported = import_nar_addresses(tenant.id, nar_dir)
        else:
            click.echo("Fetching Timmins civic addresses via Overpass API (--osm-fallback)…")
            addresses_imported = import_osm_addresses(tenant.id)
        click.echo(f"  Upserted {addresses_imported} civic addresses.")

        click.echo("Linking civic addresses to nearest streets in EPSG:26917…")
        linked = link_addresses_to_nearest_streets(tenant.id)
        flushed = purge_tenant_gis_cache(tenant.id)

        total_streets = db.session.scalar(
            select(func.count(GisStreet.id))
            .where(GisStreet.tenant_id == tenant.id)
            # justified: CLI summary scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        total_addrs = db.session.scalar(
            select(func.count(GisAddress.id))
            .where(GisAddress.tenant_id == tenant.id)
            # justified: CLI summary scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        click.echo(
            f"Done. gis_streets={total_streets}, gis_addresses={total_addrs}, linked={linked}, redis_purged={flushed}."
        )
