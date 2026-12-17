"""Deterministic 12-month Northern Ontario (Timmins) municipal activity simulator.

Command:
    flask --app app.wsgi simulate-timmins-year --tenant <slug> [--seed 42] [--months 12] [--scale 1.0]

Prerequisites:
    `import-timmins-gis` and `seed-timmins-network` must have already populated
    `gis_streets`, `gis_addresses`, `gis_service_laterals`, `service_area`, and
    static utility `asset`s for the target tenant.

Simulates 12 months of realistic seasonal municipal water, sanitary sewer, and
storm drainage operations across Timmins, Ontario:
    - 20 operators across 6 crews with assigned vehicles (`TRK-401`..`TRK-420`)
      and `User.shift_profile`, plus CUPE-style Northern Ontario CBA rules in
      `tenant.settings["cba_rules"]`.
    - 6 local Timmins contractors (spring paving restoration, hydrovac, CCTV/CIPP,
      electrical/SCADA, traffic control & locates, excavation & winter thaw).
    - 12 truck-stock `MaterialPreset` items across water, sewer, and storm.
    - Winter frost-heave watermain breaks (after-hours/weekend emergency call-ins,
      811 / Ontario One Call locates & emergency overrides, MECP Cat 1/2
      `watermain_break` IncidentReports, spawned spring paving restoration WOs).
    - Spring thaw flooding & sewer backups (`sewer_backup` IncidentReports split
      across `municipal_main` and `private_lateral`, spawned CCTV follow-ups).
    - Summer/Fall NFPA 291 hydrant flow testing, valve exercising (including
      strategic seized `WAT_VLV` assets that trigger ORO blast-radius expansion),
      manhole/catch-basin/lift-station inspections, PACP CCTV surveys, and
      currently bagged hydrants with Fire Dept notification timestamps.
    - O. Reg. 170/03 chlorine residual & turbidity logs across hydrants,
      including `< 0.05 mg/L` low-residual alerts (reviewed & pending ORO review).
    - Citizen Service Requests snapped to Timmins `GisAddress` rows, daily system
      WOs, time logs, truck-stock materials, comments, PM schedules, and a
      chronological `AuditLog` trail.
"""

from __future__ import annotations

import logging
import random
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

import click
from flask import Flask, current_app, g
from flask.cli import with_appcontext
from geoalchemy2.shape import from_shape, to_shape
from shapely.geometry import Point
from sqlalchemy import func, insert, select
from sqlalchemy.orm.attributes import flag_modified

from app.cli.timmins_gis import _resolve_tenant
from app.extensions import db
from app.models import (
    Asset,
    AssetLink,
    AuditLog,
    BactiSampleChecklist,
    Comment,
    Contractor,
    Crew,
    CrewMember,
    DispatchHandoffLog,
    EntityLink,
    GisAddress,
    GisServiceLateral,
    GisStreet,
    IncidentReport,
    Inspection,
    InspectionProgram,
    MaterialPreset,
    PmRule,
    Role,
    ScadaAlarm,
    ScadaTelemetryPoint,
    Schedule,
    ServiceArea,
    ServiceRequest,
    TaskDefinition,
    Tenant,
    User,
    UserRole,
    WaterQualityReading,
    WorkOrder,
    WorkOrderAsset,
    WorkOrderMaterial,
    WorkOrderTask,
    WorkOrderTimeLog,
)
from app.schemas.incident_report import SewerBackupCreate, WatermainBreakCreate
from app.services.auth import hash_password
from app.services.cba_rules import default_cba_rules
from app.services.hydrant_flow import color_class as nfpa_color_class
from app.services.hydrant_flow import gpm_at_20psi
from app.services.incident_reports import (
    build_locate_request_packet,
    build_sewer_backup_snapshot,
    build_watermain_break_snapshot,
    next_report_number,
)
from app.services.inspection_number import next_inspection_number
from app.services.sr_number import next_sr_number
from app.services.water_quality import LOW_FREE_CHLORINE_THRESHOLD_MG_L, is_low_free_chlorine
from app.services.wo_number import next_wo_number
from app.utils.uids import generate_user_uid

logger = logging.getLogger(__name__)

TIMMINS_TZ = ZoneInfo("America/Toronto")
DEFAULT_OPERATOR_PASSWORD = "TimminsDemo2026!"

# ---------------------------------------------------------------------------
# Seasonal weighting & pure Northern Ontario helper functions (unit-testable)
# ---------------------------------------------------------------------------

SEASONAL_WEIGHTS: dict[str, dict[int, float]] = {
    "watermain_break": {
        1: 3.2,
        2: 3.0,
        3: 2.2,
        4: 1.1,
        5: 0.6,
        6: 0.4,
        7: 0.4,
        8: 0.4,
        9: 0.6,
        10: 0.9,
        11: 1.6,
        12: 2.5,
    },
    "sewer_backup": {
        1: 0.7,
        2: 0.7,
        3: 1.3,
        4: 2.8,
        5: 2.3,
        6: 1.1,
        7: 0.9,
        8: 1.0,
        9: 1.2,
        10: 1.5,
        11: 1.0,
        12: 0.8,
    },
    "storm_flooding": {
        1: 0.2,
        2: 0.2,
        3: 1.6,
        4: 3.5,
        5: 2.6,
        6: 1.2,
        7: 1.0,
        8: 0.9,
        9: 1.1,
        10: 1.3,
        11: 0.6,
        12: 0.2,
    },
    "hydrant_flow": {
        1: 0.05,
        2: 0.05,
        3: 0.1,
        4: 0.4,
        5: 1.5,
        6: 2.5,
        7: 2.8,
        8: 2.5,
        9: 1.9,
        10: 1.0,
        11: 0.15,
        12: 0.05,
    },
    "valve_exercise": {
        1: 0.1,
        2: 0.1,
        3: 0.15,
        4: 0.6,
        5: 1.4,
        6: 2.3,
        7: 2.6,
        8: 2.5,
        9: 2.1,
        10: 1.4,
        11: 0.4,
        12: 0.1,
    },
    "manhole": {
        1: 0.3,
        2: 0.3,
        3: 0.6,
        4: 1.4,
        5: 1.8,
        6: 2.0,
        7: 2.0,
        8: 1.9,
        9: 1.7,
        10: 1.5,
        11: 0.8,
        12: 0.3,
    },
    "catch_basin": {
        1: 0.15,
        2: 0.15,
        3: 0.9,
        4: 2.4,
        5: 2.4,
        6: 1.8,
        7: 1.5,
        8: 1.4,
        9: 1.6,
        10: 2.1,
        11: 0.8,
        12: 0.15,
    },
    "lift_station_round": {m: 1.0 for m in range(1, 13)},
    "cctv": {
        1: 0.2,
        2: 0.2,
        3: 0.5,
        4: 1.5,
        5: 2.1,
        6: 2.2,
        7: 2.0,
        8: 2.0,
        9: 1.9,
        10: 1.6,
        11: 0.8,
        12: 0.2,
    },
    "paving_restoration": {
        1: 0.0,
        2: 0.0,
        3: 0.0,
        4: 0.2,
        5: 2.4,
        6: 3.0,
        7: 2.5,
        8: 2.0,
        9: 1.5,
        10: 0.8,
        11: 0.0,
        12: 0.0,
    },
    "water_quality": {m: 1.0 for m in range(1, 13)},
}

NFPA_COLOR_TO_CLASS: dict[str, str] = {
    "blue": "AA",
    "green": "A",
    "orange": "B",
    "red": "C",
}

TIMMINS_CALLER_NAMES: tuple[str, ...] = (
    "Chantal Bélanger",
    "Marc-André Tremblay",
    "Brenda MacLeod",
    "Denis Roy",
    "Karen Koski",
    "Lucie Gauthier",
    "Wayne Maki",
    "Sonia Lafleur",
    "Patrick Ouellette",
    "Heather Wilson",
    "Jean-Guy Lavoie",
    "Melissa Chen",
    "Roch Desjardins",
    "Ashley Moreau",
    "Gord Korhonen",
    "Nadia Pelletier",
    "Trevor Campbell",
    "Sylvie Fortin",
)

TIMMINS_BREAK_STREETS: tuple[str, ...] = (
    "algonquin",
    "pine",
    "third",
    "cedar",
    "ross",
    "father costello",
    "golden",
    "bruce",
    "mountjoy",
    "schumacher",
)

TIMMINS_FIRE_DISPATCH_CONTACTS: tuple[str, ...] = (
    "Timmins Fire Dept Dispatch — Station 1 (Capt. M. Gagnon)",
    "Timmins Fire Dept Dispatch — South Porcupine Hall (Lt. R. Leduc)",
    "Timmins Fire Dept Communications — 705-360-2626",
)


def season_for_month(month: int) -> str:
    """Classify calendar month (1..12) into Northern Ontario operational seasons."""
    if month < 1 or month > 12:
        raise ValueError(f"month must be between 1 and 12, got {month}")
    if month in {11, 12, 1, 2, 3}:
        return "winter"
    if month in {4, 5}:
        return "spring"
    return "summer_fall"


def seasonal_event_weight(month: int, event_kind: str) -> float:
    """Return relative Northern Ontario seasonal weighting for `event_kind` in `month`."""
    if month < 1 or month > 12:
        raise ValueError(f"month must be between 1 and 12, got {month}")
    table = SEASONAL_WEIGHTS.get(event_kind)
    if table is None:
        return 1.0
    return float(table.get(month, 1.0))


def pick_seasonal_date(
    rng: random.Random,
    *,
    start_day: date,
    end_day: date,
    event_kind: str,
    workdays_only: bool = False,
) -> date:
    """Deterministically sample a date in `[start_day, end_day]` weighted by `event_kind` seasonality."""
    if end_day < start_day:
        raise ValueError("end_day must be >= start_day")
    days: list[date] = []
    weights: list[float] = []
    cursor = start_day
    while cursor <= end_day:
        if not workdays_only or cursor.weekday() < 5:
            w = seasonal_event_weight(cursor.month, event_kind)
            if w > 0:
                days.append(cursor)
                weights.append(w)
        cursor += timedelta(days=1)
    if not days:
        return start_day + timedelta(days=rng.randint(0, (end_day - start_day).days))
    return rng.choices(days, weights=weights, k=1)[0]


def build_timmins_crew_specs() -> list[dict[str, Any]]:
    """Return the 6 canonical Timmins municipal utility crews."""
    return [
        {
            "key": "central_water",
            "name": "Timmins Central Water",
            "domain": "water",
            "area_code": "MAINT-TIMMINS-CENTRAL",
            "labor_code": "WAT-DIST-01",
        },
        {
            "key": "schumacher_sp_water",
            "name": "Schumacher & South Porcupine Distribution",
            "domain": "water",
            "area_code": "MAINT-SCHUMACHER",
            "labor_code": "WAT-DIST-02",
        },
        {
            "key": "porcupine_mountjoy_sewer",
            "name": "Porcupine & Mountjoy Sewer",
            "domain": "sewer",
            "area_code": "MAINT-PORCUPINE",
            "labor_code": "SEW-COLL-03",
        },
        {
            "key": "storm_cb",
            "name": "Storm & Catch Basin Crew",
            "domain": "storm",
            "area_code": "MAINT-MOUNTJOY",
            "labor_code": "STM-DRAIN-04",
        },
        {
            "key": "hydrant_valve_pm",
            "name": "Hydrant & Valve PM Crew",
            "domain": "water",
            "area_code": "MAINT-TIMMINS-CENTRAL",
            "labor_code": "WAT-PM-05",
        },
        {
            "key": "oro_supervision",
            "name": "ORO & Compliance Supervision",
            "domain": "general",
            "area_code": "MAINT-TIMMINS-CENTRAL",
            "labor_code": "ORO-SUP-06",
        },
    ]


def build_timmins_operator_specs() -> list[dict[str, Any]]:
    """Return 20 realistic Northern Ontario operators mapped to the 6 Timmins crews."""
    roster: list[tuple[str, str, str, str, list[str], str, str, bool]] = [
        # (slug, full_name, title, crew_key, roles, vehicle, shift_pattern, is_lead)
        (
            "m.leblanc",
            "Marc Leblanc",
            "Overall Responsible Operator (ORO)",
            "oro_supervision",
            ["supervisor"],
            "TRK-401",
            "day",
            True,
        ),
        (
            "s.bouchard",
            "Sophie Bouchard",
            "Water Distribution Supervisor",
            "central_water",
            ["supervisor"],
            "TRK-402",
            "day",
            True,
        ),
        (
            "d.charron",
            "Daniel Charron",
            "Wastewater & Storm Supervisor",
            "porcupine_mountjoy_sewer",
            ["supervisor"],
            "TRK-403",
            "day",
            True,
        ),
        (
            "l.pelletier",
            "Luc Pelletier",
            "Lead Water Operator (Class III)",
            "central_water",
            ["tech"],
            "TRK-404",
            "day",
            False,
        ),
        (
            "j.maki",
            "Jordan Maki",
            "Water Distribution Operator (Class II)",
            "central_water",
            ["tech"],
            "TRK-405",
            "on_call",
            False,
        ),
        (
            "e.desrochers",
            "Éric Desrochers",
            "Water Distribution Operator (Class II)",
            "central_water",
            ["tech"],
            "TRK-406",
            "afternoon",
            False,
        ),
        (
            "r.gagne",
            "Réjean Gagné",
            "Lead Distribution Operator (Class III)",
            "schumacher_sp_water",
            ["tech"],
            "TRK-407",
            "day",
            True,
        ),
        (
            "k.kangas",
            "Kirsten Kangas",
            "Water Distribution Operator (Class II)",
            "schumacher_sp_water",
            ["tech"],
            "TRK-408",
            "on_call",
            False,
        ),
        (
            "t.nadeau",
            "Tyler Nadeau",
            "Water Distribution Operator (Class I)",
            "schumacher_sp_water",
            ["tech"],
            "TRK-409",
            "day",
            False,
        ),
        (
            "p.beaulieu",
            "Pascal Beaulieu",
            "Lead Sewer & Vac Operator (Class III)",
            "porcupine_mountjoy_sewer",
            ["tech"],
            "TRK-410",
            "day",
            False,
        ),
        (
            "a.turcotte",
            "André Turcotte",
            "Wastewater Collection Operator (Class II)",
            "porcupine_mountjoy_sewer",
            ["tech"],
            "TRK-411",
            "on_call",
            False,
        ),
        (
            "c.stjean",
            "Céline St-Jean",
            "CCTV & Collection Operator (Class II)",
            "porcupine_mountjoy_sewer",
            ["tech"],
            "TRK-412",
            "day",
            False,
        ),
        (
            "b.morin",
            "Benoît Morin",
            "Lead Storm Drainage Operator",
            "storm_cb",
            ["tech"],
            "TRK-413",
            "day",
            True,
        ),
        (
            "n.salonen",
            "Nick Salonen",
            "Catch Basin & Vac Operator",
            "storm_cb",
            ["tech"],
            "TRK-414",
            "day",
            False,
        ),
        (
            "h.lafontaine",
            "Hannah Lafontaine",
            "Storm & Ditch Maintenance Operator",
            "storm_cb",
            ["tech"],
            "TRK-415",
            "afternoon",
            False,
        ),
        (
            "g.tremblay",
            "Gilles Tremblay",
            "Lead Hydrant & Valve Technician",
            "hydrant_valve_pm",
            ["tech"],
            "TRK-416",
            "day",
            True,
        ),
        (
            "m.ouellet",
            "Mathieu Ouellet",
            "Hydrant & Valve PM Operator",
            "hydrant_valve_pm",
            ["tech"],
            "TRK-417",
            "day",
            False,
        ),
        (
            "j.lacroix",
            "Julie Lacroix",
            "Water Quality & Sampling Technician",
            "hydrant_valve_pm",
            ["tech"],
            "TRK-418",
            "day",
            False,
        ),
        (
            "v.roy",
            "Valérie Roy",
            "Public Works Dispatcher & Intake",
            "oro_supervision",
            ["intake"],
            "TRK-419",
            "day",
            False,
        ),
        (
            "c.ferguson",
            "Colin Ferguson",
            "MECP Compliance & Asset Analyst",
            "oro_supervision",
            ["readonly"],
            "TRK-420",
            "day",
            False,
        ),
    ]

    crews_by_key = {c["key"]: c for c in build_timmins_crew_specs()}
    specs: list[dict[str, Any]] = []
    for idx, (slug, full_name, title, crew_key, roles, vehicle, shift_pattern, is_lead) in enumerate(roster, start=1):
        crew_meta = crews_by_key[crew_key]
        specs.append(
            {
                "email": f"{slug}@timmins-ops.citywater.ca",
                "full_name": full_name,
                "title": title,
                "phone": f"705-360-{2100 + idx:04d}",
                "employee_number": f"TM-{2000 + idx:04d}",
                "crew_key": crew_key,
                "home_crew": crew_meta["name"],
                "area_code": crew_meta["area_code"],
                "role_codes": list(roles),
                "assigned_vehicle": vehicle,
                "default_labor_code": crew_meta["labor_code"],
                "shift_pattern": shift_pattern,
                "is_crew_lead": is_lead,
            }
        )
    return specs


def build_timmins_contractor_specs(year: int) -> list[dict[str, Any]]:
    """Return 6 realistic local Timmins contractors covering all CityWater contractor trades."""
    return [
        {
            "name": "Porcupine Paving & Surface Restoration Ltd.",
            "trade": "paving_restoration",
            "contact_name": "Raymond Couture",
            "phone": "705-264-4820",
            "email": "dispatch@porcupinepaving.ca",
            "active_po_number": f"PO-{year}-PAV-104",
            "contract_ref": f"CON-TIM-{year}-01",
            "notes": "Annual municipal hot-mix asphalt, concrete curb & gutter, and boulevard sod restoration.",
        },
        {
            "name": "Mattagami Hydrovac & Utility Services",
            "trade": "hydrovac",
            "contact_name": "Steve Kowalski",
            "phone": "705-268-7190",
            "email": "ops@mattagamihydrovac.ca",
            "active_po_number": f"PO-{year}-HYD-209",
            "contract_ref": f"CON-TIM-{year}-02",
            "notes": "24/7 frost-zone daylighting, valve-box clearing, and catch-basin hydrovac support.",
        },
        {
            "name": "Northern Boreal CCTV & CIPP Relining Inc.",
            "trade": "cctv_cipp",
            "contact_name": "Nathalie Gagnon",
            "phone": "705-360-5512",
            "email": "scheduling@borealcctv.ca",
            "active_po_number": f"PO-{year}-CCTV-315",
            "contract_ref": f"CON-TIM-{year}-03",
            "notes": "NASSCO PACP 7.0 sanitary/storm CCTV inspections, root cutting, and CIPP structural liners.",
        },
        {
            "name": "Timmins Industrial Electrical & SCADA Ltd.",
            "trade": "electrical",
            "contact_name": "David Niemi",
            "phone": "705-267-9044",
            "email": "service@timminsscada.ca",
            "active_po_number": f"PO-{year}-ELC-412",
            "contract_ref": f"CON-TIM-{year}-04",
            "notes": "Sanitary lift-station VFD panels, wet-well level transducers, and standby generator service.",
        },
        {
            "name": "Cochrane District Traffic Control & Locates",
            "trade": "general",
            "contact_name": "Lise Beaulieu",
            "phone": "705-264-3318",
            "email": "bookings@cochranetcp.ca",
            "active_po_number": f"PO-{year}-TRF-508",
            "contract_ref": f"CON-TIM-{year}-05",
            "notes": "Book 7 arterial lane closures on Hwy 101 / Algonquin Blvd and emergency locate verification.",
        },
        {
            "name": "Schumacher Excavation & Winter Thaw Services",
            "trade": "excavation",
            "contact_name": "Benoit Lapointe",
            "phone": "705-267-6421",
            "email": "thaw@schumacherexcavation.ca",
            "active_po_number": f"PO-{year}-THW-611",
            "contract_ref": f"CON-TIM-{year}-06",
            "notes": "High-pressure steam thawing for frozen services/culverts and heavy winter excavation backup.",
        },
    ]


def build_timmins_material_preset_specs() -> list[dict[str, Any]]:
    """Return 12 Northern Ontario truck-stock MaterialPreset specs across water, sewer, and storm."""
    return [
        {
            "code": "CLAMP-150",
            "description": "150mm Stainless Full-Circle Repair Clamp",
            "unit": "ea",
            "default_qty": Decimal("1"),
            "unit_cost": Decimal("285.00"),
            "work_categories": ["main_break", "repair"],
        },
        {
            "code": "CLAMP-200",
            "description": "200mm Stainless Full-Circle Repair Clamp",
            "unit": "ea",
            "default_qty": Decimal("1"),
            "unit_cost": Decimal("365.00"),
            "work_categories": ["main_break", "repair"],
        },
        {
            "code": "CLAMP-300",
            "description": "300mm Stainless Full-Circle Repair Clamp",
            "unit": "ea",
            "default_qty": Decimal("1"),
            "unit_cost": Decimal("540.00"),
            "work_categories": ["main_break", "repair"],
        },
        {
            "code": "CURB-BOX-24",
            "description": "2.4m Frost-Depth Curb Stop Box & Rod",
            "unit": "ea",
            "default_qty": Decimal("1"),
            "unit_cost": Decimal("195.00"),
            "work_categories": ["repair", "install", "main_break"],
        },
        {
            "code": "VALVE-BOX-CI",
            "description": "Cast-Iron Slide Valve Box Top & Lid",
            "unit": "ea",
            "default_qty": Decimal("1"),
            "unit_cost": Decimal("260.00"),
            "work_categories": ["valve_exercise", "repair", "main_break"],
        },
        {
            "code": "MH-FRAME-COV",
            "description": "Heavy-Duty Manhole Frame & Cover (OPSD 401.010)",
            "unit": "ea",
            "default_qty": Decimal("1"),
            "unit_cost": Decimal("620.00"),
            "work_categories": ["repair", "inspection", "cleaning"],
        },
        {
            "code": "HYD-FLANGE-KIT",
            "description": "Hydrant Breakaway Flange & Coupling Kit",
            "unit": "kit",
            "default_qty": Decimal("1"),
            "unit_cost": Decimal("215.00"),
            "work_categories": ["repair", "flushing", "inspection"],
        },
        {
            "code": "CB-GRATE-HD",
            "description": "Catch Basin Heavy-Duty Herringbone Grate",
            "unit": "ea",
            "default_qty": Decimal("1"),
            "unit_cost": Decimal("340.00"),
            "work_categories": ["cleaning", "repair", "inspection"],
        },
        {
            "code": "STONE-BED-19",
            "description": "19mm Clear Crushed Bedding Stone",
            "unit": "t",
            "default_qty": Decimal("4"),
            "unit_cost": Decimal("42.50"),
            "work_categories": ["main_break", "repair", "install"],
        },
        {
            "code": "ASPHALT-COLD",
            "description": "Winter High-Performance Cold-Mix Asphalt (25kg bag)",
            "unit": "bag",
            "default_qty": Decimal("8"),
            "unit_cost": Decimal("24.00"),
            "work_categories": ["main_break", "repair"],
        },
        {
            "code": "DECHLOR-TAB",
            "description": "Vita-D-Chlor Dechlorination Tablets (bucket)",
            "unit": "ea",
            "default_qty": Decimal("1"),
            "unit_cost": Decimal("118.00"),
            "work_categories": ["flushing", "main_break", "investigation"],
        },
        {
            "code": "COPPER-19-K",
            "description": "19mm Type K Soft Copper Service Tubing",
            "unit": "m",
            "default_qty": Decimal("6"),
            "unit_cost": Decimal("28.50"),
            "work_categories": ["repair", "install"],
        },
    ]


def build_timmins_cba_rules(year: int) -> dict[str, Any]:
    """Return Northern Ontario CUPE-style CBA rules dict for `tenant.settings["cba_rules"]`."""
    rules = default_cba_rules(year=year).to_dict()
    rules["timezone"] = "America/Toronto"
    return rules


def build_hydrant_flow_data(rng: random.Random) -> tuple[dict[str, Any], str, int, bool]:
    """Build valid NFPA 291 `HydrantFlowData` plus `(nfpa_class, overall_condition, pass_)`."""
    tier = rng.choices(["AA", "A", "B", "C"], weights=[32, 40, 20, 8], k=1)[0]
    if tier == "AA":
        static_psi = rng.randint(68, 86)
        residual_psi = rng.randint(44, min(60, static_psi - 12))
        flow_gpm = rng.randint(1050, 1450)
    elif tier == "A":
        static_psi = rng.randint(62, 78)
        residual_psi = rng.randint(36, min(50, static_psi - 14))
        flow_gpm = rng.randint(760, 1020)
    elif tier == "B":
        static_psi = rng.randint(54, 68)
        residual_psi = rng.randint(28, min(42, static_psi - 14))
        flow_gpm = rng.randint(480, 680)
    else:
        static_psi = rng.randint(44, 56)
        residual_psi = rng.randint(22, min(32, static_psi - 12))
        flow_gpm = rng.randint(240, 390)

    calc_gpm = gpm_at_20psi(static_psi, residual_psi, flow_gpm)
    color = nfpa_color_class(calc_gpm) or "orange"
    nfpa_class = NFPA_COLOR_TO_CLASS[color]
    pitot_psi = max(8, min(residual_psi - 4, round((flow_gpm / 168.0) ** 2)))
    condition = {"blue": 1, "green": 2, "orange": 3, "red": 4}[color]
    passed = color != "red"

    data = {
        "static_psi": static_psi,
        "residual_psi": residual_psi,
        "flow_gpm": flow_gpm,
        "pitot_psi": pitot_psi,
        "outlet_size_mm": 64,
        "coefficient": 0.9,
        "calc_gpm_at_20psi": calc_gpm,
        "color_class": color,
    }
    return data, nfpa_class, condition, passed


def build_valve_exercise_data(rng: random.Random, *, seized: bool = False) -> tuple[dict[str, Any], int, bool]:
    """Build valid `ValveExerciseData` plus `(overall_condition, pass_)`."""
    expected = rng.choice((16, 20, 24, 30))
    if seized:
        return (
            {
                "turns_to_close": rng.randint(0, 3),
                "expected_turns": expected,
                "operates": False,
                "leaks": rng.random() < 0.35,
                "torque_excessive": True,
                "lubricated": True,
            },
            5,
            False,
        )
    stiff = rng.random() < 0.18
    turns = expected if not stiff else max(expected - rng.randint(1, 3), 8)
    data = {
        "turns_to_close": turns,
        "expected_turns": expected,
        "operates": True,
        "leaks": rng.random() < 0.06,
        "torque_excessive": stiff,
        "lubricated": True,
    }
    cond = 3 if stiff else rng.choice((1, 2, 2))
    return data, cond, not data["leaks"]


def build_manhole_data(rng: random.Random) -> tuple[dict[str, Any], int, bool]:
    """Build valid `ManholeData` plus `(overall_condition, pass_)`."""
    base = rng.choices([1, 2, 3, 4], weights=[20, 42, 28, 10], k=1)[0]
    frame = max(1, min(5, base + rng.choice((-1, 0, 0, 1))))
    chimney = max(1, min(5, base + rng.choice((0, 0, 1))))
    cone = max(1, min(5, base))
    wall = max(1, min(5, base))
    bench = max(1, min(5, base + rng.choice((-1, 0, 1))))
    infiltration = round(rng.uniform(0.0, 2.8), 1) if base >= 3 else 0.0
    h2s = rng.randint(0, 8) if base >= 3 else 0
    overall = max(frame, chimney, bench)
    data = {
        "frame_cover_condition": frame,
        "chimney_condition": chimney,
        "cone_condition": cone,
        "wall_condition": wall,
        "bench_channel_condition": bench,
        "infiltration_lpm": f"{infiltration:.1f}",
        "depth_m": f"{rng.uniform(2.4, 5.2):.1f}",
        "h2s_ppm": h2s,
    }
    return data, overall, overall <= 3


def build_catch_basin_data(rng: random.Random) -> tuple[dict[str, Any], int, bool]:
    """Build valid `CatchBasinData` plus `(overall_condition, pass_)`."""
    sump = round(rng.uniform(0.55, 0.90), 2)
    sediment = round(rng.uniform(0.05, sump * 0.85), 2)
    needs_cleaning = sediment >= 0.30
    blockage = sediment >= sump * 0.72 and rng.random() < 0.45
    grate = rng.choices([1, 2, 3, 4], weights=[25, 45, 22, 8], k=1)[0]
    overall = min(5, max(grate, 4 if blockage else (3 if needs_cleaning else 2)))
    data = {
        "grate_condition": grate,
        "sump_depth_m": f"{sump:.2f}",
        "sediment_depth_m": f"{sediment:.2f}",
        "needs_cleaning": needs_cleaning,
        "blockage": blockage,
    }
    return data, overall, (not blockage and grate <= 3)


def build_lift_station_data(rng: random.Random) -> tuple[dict[str, Any], int, bool]:
    """Build valid `LiftStationData` plus `(overall_condition, pass_)`."""
    alarm_roll = rng.random()
    alarms: list[str] = []
    if alarm_roll < 0.08:
        alarms = [
            rng.choice(("High wet-well float warning", "Pump #2 high amp draw", "Standby gen block heater fault"))
        ]
    gen_ok = rng.random() > 0.04
    odour_ok = rng.random() > 0.08
    p1_amps = round(rng.uniform(11.2, 16.8), 1)
    p2_amps = round(rng.uniform(11.0, 17.5) + (3.2 if alarms else 0.0), 1)
    overall = 4 if (alarms or not gen_ok) else rng.choice((1, 2, 2, 3))
    data = {
        "wet_well_level_m": f"{rng.uniform(1.1, 2.6):.2f}",
        "pump1_runtime_h": f"{rng.uniform(820.0, 2650.0):.1f}",
        "pump2_runtime_h": f"{rng.uniform(790.0, 2590.0):.1f}",
        "pump1_amps": f"{p1_amps:.1f}",
        "pump2_amps": f"{p2_amps:.1f}",
        "alarms": alarms,
        "generator_test_pass": gen_ok,
        "odour_pass": odour_ok,
    }
    return data, overall, (not alarms and gen_ok)


_PACP_STRUCTURAL_POOL: tuple[tuple[str, int, str], ...] = (
    ("CC", 2, "Circumferential crack along crown"),
    ("CL", 3, "Longitudinal crack at 10 o'clock"),
    ("CM", 4, "Multiple cracks near frost transition"),
    ("FC", 4, "Circumferential fracture at joint"),
    ("FL", 4, "Longitudinal fracture on springline"),
    ("JOM", 3, "Medium offset joint from frost heave"),
    ("JOL", 4, "Large offset joint with void exposure"),
    ("JSM", 3, "Separated joint — monitor for infiltration"),
)

_PACP_OM_POOL: tuple[tuple[str, int, str], ...] = (
    ("IW", 2, "Infiltration weeper at barrel joint"),
    ("ID", 3, "Active infiltration dripper during snowmelt"),
    ("IR", 4, "Infiltration runner — high spring I&I"),
    ("DAR", 2, "Attached grease ring deposits (~15% cross-section)"),
    ("DSC", 2, "Coarse grit/sediment deposit on invert"),
    ("RFJ", 2, "Fine roots intruding at joint"),
    ("RMJ", 3, "Medium root mass at joint — jet/cut recommended"),
    ("OBI", 4, "Intruding lateral tap restricting flow"),
)


def build_cctv_pacp_data(
    rng: random.Random,
    *,
    upstream_mh: str | None,
    downstream_mh: str | None,
    length_m: float,
) -> tuple[dict[str, Any], int, bool]:
    """Build valid NASSCO PACP 7.0 `CctvData` dict plus `(overall_condition, pass_)`."""
    surveyed = round(max(25.0, min(length_m or 95.0, 240.0)), 1)
    n_struct = rng.choices([0, 1, 2, 3], weights=[25, 35, 28, 12], k=1)[0]
    n_om = rng.choices([1, 2, 3], weights=[40, 40, 20], k=1)[0]

    observations: list[dict[str, Any]] = []
    struct_grades: list[int] = []
    om_grades: list[int] = []

    for _ in range(n_struct):
        code, sev, remarks = rng.choice(_PACP_STRUCTURAL_POOL)
        dist = round(rng.uniform(3.0, max(5.0, surveyed - 3.0)), 1)
        clock_from = rng.randint(1, 11)
        observations.append(
            {
                "distance_m": f"{dist:.1f}",
                "code": code,
                "clock_from": clock_from,
                "clock_to": min(12, clock_from + rng.randint(1, 3)),
                "joint": code.startswith("J"),
                "continuous": False,
                "severity": sev,
                "remarks": remarks,
            }
        )
        struct_grades.append(sev)

    for _ in range(n_om):
        code, sev, remarks = rng.choice(_PACP_OM_POOL)
        dist = round(rng.uniform(4.0, max(6.0, surveyed - 2.0)), 1)
        observations.append(
            {
                "distance_m": f"{dist:.1f}",
                "code": code,
                "clock_from": rng.randint(4, 8),
                "clock_to": rng.randint(8, 12),
                "joint": code in {"IW", "ID", "RFJ", "RMJ"},
                "continuous": False,
                "severity": sev,
                "remarks": remarks,
            }
        )
        om_grades.append(sev)

    observations.sort(key=lambda o: float(o["distance_m"]))
    structural_qr = max(struct_grades) if struct_grades else 1
    om_qr = max(om_grades) if om_grades else 1
    structural_total = sum(struct_grades) * 2 if struct_grades else 0
    om_total = sum(om_grades) * 2 if om_grades else 0
    overall = max(structural_qr, om_qr)
    passed = structural_qr <= 3 and om_qr <= 3

    data = {
        "standard": "PACP",
        "version": "7.0",
        "upstream_mh": upstream_mh or "MH-TIM-UP",
        "downstream_mh": downstream_mh or "MH-TIM-DN",
        "direction": rng.choice(("upstream", "downstream")),
        "length_surveyed_m": f"{surveyed:.1f}",
        "length_total_m": f"{surveyed:.1f}",
        "observations": observations,
        "ratings": {
            "structural_qr": structural_qr,
            "om_qr": om_qr,
            "structural_total": structural_total,
            "om_total": om_total,
        },
    }
    return data, overall, passed


def build_featured_cctv_pacp_data(
    *,
    upstream_mh: str | None,
    downstream_mh: str | None,
    length_m: float,
) -> tuple[dict[str, Any], int, bool]:
    """Build deterministic NASSCO PACP 7.0 `CctvData` with 2 realistic Grade 4
    defects (`RMJ` roots at joint + `FM` multiple frost-heave fracture) so the
    `/try-demo` Quick Tour sewer-clearing trace always showcases real PACP
    defects alongside connected Setup & Check manholes.
    """
    surveyed = round(max(25.0, min(length_m or 95.0, 240.0)), 1)
    root_dist = round(max(4.0, min(surveyed - 8.0, surveyed * 0.34)), 1)
    frac_dist = round(max(root_dist + 4.0, min(surveyed - 3.0, surveyed * 0.68)), 1)

    observations = [
        {
            "distance_m": f"{root_dist:.1f}",
            "code": "RMJ",
            "clock_from": 9,
            "clock_to": 3,
            "joint": True,
            "continuous": False,
            "severity": 4,
            "remarks": "Heavy root mass intruding at joint — jet & root-cut upstream from setup manhole",
        },
        {
            "distance_m": f"{frac_dist:.1f}",
            "code": "FM",
            "clock_from": 10,
            "clock_to": 2,
            "joint": False,
            "continuous": False,
            "severity": 4,
            "remarks": "Multiple frost-heave fractures along crown — schedule CIPP structural spot repair",
        },
    ]

    data = {
        "standard": "PACP",
        "version": "7.0",
        "upstream_mh": upstream_mh or "MH-TIM-UP",
        "downstream_mh": downstream_mh or "MH-TIM-DN",
        "direction": "upstream",
        "length_surveyed_m": f"{surveyed:.1f}",
        "length_total_m": f"{surveyed:.1f}",
        "observations": observations,
        "ratings": {
            "structural_qr": 4,
            "om_qr": 4,
            "structural_total": 8,
            "om_total": 8,
        },
    }
    return data, 4, False


def build_schedule_specs(now: datetime) -> list[dict[str, Any]]:
    """Return 6 recurring Timmins PM schedules."""
    return [
        {
            "name": "Annual Hydrant Flow Testing & Flushing (Timmins Central)",
            "description": "NFPA 291 flow testing and unidirectional flushing across Timmins Central & Schumacher.",
            "kind": "inspection",
            "rrule": "FREQ=YEARLY;BYMONTH=6;BYMONTHDAY=1",
            "spec": {"kind": "hydrant_flow", "district": "Timmins Central"},
            "last_run_at": now - timedelta(days=90),
            "next_run_at": now + timedelta(days=30),
        },
        {
            "name": "Weekly Lift Station Rounds (All 15 Stations)",
            "description": "Weekly wet-well, pump amp draw, alarm panel, and standby generator verification.",
            "kind": "inspection",
            "rrule": "FREQ=WEEKLY;BYDAY=MO",
            "spec": {"kind": "lift_station_round", "domain": "sewer"},
            "last_run_at": now - timedelta(days=5),
            "next_run_at": now + timedelta(days=2),
        },
        {
            "name": "Monthly O. Reg. 170/03 Dead-End Chlorine Sampling",
            "description": "Distribution free chlorine & turbidity verification on low-turnover dead-end hydrants.",
            "kind": "work_order",
            "rrule": "FREQ=MONTHLY;BYMONTHDAY=1",
            "spec": {"category": "flushing", "domain": "water", "priority": "normal"},
            "last_run_at": now - timedelta(days=14),
            "next_run_at": now + timedelta(days=16),
        },
        {
            "name": "Semi-Annual Catch Basin Inspection & Spring Clearing",
            "description": "Pre-thaw and autumn leaf-drop sump depth checks and vac-truck clearing.",
            "kind": "inspection",
            "rrule": "FREQ=MONTHLY;INTERVAL=6;BYMONTHDAY=15",
            "spec": {"kind": "catch_basin", "domain": "storm"},
            "last_run_at": now - timedelta(days=45),
            "next_run_at": now + timedelta(days=135),
        },
        {
            "name": "Annual Mainline Valve Exercising Program",
            "description": "Full turn-count exercising and frost-box checks on critical arterial isolation valves.",
            "kind": "work_order",
            "rrule": "FREQ=YEARLY;BYMONTH=7;BYMONTHDAY=1",
            "spec": {"category": "valve_exercise", "domain": "water", "priority": "normal"},
            "last_run_at": now - timedelta(days=120),
            "next_run_at": now + timedelta(days=45),
        },
        {
            "name": "Quarterly High-Risk Trunk Sewer CCTV Survey",
            "description": "PACP 7.0 camera inspection on priority sanitary mains with historical root/grease backups.",
            "kind": "inspection",
            "rrule": "FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=10",
            "spec": {"kind": "cctv", "domain": "sewer"},
            "last_run_at": now - timedelta(days=35),
            "next_run_at": now + timedelta(days=55),
        },
    ]


# ---------------------------------------------------------------------------
# Internal database & timestamp helpers
# ---------------------------------------------------------------------------


def _local_dt_to_utc(day: date, hour: int, minute: int, second: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hour, minute, second, tzinfo=TIMMINS_TZ).astimezone(UTC)


def _point_from_asset(asset: Asset | None) -> Any | None:
    if asset is None or asset.geom is None:
        return None
    try:
        shape = to_shape(asset.geom)
        if shape.is_empty:
            return None
        return from_shape(shape.centroid, srid=4326)
    except (TypeError, ValueError):
        return None


def _ensure_prerequisites(tenant: Tenant) -> None:
    tid = tenant.id
    streets = int(
        db.session.scalar(
            select(func.count(GisStreet.id))
            .where(GisStreet.tenant_id == tid)
            # justified: CLI prerequisite check scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        or 0
    )
    addresses = int(
        db.session.scalar(
            select(func.count(GisAddress.id))
            .where(GisAddress.tenant_id == tid)
            # justified: CLI prerequisite check scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        or 0
    )
    laterals = int(
        db.session.scalar(
            select(func.count(GisServiceLateral.id))
            .where(GisServiceLateral.tenant_id == tid)
            # justified: CLI prerequisite check scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        or 0
    )
    assets = int(
        db.session.scalar(
            select(func.count(Asset.id))
            .where(Asset.tenant_id == tid, Asset.deleted_at.is_(None))
            # justified: CLI prerequisite check scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        )
        or 0
    )
    missing: list[str] = []
    if streets == 0:
        missing.append("gis_streets")
    if addresses == 0:
        missing.append("gis_addresses")
    if laterals == 0:
        missing.append("gis_service_laterals")
    if assets == 0:
        missing.append("asset")
    if missing:
        raise ValueError(
            f"simulate-timmins-year requires {', '.join(missing)} for tenant {tenant.slug!r}. "
            "Run `import-timmins-gis` and `seed-timmins-network` first."
        )


def _ensure_roles(tenant_id: int) -> dict[str, Role]:
    existing = db.session.scalars(
        select(Role)
        .where(Role.tenant_id == tenant_id)
        # justified: CLI role lookup scoped explicitly to target tenant_id
        .execution_options(skip_tenant_filter=True)
    ).all()
    by_code = {r.code: r for r in existing}
    defaults = (
        ("admin", "Administrator"),
        ("supervisor", "Supervisor"),
        ("tech", "Field tech"),
        ("readonly", "Read only"),
        ("intake", "Service intake"),
    )
    for code, name in defaults:
        if code not in by_code:
            role = Role(tenant_id=tenant_id, code=code, name=name)
            db.session.add(role)
            db.session.flush()
            by_code[code] = role
    return by_code


def _ensure_task_definitions(tenant_id: int) -> dict[str, TaskDefinition]:
    existing = db.session.scalars(
        select(TaskDefinition)
        .where(TaskDefinition.tenant_id == tenant_id, TaskDefinition.status == "active")
        # justified: CLI task lookup scoped explicitly to target tenant_id
        .execution_options(skip_tenant_filter=True)
    ).all()
    if not existing:
        from app.seeds.tasks.catalog import seed_tasks
        from app.seeds.tasks.wat_discoloured import TASK_WAT_DISCOLOURED

        # Insert discoloured-water seed first so catalog sees it.
        db.session.add(TaskDefinition(tenant_id=tenant_id, **TASK_WAT_DISCOLOURED))
        db.session.flush()
        seed_tasks(db.session, tenant_id)
        db.session.flush()
        existing = db.session.scalars(
            select(TaskDefinition)
            .where(TaskDefinition.tenant_id == tenant_id, TaskDefinition.status == "active")
            # justified: CLI task lookup scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        ).all()
    return {t.code: t for t in existing}


def _seed_crews_and_operators(
    tenant: Tenant,
    *,
    areas_by_code: dict[str, ServiceArea],
    today_local: date,
) -> tuple[dict[str, Crew], list[User], dict[str, list[User]]]:
    tid = tenant.id
    roles_by_code = _ensure_roles(tid)

    # Create or reuse crews
    existing_crews = db.session.scalars(
        select(Crew)
        .where(Crew.tenant_id == tid)
        # justified: CLI crew lookup scoped explicitly to target tenant_id
        .execution_options(skip_tenant_filter=True)
    ).all()
    crews_by_name = {c.name: c for c in existing_crews}
    crews_by_key: dict[str, Crew] = {}
    crew_dispatch_defaults: list[tuple[str, list[str], float, float]] = [
        ("available", ["valve_turner", "hydrant_kit"], -81.3305, 48.4758),
        ("en_route", ["excavator", "valve_turner"], -81.2980, 48.4730),
        ("on_site", ["vac_truck", "jetter"], -81.2040, 48.4810),
        ("available", ["cctv_van", "jetter"], -81.3680, 48.4760),
        ("available", ["vac_truck"], -81.1680, 48.4970),
        ("on_site", ["hydrant_kit", "valve_turner"], -81.3210, 48.4820),
    ]
    now_utc = datetime.now(UTC)
    for c_idx, spec in enumerate(build_timmins_crew_specs()):
        d_status, d_kits, d_lon, d_lat = crew_dispatch_defaults[c_idx % len(crew_dispatch_defaults)]
        crew = crews_by_name.get(spec["name"])
        if crew is None:
            crew = Crew(
                tenant_id=tid,
                name=spec["name"],
                is_active=True,
                dispatch_status=d_status,
                equipment_kits=list(d_kits),
                current_location=from_shape(Point(d_lon, d_lat), srid=4326),
                status_updated_at=now_utc,
            )
            db.session.add(crew)
            db.session.flush()
        else:
            crew.dispatch_status = d_status
            crew.equipment_kits = list(d_kits)
            crew.current_location = from_shape(Point(d_lon, d_lat), srid=4326)
            crew.status_updated_at = now_utc
            flag_modified(crew, "equipment_kits")
        crews_by_key[spec["key"]] = crew

    # Compute Argon2id hash once and reuse across simulated demo operators for speed.
    shared_pw_hash = hash_password(DEFAULT_OPERATOR_PASSWORD)

    existing_users = db.session.scalars(
        select(User)
        .where(User.tenant_id == tid)
        # justified: CLI user lookup scoped explicitly to target tenant_id
        .execution_options(skip_tenant_filter=True)
    ).all()
    users_by_email = {u.email.lower(): u for u in existing_users}

    operators: list[User] = []
    users_by_crew: dict[str, list[User]] = defaultdict(list)

    for idx, spec in enumerate(build_timmins_operator_specs()):
        crew = crews_by_key[spec["crew_key"]]
        area = areas_by_code.get(spec["area_code"])
        shift_profile: dict[str, Any] = {
            "assigned_vehicle": spec["assigned_vehicle"],
            "home_crew_id": crew.id,
            "home_crew": crew.name,
            "default_labor_code": spec["default_labor_code"],
            "shift_pattern": spec["shift_pattern"],
        }
        # Give 2 operators an active spare-truck override today so shift UI & timesheets demo it.
        if idx == 3:
            shift_profile["spare_vehicle"] = "TRK-498"
            shift_profile["spare_vehicle_date"] = today_local.isoformat()
        elif idx == 10:
            shift_profile["spare_vehicle"] = "TRK-499"
            shift_profile["spare_vehicle_date"] = today_local.isoformat()

        email_norm = spec["email"].lower()
        user = users_by_email.get(email_norm)
        if user is None:
            user = User(
                tenant_id=tid,
                user_uid=generate_user_uid(),
                email=email_norm,
                password_hash=shared_pw_hash,
                full_name=spec["full_name"],
                phone=spec["phone"],
                employee_number=spec["employee_number"],
                title=spec["title"],
                default_area_id=area.id if area else None,
                shift_profile=shift_profile,
                is_active=True,
            )
            db.session.add(user)
            db.session.flush()
            for rcode in spec["role_codes"]:
                role_obj = roles_by_code.get(rcode)
                if role_obj is not None:
                    db.session.add(UserRole(user_id=user.id, role_id=role_obj.id))
        else:
            user.shift_profile = shift_profile
            user.default_area_id = area.id if area else user.default_area_id
            flag_modified(user, "shift_profile")

        # Crew membership & lead assignment
        existing_cm = db.session.scalar(
            select(CrewMember.user_id).where(CrewMember.crew_id == crew.id, CrewMember.user_id == user.id)
        )
        if existing_cm is None:
            db.session.add(CrewMember(crew_id=crew.id, user_id=user.id))
        if spec["is_crew_lead"]:
            crew.lead_user_id = user.id

        operators.append(user)
        users_by_crew[spec["crew_key"]].append(user)

    # Ensure existing admin login (e.g. admin@demo.citywater.io used by /try-demo)
    # has a populated Timmins truck/shift profile so ShiftHeaderBar and timesheets
    # work immediately out of the box without showing "NO TRUCK SET".
    central_crew = next(iter(crews_by_key.values()), None)
    central_area = areas_by_code.get("TIMMINS-CENTRAL") or next(iter(areas_by_code.values()), None)
    simulated_emails = {s["email"].lower() for s in build_timmins_operator_specs()}
    for email_key, existing_u in users_by_email.items():
        if email_key in simulated_emails:
            continue
        cur_prof = dict(existing_u.shift_profile or {})
        if not cur_prof.get("assigned_vehicle"):
            cur_prof.update(
                {
                    "assigned_vehicle": "TRK-412",
                    "home_crew_id": central_crew.id if central_crew else None,
                    "home_crew": central_crew.name if central_crew else "Timmins Central Water",
                    "default_labor_code": "WATER_DIST_OP",
                    "shift_pattern": "day",
                }
            )
            existing_u.shift_profile = cur_prof
            flag_modified(existing_u, "shift_profile")
        if existing_u.default_area_id is None and central_area is not None:
            existing_u.default_area_id = central_area.id

    db.session.flush()
    return crews_by_key, operators, users_by_crew


def _seed_contractors(tenant_id: int, year: int) -> dict[str, Contractor]:
    existing = db.session.scalars(
        select(Contractor)
        .where(Contractor.tenant_id == tenant_id)
        # justified: CLI contractor lookup scoped explicitly to target tenant_id
        .execution_options(skip_tenant_filter=True)
    ).all()
    by_name = {c.name: c for c in existing}
    by_trade: dict[str, Contractor] = {}
    for spec in build_timmins_contractor_specs(year):
        c = by_name.get(spec["name"])
        if c is None:
            c = Contractor(
                tenant_id=tenant_id,
                name=spec["name"],
                trade=spec["trade"],
                contact_name=spec["contact_name"],
                phone=spec["phone"],
                email=spec["email"],
                active_po_number=spec["active_po_number"],
                contract_ref=spec["contract_ref"],
                notes=spec["notes"],
                is_active=True,
            )
            db.session.add(c)
            db.session.flush()
        by_trade[spec["trade"]] = c
    return by_trade


def _seed_material_presets(tenant_id: int) -> dict[str, MaterialPreset]:
    existing = db.session.scalars(
        select(MaterialPreset)
        .where(MaterialPreset.tenant_id == tenant_id)
        # justified: CLI material preset lookup scoped explicitly to target tenant_id
        .execution_options(skip_tenant_filter=True)
    ).all()
    by_code = {p.code: p for p in existing}
    for spec in build_timmins_material_preset_specs():
        if spec["code"] not in by_code:
            preset = MaterialPreset(
                tenant_id=tenant_id,
                code=spec["code"],
                description=spec["description"],
                unit=spec["unit"],
                default_qty=spec["default_qty"],
                unit_cost=spec["unit_cost"],
                work_categories=list(spec["work_categories"]),
                is_active=True,
            )
            db.session.add(preset)
            db.session.flush()
            by_code[preset.code] = preset
    return by_code


def _bulk_insert(model: Any, rows: list[dict[str, Any]], *, batch_size: int = 400) -> int:
    if not rows:
        return 0
    total = 0
    for i in range(0, len(rows), batch_size):
        chunk = rows[i : i + batch_size]
        db.session.execute(insert(model).values(chunk))
        total += len(chunk)
    return total


def _bulk_insert_returning_ids(model: Any, rows: list[dict[str, Any]], *, batch_size: int = 300) -> list[int]:
    if not rows:
        return []
    ids: list[int] = []
    for i in range(0, len(rows), batch_size):
        chunk = rows[i : i + batch_size]
        res = db.session.scalars(insert(model).values(chunk).returning(model.id)).all()
        ids.extend(int(r) for r in res)
    return ids


# ---------------------------------------------------------------------------
# Main deterministic simulation entrypoint
# ---------------------------------------------------------------------------


def simulate_timmins_year(
    tenant: Tenant,
    *,
    seed: int = 42,
    months: int = 12,
    scale: float = 1.0,
    now: datetime | None = None,
) -> dict[str, int]:
    """Backfill `months` of realistic Northern Ontario operations for `tenant`.

    Deterministic for a given `(seed, months, scale, now)`. Returns counts of
    all generated operational records.
    """
    if months < 1 or months > 24:
        raise ValueError("months must be between 1 and 24")
    if scale <= 0.0 or scale > 5.0:
        raise ValueError("scale must be > 0.0 and <= 5.0")

    _ensure_prerequisites(tenant)

    rng = random.Random(seed)
    ref_now = (now or datetime.now(UTC)).astimezone(UTC)
    end_day = ref_now.astimezone(TIMMINS_TZ).date()
    start_day = end_day - timedelta(days=round(months * 30.4375))
    tid = tenant.id
    year = end_day.year

    # 1. Configure Northern Ontario CBA rules & Timmins metadata on tenant.settings
    settings = dict(tenant.settings or {})
    settings["cba_rules"] = build_timmins_cba_rules(year)
    settings["municipality"] = "Timmins, ON"
    settings["timezone"] = "America/Toronto"
    settings.setdefault("dispatch_phone", "705-360-2600")
    tenant.settings = settings
    flag_modified(tenant, "settings")
    db.session.flush()

    # 2. Load Timmins network assets, links, service areas, and civic addresses
    service_areas = db.session.scalars(
        select(ServiceArea)
        .where(ServiceArea.tenant_id == tid, ServiceArea.deleted_at.is_(None))
        # justified: CLI simulation scoped explicitly to target tenant_id
        .execution_options(skip_tenant_filter=True)
    ).all()
    areas_by_code = {a.code: a for a in service_areas}
    maint_areas = [a for a in service_areas if a.kind == "maintenance"]

    assets = db.session.scalars(
        select(Asset)
        .where(Asset.tenant_id == tid, Asset.deleted_at.is_(None))
        .order_by(Asset.id.asc())
        # justified: CLI simulation scoped explicitly to target tenant_id
        .execution_options(skip_tenant_filter=True)
    ).all()
    assets_by_id = {a.id: a for a in assets}
    assets_by_class: dict[str, list[Asset]] = defaultdict(list)
    for a in assets:
        assets_by_class[a.class_code].append(a)

    asset_links = db.session.execute(
        select(AssetLink.from_asset_id, AssetLink.to_asset_id, AssetLink.link_type)
        .where(AssetLink.tenant_id == tid)
        # justified: CLI simulation scoped explicitly to target tenant_id
        .execution_options(skip_tenant_filter=True)
    ).all()

    addresses = db.session.scalars(
        select(GisAddress)
        .where(GisAddress.tenant_id == tid)
        .order_by(GisAddress.id.asc())
        .limit(4000)
        # justified: CLI simulation scoped explicitly to target tenant_id
        .execution_options(skip_tenant_filter=True)
    ).all()

    tasks_by_code = _ensure_task_definitions(tid)
    crews_by_key, operators, users_by_crew = _seed_crews_and_operators(
        tenant,
        areas_by_code=areas_by_code,
        today_local=end_day,
    )
    contractors_by_trade = _seed_contractors(tid, year)
    presets_by_code = _seed_material_presets(tid)

    oro_supervisor = users_by_crew["oro_supervision"][0]
    water_super = users_by_crew["central_water"][0]
    sewer_super = users_by_crew["porcupine_mountjoy_sewer"][0]
    intake_user = next(
        (u for u in users_by_crew["oro_supervision"] if u.email.startswith("v.roy@")),
        oro_supervisor,
    )
    water_ops = (
        users_by_crew["central_water"] + users_by_crew["schumacher_sp_water"] + users_by_crew["hydrant_valve_pm"]
    )
    sewer_ops = users_by_crew["porcupine_mountjoy_sewer"]
    storm_ops = users_by_crew["storm_cb"]
    pm_ops = users_by_crew["hydrant_valve_pm"]

    # Build topology adjacency helpers for seized valves & sewer main/manhole links
    water_adj: dict[int, set[int]] = defaultdict(set)
    sewer_up_mh: dict[int, list[str]] = defaultdict(list)
    sewer_dn_mh: dict[int, list[str]] = defaultdict(list)
    for src_id, dst_id, ltype in asset_links:
        s_id, d_id = int(src_id), int(dst_id)
        if ltype in {"isolates", "connected_to", "feeds"}:
            water_adj[s_id].add(d_id)
            water_adj[d_id].add(s_id)
        if ltype == "drains_to":
            src_a = assets_by_id.get(s_id)
            dst_a = assets_by_id.get(d_id)
            if src_a and dst_a:
                if src_a.class_code == "SAN_MH" and dst_a.class_code == "SAN_MAIN":
                    sewer_up_mh[d_id].append(src_a.asset_uid)
                elif src_a.class_code == "SAN_MAIN" and dst_a.class_code == "SAN_MH":
                    sewer_dn_mh[s_id].append(dst_a.asset_uid)

    audit_rows: list[dict[str, Any]] = []
    inspection_rows: list[dict[str, Any]] = []
    wo_asset_rows: list[dict[str, Any]] = []
    time_log_rows: list[dict[str, Any]] = []
    material_rows: list[dict[str, Any]] = []
    comment_rows: list[dict[str, Any]] = []
    entity_link_rows: list[dict[str, Any]] = []
    wq_rows: list[dict[str, Any]] = []

    counts: dict[str, int] = {
        "crews": len(crews_by_key),
        "operators": len(operators),
        "contractors": len(contractors_by_trade),
        "material_presets": len(presets_by_code),
        "seized_valves": 0,
        "bagged_hydrants": 0,
        "watermain_break_wos": 0,
        "restoration_wos": 0,
        "sewer_backup_wos": 0,
        "cctv_followup_wos": 0,
        "storm_wos": 0,
        "daily_wos": 0,
        "work_orders_total": 0,
        "incident_reports": 0,
        "watermain_break_reports": 0,
        "sewer_backup_reports": 0,
        "locate_request_reports": 0,
        "inspections": 0,
        "water_quality_readings": 0,
        "low_residual_readings": 0,
        "unreviewed_low_residual": 0,
        "service_requests": 0,
        "time_logs": 0,
        "materials": 0,
        "comments": 0,
        "schedules": 0,
        "audit_logs": 0,
    }

    # -----------------------------------------------------------------------
    # 3. Strategic Seized Valves (3-5 WAT_VLV) so ORO blast-radius delta fires
    # -----------------------------------------------------------------------
    valves = assets_by_class.get("WAT_VLV", [])
    water_mains = assets_by_class.get("WAT_MAIN", [])

    # Prefer valves connected to >= 2 water mains so bypassing them expands isolation zone!
    def _valve_priority_key(v: Asset) -> tuple[int, int, int]:
        adj_mains = [
            nid
            for nid in water_adj.get(v.id, ())
            if (assets_by_id.get(nid) and assets_by_id[nid].class_code == "WAT_MAIN")
        ]
        addr_low = (v.address_cached or "").lower()
        corridor_hit = 1 if any(st in addr_low for st in TIMMINS_BREAK_STREETS) else 0
        return (-min(len(adj_mains), 3), -corridor_hit, v.id)

    ranked_valves = sorted(valves, key=_valve_priority_key)
    target_seized = min(len(ranked_valves), 4 if len(ranked_valves) >= 4 else max(1, len(ranked_valves) // 2))
    seized_valves = ranked_valves[:target_seized]
    seized_adjacent_main_ids: list[int] = []

    for v in seized_valves:
        disc_day = pick_seasonal_date(rng, start_day=start_day, end_day=end_day, event_kind="valve_exercise")
        disc_ts = _local_dt_to_utc(disc_day, rng.randint(9, 14), rng.randint(0, 55))
        op = rng.choice(pm_ops)
        v_attrs = dict(v.attrs or {})
        v_attrs.update(
            {
                "seized": True,
                "valve_status": "seized",
                "operable": False,
                "seized_discovered_at": disc_ts.isoformat(),
                "seized_reason": "Corroded stem nut / seized gate in frost zone; requires dig-out replacement",
            }
        )
        v.status = "out_of_service"
        v.condition = 5
        v.attrs = v_attrs
        flag_modified(v, "attrs")
        counts["seized_valves"] += 1

        for nid in water_adj.get(v.id, ()):
            neighbor = assets_by_id.get(nid)
            if neighbor and neighbor.class_code == "WAT_MAIN" and nid not in seized_adjacent_main_ids:
                seized_adjacent_main_ids.append(nid)

        v_data, v_cond, v_pass = build_valve_exercise_data(rng, seized=True)
        inspection_rows.append(
            {
                "tenant_id": tid,
                "inspection_number": next_inspection_number(tid),
                "kind": "valve_exercise",
                "status": "approved",
                "asset_id": v.id,
                "performed_at": disc_ts,
                "performed_by": op.id,
                "overall_condition": v_cond,
                "pass": v_pass,
                "notes": (
                    f"Valve {v.asset_uid} seized at {v_data['turns_to_close']} turns — "
                    "marked out_of_service for ORO isolation bypass."
                ),
                "data": v_data,
                "attrs": {"simulated": True, "seized_valve_discovery": True},
                "task_data": {},
                "created_at": disc_ts,
                "updated_at": disc_ts,
            }
        )
        audit_rows.append(
            {
                "tenant_id": tid,
                "user_id": op.id,
                "occurred_at": disc_ts,
                "entity_type": "Asset",
                "entity_id": str(v.id),
                "action": "update",
                "before": {"status": "active", "seized": False},
                "after": {
                    "asset_uid": v.asset_uid,
                    "status": "out_of_service",
                    "seized": True,
                    "valve_status": "seized",
                },
                "ip": None,
                "user_agent": "simulate-timmins-year",
            }
        )

    # -----------------------------------------------------------------------
    # 4. Currently Bagged Hydrants (3-4 WAT_HYD) + Historical Unbagged Trail
    # -----------------------------------------------------------------------
    hydrants = assets_by_class.get("WAT_HYD", [])
    bagged_reasons = (
        "Broken operating stem after snowplow impact",
        "Barrel froze below drain port; scheduled for thaw & repair",
        "Aux isolation valve leaking — bagged pending spring dig",
        "Nozzle threads stripped during winter flow check",
    )
    active_bag_target = min(len(hydrants), 4 if scale >= 0.5 else 2)
    chosen_bag_hyds = rng.sample(hydrants, k=min(len(hydrants), active_bag_target + 2)) if hydrants else []
    bagged_hydrant_ids: set[int] = set()

    for idx, hyd in enumerate(chosen_bag_hyds):
        op = rng.choice(pm_ops)
        contact = rng.choice(TIMMINS_FIRE_DISPATCH_CONTACTS)
        reason = bagged_reasons[idx % len(bagged_reasons)]
        ref_code = f"TFD-{year}-{1040 + idx * 17}"

        if idx < active_bag_target:
            bag_ts = ref_now - timedelta(days=rng.randint(2, 18), hours=rng.randint(1, 8))
            notified_ts = bag_ts + timedelta(minutes=rng.randint(4, 16))
            h_attrs = dict(hyd.attrs or {})
            h_attrs["bagged"] = True
            h_attrs["bag_status"] = {
                "bagged": True,
                "bagged_at": bag_ts.isoformat(),
                "bagged_by_user_id": op.id,
                "previous_status": "active",
                "reason": reason,
                "fire_dept_notified": True,
                "fire_dept_notified_at": notified_ts.isoformat(),
                "fire_dept_contact": contact,
                "fire_dept_reference": ref_code,
                "notes": "Orange out-of-service bag installed; Timmins Fire Dispatch logged.",
                "returned_to_service_at": None,
                "returned_by_user_id": None,
                "fire_dept_return_notified_at": None,
            }
            hyd.attrs = h_attrs
            hyd.status = "out_of_service"
            flag_modified(hyd, "attrs")
            bagged_hydrant_ids.add(hyd.id)
            counts["bagged_hydrants"] += 1
            audit_rows.append(
                {
                    "tenant_id": tid,
                    "user_id": op.id,
                    "occurred_at": bag_ts,
                    "entity_type": "Asset",
                    "entity_id": str(hyd.id),
                    "action": "hydrant.bagged",
                    "before": {"status": "active", "bagged": False},
                    "after": {
                        "asset_uid": hyd.asset_uid,
                        "status": "out_of_service",
                        "bagged": True,
                        "reason": reason,
                        "fire_dept_notified": True,
                        "fire_dept_notified_at": notified_ts.isoformat(),
                        "fire_dept_contact": contact,
                        "fire_dept_reference": ref_code,
                    },
                    "ip": None,
                    "user_agent": "simulate-timmins-year",
                }
            )
        else:
            # Historical winter bagging later returned to service
            bag_day = pick_seasonal_date(
                rng, start_day=start_day, end_day=end_day - timedelta(days=25), event_kind="watermain_break"
            )
            bag_ts = _local_dt_to_utc(bag_day, rng.randint(8, 15), rng.randint(0, 50))
            ret_ts = bag_ts + timedelta(days=rng.randint(3, 14), hours=2)
            audit_rows.append(
                {
                    "tenant_id": tid,
                    "user_id": op.id,
                    "occurred_at": bag_ts,
                    "entity_type": "Asset",
                    "entity_id": str(hyd.id),
                    "action": "hydrant.bagged",
                    "before": {"status": "active", "bagged": False},
                    "after": {
                        "asset_uid": hyd.asset_uid,
                        "status": "out_of_service",
                        "bagged": True,
                        "reason": "Frozen barrel during -32°C cold snap",
                        "fire_dept_notified": True,
                        "fire_dept_notified_at": (bag_ts + timedelta(minutes=8)).isoformat(),
                        "fire_dept_contact": contact,
                        "fire_dept_reference": ref_code,
                    },
                    "ip": None,
                    "user_agent": "simulate-timmins-year",
                }
            )
            audit_rows.append(
                {
                    "tenant_id": tid,
                    "user_id": op.id,
                    "occurred_at": ret_ts,
                    "entity_type": "Asset",
                    "entity_id": str(hyd.id),
                    "action": "hydrant.returned_to_service",
                    "before": {"status": "out_of_service", "bagged": True},
                    "after": {
                        "asset_uid": hyd.asset_uid,
                        "status": "active",
                        "bagged": False,
                        "returned_to_service_at": ret_ts.isoformat(),
                        "fire_dept_return_notified": True,
                        "fire_dept_return_notified_at": (ret_ts + timedelta(minutes=10)).isoformat(),
                        "fire_dept_contact": contact,
                        "fire_dept_reference": f"{ref_code}-CLR",
                    },
                    "ip": None,
                    "user_agent": "simulate-timmins-year",
                }
            )

    db.session.flush()

    # -----------------------------------------------------------------------
    # 5. All 6 Inspection Types (seed BEFORE sewer_backup reports so PACP
    #    defects show up inside sewer_trace snapshots!)
    # -----------------------------------------------------------------------
    san_mains = assets_by_class.get("SAN_MAIN", [])
    san_mhs = assets_by_class.get("SAN_MH", [])
    san_lfts = assets_by_class.get("SAN_LFT", [])
    stm_cbs = assets_by_class.get("STM_CB", [])
    stm_mains = assets_by_class.get("STM_MAIN", [])

    kind_counts: dict[str, int] = {
        "hydrant_flow": max(4, round(85 * scale * months / 12)),
        "valve_exercise": max(4, round(90 * scale * months / 12)),
        "manhole": max(3, round(55 * scale * months / 12)),
        "catch_basin": max(4, round(70 * scale * months / 12)),
        "lift_station_round": max(4, round(60 * scale * months / 12)),
        "cctv": max(4, round(36 * scale * months / 12)),
    }

    for kind, target_n in kind_counts.items():
        if kind == "hydrant_flow":
            pool = [h for h in hydrants if h.id not in bagged_hydrant_ids] or hydrants
            ops_pool = pm_ops + water_ops
        elif kind == "valve_exercise":
            pool = [v for v in valves if v.status == "active"] or valves
            ops_pool = pm_ops + water_ops
        elif kind == "manhole":
            pool = san_mhs
            ops_pool = sewer_ops
        elif kind == "catch_basin":
            pool = stm_cbs
            ops_pool = storm_ops
        elif kind == "lift_station_round":
            pool = san_lfts
            ops_pool = sewer_ops
        else:
            pool = san_mains + stm_mains
            ops_pool = sewer_ops

        if not pool:
            continue

        for _ in range(target_n):
            ins_day = pick_seasonal_date(rng, start_day=start_day, end_day=end_day, event_kind=kind, workdays_only=True)
            ins_ts = _local_dt_to_utc(ins_day, rng.randint(8, 15), rng.randint(0, 55))
            asset = rng.choice(pool)
            op = rng.choice(ops_pool)
            ins_status = "submitted" if (end_day - ins_day).days <= 12 else "approved"
            ins_attrs: dict[str, Any] = {"simulated": True, "season": season_for_month(ins_day.month)}

            if kind == "hydrant_flow":
                data, nfpa_cls, cond, passed = build_hydrant_flow_data(rng)
                ins_attrs["nfpa_class"] = nfpa_cls
                notes = (
                    f"NFPA 291 flow test: {data['calc_gpm_at_20psi']} GPM @ 20 psi "
                    f"(Class {nfpa_cls} / {data['color_class']})."
                )
            elif kind == "valve_exercise":
                data, cond, passed = build_valve_exercise_data(rng, seized=False)
                notes = f"Exercised {data['turns_to_close']}/{data['expected_turns']} turns; valve box flushed."
            elif kind == "manhole":
                data, cond, passed = build_manhole_data(rng)
                notes = (
                    f"Manhole inspection at {asset.address_cached or asset.asset_uid}; "
                    f"infiltration {data['infiltration_lpm']} L/min."
                )
            elif kind == "catch_basin":
                data, cond, passed = build_catch_basin_data(rng)
                notes = (
                    f"Sump sediment {data['sediment_depth_m']}m / {data['sump_depth_m']}m; "
                    f"{'flagged for vac clearing' if data['needs_cleaning'] else 'clear flow'}."
                )
            elif kind == "lift_station_round":
                data, cond, passed = build_lift_station_data(rng)
                notes = (
                    f"Station round: wet well {data['wet_well_level_m']}m; "
                    f"{'ALARM: ' + data['alarms'][0] if data['alarms'] else 'pumps & generator normal'}."
                )
            else:
                up_mh = (sewer_up_mh.get(asset.id) or [None])[0]
                dn_mh = (sewer_dn_mh.get(asset.id) or [None])[0]
                length_val = float(asset.length_m) if asset.length_m is not None else 95.0
                data, cond, passed = build_cctv_pacp_data(
                    rng,
                    upstream_mh=up_mh,
                    downstream_mh=dn_mh,
                    length_m=length_val,
                )
                ratings = data["ratings"]
                notes = (
                    f"PACP 7.0 CCTV survey ({data['length_surveyed_m']}m): "
                    f"Structural QR={ratings['structural_qr']}, O&M QR={ratings['om_qr']}."
                )

            inspection_rows.append(
                {
                    "tenant_id": tid,
                    "inspection_number": next_inspection_number(tid),
                    "kind": kind,
                    "status": ins_status,
                    "asset_id": asset.id,
                    "performed_at": ins_ts,
                    "performed_by": op.id,
                    "overall_condition": cond,
                    "pass": passed,
                    "notes": notes,
                    "data": data,
                    "attrs": ins_attrs,
                    "task_data": {},
                    "created_at": ins_ts,
                    "updated_at": ins_ts,
                }
            )

    # Guarantee deterministic PACP CCTV defects on the featured Quick Tour sewer
    # main (`GET /api/v1/assets?class=SAN_MAIN&page_size=1`, ordered by
    # created_at DESC, id DESC), plus `SMAIN-00077` if present and the first
    # linked `SAN_MAIN` — so the `/try-demo` Quick Tour sewer-clearing trace
    # always renders both Setup/Check manholes AND realistic Grade 4 PACP defects.
    if san_mains and sewer_ops:
        latest_cctv_ts_by_asset: dict[int, datetime] = {}
        for row in inspection_rows:
            if row["kind"] == "cctv" and row["asset_id"] is not None:
                aid = int(row["asset_id"])
                prev_ts = latest_cctv_ts_by_asset.get(aid)
                if prev_ts is None or row["performed_at"] > prev_ts:
                    latest_cctv_ts_by_asset[aid] = row["performed_at"]

        linked_both_san_mains = [m for m in san_mains if m.id in sewer_up_mh and m.id in sewer_dn_mh]
        newest_san_main = max(san_mains, key=lambda m: (m.created_at, m.id))
        featured_candidates: list[Asset] = [newest_san_main]
        if linked_both_san_mains:
            newest_linked = max(linked_both_san_mains, key=lambda m: (m.created_at, m.id))
            featured_candidates.append(newest_linked)
        smain_77 = next((m for m in san_mains if m.asset_uid == "SMAIN-00077"), None)
        if smain_77 is not None:
            featured_candidates.append(smain_77)
        if linked_both_san_mains:
            featured_candidates.append(min(linked_both_san_mains, key=lambda m: m.id))

        featured_seen: set[int] = set()
        cctv_lead_op = next(
            (u for u in sewer_ops if u.email.startswith("c.stjean@")),
            sewer_ops[0],
        )
        base_feat_ts = min(ref_now - timedelta(hours=2), _local_dt_to_utc(end_day, 14, 15))
        for feat_main in featured_candidates:
            if feat_main.id in featured_seen:
                continue
            featured_seen.add(feat_main.id)
            prev_ts = latest_cctv_ts_by_asset.get(feat_main.id)
            feat_ts = base_feat_ts
            if prev_ts is not None and feat_ts <= prev_ts:
                feat_ts = min(ref_now, prev_ts + timedelta(minutes=15))
            up_mh = (sewer_up_mh.get(feat_main.id) or [None])[0]
            dn_mh = (sewer_dn_mh.get(feat_main.id) or [None])[0]
            length_val = float(feat_main.length_m) if feat_main.length_m is not None else 95.0
            feat_data, feat_cond, feat_pass = build_featured_cctv_pacp_data(
                upstream_mh=up_mh,
                downstream_mh=dn_mh,
                length_m=length_val,
            )
            inspection_rows.append(
                {
                    "tenant_id": tid,
                    "inspection_number": next_inspection_number(tid),
                    "kind": "cctv",
                    "status": "approved",
                    "asset_id": feat_main.id,
                    "performed_at": feat_ts,
                    "performed_by": cctv_lead_op.id,
                    "overall_condition": feat_cond,
                    "pass": feat_pass,
                    "notes": (
                        f"PACP 7.0 CCTV survey ({feat_data['length_surveyed_m']}m): "
                        "Grade 4 root mass (RMJ) & frost-heave fracture (FM) — "
                        "jet upstream from setup manhole and schedule CIPP rehab."
                    ),
                    "data": feat_data,
                    "attrs": {
                        "simulated": True,
                        "featured_quick_tour": True,
                        "season": season_for_month(feat_ts.month),
                    },
                    "task_data": {},
                    "created_at": feat_ts,
                    "updated_at": feat_ts,
                }
            )

    counts["inspections"] = _bulk_insert(Inspection, inspection_rows)
    db.session.flush()

    # -----------------------------------------------------------------------
    # 6. Winter Watermain Breaks + 811 Locates + IncidentReports + Spring
    #    Contracted Restorations
    # -----------------------------------------------------------------------
    # Prioritize cast-iron mains and mains on major Timmins corridors & near seized valves.
    cast_iron_mains = [m for m in water_mains if (m.material or "").lower() == "cast iron"]
    corridor_mains = [
        m for m in water_mains if any(st in (m.address_cached or "").lower() for st in TIMMINS_BREAK_STREETS)
    ]
    break_main_pool = cast_iron_mains or corridor_mains or water_mains

    n_breaks = max(4, round(32 * scale * months / 12))
    paving_contractor = contractors_by_trade["paving_restoration"]
    hydrovac_contractor = contractors_by_trade["hydrovac"]
    traffic_contractor = contractors_by_trade["general"]

    break_wo_meta: list[dict[str, Any]] = []
    break_wo_rows: list[dict[str, Any]] = []
    restoration_specs: list[dict[str, Any]] = []

    for i in range(n_breaks):
        if i < len(seized_adjacent_main_ids):
            main = assets_by_id[seized_adjacent_main_ids[i]]
        else:
            main = rng.choice(break_main_pool) if break_main_pool else None

        b_day = pick_seasonal_date(rng, start_day=start_day, end_day=end_day, event_kind="watermain_break")
        season = season_for_month(b_day.month)
        # ~65% of winter breaks happen after-hours or on weekends -> real CBA OT & 3-hr call-ins!
        is_after_hours = (season == "winter" and rng.random() < 0.68) or (rng.random() < 0.35)
        start_hr = rng.choice((0, 1, 2, 3, 4, 5, 17, 18, 20, 21, 22, 23)) if is_after_hours else rng.randint(7, 14)
        start_ts = _local_dt_to_utc(b_day, start_hr, rng.randint(0, 50))
        if start_ts > ref_now - timedelta(hours=2):
            start_ts = ref_now - timedelta(hours=rng.randint(3, 12))

        is_recent_active = i == n_breaks - 1 and (ref_now - start_ts).days < 14
        wo_status = "in_progress" if is_recent_active else "completed"
        duration_h = rng.choice((2.0, 2.5, 4.5, 6.0, 7.5))
        comp_ts = (
            None
            if wo_status != "completed"
            else min(ref_now - timedelta(minutes=20), start_ts + timedelta(hours=duration_h))
        )

        use_emergency_override = (i == 1) or ((i % 4 == 1) and season == "winter")
        ticket_no = f"ON1C-{b_day.year}-{200400 + i * 37}"
        locate_req_ts = start_ts - timedelta(minutes=rng.randint(25, 70))
        locate_info: dict[str, Any] = {
            "required": True,
            "provider": "Ontario One Call",
            "ticket_number": ticket_no,
            "status": "pending" if use_emergency_override else "cleared",
            "requested_at": locate_req_ts.isoformat(),
            "cleared_at": None if use_emergency_override else (start_ts - timedelta(minutes=5)).isoformat(),
            "expires_at": (start_ts + timedelta(days=30)).isoformat(),
            "notes": (
                "Emergency verbal override authorized by supervisor — active arterial washout"
                if use_emergency_override
                else "Emergency 2-hour gas/hydro locate cleared on site"
            ),
        }

        op_lead = rng.choice(water_ops)
        op_helper = rng.choice([u for u in water_ops if u.id != op_lead.id] or water_ops)
        crew = (
            crews_by_key["schumacher_sp_water"]
            if "schumacher" in (main.address_cached or "").lower() or "porcupine" in (main.address_cached or "").lower()
            else crews_by_key["central_water"]
        )
        addr_label = main.address_cached if main and main.address_cached else "Algonquin Blvd E, Timmins"
        diam = main.diameter_mm if main and main.diameter_mm else 200
        mat = main.material if main and main.material else "cast iron"
        wo_num = next_wo_number(tid)

        attrs: dict[str, Any] = {
            "simulated": True,
            "domain": "water",
            "season": season,
            "is_call_in": is_after_hours,
            "locate": locate_info,
        }
        if use_emergency_override:
            attrs["emergency_locate_override"] = True
            attrs["override_reason"] = "Active frost-heave main break undermining roadway; hydrovac daylighting used."

        break_wo_rows.append(
            {
                "tenant_id": tid,
                "wo_number": wo_num,
                "type": "reactive",
                "category": "main_break",
                "priority": "emergency",
                "status": wo_status,
                "title": f"Watermain Break ({diam}mm {mat}) — {addr_label}"[:200],
                "description": (
                    f"Emergency {season} watermain break on {diam}mm {mat} main near {addr_label}. "
                    f"Frost depth ~2.2m; crew isolated block and excavated with hydrovac support."
                ),
                "asset_id": main.id if main else None,
                "location": _point_from_asset(main),
                "scheduled_for": start_ts,
                "started_at": start_ts,
                "completed_at": comp_ts,
                "reported_by": intake_user.id,
                "assigned_to": op_lead.id,
                "crew_id": crew.id,
                "resolution": (
                    f"Installed {diam}mm full-circle stainless repair clamp, flushed hydrant, verified Cl2 residual."
                    if wo_status == "completed"
                    else None
                ),
                "attrs": attrs,
                "task_data": {},
                "created_at": locate_req_ts,
                "updated_at": comp_ts or start_ts,
            }
        )
        break_wo_meta.append(
            {
                "wo_number": wo_num,
                "main": main,
                "start_ts": start_ts,
                "comp_ts": comp_ts,
                "op_lead": op_lead,
                "op_helper": op_helper,
                "is_after_hours": is_after_hours,
                "use_emergency_override": use_emergency_override,
                "locate_info": locate_info,
                "addr_label": addr_label,
                "diam": diam,
                "mat": mat,
                "season": season,
                "b_day": b_day,
                "wo_status": wo_status,
            }
        )

    break_wo_ids = _bulk_insert_returning_ids(WorkOrder, break_wo_rows)
    counts["watermain_break_wos"] = len(break_wo_ids)

    for wo_id, meta in zip(break_wo_ids, break_wo_meta, strict=True):
        meta["wo_id"] = wo_id
        main = meta["main"]
        start_ts = meta["start_ts"]
        comp_ts = meta["comp_ts"] or (start_ts + timedelta(hours=3))

        if main is not None:
            wo_asset_rows.append(
                {
                    "work_order_id": wo_id,
                    "asset_id": main.id,
                    "tenant_id": tid,
                    "role": "primary",
                    "sequence": 1,
                    "completed_at": meta["comp_ts"],
                    "task_data": {},
                    "created_at": start_ts,
                    "updated_at": comp_ts,
                }
            )

        # Time logs (ensure some short 1.5h-2.25h call-ins so 3-hr CBA minimum top-up triggers!)
        actual_h = rng.choice((1.75, 2.25, 4.5, 6.0)) if meta["is_after_hours"] else rng.choice((3.5, 5.0, 6.5))
        tl_end = start_ts + timedelta(hours=actual_h)
        for worker, role_tag in ((meta["op_lead"], "lead hand"), (meta["op_helper"], "operator")):
            note_prefix = "Emergency call-in — " if meta["is_after_hours"] else "Main break excavation — "
            time_log_rows.append(
                {
                    "work_order_id": wo_id,
                    "tenant_id": tid,
                    "user_id": worker.id,
                    "started_at": start_ts,
                    "ended_at": tl_end,
                    "hours_decimal": Decimal(f"{actual_h:.2f}"),
                    "notes": f"{note_prefix}{role_tag} repair clamp & backfill at {meta['addr_label']}",
                    "created_at": tl_end,
                    "updated_at": tl_end,
                }
            )

        # Materials (matching pipe diameter clamp + bedding stone + cold-mix asphalt + dechlor)
        clamp_code = "CLAMP-300" if meta["diam"] >= 250 else ("CLAMP-200" if meta["diam"] >= 175 else "CLAMP-150")
        for mcode, qty_override in (
            (clamp_code, Decimal("1")),
            ("STONE-BED-19", Decimal(str(rng.choice((3, 4, 6))))),
            ("ASPHALT-COLD", Decimal(str(rng.choice((6, 8, 12))))),
            ("DECHLOR-TAB", Decimal("1")),
        ):
            p = presets_by_code.get(mcode)
            if p is not None:
                material_rows.append(
                    {
                        "work_order_id": wo_id,
                        "material_code": p.code,
                        "description": p.description,
                        "quantity": qty_override,
                        "unit": p.unit,
                        "unit_cost": p.unit_cost,
                        "created_at": comp_ts,
                        "updated_at": comp_ts,
                    }
                )

        comment_rows.append(
            {
                "tenant_id": tid,
                "entity_type": "work_order",
                "entity_id": wo_id,
                "body": (
                    f"Isolated {meta['diam']}mm {meta['mat']} main; circular frost break clamped. "
                    "Backfilled with 19mm clear stone and temporary cold-mix patch. "
                    "Flagged for spring asphalt restoration."
                ),
                "created_by": meta["op_lead"].id,
                "created_at": comp_ts,
                "updated_at": comp_ts,
            }
        )

        # Audit locate clearance or emergency locate override
        if meta["use_emergency_override"]:
            audit_rows.append(
                {
                    "tenant_id": tid,
                    "user_id": water_super.id,
                    "occurred_at": start_ts,
                    "entity_type": "WorkOrder",
                    "entity_id": str(wo_id),
                    "action": "wo_transition",
                    "before": {"status": "open"},
                    "after": {
                        "wo_number": meta["wo_number"],
                        "status": "in_progress",
                        "emergency_locate_override": True,
                        "override_reason": (
                            "Active frost-heave main break undermining roadway; hydrovac daylighting used."
                        ),
                    },
                    "ip": None,
                    "user_agent": "simulate-timmins-year",
                }
            )
        else:
            audit_rows.append(
                {
                    "tenant_id": tid,
                    "user_id": water_super.id,
                    "occurred_at": start_ts - timedelta(minutes=5),
                    "entity_type": "WorkOrder",
                    "entity_id": str(wo_id),
                    "action": "wo_locate_update",
                    "before": {"status": "pending"},
                    "after": meta["locate_info"],
                    "ip": None,
                    "user_agent": "simulate-timmins-year",
                }
            )

        # Spawn spring paving restoration WO for ~75% of breaks
        if rng.random() < 0.78:
            surface = rng.choice(("asphalt", "asphalt_and_curb", "boulevard_sod"))
            dims = rng.choice(("3.5m x 2.5m", "4.0m x 3.0m", "5.0m x 2.5m", "6.0m x 3.2m"))
            quoted = Decimal(str(rng.randrange(3400, 14200, 250)))
            # Schedule restoration in warm season (May-Sep) following the break
            if meta["b_day"].month in {5, 6, 7, 8, 9}:
                sched_day = meta["b_day"] + timedelta(days=rng.randint(21, 45))
            else:
                spring_year = meta["b_day"].year if meta["b_day"].month <= 4 else meta["b_day"].year + 1
                sched_day = date(spring_year, rng.randint(5, 7), rng.randint(5, 26))
            if sched_day <= end_day - timedelta(days=14):
                rest_status = "completed"
                invoiced = (quoted * Decimal(str(round(rng.uniform(0.94, 1.08), 2)))).quantize(Decimal("0.01"))
                rest_comp_ts = _local_dt_to_utc(sched_day + timedelta(days=rng.randint(1, 5)), 15, 0)
                signoff_by = water_super.id
            else:
                rest_status = rng.choice(("open", "assigned"))
                invoiced = None
                rest_comp_ts = None
                signoff_by = None

            rest_wo_num = next_wo_number(tid)
            restoration_specs.append(
                {
                    "parent_wo_id": wo_id,
                    "parent_wo_number": meta["wo_number"],
                    "surface": surface,
                    "row": {
                        "tenant_id": tid,
                        "wo_number": rest_wo_num,
                        "type": "planned",
                        "category": "repair",
                        "priority": "normal",
                        "status": rest_status,
                        "title": f"Restoration ({surface}) — {meta['addr_label']}"[:200],
                        "description": (
                            f"Spring surface restoration ({surface}, {dims}) spawned from "
                            f"{meta['wo_number']} watermain break repair."
                        ),
                        "asset_id": main.id if main else None,
                        "location": _point_from_asset(main),
                        "scheduled_for": _local_dt_to_utc(sched_day, 8, 0),
                        "due_by": _local_dt_to_utc(sched_day + timedelta(days=21), 16, 0),
                        "started_at": _local_dt_to_utc(sched_day, 8, 30) if rest_status == "completed" else None,
                        "completed_at": rest_comp_ts,
                        "reported_by": water_super.id,
                        "contractor_id": paving_contractor.id,
                        "po_number": paving_contractor.active_po_number,
                        "quoted_cost": quoted,
                        "invoiced_cost": invoiced,
                        "contractor_signed_off_at": rest_comp_ts,
                        "contractor_signed_off_by": signoff_by,
                        "resolution": (
                            f"Hot-mix asphalt & curb restored to City of Timmins OPSD spec ({dims})."
                            if rest_status == "completed"
                            else None
                        ),
                        "attrs": {
                            "simulated": True,
                            "domain": "water",
                            "restoration": {
                                "parent_wo_number": meta["wo_number"],
                                "parent_wo_id": wo_id,
                                "surface_type": surface,
                                "dimensions": dims,
                                "address": meta["addr_label"],
                                "spawned_at": comp_ts.isoformat(),
                                "spawned_by": water_super.id,
                            },
                        },
                        "task_data": {},
                        "created_at": comp_ts,
                        "updated_at": rest_comp_ts or comp_ts,
                    },
                }
            )

    rest_wo_ids = _bulk_insert_returning_ids(WorkOrder, [s["row"] for s in restoration_specs])
    counts["restoration_wos"] = len(rest_wo_ids)
    for child_id, rspec in zip(rest_wo_ids, restoration_specs, strict=True):
        child_row = rspec["row"]
        if child_row["asset_id"] is not None:
            wo_asset_rows.append(
                {
                    "work_order_id": child_id,
                    "asset_id": child_row["asset_id"],
                    "tenant_id": tid,
                    "role": "primary",
                    "sequence": 1,
                    "completed_at": child_row["completed_at"],
                    "task_data": {},
                    "created_at": child_row["created_at"],
                    "updated_at": child_row["updated_at"],
                }
            )
        entity_link_rows.append(
            {
                "tenant_id": tid,
                "source_type": "work_order",
                "source_id": rspec["parent_wo_id"],
                "target_type": "work_order",
                "target_id": child_id,
                "kind": "parent_of",
                "note": f"Spring restoration ({rspec['surface']})",
                "created_by": water_super.id,
                "created_at": child_row["created_at"],
                "updated_at": child_row["created_at"],
            }
        )
        audit_rows.append(
            {
                "tenant_id": tid,
                "user_id": water_super.id,
                "occurred_at": child_row["created_at"],
                "entity_type": "WorkOrder",
                "entity_id": str(child_id),
                "action": "wo_spawn_restoration",
                "before": None,
                "after": {
                    "parent_wo_number": rspec["parent_wo_number"],
                    "child_wo_number": child_row["wo_number"],
                    "surface_type": rspec["surface"],
                    "contractor_id": child_row["contractor_id"],
                    "po_number": child_row["po_number"],
                },
                "ip": None,
                "user_agent": "simulate-timmins-year",
            }
        )

    # -----------------------------------------------------------------------
    # 7. Spring Thaw Sewer Backups + Spawned CCTV Follow-Ups + Storm Flooding
    # -----------------------------------------------------------------------
    # Prefer SAN_MAINs that have upstream/downstream manholes for rich sewer_trace snapshots.
    linked_san_mains = [m for m in san_mains if m.id in sewer_up_mh or m.id in sewer_dn_mh]
    backup_main_pool = linked_san_mains or san_mains

    n_backups = max(4, round(24 * scale * months / 12))
    cctv_contractor = contractors_by_trade["cctv_cipp"]
    electrical_contractor = contractors_by_trade["electrical"]
    thaw_contractor = contractors_by_trade["excavation"]

    backup_wo_rows: list[dict[str, Any]] = []
    backup_wo_meta: list[dict[str, Any]] = []
    cctv_followup_specs: list[dict[str, Any]] = []

    for i in range(n_backups):
        smain = rng.choice(backup_main_pool) if backup_main_pool else None
        s_day = pick_seasonal_date(rng, start_day=start_day, end_day=end_day, event_kind="sewer_backup")
        season = season_for_month(s_day.month)
        after_hrs = rng.random() < 0.35
        start_hr = rng.choice((18, 19, 20, 21, 22, 6)) if after_hrs else rng.randint(7, 14)
        start_ts = _local_dt_to_utc(s_day, start_hr, rng.randint(0, 50))
        if start_ts > ref_now - timedelta(hours=2):
            start_ts = ref_now - timedelta(hours=rng.randint(3, 10))
        dur_h = rng.choice((2.0, 3.0, 4.0, 5.0))
        comp_ts = min(ref_now - timedelta(minutes=15), start_ts + timedelta(hours=dur_h))

        op = rng.choice(sewer_ops)
        responsibility = (
            "municipal_main"
            if i % 2 == 0
            else ("private_lateral" if (i == 1 or rng.random() < 0.75) else "municipal_main")
        )
        cause = rng.choice(
            ("grease_fats_oils", "tree_roots", "spring_infiltration_surcharge", "rags_wipes", "sag_or_offset_joint")
            if responsibility == "municipal_main"
            else ("private_root_intrusion", "private_lateral_collapse", "private_grease_blockage")
        )
        addr_label = smain.address_cached if smain and smain.address_cached else "Cedar St S, Timmins"
        wo_num = next_wo_number(tid)

        backup_wo_rows.append(
            {
                "tenant_id": tid,
                "wo_number": wo_num,
                "type": "reactive",
                "category": "cleaning",
                "priority": "high" if responsibility == "municipal_main" else "normal",
                "status": "completed",
                "title": f"Sewer Backup Response ({responsibility.replace('_', ' ')}) — {addr_label}"[:200],
                "description": (
                    f"Sanitary sewer backup investigation and high-pressure jetting near {addr_label}. "
                    f"Root cause: {cause.replace('_', ' ')}."
                ),
                "asset_id": smain.id if smain else None,
                "location": _point_from_asset(smain),
                "scheduled_for": start_ts,
                "started_at": start_ts,
                "completed_at": comp_ts,
                "reported_by": intake_user.id,
                "assigned_to": op.id,
                "crew_id": crews_by_key["porcupine_mountjoy_sewer"].id,
                "resolution": (
                    "Main jetted downstream-to-upstream from setup manhole; normal flow confirmed at check manhole."
                    if responsibility == "municipal_main"
                    else "Municipal main flowing clear at both manholes; advised homeowner of private lateral blockage."
                ),
                "attrs": {
                    "simulated": True,
                    "domain": "sewer",
                    "season": season,
                    "is_call_in": after_hrs,
                    "cba_premiums": ["sewer_premium_per_hr", "confined_space_per_hr"],
                },
                "task_data": {
                    "site_assessed": True,
                    "blockage_cleared": True,
                    "flow_restored": True,
                    "likely_cause": cause,
                },
                "created_at": start_ts - timedelta(minutes=20),
                "updated_at": comp_ts,
            }
        )
        backup_wo_meta.append(
            {
                "wo_number": wo_num,
                "main": smain,
                "start_ts": start_ts,
                "comp_ts": comp_ts,
                "op": op,
                "after_hrs": after_hrs,
                "dur_h": dur_h,
                "responsibility": responsibility,
                "cause": cause,
                "addr_label": addr_label,
                "s_day": s_day,
            }
        )

    backup_wo_ids = _bulk_insert_returning_ids(WorkOrder, backup_wo_rows)
    counts["sewer_backup_wos"] = len(backup_wo_ids)

    for wo_id, meta in zip(backup_wo_ids, backup_wo_meta, strict=True):
        meta["wo_id"] = wo_id
        smain = meta["main"]
        start_ts = meta["start_ts"]
        comp_ts = meta["comp_ts"]

        if smain is not None:
            wo_asset_rows.append(
                {
                    "work_order_id": wo_id,
                    "asset_id": smain.id,
                    "tenant_id": tid,
                    "role": "primary",
                    "sequence": 1,
                    "completed_at": comp_ts,
                    "task_data": {},
                    "created_at": start_ts,
                    "updated_at": comp_ts,
                }
            )

        note_tag = "Emergency call-in — " if meta["after_hrs"] else ""
        time_log_rows.append(
            {
                "work_order_id": wo_id,
                "tenant_id": tid,
                "user_id": meta["op"].id,
                "started_at": start_ts,
                "ended_at": start_ts + timedelta(hours=meta["dur_h"]),
                "hours_decimal": Decimal(f"{meta['dur_h']:.2f}"),
                "notes": (
                    f"{note_tag}Sewer jetting & vac clearing (confined space gas monitor active) "
                    f"at {meta['addr_label']}"
                ),
                "created_at": comp_ts,
                "updated_at": comp_ts,
            }
        )

        comment_rows.append(
            {
                "tenant_id": tid,
                "entity_type": "work_order",
                "entity_id": wo_id,
                "body": (
                    f"Completed {rng.randint(2, 4)} jetting passes; "
                    f"confirmed {meta['responsibility'].replace('_', ' ')}. "
                    f"Cause: {meta['cause'].replace('_', ' ')}."
                ),
                "created_by": meta["op"].id,
                "created_at": comp_ts,
                "updated_at": comp_ts,
            }
        )

        # Spawn CCTV follow-up WO for municipal_main backups
        if meta["responsibility"] == "municipal_main":
            cctv_wo_num = next_wo_number(tid)
            meta["cctv_followup_wo_number"] = cctv_wo_num
            sched_ts = comp_ts + timedelta(days=rng.randint(3, 14))
            done = sched_ts < ref_now - timedelta(days=5)
            quoted = Decimal(str(rng.randrange(1400, 3800, 150)))
            invoiced = (quoted * Decimal("1.02")).quantize(Decimal("0.01")) if done else None
            use_contractor = rng.random() < 0.70
            cctv_followup_specs.append(
                {
                    "parent_wo_id": wo_id,
                    "row": {
                        "tenant_id": tid,
                        "wo_number": cctv_wo_num,
                        "type": "planned",
                        "category": "inspection",
                        "priority": "high",
                        "status": "completed" if done else "open",
                        "title": f"CCTV Follow-Up Survey — {meta['addr_label']}"[:200],
                        "description": f"Post-backup PACP CCTV inspection spawned from {meta['wo_number']}.",
                        "asset_id": smain.id if smain else None,
                        "location": _point_from_asset(smain),
                        "scheduled_for": sched_ts,
                        "due_by": sched_ts + timedelta(days=14),
                        "started_at": sched_ts if done else None,
                        "completed_at": (sched_ts + timedelta(hours=3)) if done else None,
                        "reported_by": sewer_super.id,
                        "assigned_to": None if use_contractor else meta["op"].id,
                        "crew_id": None if use_contractor else crews_by_key["porcupine_mountjoy_sewer"].id,
                        "contractor_id": cctv_contractor.id if use_contractor else None,
                        "po_number": cctv_contractor.active_po_number if use_contractor else None,
                        "quoted_cost": quoted if use_contractor else None,
                        "invoiced_cost": invoiced if use_contractor else None,
                        "contractor_signed_off_at": (sched_ts + timedelta(hours=4))
                        if (done and use_contractor)
                        else None,
                        "contractor_signed_off_by": sewer_super.id if (done and use_contractor) else None,
                        "attrs": {
                            "simulated": True,
                            "domain": "sewer",
                            "spawned_from_backup_wo": meta["wo_number"],
                        },
                        "task_data": {},
                        "created_at": comp_ts,
                        "updated_at": (sched_ts + timedelta(hours=3)) if done else comp_ts,
                    },
                }
            )

    cctv_wo_ids = _bulk_insert_returning_ids(WorkOrder, [s["row"] for s in cctv_followup_specs])
    counts["cctv_followup_wos"] = len(cctv_wo_ids)
    for child_id, cspec in zip(cctv_wo_ids, cctv_followup_specs, strict=True):
        entity_link_rows.append(
            {
                "tenant_id": tid,
                "source_type": "work_order",
                "source_id": cspec["parent_wo_id"],
                "target_type": "work_order",
                "target_id": child_id,
                "kind": "parent_of",
                "note": "Post-backup CCTV follow-up inspection",
                "created_by": sewer_super.id,
                "created_at": cspec["row"]["created_at"],
                "updated_at": cspec["row"]["created_at"],
            }
        )

    # Storm spring-thaw flooding + lift-station electrical & winter-thaw contracted WOs
    n_storm_wos = max(3, round(24 * scale * months / 12))
    storm_wo_rows: list[dict[str, Any]] = []
    storm_wo_meta: list[dict[str, Any]] = []
    for i in range(n_storm_wos):
        st_day = pick_seasonal_date(rng, start_day=start_day, end_day=end_day, event_kind="storm_flooding")
        st_ts = _local_dt_to_utc(st_day, rng.randint(7, 15), rng.randint(0, 50))
        if st_ts > ref_now - timedelta(hours=2):
            st_ts = ref_now - timedelta(hours=5)
        comp_ts = min(ref_now - timedelta(minutes=15), st_ts + timedelta(hours=rng.choice((2.0, 3.0, 4.5))))
        op = rng.choice(storm_ops)

        # Mix in a few electrical lift-station & hydrovac/steaming contracted WOs so all 6 contractors have spend!
        if i % 6 == 0 and san_lfts:
            target_asset = rng.choice(san_lfts)
            contractor = electrical_contractor
            cat = "repair"
            dom = "sewer"
            title = f"Lift Station VFD & SCADA Service — {target_asset.address_cached or target_asset.asset_uid}"
            quoted = Decimal(str(rng.randrange(1800, 5200, 200)))
        elif i % 6 == 2 and stm_cbs:
            target_asset = rng.choice(stm_cbs)
            contractor = thaw_contractor if st_day.month in {1, 2, 3, 4} else hydrovac_contractor
            cat = "cleaning"
            dom = "storm"
            title = (
                f"Spring Thaw Catch Basin Steaming & Clearing — {target_asset.address_cached or target_asset.asset_uid}"
            )
            quoted = Decimal(str(rng.randrange(950, 2800, 150)))
        elif i % 6 == 4 and water_mains:
            target_asset = rng.choice(water_mains)
            contractor = traffic_contractor
            cat = "repair"
            dom = "water"
            addr_or_uid = target_asset.address_cached or target_asset.asset_uid
            title = f"Arterial Traffic Control & Emergency Locates — {addr_or_uid}"
            quoted = Decimal(str(rng.randrange(1100, 2600, 100)))
        else:
            target_asset = rng.choice(stm_cbs or stm_mains or assets)
            contractor = None
            cat = "cleaning"
            dom = "storm"
            title = f"Catch Basin Thaw & Flood Relief — {target_asset.address_cached or target_asset.asset_uid}"
            quoted = None

        done = (end_day - st_day).days > 3
        invoiced = (quoted * Decimal("0.98")).quantize(Decimal("0.01")) if (quoted and done) else None
        wo_num = next_wo_number(tid)
        storm_wo_rows.append(
            {
                "tenant_id": tid,
                "wo_number": wo_num,
                "type": "reactive",
                "category": cat,
                "priority": "high" if st_day.month in {3, 4, 5} else "normal",
                "status": "completed" if done else "in_progress",
                "title": title[:200],
                "description": f"Northern Ontario seasonal {dom} operations response.",
                "asset_id": target_asset.id if target_asset else None,
                "location": _point_from_asset(target_asset),
                "scheduled_for": st_ts,
                "started_at": st_ts,
                "completed_at": comp_ts if done else None,
                "reported_by": intake_user.id,
                "assigned_to": op.id if contractor is None else None,
                "crew_id": crews_by_key["storm_cb"].id if contractor is None else None,
                "contractor_id": contractor.id if contractor else None,
                "po_number": contractor.active_po_number if contractor else None,
                "quoted_cost": quoted,
                "invoiced_cost": invoiced,
                "contractor_signed_off_at": comp_ts if (contractor and done) else None,
                "contractor_signed_off_by": sewer_super.id if (contractor and done) else None,
                "attrs": {"simulated": True, "domain": dom, "season": season_for_month(st_day.month)},
                "task_data": {},
                "created_at": st_ts,
                "updated_at": comp_ts if done else st_ts,
            }
        )
        storm_wo_meta.append(
            {"op": op, "st_ts": st_ts, "comp_ts": comp_ts, "contractor": contractor, "asset": target_asset}
        )

    storm_wo_ids = _bulk_insert_returning_ids(WorkOrder, storm_wo_rows)
    counts["storm_wos"] = len(storm_wo_ids)
    for wo_id, meta in zip(storm_wo_ids, storm_wo_meta, strict=True):
        if meta["asset"] is not None:
            wo_asset_rows.append(
                {
                    "work_order_id": wo_id,
                    "asset_id": meta["asset"].id,
                    "tenant_id": tid,
                    "role": "primary",
                    "sequence": 1,
                    "completed_at": meta["comp_ts"],
                    "task_data": {},
                    "created_at": meta["st_ts"],
                    "updated_at": meta["comp_ts"],
                }
            )
        if meta["contractor"] is None:
            hrs = round((meta["comp_ts"] - meta["st_ts"]).total_seconds() / 3600.0, 2)
            time_log_rows.append(
                {
                    "work_order_id": wo_id,
                    "tenant_id": tid,
                    "user_id": meta["op"].id,
                    "started_at": meta["st_ts"],
                    "ended_at": meta["comp_ts"],
                    "hours_decimal": Decimal(f"{max(1.0, hrs):.2f}"),
                    "notes": "Catch basin steaming & spring melt clearing",
                    "created_at": meta["comp_ts"],
                    "updated_at": meta["comp_ts"],
                }
            )
            cb_preset = presets_by_code.get("CB-GRATE-HD")
            if cb_preset and rng.random() < 0.25:
                material_rows.append(
                    {
                        "work_order_id": wo_id,
                        "material_code": cb_preset.code,
                        "description": cb_preset.description,
                        "quantity": Decimal("1"),
                        "unit": cb_preset.unit,
                        "unit_cost": cb_preset.unit_cost,
                        "created_at": meta["comp_ts"],
                        "updated_at": meta["comp_ts"],
                    }
                )

    # -----------------------------------------------------------------------
    # 8. Daily System Route Work Orders (Water / Sewer / Storm across 12 mo)
    # -----------------------------------------------------------------------
    daily_wo_rows: list[dict[str, Any]] = []
    daily_wo_meta: list[dict[str, Any]] = []
    daily_wos_by_domain_day: dict[tuple[str, date], list[int]] = defaultdict(list)

    daily_recipes: dict[str, list[tuple[str, str, str, str]]] = {
        "water": [
            ("WAT-TASK-HYDRANT-FLUSH", "flushing", "Hydrant flushing route", "WAT_HYD"),
            ("WAT-TASK-VALVE-EXERCISE", "valve_exercise", "Valve exercising route", "WAT_VLV"),
            ("WAT-TASK-HYDRANT-FLOW", "inspection", "Hydrant flow test route", "WAT_HYD"),
        ],
        "sewer": [
            ("SEW-TASK-LIFT-STATION", "inspection", "Lift station rounds", "SAN_LFT"),
            ("SEW-TASK-MANHOLE-INSPECT", "inspection", "Manhole inspection route", "SAN_MH"),
            ("SEW-TASK-CCTV", "inspection", "Sewer CCTV survey", "SAN_MAIN"),
        ],
        "storm": [
            ("STM-TASK-CB-INSPECT", "inspection", "Catch basin inspection route", "STM_CB"),
            ("STM-TASK-CB-CLOGGED", "cleaning", "Catch basin clearing route", "STM_CB"),
        ],
    }

    workdays: list[date] = []
    d_cursor = start_day
    while d_cursor <= end_day:
        if d_cursor.weekday() < 5:
            workdays.append(d_cursor)
        d_cursor += timedelta(days=1)

    target_daily = max(6, round(270 * scale * months / 12))
    # Always guarantee today (or last workday) has active daily WOs for field context demos!
    today_workday = end_day if end_day.weekday() < 5 else (end_day - timedelta(days=end_day.weekday() - 4))
    sampled_daily_days: list[tuple[date, str]] = [
        (today_workday, "water"),
        (today_workday, "sewer"),
        (today_workday, "storm"),
    ]
    while len(sampled_daily_days) < target_daily:
        day_pick = rng.choice(workdays) if workdays else end_day
        dom_pick = rng.choices(["water", "sewer", "storm"], weights=[45, 32, 23], k=1)[0]
        sampled_daily_days.append((day_pick, dom_pick))
    sampled_daily_days.sort(key=lambda pair: (pair[0], pair[1]))

    for day_pick, dom in sampled_daily_days:
        task_code, cat, title_prefix, class_code = rng.choice(daily_recipes[dom])
        district = rng.choice(maint_areas).name if maint_areas else "Timmins Central"
        if dom == "water":
            op = rng.choice(water_ops)
            crew = crews_by_key["hydrant_valve_pm" if cat in {"flushing", "valve_exercise"} else "central_water"]
        elif dom == "sewer":
            op = rng.choice(sewer_ops)
            crew = crews_by_key["porcupine_mountjoy_sewer"]
        else:
            op = rng.choice(storm_ops)
            crew = crews_by_key["storm_cb"]

        pool = assets_by_class.get(class_code, []) or assets
        n_stops = min(len(pool), rng.randint(3, 7))
        stops = rng.sample(pool, k=n_stops) if pool else []
        primary_asset = stops[0] if stops else None

        sched_ts = _local_dt_to_utc(day_pick, 7, 30)
        is_today = day_pick == today_workday
        if is_today:
            status = "in_progress"
            started_ts = sched_ts
            comp_ts = None
        elif (end_day - day_pick).days <= 3:
            status = rng.choice(("in_progress", "completed", "assigned"))
            started_ts = sched_ts if status in {"in_progress", "completed"} else None
            comp_ts = _local_dt_to_utc(day_pick, 15, 0) if status == "completed" else None
        else:
            status = rng.choices(["completed", "on_hold"], weights=[94, 6], k=1)[0]
            started_ts = sched_ts
            comp_ts = _local_dt_to_utc(day_pick, 15, rng.choice((0, 15, 30))) if status == "completed" else None

        wo_num = next_wo_number(tid)
        task_def = tasks_by_code.get(task_code)
        daily_wo_rows.append(
            {
                "tenant_id": tid,
                "wo_number": wo_num,
                "type": "planned",
                "category": cat,
                "priority": "normal",
                "status": status,
                "title": f"{title_prefix} — {district}",
                "description": f"Daily {dom} system route covering {n_stops} stops in {district}.",
                "asset_id": primary_asset.id if primary_asset else None,
                "location": _point_from_asset(primary_asset),
                "scheduled_for": sched_ts,
                "started_at": started_ts,
                "completed_at": comp_ts,
                "reported_by": water_super.id if dom == "water" else sewer_super.id,
                "assigned_to": op.id,
                "crew_id": crew.id,
                "task_definition_id": task_def.id if task_def else None,
                "attrs": {
                    "simulated": True,
                    "domain": dom,
                    "district": district,
                    "daily": True,
                    "daily_system_wo": True,
                    "season": season_for_month(day_pick.month),
                },
                "task_data": {},
                "created_at": sched_ts - timedelta(hours=1),
                "updated_at": comp_ts or sched_ts,
            }
        )
        daily_wo_meta.append(
            {
                "day": day_pick,
                "dom": dom,
                "op": op,
                "stops": stops,
                "status": status,
                "sched_ts": sched_ts,
                "started_ts": started_ts,
                "comp_ts": comp_ts,
                "cat": cat,
            }
        )

    daily_wo_ids = _bulk_insert_returning_ids(WorkOrder, daily_wo_rows)
    counts["daily_wos"] = len(daily_wo_ids)
    counts["work_orders_total"] = (
        counts["watermain_break_wos"]
        + counts["restoration_wos"]
        + counts["sewer_backup_wos"]
        + counts["cctv_followup_wos"]
        + counts["storm_wos"]
        + counts["daily_wos"]
    )

    for wo_id, meta in zip(daily_wo_ids, daily_wo_meta, strict=True):
        daily_wos_by_domain_day[(meta["dom"], meta["day"])].append(wo_id)
        for seq, stop_asset in enumerate(meta["stops"], start=1):
            stop_done = (
                meta["started_ts"] + timedelta(minutes=seq * 35)
                if (meta["status"] == "completed" and meta["started_ts"])
                else None
            )
            wo_asset_rows.append(
                {
                    "work_order_id": wo_id,
                    "asset_id": stop_asset.id,
                    "tenant_id": tid,
                    "role": "primary" if seq == 1 else "affected",
                    "sequence": seq,
                    "completed_at": stop_done,
                    "task_data": {},
                    "created_at": meta["sched_ts"],
                    "updated_at": stop_done or meta["sched_ts"],
                }
            )

        if meta["status"] in {"completed", "in_progress"} and meta["started_ts"]:
            # Regular 07:30-15:00 shift (with occasional 1h OT extension to 16:30)
            end_hr = 16 if (meta["status"] == "completed" and rng.random() < 0.14) else 15
            tl_end = (
                _local_dt_to_utc(meta["day"], end_hr, 30 if end_hr == 16 else 0)
                if meta["status"] == "completed"
                else min(ref_now, meta["started_ts"] + timedelta(hours=3))
            )
            if tl_end > meta["started_ts"]:
                hrs = round((tl_end - meta["started_ts"]).total_seconds() / 3600.0, 2)
                note = (
                    "Daily sewer route & confined space checks"
                    if meta["dom"] == "sewer"
                    else f"Daily {meta['dom']} system route ({len(meta['stops'])} stops)"
                )
                time_log_rows.append(
                    {
                        "work_order_id": wo_id,
                        "tenant_id": tid,
                        "user_id": meta["op"].id,
                        "started_at": meta["started_ts"],
                        "ended_at": tl_end,
                        "hours_decimal": Decimal(f"{hrs:.2f}"),
                        "notes": note,
                        "created_at": tl_end,
                        "updated_at": tl_end,
                    }
                )

        if meta["status"] == "completed" and rng.random() < 0.22:
            mcode = {
                "flushing": "DECHLOR-TAB",
                "valve_exercise": "VALVE-BOX-CI",
                "cleaning": "CB-GRATE-HD",
            }.get(meta["cat"], "CURB-BOX-24")
            p = presets_by_code.get(mcode)
            if p is not None:
                material_rows.append(
                    {
                        "work_order_id": wo_id,
                        "material_code": p.code,
                        "description": p.description,
                        "quantity": p.default_qty,
                        "unit": p.unit,
                        "unit_cost": p.unit_cost,
                        "created_at": meta["comp_ts"] or meta["sched_ts"],
                        "updated_at": meta["comp_ts"] or meta["sched_ts"],
                    }
                )

        if meta["status"] == "completed" and rng.random() < 0.35:
            comment_rows.append(
                {
                    "tenant_id": tid,
                    "entity_type": "work_order",
                    "entity_id": wo_id,
                    "body": rng.choice(
                        (
                            "Route completed as scheduled; tie cards verified on site.",
                            "All assigned stops checked and documented.",
                            "Completed daily system rounds with no safety incidents.",
                        )
                    ),
                    "created_by": meta["op"].id,
                    "created_at": meta["comp_ts"] or meta["sched_ts"],
                    "updated_at": meta["comp_ts"] or meta["sched_ts"],
                }
            )

    # Flush WO children BEFORE building IncidentReport snapshots so snapshots include real time logs & materials!
    _bulk_insert(WorkOrderAsset, wo_asset_rows)
    counts["time_logs"] = _bulk_insert(WorkOrderTimeLog, time_log_rows)
    counts["materials"] = _bulk_insert(WorkOrderMaterial, material_rows)
    db.session.flush()

    # -----------------------------------------------------------------------
    # 9. Watermain Break, Sewer Backup & Locate Request IncidentReports
    # -----------------------------------------------------------------------
    incident_rows: list[dict[str, Any]] = []

    # Load break & backup WOs as ORM objects for Phase 3A snapshot builders
    all_incident_wo_ids = break_wo_ids + backup_wo_ids
    wo_objs_by_id = {
        w.id: w
        for w in db.session.scalars(
            select(WorkOrder)
            .where(WorkOrder.tenant_id == tid, WorkOrder.id.in_(all_incident_wo_ids))
            # justified: CLI snapshot build scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        ).all()
    }

    # Run Phase 3A snapshot builders inside a tenant-pinned request context so
    # run_isolation_trace and run_sewer_trace remain strictly tenant-scoped.
    with current_app.test_request_context("/cli/simulate-timmins-year"):
        g.tenant_id = tid
        g.skip_tenant_filter = False

        # Watermain break reports (up to 20 at full scale; >= 3 at small scale)
        max_wmb_reports = min(len(break_wo_meta), max(3, round(20 * scale)))
        for idx, meta in enumerate(break_wo_meta[:max_wmb_reports]):
            wo_obj = wo_objs_by_id.get(meta["wo_id"])
            main_obj = meta["main"]
            is_cat2 = idx % 3 == 0
            bwa = is_cat2 and (idx % 6 == 0)
            cl2_post = round(rng.uniform(0.55, 1.15), 2)
            overrides = WatermainBreakCreate(
                wo_number=meta["wo_number"],
                asset_uid=main_obj.asset_uid if main_obj else None,
                occurred_at=meta["start_ts"],
                mecp_category="cat_2" if is_cat2 else "cat_1",
                break_type=rng.choice(
                    ("circumferential_frost_crack", "longitudinal_split", "joint_blowout", "corrosion_pinhole")
                ),
                depressurization_occurred=is_cat2,
                boil_water_advisory=bwa,
                excavation_depth_m=round(rng.uniform(2.1, 2.7), 1),
                pipe_material=meta["mat"],
                pipe_diameter_mm=meta["diam"],
                repair_method=f"{meta['diam']}mm stainless full-circle repair clamp",
                chlorine_residual_mg_l=cl2_post,
                disinfection_method="Sodium hypochlorite swab & unidirectional flush (MECP WDP)",
                notes="Frost-heave main break isolated and repaired per Ontario MECP Watermain Disinfection Procedure.",
            )
            snapshot = build_watermain_break_snapshot(
                tenant=tenant,
                wo=wo_obj,
                asset=main_obj,
                overrides=overrides,
            )
            is_draft = idx >= max_wmb_reports - 2
            rep_status = "draft" if is_draft else "finalized"
            fin_ts = None if is_draft else (meta["comp_ts"] or meta["start_ts"]) + timedelta(hours=4)
            rep_num = next_report_number(tid, "watermain_break")
            incident_rows.append(
                {
                    "tenant_id": tid,
                    "report_number": rep_num,
                    "report_type": "watermain_break",
                    "status": rep_status,
                    "work_order_id": meta["wo_id"],
                    "asset_id": main_obj.id if main_obj else None,
                    "occurred_at": meta["start_ts"],
                    "finalized_at": fin_ts,
                    "finalized_by": oro_supervisor.id if fin_ts else None,
                    "created_by": meta["op_lead"].id,
                    "report_snapshot": snapshot,
                    "created_at": meta["comp_ts"] or meta["start_ts"],
                    "updated_at": fin_ts or meta["start_ts"],
                }
            )
            counts["watermain_break_reports"] += 1
            if fin_ts is not None:
                audit_rows.append(
                    {
                        "tenant_id": tid,
                        "user_id": oro_supervisor.id,
                        "occurred_at": fin_ts,
                        "entity_type": "IncidentReport",
                        "entity_id": rep_num,
                        "action": "incident_report_finalize",
                        "before": {"status": "draft"},
                        "after": {"report_number": rep_num, "report_type": "watermain_break", "status": "finalized"},
                        "ip": None,
                        "user_agent": "simulate-timmins-year",
                    }
                )

            # Generate matching Ontario One Call locate_request report for a subset of breaks
            if idx < max(2, round(8 * scale)) and wo_obj is not None:
                loc_packet = build_locate_request_packet(tenant=tenant, wo=wo_obj, user=water_super)
                loc_num = next_report_number(tid, "locate_request")
                incident_rows.append(
                    {
                        "tenant_id": tid,
                        "report_number": loc_num,
                        "report_type": "locate_request",
                        "status": "finalized",
                        "work_order_id": meta["wo_id"],
                        "asset_id": main_obj.id if main_obj else None,
                        "occurred_at": meta["start_ts"] - timedelta(minutes=30),
                        "finalized_at": meta["start_ts"] - timedelta(minutes=15),
                        "finalized_by": water_super.id,
                        "created_by": water_super.id,
                        "report_snapshot": loc_packet,
                        "created_at": meta["start_ts"] - timedelta(minutes=30),
                        "updated_at": meta["start_ts"] - timedelta(minutes=15),
                    }
                )
                counts["locate_request_reports"] += 1

        # Sewer backup reports (up to 16 at full scale; >= 3 at small scale)
        max_sbk_reports = min(len(backup_wo_meta), max(3, round(16 * scale)))
        for idx, meta in enumerate(backup_wo_meta[:max_sbk_reports]):
            wo_obj = wo_objs_by_id.get(meta["wo_id"])
            smain_obj = meta["main"]
            sbk_overrides = SewerBackupCreate(
                wo_number=meta["wo_number"],
                asset_uid=smain_obj.asset_uid if smain_obj else None,
                occurred_at=meta["start_ts"],
                responsibility=meta["responsibility"],
                blockage_cause=meta["cause"],
                jetting_passes=rng.randint(2, 5),
                vac_loads=round(rng.uniform(0.5, 2.0), 1),
                basement_flooding_reported=rng.random() < 0.45,
                cleanout_accessible=rng.random() < 0.65,
                notes="Field crew confirmed downstream setup manhole and upstream check manhole flow.",
            )
            snapshot = build_sewer_backup_snapshot(
                tenant=tenant,
                wo=wo_obj,
                asset=smain_obj,
                overrides=sbk_overrides,
            )
            if meta.get("cctv_followup_wo_number"):
                snapshot["sewer_backup"]["cctv_followup_wo_number"] = meta["cctv_followup_wo_number"]

            is_draft = idx == max_sbk_reports - 1
            rep_status = "draft" if is_draft else "finalized"
            fin_ts = None if is_draft else meta["comp_ts"] + timedelta(hours=3)
            rep_num = next_report_number(tid, "sewer_backup")
            incident_rows.append(
                {
                    "tenant_id": tid,
                    "report_number": rep_num,
                    "report_type": "sewer_backup",
                    "status": rep_status,
                    "work_order_id": meta["wo_id"],
                    "asset_id": smain_obj.id if smain_obj else None,
                    "occurred_at": meta["start_ts"],
                    "finalized_at": fin_ts,
                    "finalized_by": sewer_super.id if fin_ts else None,
                    "created_by": meta["op"].id,
                    "report_snapshot": snapshot,
                    "created_at": meta["comp_ts"],
                    "updated_at": fin_ts or meta["comp_ts"],
                }
            )
            counts["sewer_backup_reports"] += 1

    counts["incident_reports"] = _bulk_insert(IncidentReport, incident_rows)

    # -----------------------------------------------------------------------
    # 10. O. Reg. 170/03 Water Quality Readings (Normal + Low-Residual Alerts)
    # -----------------------------------------------------------------------
    sample_hydrants = [h for h in hydrants if h.id not in bagged_hydrant_ids] or hydrants
    n_normal_wq = max(10, round(170 * scale * months / 12))
    n_low_wq = max(3, round(7 * scale))
    n_unreviewed_low = min(n_low_wq - 1, 3 if n_low_wq >= 5 else 2)

    if sample_hydrants:
        for _ in range(n_normal_wq):
            s_day = pick_seasonal_date(rng, start_day=start_day, end_day=end_day, event_kind="water_quality")
            s_ts = _local_dt_to_utc(s_day, rng.randint(8, 15), rng.randint(0, 55))
            hyd = rng.choice(sample_hydrants)
            op = rng.choice(pm_ops + water_ops)
            free_cl2 = Decimal(f"{rng.uniform(0.45, 1.35):.3f}")
            total_cl2 = free_cl2 + Decimal(f"{rng.uniform(0.08, 0.22):.3f}")
            turb = Decimal(f"{rng.uniform(0.12, 0.78):.3f}")
            temp_c = Decimal(
                f"{rng.uniform(1.6, 4.8):.2f}"
                if season_for_month(s_day.month) == "winter"
                else f"{rng.uniform(9.5, 17.8):.2f}"
            )
            wq_rows.append(
                {
                    "tenant_id": tid,
                    "asset_id": hyd.id,
                    "work_order_id": None,
                    "recorded_by": op.id,
                    "sampled_at": s_ts,
                    "free_chlorine_mg_l": free_cl2,
                    "total_chlorine_mg_l": total_cl2,
                    "turbidity_ntu": turb,
                    "temperature_c": temp_c,
                    "flush_duration_min": rng.randint(5, 18),
                    "low_residual_flag": False,
                    "oro_reviewed_at": None,
                    "oro_reviewed_by": None,
                    "oro_notes": None,
                    "notes": "Routine O. Reg. 170/03 distribution residual check — within spec.",
                    "created_at": s_ts,
                    "updated_at": s_ts,
                }
            )

        for idx in range(n_low_wq):
            is_unreviewed = idx >= (n_low_wq - n_unreviewed_low)
            if is_unreviewed:
                s_ts = ref_now - timedelta(days=rng.randint(0, 3), hours=rng.randint(1, 10))
            else:
                s_day = pick_seasonal_date(
                    rng,
                    start_day=start_day,
                    end_day=max(start_day, end_day - timedelta(days=10)),
                    event_kind="water_quality",
                )
                s_ts = _local_dt_to_utc(s_day, rng.randint(8, 14), rng.randint(0, 50))
            hyd = rng.choice(sample_hydrants)
            op = rng.choice(pm_ops)
            free_cl2 = Decimal(f"{rng.uniform(0.015, 0.044):.3f}")
            total_cl2 = free_cl2 + Decimal(f"{rng.uniform(0.06, 0.14):.3f}")
            turb = Decimal(f"{rng.uniform(0.95, 2.65):.3f}")
            temp_c = Decimal(f"{rng.uniform(2.5, 15.0):.2f}")
            rev_ts = None if is_unreviewed else (s_ts + timedelta(hours=rng.randint(1, 5)))
            wq_rows.append(
                {
                    "tenant_id": tid,
                    "asset_id": hyd.id,
                    "work_order_id": None,
                    "recorded_by": op.id,
                    "sampled_at": s_ts,
                    "free_chlorine_mg_l": free_cl2,
                    "total_chlorine_mg_l": total_cl2,
                    "turbidity_ntu": turb,
                    "temperature_c": temp_c,
                    "flush_duration_min": rng.randint(20, 45),
                    "low_residual_flag": is_low_free_chlorine(free_cl2),
                    "oro_reviewed_at": rev_ts,
                    "oro_reviewed_by": oro_supervisor.id if rev_ts else None,
                    "oro_notes": (
                        "Dead-end main flushed 35 min; follow-up sample confirmed 0.72 mg/L free Cl2. MECP log updated."
                        if rev_ts
                        else None
                    ),
                    "notes": (
                        "Low free chlorine residual (< 0.05 mg/L) at dead-end hydrant; immediate flushing initiated."
                    ),
                    "created_at": s_ts,
                    "updated_at": rev_ts or s_ts,
                }
            )
            counts["low_residual_readings"] += 1
            if is_unreviewed:
                counts["unreviewed_low_residual"] += 1

        wq_ids = _bulk_insert_returning_ids(WaterQualityReading, wq_rows)
        counts["water_quality_readings"] = len(wq_ids)
        for wq_id, row in zip(wq_ids, wq_rows, strict=True):
            if row["low_residual_flag"]:
                audit_rows.append(
                    {
                        "tenant_id": tid,
                        "user_id": row["recorded_by"],
                        "occurred_at": row["sampled_at"],
                        "entity_type": "WaterQualityReading",
                        "entity_id": str(wq_id),
                        "action": "water_quality.low_residual",
                        "before": None,
                        "after": {
                            "reading_id": wq_id,
                            "free_chlorine_mg_l": str(row["free_chlorine_mg_l"]),
                            "threshold_mg_l": str(LOW_FREE_CHLORINE_THRESHOLD_MG_L),
                            "regulation": "O. Reg. 170/03",
                        },
                        "ip": None,
                        "user_agent": "simulate-timmins-year",
                    }
                )
                if row["oro_reviewed_at"] is not None:
                    audit_rows.append(
                        {
                            "tenant_id": tid,
                            "user_id": row["oro_reviewed_by"],
                            "occurred_at": row["oro_reviewed_at"],
                            "entity_type": "WaterQualityReading",
                            "entity_id": str(wq_id),
                            "action": "water_quality.oro_reviewed",
                            "before": {"oro_reviewed_at": None},
                            "after": {
                                "reading_id": wq_id,
                                "oro_reviewed_at": row["oro_reviewed_at"].isoformat(),
                                "oro_notes": row["oro_notes"],
                            },
                            "ip": None,
                            "user_agent": "simulate-timmins-year",
                        }
                    )

    # -----------------------------------------------------------------------
    # 11. Citizen Service Requests snapped to Timmins GisAddress rows
    # -----------------------------------------------------------------------
    sr_recipes: list[tuple[str, str, str, str, str, int]] = [
        # (category, domain, priority, event_kind, task_code, weight)
        ("discoloured_water", "water", "normal", "hydrant_flow", "WAT-TASK-DISCOLOURED", 22),
        ("no_water", "water", "high", "watermain_break", "WAT-TASK-NO-WATER", 14),
        ("low_pressure", "water", "normal", "watermain_break", "WAT-TASK-LOW-PRESSURE", 16),
        ("sewer_backup", "sewer", "high", "sewer_backup", "SEW-TASK-BACKUP", 16),
        ("odour", "sewer", "normal", "sewer_backup", "SEW-TASK-ODOR", 8),
        ("flooding", "storm", "high", "storm_flooding", "STM-TASK-CB-CLOGGED", 14),
        ("damaged_asset", "water", "high", "watermain_break", "WAT-TASK-HYDRANT-HIT", 5),
        ("water_quality", "water", "normal", "water_quality", "WAT-TASK-DISCOLOURED", 5),
    ]
    sr_descriptions: dict[str, tuple[str, ...]] = {
        "discoloured_water": (
            "Rusty/brown cold tap water after nearby hydrant flushing.",
            "Yellow discolouration in cold line; resident running tap 10 min.",
        ),
        "no_water": (
            "Complete loss of water pressure at residence; suspect frozen service or main break.",
            "No water at kitchen or basement taps since early morning.",
        ),
        "low_pressure": (
            "Noticeable pressure drop on street since overnight cold snap.",
            "Weak flow at upper floor fixtures.",
        ),
        "sewer_backup": (
            "Floor drain backing up in basement utility room during snowmelt.",
            "Slow basement drain escalated to sewage backup.",
        ),
        "odour": ("Persistent sewer odour near boulevard manhole.",),
        "flooding": (
            "Meltwater pooling across roadway — catch basin frozen over.",
            "Curb-side catch basin clogged with slush and leaves.",
        ),
        "damaged_asset": ("Snowplow clipped hydrant reflector / top bonnet on corner.",),
        "water_quality": ("Resident asking about chlorine taste after main repair.",),
    }

    domain_asset_pools: dict[str, list[Asset]] = {
        "water": hydrants + water_mains + valves,
        "sewer": san_mains + san_mhs + san_lfts,
        "storm": stm_cbs + stm_mains,
    }

    n_srs = max(12, round(380 * scale * months / 12))
    sr_rows: list[dict[str, Any]] = []
    sr_meta: list[dict[str, Any]] = []
    sr_weights = [r[5] for r in sr_recipes]

    for _ in range(n_srs):
        cat, dom, prio, ev_kind, task_code, _ = rng.choices(sr_recipes, weights=sr_weights, k=1)[0]
        sr_day = pick_seasonal_date(rng, start_day=start_day, end_day=end_day, event_kind=ev_kind)
        sr_ts = _local_dt_to_utc(sr_day, rng.randint(7, 17), rng.randint(0, 55))
        if sr_ts > ref_now - timedelta(minutes=15):
            sr_ts = ref_now - timedelta(minutes=rng.randint(20, 180))

        addr = rng.choice(addresses)
        reported_addr = f"{addr.full_address}, {addr.community}" if addr.community else addr.full_address
        dom_pool = domain_asset_pools.get(dom) or assets
        linked_asset = rng.choice(dom_pool) if dom_pool else None

        is_recent = (end_day - sr_day).days <= 3
        if is_recent:
            sr_status = rng.choices(["new", "triaged", "dispatched"], weights=[40, 30, 30], k=1)[0]
        else:
            sr_status = rng.choices(["closed", "dispatched", "triaged", "duplicate"], weights=[55, 30, 8, 7], k=1)[0]

        attached_wo_id: int | None = None
        if sr_status in {"dispatched", "closed"}:
            for offset in range(0, 5):
                cand_wos = daily_wos_by_domain_day.get((dom, sr_day + timedelta(days=offset)))
                if cand_wos:
                    attached_wo_id = rng.choice(cand_wos)
                    break

        closed_at = (
            min(ref_now, sr_ts + timedelta(hours=rng.randint(2, 36))) if sr_status in {"closed", "duplicate"} else None
        )
        task_def = tasks_by_code.get(task_code)
        sr_rows.append(
            {
                "tenant_id": tid,
                "sr_number": next_sr_number(tid),
                "category": cat,
                "domain": dom,
                "status": sr_status,
                "priority": prio,
                "reported_at": sr_ts,
                "caller_name": rng.choice(TIMMINS_CALLER_NAMES),
                "caller_phone": f"705-{rng.choice(('264', '267', '268', '360'))}-{rng.randint(1000, 9999)}",
                "reported_address": reported_addr,
                "location": addr.geom,
                "asset_id": linked_asset.id if linked_asset else None,
                "description": rng.choice(sr_descriptions[cat]),
                "intake_user_id": intake_user.id,
                "work_order_id": attached_wo_id,
                "closed_at": closed_at,
                "closure_reason": "resolved"
                if sr_status == "closed"
                else ("duplicate" if sr_status == "duplicate" else None),
                "task_definition_id": task_def.id if task_def else None,
                "task_data": {},
                "attrs": {"simulated": True, "community": addr.community},
                "created_at": sr_ts,
                "updated_at": closed_at or sr_ts,
            }
        )
        sr_meta.append({"attached_wo_id": attached_wo_id, "sr_ts": sr_ts, "dom": dom})

    sr_ids = _bulk_insert_returning_ids(ServiceRequest, sr_rows)
    counts["service_requests"] = len(sr_ids)
    for sr_id, meta in zip(sr_ids, sr_meta, strict=True):
        if meta["attached_wo_id"] is not None:
            entity_link_rows.append(
                {
                    "tenant_id": tid,
                    "source_type": "service_request",
                    "source_id": sr_id,
                    "target_type": "work_order",
                    "target_id": meta["attached_wo_id"],
                    "kind": "caused_by",
                    "note": f"Attached to daily {meta['dom']} system WO",
                    "created_by": intake_user.id,
                    "created_at": meta["sr_ts"],
                    "updated_at": meta["sr_ts"],
                }
            )
        if rng.random() < 0.25:
            comment_rows.append(
                {
                    "tenant_id": tid,
                    "entity_type": "service_request",
                    "entity_id": sr_id,
                    "body": rng.choice(
                        (
                            "Confirmed civic address with resident and dispatched district operator.",
                            "Follow-up call completed; resident confirmed issue resolved.",
                            "Logged photo and tie-card reference on field tablet.",
                        )
                    ),
                    "created_by": intake_user.id,
                    "created_at": meta["sr_ts"] + timedelta(hours=2),
                    "updated_at": meta["sr_ts"] + timedelta(hours=2),
                }
            )

    # -----------------------------------------------------------------------
    # 12. Recurring PM Schedules, Comments, EntityLinks & Chronological Audit
    # -----------------------------------------------------------------------
    schedule_rows: list[dict[str, Any]] = []
    for s_spec in build_schedule_specs(ref_now):
        schedule_rows.append(
            {
                "tenant_id": tid,
                "name": s_spec["name"],
                "description": s_spec["description"],
                "kind": s_spec["kind"],
                "rrule": s_spec["rrule"],
                "spec": s_spec["spec"],
                "asset_id": None,
                "last_run_at": s_spec["last_run_at"],
                "next_run_at": s_spec["next_run_at"],
                "active": True,
                "created_by": oro_supervisor.id,
                "created_at": _local_dt_to_utc(start_day, 9, 0),
                "updated_at": ref_now,
            }
        )
    counts["schedules"] = _bulk_insert(Schedule, schedule_rows)
    counts["comments"] = _bulk_insert(Comment, comment_rows)
    _bulk_insert(EntityLink, entity_link_rows)

    audit_rows.sort(key=lambda row: row["occurred_at"])
    counts["audit_logs"] = _bulk_insert(AuditLog, audit_rows)

    # -----------------------------------------------------------------------
    # 13. Demo Admin Today Shift Logs, SOP Tasks, Phase 8 SCADA/Bacti,
    #     Maintenance Planner & Dispatcher Handoff Seed
    # -----------------------------------------------------------------------
    demo_admin = db.session.scalar(
        select(User)
        .where(User.tenant_id == tid, User.email == "admin@demo.citywater.io")
        # justified: CLI demo admin lookup scoped explicitly to target tenant_id
        .execution_options(skip_tenant_filter=True)
    )
    if demo_admin is not None:
        recent_wos = list(
            db.session.scalars(
                select(WorkOrder)
                .where(WorkOrder.tenant_id == tid, WorkOrder.deleted_at.is_(None))
                .order_by(WorkOrder.created_at.desc(), WorkOrder.id.desc())
                .limit(6)
                # justified: CLI recent WO lookup scoped explicitly to target tenant_id
                .execution_options(skip_tenant_filter=True)
            ).all()
        )
        if recent_wos:
            demo_day = ref_now.astimezone(TIMMINS_TZ).date()
            shift_start_utc = _local_dt_to_utc(demo_day, 7, 30)
            shift_mid_utc = _local_dt_to_utc(demo_day, 10, 0)
            shift_end_utc = _local_dt_to_utc(demo_day, 11, 30)
            demo_time_rows = [
                {
                    "work_order_id": recent_wos[0].id,
                    "user_id": demo_admin.id,
                    "tenant_id": tid,
                    "started_at": shift_start_utc,
                    "ended_at": shift_mid_utc,
                    "hours_decimal": Decimal("2.50"),
                    "notes": "Morning valve check and pressure verification (TRK-412).",
                    "created_at": shift_mid_utc,
                    "updated_at": shift_mid_utc,
                },
            ]
            if len(recent_wos) > 1:
                demo_time_rows.append(
                    {
                        "work_order_id": recent_wos[1].id,
                        "user_id": demo_admin.id,
                        "tenant_id": tid,
                        "started_at": shift_mid_utc,
                        "ended_at": shift_end_utc,
                        "hours_decimal": Decimal("1.50"),
                        "notes": "Site inspection and residual log (TRK-412).",
                        "created_at": shift_end_utc,
                        "updated_at": shift_end_utc,
                    }
                )
            _bulk_insert(WorkOrderTimeLog, demo_time_rows)
            counts["time_logs"] = counts.get("time_logs", 0) + len(demo_time_rows)

            # Seed realistic SOP checklist steps on recent WOs so SmartCommentComposer
            # can synthesize field notes from tapped SOP steps right away.
            sop_task_rows: list[dict[str, Any]] = []
            for wo_item in recent_wos[:4]:
                for seq_i, title in enumerate(
                    (
                        "Verify Ontario One Call / 811 locate clearance and traffic cones",
                        "Exercise isolation valves and confirm depressurization / zero flow",
                        "Flush main, record free chlorine residual, and capture after photo",
                    ),
                    start=1,
                ):
                    sop_task_rows.append(
                        {
                            "work_order_id": wo_item.id,
                            "sequence": seq_i,
                            "title": title,
                            "is_complete": seq_i == 1,
                            "completed_at": shift_start_utc if seq_i == 1 else None,
                            "completed_by": demo_admin.id if seq_i == 1 else None,
                            "created_at": wo_item.created_at,
                            "updated_at": wo_item.updated_at,
                        }
                    )
            _bulk_insert(WorkOrderTask, sop_task_rows)

    # Seed Phase 8 Read-Only SCADA Telemetry Points & Active Alarms
    central_area = areas_by_code.get("TIMMINS-CENTRAL") or next(iter(areas_by_code.values()), None)
    schum_area = areas_by_code.get("SCHUMACHER") or central_area
    porc_area = areas_by_code.get("PORCUPINE") or central_area
    mountjoy_area = areas_by_code.get("MOUNTJOY") or central_area
    scada_specs = [
        (
            "TIM-ZONE1-PSI",
            "Timmins Central Zone 1 Pressure",
            "zone_pressure",
            Decimal("62.400"),
            "psi",
            "normal",
            central_area.id if central_area else None,
            -81.3305,
            48.4758,
        ),
        (
            "TIM-HOLL-RES",
            "Hollinger Reservoir Level",
            "reservoir_level",
            Decimal("88.200"),
            "%",
            "normal",
            central_area.id if central_area else None,
            -81.3180,
            48.4720,
        ),
        (
            "SCH-BOOST-01",
            "Schumacher Booster Pump Discharge",
            "booster_pump",
            Decimal("41.800"),
            "psi",
            "warning",
            schum_area.id if schum_area else None,
            -81.2980,
            48.4730,
        ),
        (
            "PORC-TANK-01",
            "Porcupine Elevated Tank Level",
            "tank_level",
            Decimal("74.500"),
            "%",
            "normal",
            porc_area.id if porc_area else None,
            -81.1680,
            48.4970,
        ),
        (
            "MJY-LS-WW01",
            "Mountjoy Lift Station Wet Well",
            "lift_station_wet_well",
            Decimal("3.850"),
            "m",
            "alarm",
            mountjoy_area.id if mountjoy_area else None,
            -81.3680,
            48.4760,
        ),
    ]
    scada_point_objs: dict[str, ScadaTelemetryPoint] = {}
    for pkey, plabel, ptype, pval, punit, pstatus, area_id, lon, lat in scada_specs:
        pt = ScadaTelemetryPoint(
            tenant_id=tid,
            point_key=pkey,
            label=plabel,
            point_type=ptype,
            value=pval,
            unit=punit,
            status=pstatus,
            service_area_id=area_id,
            location=from_shape(Point(lon, lat), srid=4326),
            observed_at=ref_now - timedelta(minutes=6),
            meta={"source": "timmins_scada_readonly_feed"},
        )
        db.session.add(pt)
        db.session.flush()
        scada_point_objs[pkey] = pt

    db.session.add(
        ScadaAlarm(
            tenant_id=tid,
            point_id=scada_point_objs["MJY-LS-WW01"].id,
            dedup_key="MJY-LS-WW01:high_wet_well",
            severity="critical",
            message="Mountjoy Lift Station wet well above 3.6m high-level setpoint (3.85 m).",
            status="active",
            occurrences=3,
            first_seen_at=ref_now - timedelta(minutes=38),
            last_seen_at=ref_now - timedelta(minutes=6),
        )
    )
    db.session.add(
        ScadaAlarm(
            tenant_id=tid,
            point_id=scada_point_objs["SCH-BOOST-01"].id,
            dedup_key="SCH-BOOST-01:low_discharge",
            severity="warning",
            message="Schumacher Booster Pump discharge pressure dipped to 41.8 psi during flushing.",
            status="acknowledged",
            occurrences=2,
            first_seen_at=ref_now - timedelta(hours=3),
            last_seen_at=ref_now - timedelta(hours=1),
            acknowledged_at=ref_now - timedelta(minutes=45),
            acknowledged_by=oro_supervisor.id,
        )
    )

    # Seed O. Reg. 170/03 2-Step Bacti Sample Checklists (1 active AWAITING 2ND CLEAR SAMPLE, 1 cleared)
    recent_break_wos = list(
        db.session.scalars(
            select(WorkOrder)
            .where(
                WorkOrder.tenant_id == tid,
                WorkOrder.category == "main_break",
                WorkOrder.deleted_at.is_(None),
            )
            .order_by(WorkOrder.created_at.desc(), WorkOrder.id.desc())
            .limit(2)
            # justified: CLI recent break WO lookup scoped explicitly to target tenant_id
            .execution_options(skip_tenant_filter=True)
        ).all()
    )
    if recent_break_wos:
        repaired_1 = ref_now - timedelta(hours=30)
        db.session.add(
            BactiSampleChecklist(
                tenant_id=tid,
                work_order_id=recent_break_wos[0].id,
                asset_id=recent_break_wos[0].asset_id,
                category="cat_2",
                status="awaiting_2nd_clear_sample",
                break_repaired_at=repaired_1,
                sample_1_due_at=repaired_1 + timedelta(hours=24),
                sample_1_collected_at=repaired_1 + timedelta(hours=22),
                sample_1_result="clear",
                sample_1_lab_ref="PHOL-TIM-2026-4418",
                sample_2_due_at=repaired_1 + timedelta(hours=48),
                sample_2_result="pending",
                created_by=oro_supervisor.id,
            )
        )
    if len(recent_break_wos) > 1:
        repaired_2 = ref_now - timedelta(days=5)
        db.session.add(
            BactiSampleChecklist(
                tenant_id=tid,
                work_order_id=recent_break_wos[1].id,
                asset_id=recent_break_wos[1].asset_id,
                category="cat_2",
                status="cleared",
                break_repaired_at=repaired_2,
                sample_1_due_at=repaired_2 + timedelta(hours=24),
                sample_1_collected_at=repaired_2 + timedelta(hours=23),
                sample_1_result="clear",
                sample_1_lab_ref="PHOL-TIM-2026-4381",
                sample_2_due_at=repaired_2 + timedelta(hours=48),
                sample_2_collected_at=repaired_2 + timedelta(hours=47),
                sample_2_result="clear",
                sample_2_lab_ref="PHOL-TIM-2026-4399",
                oro_cleared_at=repaired_2 + timedelta(hours=52),
                oro_cleared_by=oro_supervisor.id,
                oro_notes="Both 24h and 48h PHOL samples absent for E. coli and total coliforms.",
                created_by=oro_supervisor.id,
            )
        )

    # Seed Maintenance Planner PM Rules & Multi-Year Inspection Programs
    db.session.add_all(
        [
            PmRule(
                tenant_id=tid,
                name="Dead-End Watermain Semi-Annual Flushing",
                class_code="WAT_MAIN",
                attr_match={"dead_end": True},
                interval_days=180,
                regulatory_framework="MECP",
                work_category="flushing",
                priority="high",
                estimated_hours=Decimal("1.50"),
                is_active=True,
                notes="Semi-annual unidirectional flushing on dead-end mains to protect free chlorine residual.",
            ),
            PmRule(
                tenant_id=tid,
                name="Transmission Isolation Valve Annual Exercising",
                class_code="WAT_VLV",
                attr_match={},
                interval_days=365,
                regulatory_framework="AWWA",
                work_category="valve_exercise",
                priority="normal",
                estimated_hours=Decimal("0.75"),
                is_active=True,
                notes="AWWA M44 annual valve exercising and turn-count verification.",
            ),
            PmRule(
                tenant_id=tid,
                name="Fire Hydrant Semi-Annual Inspection & Winterization",
                class_code="WAT_HYD",
                attr_match={},
                interval_days=180,
                regulatory_framework="O. Reg. 170/03",
                work_category="inspection",
                priority="high",
                estimated_hours=Decimal("0.50"),
                is_active=True,
                notes="Spring flow check and autumn dry-barrel pump-out before Timmins freeze-up.",
            ),
            InspectionProgram(
                tenant_id=tid,
                name="5-Year Sanitary PACP CCTV Program (2025-2029)",
                program_type="pacp_cctv",
                start_year=ref_now.year - 1,
                end_year=ref_now.year + 3,
                cycle_years=5,
                target_class_codes=["SAN_MAIN"],
                service_area_ids=[],
                annual_budget=Decimal("185000.00"),
                status="active",
                notes="NASSCO PACP 7.0 sanitary main condition assessment across all Timmins districts.",
            ),
            InspectionProgram(
                tenant_id=tid,
                name="Sanitary Manhole Condition Cycle (2026-2030)",
                program_type="manhole_condition",
                start_year=ref_now.year,
                end_year=ref_now.year + 4,
                cycle_years=5,
                target_class_codes=["SAN_MH"],
                service_area_ids=[],
                annual_budget=Decimal("64000.00"),
                status="active",
                notes="Bench, channel, frame, cover, and inflow/infiltration inspection cycle.",
            ),
            DispatchHandoffLog(
                tenant_id=tid,
                entry_type="on_call_escalation",
                shift_label="After-Hours On-Call",
                severity="urgent",
                summary=(
                    "Monitor Mountjoy Lift Station wet well SCADA alarm (3.85 m) "
                    "and confirm vac truck standby overnight."
                ),
                on_call_user_id=oro_supervisor.id,
                created_by=oro_supervisor.id,
            ),
            DispatchHandoffLog(
                tenant_id=tid,
                entry_type="shift_handoff",
                shift_label="Day -> Afternoon",
                severity="info",
                summary=(
                    "Algonquin Blvd Cat 2 break Sample 1 cleared at PHOL; 48h Sample 2 scheduled for 08:30 tomorrow."
                ),
                on_call_user_id=oro_supervisor.id,
                created_by=oro_supervisor.id,
                acknowledged_at=ref_now - timedelta(hours=1),
                acknowledged_by=oro_supervisor.id,
            ),
        ]
    )

    db.session.commit()
    from app.services.gis import purge_tenant_gis_cache

    purge_tenant_gis_cache(tenant.id)
    return counts


# ---------------------------------------------------------------------------
# Flask CLI registration
# ---------------------------------------------------------------------------


def register(app: Flask) -> None:
    @app.cli.command("simulate-timmins-year")
    @click.option("--tenant", "tenant_slug", required=True, help="Target tenant slug (e.g. demo).")
    @click.option("--seed", type=int, default=42, show_default=True, help="Deterministic RNG seed.")
    @click.option("--months", type=int, default=12, show_default=True, help="Months of history to backfill (1-24).")
    @click.option(
        "--scale",
        type=float,
        default=1.0,
        show_default=True,
        help="Volume multiplier (e.g. 0.15 for smoke tests, 1.0 for full Timmins demo).",
    )
    @with_appcontext
    def simulate_timmins_year_cmd(tenant_slug: str, seed: int, months: int, scale: float) -> None:
        """Backfill 12 months of Northern Ontario seasonal municipal operations for Timmins."""
        tenant = _resolve_tenant(tenant_slug)
        click.echo(
            f"Simulating {months} months of Timmins operations for tenant {tenant.slug!r} "
            f"(seed={seed}, scale={scale:g})..."
        )
        try:
            counts = simulate_timmins_year(tenant, seed=seed, months=months, scale=scale)
        except ValueError as err:
            raise click.ClickException(str(err)) from err

        click.echo(
            "\n".join(
                [
                    "",
                    "Timmins year simulation complete:",
                    f"  Crews / Operators         : {counts['crews']} crews / {counts['operators']} operators",
                    f"  Contractors / Presets     : {counts['contractors']} contractors / "
                    f"{counts['material_presets']} truck-stock presets",
                    f"  Seized valves / Bagged H  : {counts['seized_valves']} seized WAT_VLV / "
                    f"{counts['bagged_hydrants']} bagged WAT_HYD",
                    f"  Work orders total         : {counts['work_orders_total']} "
                    f"(breaks={counts['watermain_break_wos']}, restorations={counts['restoration_wos']}, "
                    f"backups={counts['sewer_backup_wos']}, cctv_fu={counts['cctv_followup_wos']}, "
                    f"storm={counts['storm_wos']}, daily={counts['daily_wos']})",
                    f"  Incident reports          : {counts['incident_reports']} "
                    f"(WMB={counts['watermain_break_reports']}, SBK={counts['sewer_backup_reports']}, "
                    f"LOC={counts['locate_request_reports']})",
                    f"  Inspections (all 6 kinds) : {counts['inspections']}",
                    f"  Water quality readings    : {counts['water_quality_readings']} "
                    f"(low <0.05={counts['low_residual_readings']}, unreviewed={counts['unreviewed_low_residual']})",
                    f"  Service requests          : {counts['service_requests']}",
                    f"  Time logs / Materials     : {counts['time_logs']} time logs / "
                    f"{counts['materials']} material lines",
                    f"  Comments / Schedules      : {counts['comments']} comments / {counts['schedules']} PM schedules",
                    f"  Chronological audit logs  : {counts['audit_logs']}",
                ]
            )
        )
