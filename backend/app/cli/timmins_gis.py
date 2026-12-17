"""CLI commands for wiping synthetic demo data and importing real Timmins, ON GIS data.

Commands:
    flask --app app.wsgi wipe-demo-data --tenant demo --yes
    flask --app app.wsgi import-timmins-gis --tenant <slug> [--nar-dir <path> | --nar-zip <path> | --osm-fallback]
"""

from __future__ import annotations

import csv
import fnmatch
import glob
import io
import json
import logging
import math
import os
import zipfile
from typing import Any, TextIO

import click
import httpx
from flask import Flask, current_app, has_app_context
from flask.cli import with_appcontext
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.orm.attributes import flag_modified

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
from app.services.auth import hash_password
from app.services.gis import normalize_gis_text, purge_tenant_gis_cache
from app.utils.uids import generate_user_uid

logger = logging.getLogger(__name__)

# Only the public `/try-demo` sandbox tenant may be wiped by default.
DEMO_TENANT_SLUG = "demo"
DEMO_ADMIN_EMAIL = "admin@demo.citywater.io"
DEMO_ADMIN_PASSWORD = "DemoPassword123!"

# Timmins, Ontario (StatCan CSD 3556027) bounding box & community centroids
TIMMINS_CSD_CODE = "3556027"
TIMMINS_BBOX = (-81.75, 48.20, -80.85, 48.75)  # (min_lon, min_lat, max_lon, max_lat)
TIMMINS_URBAN_BBOX = (-81.45, 48.43, -81.10, 48.55)  # Dense urban core (Mountjoy -> Porcupine)

# Non-habitable / accessory OSM building values excluded from synthesized residential addresses
_SKIP_BUILDING_TYPES = frozenset(
    {
        "garage",
        "garages",
        "shed",
        "carport",
        "roof",
        "greenhouse",
        "ruins",
        "kiosk",
        "toilets",
        "bridge",
        "silo",
        "bunker",
    }
)

ORN_QUERY_URL = (
    "https://services1.arcgis.com/TJH5KDher0W13Kgo/arcgis/rest/services/"
    "Ontario_Road_Network_Composite_Service/FeatureServer/5/query"
)
OVERPASS_URLS = (
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
)
GIS_HTTP_HEADERS = {
    "User-Agent": "CityWater-GIS-Importer/1.0 (+https://citywater.ca)",
    "Accept": "application/json",
}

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
    settings_obj = current_app.config.get("SETTINGS") if has_app_context() else None
    demo_slug = getattr(settings_obj, "demo_tenant_slug", DEMO_TENANT_SLUG) or DEMO_TENANT_SLUG
    demo_admin_email = (getattr(settings_obj, "demo_admin_email", DEMO_ADMIN_EMAIL) or DEMO_ADMIN_EMAIL).strip().lower()
    is_demo_tenant = tenant.slug == demo_slug

    if not is_demo_tenant:
        if allow_non_demo is None:
            env = getattr(settings_obj, "environment", "") if settings_obj else ""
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
    if admin_role_id is None and is_demo_tenant:
        admin_role = Role(tenant_id=tid, code="admin", name="Administrator")
        db.session.add(admin_role)
        db.session.flush()
        admin_role_id = admin_role.id

    keep_user_id: int | None = None
    target_email = keep_email.strip().lower() if keep_email else (demo_admin_email if is_demo_tenant else None)
    if target_email:
        keep_user_id = db.session.scalar(
            select(User.id)
            .where(User.tenant_id == tid, User.email == target_email)
            # justified: CLI wipe scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True, include_deleted=True)
        )
    if keep_user_id is None and not is_demo_tenant and admin_role_id is not None:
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
    elif is_demo_tenant:
        del_users_subq = select(User.id).where(User.tenant_id == tid)
        _del("user_role", delete(UserRole).where(UserRole.user_id.in_(del_users_subq)))
        _del("user", delete(User).where(User.tenant_id == tid))
    else:
        counts["user_role"] = 0
        counts["user"] = 0

    if is_demo_tenant:
        demo_user = db.session.scalar(
            select(User)
            .where(User.tenant_id == tid, User.email == demo_admin_email)
            # justified: CLI wipe restores canonical demo admin scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True, include_deleted=True)
        )
        if demo_user is None:
            demo_user = User(
                tenant_id=tid,
                user_uid=generate_user_uid(),
                email=demo_admin_email,
                password_hash=hash_password(DEMO_ADMIN_PASSWORD),
                full_name="Timmins Demo Admin",
                is_active=True,
                deleted_at=None,
            )
            db.session.add(demo_user)
            db.session.flush()
        else:
            demo_user.full_name = "Timmins Demo Admin"
            demo_user.is_active = True
            demo_user.deleted_at = None
            demo_user.password_hash = hash_password(DEMO_ADMIN_PASSWORD)
        if admin_role_id is not None:
            has_admin_role = db.session.scalar(
                select(UserRole.user_id)
                .where(UserRole.user_id == demo_user.id, UserRole.role_id == admin_role_id)
                # justified: CLI wipe verifies admin role attachment scoped to target demo user
                .execution_options(skip_tenant_filter=True)
            )
            if has_admin_role is None:
                db.session.add(UserRole(user_id=demo_user.id, role_id=admin_role_id))

    _del("audit_log", delete(AuditLog).where(AuditLog.tenant_id == tid))
    _del("tenant_sequence", delete(TenantSequence).where(TenantSequence.tenant_id == tid))

    # Clear any tenant-level overrides/CBA config so simulator starts clean.
    settings = dict(tenant.settings or {})
    if is_demo_tenant:
        merged_demo_settings: dict = {
            k: settings[k]
            for k in ("cba_rules", "scada_webhook_secret", "scada_auto_intake")
            if k in settings
        }
        merged_demo_settings["citizen_portal_enabled"] = True
        merged_demo_settings.pop("logo_url", None)
        tenant.settings = merged_demo_settings
    else:
        settings.pop("asset_class_overrides", None)
        settings.pop("cba_rules", None)
        tenant.settings = settings
    flag_modified(tenant, "settings")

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


def split_bbox_quadrants(
    bbox: tuple[float, float, float, float],
) -> list[tuple[float, float, float, float]]:
    """Split `(min_lon, min_lat, max_lon, max_lat)` into a 2x2 grid of 4 quadrants (SW, SE, NW, NE)."""
    min_lon, min_lat, max_lon, max_lat = bbox
    mid_lon = (min_lon + max_lon) / 2.0
    mid_lat = (min_lat + max_lat) / 2.0
    return [
        (min_lon, min_lat, mid_lon, mid_lat),
        (mid_lon, min_lat, max_lon, mid_lat),
        (min_lon, mid_lat, mid_lon, max_lat),
        (mid_lon, mid_lat, max_lon, max_lat),
    ]


def import_orn_streets(
    tenant_id: int,
    *,
    page_size: int = 1000,
    bbox: tuple[float, float, float, float] = TIMMINS_BBOX,
) -> int:
    """Paginate Ontario Road Network Composite FeatureServer across 4 Timmins quadrants.

    Uses `orderByFields=OBJECTID ASC` (Layer 5's `objectIdField`) and dynamic pagination
    (`resultOffset += len(features)`), looping until `len(features) == 0` (respecting both
    top-level and `properties.exceededTransferLimit`) and deduplicating across quadrant
    overlaps by `source_id` (`OGF_ID` / `ROAD_NET_ELEMENT_ID` / `OBJECTID`).
    """
    quadrants = split_bbox_quadrants(bbox)
    seen_source_ids: set[str] = set()
    total_upserted = 0

    with httpx.Client(timeout=60.0, follow_redirects=True, headers=GIS_HTTP_HEADERS) as client:
        for q_idx, (q_min_lon, q_min_lat, q_max_lon, q_max_lat) in enumerate(quadrants, start=1):
            geom_filter = f"{q_min_lon},{q_min_lat},{q_max_lon},{q_max_lat}"
            offset = 0
            quadrant_rows = 0
            while True:
                params = {
                    "where": "1=1",
                    "geometry": geom_filter,
                    "geometryType": "esriGeometryEnvelope",
                    "inSR": "4326",
                    "spatialRel": "esriSpatialRelIntersects",
                    "outFields": "*",
                    "outSR": "4326",
                    "orderByFields": "OBJECTID ASC",
                    "f": "geojson",
                    "resultOffset": str(offset),
                    "resultRecordCount": str(page_size),
                }
                resp = client.get(ORN_QUERY_URL, params=params)
                resp.raise_for_status()
                payload = resp.json()
                if isinstance(payload, dict) and payload.get("error"):
                    raise RuntimeError(f"ORN ArcGIS query error on quadrant {q_idx}/4: {payload['error']}")
                features = payload.get("features") or []
                if len(features) == 0:
                    break

                batch: list[dict[str, Any]] = []
                for feat in features:
                    props = feat.get("properties") or {}
                    geom = _to_multilinestring_geojson(feat.get("geometry") or {})
                    if geom is None:
                        continue
                    raw_source_id = (
                        props.get("OGF_ID")
                        or props.get("ROAD_NET_ELEMENT_ID")
                        or props.get("OBJECTID")
                        or feat.get("id")
                    )
                    if raw_source_id is None:
                        continue
                    source_id = f"ORN-{raw_source_id}"
                    if source_id in seen_source_ids:
                        continue
                    seen_source_ids.add(source_id)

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
                            "source_id": source_id,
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
                        upserted = _upsert_street_batch(tenant_id, batch)
                        total_upserted += upserted
                        quadrant_rows += upserted
                        batch.clear()

                if batch:
                    upserted = _upsert_street_batch(tenant_id, batch)
                    total_upserted += upserted
                    quadrant_rows += upserted

                offset += len(features)
                payload_props = payload.get("properties")
                exceeded = bool(
                    payload.get("exceededTransferLimit")
                    or (isinstance(payload_props, dict) and payload_props.get("exceededTransferLimit"))
                )
                if not (exceeded or len(features) >= page_size):
                    break

            logger.info(
                "ORN quadrant %d/4 imported %d unique street segments (running total=%d)",
                q_idx,
                quadrant_rows,
                total_upserted,
            )

    final_street_count = (
        db.session.scalar(
            select(func.count(GisStreet.id))
            .where(GisStreet.tenant_id == tenant_id)
            # justified: CLI street import summary scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        or 0
    )
    logger.info(
        "Completed ORN street import for tenant_id=%d: upserted=%d, total_gis_streets=%d",
        tenant_id,
        total_upserted,
        final_street_count,
    )
    return total_upserted


def _classify_nar_occupancy(unit_count: int, bu_use: str | None) -> tuple[str, int, int, str | None]:
    """Infer `(occupancy_type, unit_count, estimated_occupants, critical_facility_tag)` for NAR records."""
    units = max(1, int(unit_count))
    if units > 1:
        return "multi_unit", units, max(units * 2, 4), None
    use_norm = (bu_use or "").strip().lower()
    if "commercial" in use_norm or use_norm == "2":
        return "commercial", 1, 10, None
    if "industrial" in use_norm or use_norm == "3":
        return "industrial", 1, 12, None
    if "institutional" in use_norm or use_norm == "4":
        return "institutional", 1, 50, None
    return "residential", 1, 2, None


def _read_nar_locations_stream(
    stream: TextIO,
    locations: dict[str, tuple[float, float, str | None, str | None]],
) -> None:
    """Stream one StatCan NAR `Locations*.csv` file and retain Timmins (CSD 3556027) coordinates."""
    for row in csv.DictReader(stream):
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


def _read_nar_addresses_stream(
    stream: TextIO,
    locations: dict[str, tuple[float, float, str | None, str | None]],
    aggregated: dict[str, dict[str, Any]],
) -> None:
    """Stream one StatCan NAR `Addresses*.csv` file, joining on `LOC_GUID` and aggregating multi-unit buildings."""
    for row in csv.DictReader(stream):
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
        bu_use = (row.get("BU_USE") or row.get("BUILDING_USE") or "").strip() or None
        parts = [p for p in (civic, st_name, st_type, st_dir) if p]
        if not parts:
            continue
        base_addr = " ".join(parts)
        loc_guid = guid[:64]

        existing = aggregated.get(loc_guid)
        if existing is None:
            community, _ = infer_timmins_community(lat, lng, raw_mun)
            units_seen: set[str] = {unit} if unit else set()
            aggregated[loc_guid] = {
                "loc_guid": loc_guid,
                "civic_num": civic[:32] if civic else None,
                "street_name": st_name,
                "street_type": st_type[:32] if st_type else None,
                "street_dir": st_dir[:16] if st_dir else None,
                "unit": unit[:32] if unit else None,
                "units_seen": units_seen,
                "row_count": 1,
                "base_addr": base_addr,
                "community": community,
                "postal_code": postal[:16] if postal else None,
                "bu_use": bu_use,
                "lat": lat,
                "lng": lng,
            }
        else:
            existing["row_count"] += 1
            if unit:
                existing["units_seen"].add(unit)
            if not existing["postal_code"] and postal:
                existing["postal_code"] = postal[:16]
            if not existing["bu_use"] and bu_use:
                existing["bu_use"] = bu_use


def _upsert_aggregated_nar_addresses(tenant_id: int, aggregated: dict[str, dict[str, Any]]) -> int:
    """Bulk-upsert 100% of deduplicated/aggregated NAR Timmins addresses with zero row limit."""
    total = 0
    batch: list[dict[str, Any]] = []
    for entry in aggregated.values():
        unit_count = max(len(entry["units_seen"]), int(entry["row_count"]))
        single_unit = entry["unit"] if unit_count == 1 else None
        full_addr = f"{single_unit}-{entry['base_addr']}" if single_unit else entry["base_addr"]
        occ_type, final_units, est_occ, crit_tag = _classify_nar_occupancy(unit_count, entry["bu_use"])
        batch.append(
            {
                "tenant_id": tenant_id,
                "loc_guid": entry["loc_guid"],
                "civic_num": entry["civic_num"],
                "street_name": entry["street_name"],
                "street_type": entry["street_type"],
                "street_dir": entry["street_dir"],
                "unit": single_unit,
                "community": entry["community"],
                "postal_code": entry["postal_code"],
                "full_address": full_addr,
                "addr_norm": normalize_gis_text(full_addr),
                "occupancy_type": occ_type,
                "unit_count": final_units,
                "estimated_occupants": est_occ,
                "critical_facility_tag": crit_tag,
                "lat": entry["lat"],
                "lng": entry["lng"],
            }
        )
        if len(batch) >= 500:
            total += _upsert_address_batch(tenant_id, batch)
            batch.clear()

    if batch:
        total += _upsert_address_batch(tenant_id, batch)
    return total


def _is_safe_zip_csv_member(member_name: str) -> bool:
    """Validate a zip member path in memory (rejects absolute paths, `..` traversal, and macOS metadata)."""
    if not member_name or member_name.startswith(("/", "\\")):
        return False
    normalized = member_name.replace("\\", "/")
    parts = [p for p in normalized.split("/") if p]
    if not parts or any(part == ".." for part in parts):
        return False
    if parts[0] == "__MACOSX":
        return False
    base = parts[-1]
    if base.startswith("._"):
        return False
    return base.lower().endswith(".csv")


def import_nar_addresses(tenant_id: int, nar_dir: str) -> int:
    """Stream StatCan NAR Locations*.csv + Addresses*.csv filtered to CSD 3556027."""
    loc_files = sorted(glob.glob(os.path.join(nar_dir, "Locations*.csv")))
    addr_files = sorted(glob.glob(os.path.join(nar_dir, "Addresses*.csv")))
    if not loc_files or not addr_files:
        raise click.ClickException(f"No Locations*.csv / Addresses*.csv found in {nar_dir!r}.")

    locations: dict[str, tuple[float, float, str | None, str | None]] = {}
    for path in loc_files:
        with open(path, encoding="utf-8-sig", newline="") as fh:
            _read_nar_locations_stream(fh, locations)

    aggregated: dict[str, dict[str, Any]] = {}
    for path in addr_files:
        with open(path, encoding="utf-8-sig", newline="") as fh:
            _read_nar_addresses_stream(fh, locations, aggregated)

    return _upsert_aggregated_nar_addresses(tenant_id, aggregated)


def import_nar_zip(tenant_id: int, nar_zip: str) -> int:
    """Stream StatCan NAR Locations*.csv + Addresses*.csv directly from a .zip archive in memory.

    Safe against zip-slip: validates member paths and never extracts files to disk.
    """
    if not os.path.isfile(nar_zip):
        raise click.ClickException(f"NAR zip archive not found: {nar_zip!r}.")

    with zipfile.ZipFile(nar_zip, "r") as zf:
        loc_members: list[zipfile.ZipInfo] = []
        addr_members: list[zipfile.ZipInfo] = []
        for info in sorted(zf.infolist(), key=lambda item: item.filename):
            if info.is_dir():
                continue
            if not _is_safe_zip_csv_member(info.filename):
                continue
            base = os.path.basename(info.filename.replace("\\", "/"))
            base_lower = base.lower()
            if fnmatch.fnmatch(base_lower, "locations*.csv"):
                loc_members.append(info)
            elif fnmatch.fnmatch(base_lower, "addresses*.csv"):
                addr_members.append(info)

        if not loc_members or not addr_members:
            raise click.ClickException(f"No Locations*.csv / Addresses*.csv found in zip archive {nar_zip!r}.")

        locations: dict[str, tuple[float, float, str | None, str | None]] = {}
        for info in loc_members:
            with zf.open(info, "r") as raw, io.TextIOWrapper(raw, encoding="utf-8-sig", newline="") as stream:
                _read_nar_locations_stream(stream, locations)

        aggregated: dict[str, dict[str, Any]] = {}
        for info in addr_members:
            with zf.open(info, "r") as raw, io.TextIOWrapper(raw, encoding="utf-8-sig", newline="") as stream:
                _read_nar_addresses_stream(stream, locations, aggregated)

    return _upsert_aggregated_nar_addresses(tenant_id, aggregated)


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


_METERS_PER_DEG_LAT = 111_320.0


def project_point_onto_polyline(
    lon: float,
    lat: float,
    coords: list[tuple[float, float]],
) -> tuple[float, float, int]:
    """Project `(lon, lat)` onto a WGS84 polyline.

    Returns `(fraction, distance_m, side)` where:
    - `fraction` is in `[0.0, 1.0]` along the polyline length
    - `distance_m` is the perpendicular distance in meters
    - `side` is `+1` (left of directed polyline) or `-1` (right)
    """
    if len(coords) < 2:
        return 0.0, float("inf"), 1

    m_per_lon = max(_METERS_PER_DEG_LAT * math.cos(math.radians(lat)), 1.0)
    pts = [((c[0] - lon) * m_per_lon, (c[1] - lat) * _METERS_PER_DEG_LAT) for c in coords]

    seg_lens: list[float] = []
    total_len = 0.0
    for idx in range(len(pts) - 1):
        sl = math.hypot(pts[idx + 1][0] - pts[idx][0], pts[idx + 1][1] - pts[idx][1])
        seg_lens.append(sl)
        total_len += sl

    if total_len <= 1e-9:
        ax, ay = pts[0]
        return 0.0, math.hypot(ax, ay), 1

    best_dist = float("inf")
    best_frac = 0.0
    best_side = 1
    accum = 0.0
    for idx, sl in enumerate(seg_lens):
        ax, ay = pts[idx]
        bx, by = pts[idx + 1]
        dx = bx - ax
        dy = by - ay
        if sl <= 1e-9:
            t = 0.0
            qx, qy = ax, ay
        else:
            # Point P is at origin (0, 0)
            t = max(0.0, min(1.0, (-(ax * dx + ay * dy)) / (sl * sl)))
            qx = ax + t * dx
            qy = ay + t * dy
        dist = math.hypot(qx, qy)
        if dist < best_dist:
            best_dist = dist
            best_frac = (accum + t * sl) / total_len
            # Cross product of (B - A) x (P - A) where P = (0, 0)
            cross = dx * (-ay) - dy * (-ax)
            best_side = 1 if cross >= 0.0 else -1
        accum += sl

    return max(0.0, min(1.0, best_frac)), best_dist, best_side


def synthesize_civic_number(
    fraction: float,
    side: int,
    l_from: int | None,
    l_to: int | None,
    r_from: int | None,
    r_to: int | None,
    *,
    street_id: int = 0,
) -> int:
    """Interpolate a realistic civic house number from a street's left/right address ranges.

    Falls back to the opposite side if one range is missing, or to a deterministic
    block-derived number when both ranges are null.
    """
    frac = max(0.0, min(1.0, float(fraction)))
    primary = (l_from, l_to) if side >= 0 else (r_from, r_to)
    secondary = (r_from, r_to) if side >= 0 else (l_from, l_to)

    chosen: tuple[int, int] | None = None
    for a_from, a_to in (primary, secondary):
        if a_from is not None and a_to is not None and a_from > 0 and a_to > 0:
            chosen = (int(a_from), int(a_to))
            break
        if a_from is not None and a_from > 0:
            chosen = (int(a_from), int(a_from) + 98)
            break
        if a_to is not None and a_to > 0:
            chosen = (max(1, int(a_to) - 98), int(a_to))
            break

    if chosen is not None:
        a_from, a_to = chosen
        lo, hi = min(a_from, a_to), max(a_from, a_to)
        raw = round(a_from + frac * (a_to - a_from))
        parity = a_from % 2
        if a_from % 2 == a_to % 2 and raw % 2 != parity:
            if raw + 1 <= hi:
                raw += 1
            elif raw - 1 >= lo:
                raw -= 1
        return max(1, min(hi, max(lo, raw)))

    # Block-derived fallback when street address range is null
    base_block = ((abs(int(street_id)) % 9) + 1) * 100
    step = round(frac * 48) * 2
    parity_offset = 0 if side >= 0 else 1
    return base_block + step + parity_offset


def synthesize_building_addresses(
    tenant_id: int,
    buildings: list[dict[str, Any]],
    *,
    max_street_dist_m: float = 80.0,
    min_explicit_dist_m: float = 12.0,
) -> int:
    """Synthesize civic addresses for untagged OSM `building=*` centroids near `gis_streets`.

    Each candidate dict expects `loc_guid`, `lat`, `lng`, `tags` (and optional `civic_hint`).
    Skips buildings further than `max_street_dist_m` (80 m) from any named street or within
    `min_explicit_dist_m` (12 m) of an already-imported explicit `addr:housenumber` address.
    """
    if not buildings:
        return 0

    match_sql = text(
        """
        WITH pts AS (
            SELECT
                b.idx,
                b.lat,
                b.lng,
                ST_Transform(ST_SetSRID(ST_MakePoint(b.lng, b.lat), 4326), 26917) AS geom_utm
            FROM jsonb_to_recordset(CAST(:pts_json AS jsonb))
                AS b(idx int, lat double precision, lng double precision)
        )
        SELECT
            p.idx,
            st.id AS street_id,
            st.full_name,
            st.l_from_addr,
            st.l_to_addr,
            st.r_from_addr,
            st.r_to_addr,
            st.frac,
            st.side_cross,
            EXISTS (
                SELECT 1
                FROM gis_addresses ga
                WHERE ga.tenant_id = :tenant_id
                  AND ga.loc_guid NOT LIKE 'OSM-BLDG-%'
                  AND ST_DWithin(ga.geom_utm, p.geom_utm, :min_explicit_dist_m)
            ) AS near_explicit
        FROM pts p
        JOIN LATERAL (
            SELECT
                gs.id,
                gs.full_name,
                gs.l_from_addr,
                gs.l_to_addr,
                gs.r_from_addr,
                gs.r_to_addr,
                ST_LineLocatePoint(ST_GeometryN(gs.geom_utm, 1), p.geom_utm) AS frac,
                (
                    (
                        ST_X(ST_EndPoint(ST_GeometryN(gs.geom_utm, 1)))
                        - ST_X(ST_StartPoint(ST_GeometryN(gs.geom_utm, 1)))
                    )
                    * (ST_Y(p.geom_utm) - ST_Y(ST_StartPoint(ST_GeometryN(gs.geom_utm, 1))))
                    - (
                        ST_Y(ST_EndPoint(ST_GeometryN(gs.geom_utm, 1)))
                        - ST_Y(ST_StartPoint(ST_GeometryN(gs.geom_utm, 1)))
                    )
                    * (ST_X(p.geom_utm) - ST_X(ST_StartPoint(ST_GeometryN(gs.geom_utm, 1))))
                ) AS side_cross
            FROM gis_streets gs
            WHERE gs.tenant_id = :tenant_id
              AND gs.full_name NOT LIKE 'Unnamed %'
              AND ST_NumGeometries(gs.geom_utm) >= 1
              AND ST_DWithin(gs.geom_utm, p.geom_utm, :max_street_dist_m)
            ORDER BY gs.geom_utm <-> p.geom_utm
            LIMIT 1
        ) st ON TRUE
        """
    )

    total = 0
    chunk_size = 500
    for start in range(0, len(buildings), chunk_size):
        chunk = buildings[start : start + chunk_size]
        pts_payload = [{"idx": idx, "lat": item["lat"], "lng": item["lng"]} for idx, item in enumerate(chunk)]
        matched_rows = db.session.execute(
            match_sql,
            {
                "tenant_id": tenant_id,
                "pts_json": json.dumps(pts_payload),
                "max_street_dist_m": float(max_street_dist_m),
                "min_explicit_dist_m": float(min_explicit_dist_m),
            },
        ).all()

        upsert_batch: list[dict[str, Any]] = []
        for row in matched_rows:
            if row.near_explicit:
                continue
            item = chunk[int(row.idx)]
            tags = item.get("tags") or {}
            lat_f = float(item["lat"])
            lng_f = float(item["lng"])
            side = 1 if float(row.side_cross or 0.0) >= 0.0 else -1
            civic_hint = str(item.get("civic_hint") or "").strip()
            if civic_hint:
                civic = civic_hint
            else:
                civic = str(
                    synthesize_civic_number(
                        float(row.frac or 0.0),
                        side,
                        row.l_from_addr,
                        row.l_to_addr,
                        row.r_from_addr,
                        row.r_to_addr,
                        street_id=int(row.street_id),
                    )
                )

            raw_street = str(row.full_name).strip()
            st_name, st_type, st_dir = _parse_street_components(raw_street)
            unit = str(tags.get("addr:unit") or "").strip() or None
            raw_city = str(tags.get("addr:suburb") or tags.get("addr:city") or "").strip() or None
            community, default_fsa = infer_timmins_community(lat_f, lng_f, raw_city)
            postal = str(tags.get("addr:postcode") or "").strip().upper() or f"{default_fsa} 1B3"
            full_addr = f"{civic} {raw_street}"
            if unit:
                full_addr = f"{unit}-{full_addr}"

            occ_type, unit_count, est_occ, crit_tag = _classify_osm_occupancy(tags, unit)
            upsert_batch.append(
                {
                    "tenant_id": tenant_id,
                    "loc_guid": str(item["loc_guid"])[:64],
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

        if upsert_batch:
            total += _upsert_address_batch(tenant_id, upsert_batch)

    return total


def import_osm_addresses(
    tenant_id: int,
    *,
    bbox: tuple[float, float, float, float] = TIMMINS_BBOX,
) -> int:
    """Fetch Timmins `addr:housenumber` + `building=*` features from Overpass across 4 quadrants.

    Explicitly tagged `addr:housenumber` + `addr:street` features are upserted first;
    untagged `building=*` centroids within 80 m of a `gis_streets` segment (and not
    already within 12 m of an explicit address) receive synthesized civic numbers
    interpolated from the nearest street's address range.
    """
    quadrants = split_bbox_quadrants(bbox)
    elements: list[dict[str, Any]] = []
    seen_el_keys: set[tuple[str, Any]] = set()
    any_quadrant_ok = False
    last_err: Exception | None = None

    with httpx.Client(timeout=120.0, follow_redirects=True, headers=GIS_HTTP_HEADERS) as client:
        for q_idx, (q_min_lon, q_min_lat, q_max_lon, q_max_lat) in enumerate(quadrants, start=1):
            query = (
                f"[out:json][timeout:90];"
                f"("
                f'nwr["addr:housenumber"]["addr:street"]({q_min_lat},{q_min_lon},{q_max_lat},{q_max_lon});'
                f'wr["building"]({q_min_lat},{q_min_lon},{q_max_lat},{q_max_lon});'
                f");"
                f"out center tags;"
            )
            payload: dict[str, Any] | None = None
            for url in OVERPASS_URLS:
                try:
                    resp = client.post(url, data={"data": query})
                    resp.raise_for_status()
                    payload = resp.json()
                    any_quadrant_ok = True
                    break
                except Exception as err:
                    last_err = err
                    logger.warning("Overpass mirror %s failed for quadrant %d/4: %s", url, q_idx, err)

            for el in (payload or {}).get("elements") or []:
                el_key = (str(el.get("type") or "n"), el.get("id"))
                if el_key in seen_el_keys:
                    continue
                seen_el_keys.add(el_key)
                elements.append(el)

    if not any_quadrant_ok and last_err is not None:
        logger.warning("All Overpass mirrors failed (%s); falling back to ORN address-range interpolation", last_err)

    total = 0
    explicit_batch: list[dict[str, Any]] = []
    seen_guids: set[str] = set()
    untagged_buildings: list[dict[str, Any]] = []
    seen_bldg_guids: set[str] = set()

    for el in elements:
        tags = el.get("tags") or {}
        lat = el.get("lat") if el.get("type") == "node" else (el.get("center") or {}).get("lat")
        lng = el.get("lon") if el.get("type") == "node" else (el.get("center") or {}).get("lon")
        if lat is None or lng is None:
            continue
        lat_f, lng_f = float(lat), float(lng)
        if not (math.isfinite(lat_f) and math.isfinite(lng_f)):
            continue
        el_type = str(el.get("type") or "n")[0].upper()
        el_id = el.get("id")

        civic = str(tags.get("addr:housenumber") or "").strip()
        raw_street = str(tags.get("addr:street") or "").strip()
        if civic and raw_street:
            loc_guid = f"OSM-{el_type}-{el_id}"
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
            explicit_batch.append(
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
            if len(explicit_batch) >= 500:
                total += _upsert_address_batch(tenant_id, explicit_batch)
                explicit_batch.clear()
        else:
            bldg_val = str(tags.get("building") or "").strip().lower()
            if not bldg_val or bldg_val == "no" or bldg_val in _SKIP_BUILDING_TYPES:
                continue
            bldg_guid = f"OSM-BLDG-{el_type}-{el_id}"
            if bldg_guid in seen_bldg_guids:
                continue
            seen_bldg_guids.add(bldg_guid)
            untagged_buildings.append(
                {
                    "loc_guid": bldg_guid,
                    "lat": lat_f,
                    "lng": lng_f,
                    "tags": tags,
                    "civic_hint": civic or None,
                }
            )

    if explicit_batch:
        total += _upsert_address_batch(tenant_id, explicit_batch)

    if untagged_buildings:
        synthesized = synthesize_building_addresses(tenant_id, untagged_buildings)
        logger.info(
            "Synthesized %d addresses from %d untagged OSM building footprints for tenant_id=%d",
            synthesized,
            len(untagged_buildings),
            tenant_id,
        )
        total += synthesized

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
    @click.option(
        "--nar-zip",
        default=None,
        help="Path to StatCan NAR .zip archive containing Locations*.csv & Addresses*.csv.",
    )
    @click.option("--osm-fallback", is_flag=True, help="Import Timmins civic addresses via Overpass API.")
    @with_appcontext
    def import_timmins_gis_cmd(
        tenant_slug: str,
        nar_dir: str | None,
        nar_zip: str | None,
        osm_fallback: bool,
    ) -> None:
        """Import real Timmins, Ontario streets (ORN) and civic addresses (StatCan NAR / OSM)."""
        if not nar_dir and not nar_zip and not osm_fallback:
            raise click.ClickException("Specify one of --nar-dir <path>, --nar-zip <path>, or --osm-fallback.")
        if nar_dir and nar_zip:
            raise click.ClickException("Specify only one of --nar-dir or --nar-zip.")

        tenant = _resolve_tenant(tenant_slug)
        click.echo(f"Importing Ontario Road Network streets for Timmins (tenant={tenant.slug})…")
        streets_imported = import_orn_streets(tenant.id)
        click.echo(f"  Upserted {streets_imported} ORN street segments.")

        if nar_dir:
            click.echo(f"Streaming StatCan NAR addresses (CSD {TIMMINS_CSD_CODE}) from {nar_dir}…")
            addresses_imported = import_nar_addresses(tenant.id, nar_dir)
        elif nar_zip:
            click.echo(f"Streaming StatCan NAR addresses (CSD {TIMMINS_CSD_CODE}) from zip {nar_zip}…")
            addresses_imported = import_nar_zip(tenant.id, nar_zip)
        else:
            click.echo("Fetching Timmins civic addresses & building footprints via Overpass API (--osm-fallback)…")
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
