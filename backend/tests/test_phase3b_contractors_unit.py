"""Non-DB unit tests for Phase 3B: Contractor schemas, WorkOrder contracting
schemas, Contractor Work Packet PDF generation + XML escaping, maintenance
spend rollup grouping, and CSV formula neutralization."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal

import pytest
from pydantic import ValidationError as PydanticValidationError
from reportlab import rl_config

from app.schemas.contractor import ContractorCreate, ContractorUpdate
from app.schemas.work_order import (
    WorkOrderContractorSignOff,
    WorkOrderCreate,
    WorkOrderSpawnRestoration,
    WorkOrderUpdate,
)
from app.services.pdf import render_contractor_packet_pdf, safe_pdf_filename
from app.services.report_renderers import render_csv_lines
from app.services.reports import build_maintenance_summary_rows, resolve_wo_district_and_domain


def test_contractor_create_and_update_validation():
    created = ContractorCreate.model_validate(
        {
            "name": "  Northland Paving Ltd.  ",
            "trade": "  paving_restoration ",
            "contact_name": "  Pat Tremblay ",
            "phone": " 705-555-0144 ",
            "email": "   ",
            "active_po_number": " PO-2026-441 ",
        }
    )
    assert created.name == "Northland Paving Ltd."
    assert created.trade == "paving_restoration"
    assert created.contact_name == "Pat Tremblay"
    assert created.email is None
    assert created.active_po_number == "PO-2026-441"
    assert created.is_active is True

    with pytest.raises(PydanticValidationError):
        ContractorCreate.model_validate({"name": "   ", "trade": "hydrovac"})

    with pytest.raises(PydanticValidationError):
        ContractorCreate.model_validate({"name": "Valid Co", "trade": "   "})

    with pytest.raises(PydanticValidationError):
        ContractorCreate.model_validate({"name": "Valid Co", "trade": "hydrovac", "email": "not-an-email"})

    updated = ContractorUpdate.model_validate({"email": "dispatch@northland.ca", "is_active": False})
    assert updated.email == "dispatch@northland.ca"
    assert updated.is_active is False

    with pytest.raises(PydanticValidationError):
        ContractorUpdate.model_validate({"email": "bad email@example.com"})


def test_work_order_contracting_and_restoration_schemas():
    wo_create = WorkOrderCreate.model_validate(
        {
            "title": "Spring curb restoration",
            "contractor_id": 7,
            "po_number": "PO-99",
            "quoted_cost": "1450.50",
            "invoiced_cost": "0.00",
        }
    )
    assert wo_create.quoted_cost == Decimal("1450.50")
    assert wo_create.invoiced_cost == Decimal("0.00")

    with pytest.raises(PydanticValidationError):
        WorkOrderCreate.model_validate({"title": "Bad quote", "quoted_cost": "-1.00"})

    with pytest.raises(PydanticValidationError):
        WorkOrderUpdate.model_validate({"invoiced_cost": "-0.01"})

    with pytest.raises(PydanticValidationError):
        WorkOrderContractorSignOff.model_validate({"invoiced_cost": "-5"})

    spawn = WorkOrderSpawnRestoration.model_validate(
        {
            "surface_type": "  ASPHALT ",
            "po_number": "  PO-SPRING-1 ",
            "dimensions": " 3m x 4m ",
            "quoted_cost": "2200.00",
        }
    )
    assert spawn.surface_type == "asphalt"
    assert spawn.po_number == "PO-SPRING-1"
    assert spawn.dimensions == "3m x 4m"

    with pytest.raises(PydanticValidationError):
        WorkOrderSpawnRestoration.model_validate({"surface_type": "   "})


def test_contractor_packet_pdf_renders_and_escapes_xml_injection():
    evil = '<img src="http://169.254.169.254/latest/meta-data/"/> & <para><b>xss</b></para>'
    pdf_bytes = render_contractor_packet_pdf(
        tenant_name=f"Timmins Water & {evil}",
        wo_number="WO-2026-0042",
        title=f"Spring Paving {evil}",
        status="open",
        priority="normal",
        category="repair",
        wo_type="planned",
        description=f"Saw-cut & repave trench.\nWatch for {evil}",
        address="123 Algonquin Blvd E & <Pine>",
        coords=(-81.3305, 48.4758),
        asset_uid="WAT-MAIN-101",
        asset_summary="WAT_MAIN · DI · 200mm",
        areas=["Timmins Central", "Water Zone <1>"],
        scheduled_for=datetime(2026, 5, 15, 8, 0, tzinfo=UTC),
        due_by=datetime(2026, 5, 22, 17, 0, tzinfo=UTC),
        contractor={
            "name": f"Boreal Paving & {evil}",
            "trade": "paving_restoration",
            "contact_name": "Sam <Ops>",
            "phone": "705-555-0199",
            "email": "ops@boreal.example",
            "contract_ref": "RFP-2026-09",
            "active_po_number": "PO-2026-88",
        },
        po_number="PO-2026-88",
        quoted_cost=Decimal("4250.00"),
        invoiced_cost=Decimal("4100.25"),
        contractor_signed_off_at=datetime(2026, 5, 20, 15, 30, tzinfo=UTC),
        contractor_signed_off_by_name="Jordan <Supervisor>",
        locate={
            "required": True,
            "status": "cleared",
            "provider": "Ontario One Call",
            "ticket_number": "ON1C-2026-555",
            "expires_at": "2026-06-01T00:00:00+00:00",
            "notes": f"Hydro buried shallow {evil}",
        },
        restoration={
            "parent_wo_number": "WO-2026-0009",
            "surface_type": "asphalt",
            "dimensions": "4m x 3m",
            "notes": f"HL3 hot mix {evil}",
        },
        tasks=[
            {"title": f"Mill edges {evil}", "description": "Match existing grade & slope", "is_complete": True},
            {"title": "Compact base & pave", "description": None, "is_complete": False},
        ],
    )
    assert pdf_bytes[:5] == b"%PDF-"
    assert len(pdf_bytes) > 1500
    assert rl_config.trustedSchemes == []
    assert rl_config.trustedHosts == []


def test_safe_pdf_filename_sanitizes_traversal_and_header_injection():
    assert safe_pdf_filename("contractor-packet", "WO-2026-0012") == "contractor-packet-WO-2026-0012.pdf"
    evil_name = safe_pdf_filename("contractor-packet", '../../evil"\r\nX-Injected: 1')
    assert "/" not in evil_name
    assert "\\" not in evil_name
    assert "\r" not in evil_name
    assert "\n" not in evil_name
    assert '"' not in evil_name
    assert evil_name.endswith(".pdf")


def test_maintenance_summary_grouping_and_spend_rollup():
    assert resolve_wo_district_and_domain(
        areas=[("Timmins Water", "water_system"), ("Schumacher", "maintenance")],
        asset_domain=None,
        category="repair",
    ) == ("Schumacher", "water")

    assert resolve_wo_district_and_domain(
        areas=[],
        asset_domain=None,
        category="other",
    ) == ("Unassigned", "general")

    rows = build_maintenance_summary_rows(
        [
            {
                "contractor_id": None,
                "quoted_cost": None,
                "invoiced_cost": None,
                "category": "main_break",
                "asset_domain": "water",
                "hours": Decimal("6.50"),
                "material_cost": Decimal("320.00"),
                "areas": [("Timmins Central", "maintenance")],
            },
            {
                "contractor_id": 10,
                "quoted_cost": Decimal("4000.00"),
                "invoiced_cost": Decimal("3850.00"),
                "category": "repair",
                "asset_domain": "water",
                "hours": Decimal("1.00"),
                "material_cost": Decimal("0.00"),
                "areas": [("Timmins Central", "maintenance")],
            },
            {
                "contractor_id": 12,
                "quoted_cost": Decimal("1500.00"),
                "invoiced_cost": None,
                "category": "cleaning",
                "asset_domain": "sewer",
                "hours": Decimal("0"),
                "material_cost": Decimal("0"),
                "areas": [],
            },
        ]
    )

    assert len(rows) == 2
    # Named districts appear before Unassigned
    central = rows[0]
    assert central[0] == "Timmins Central"
    assert central[1] == "water"
    assert central[2] == 1  # internal WOs
    assert central[3] == 1  # contracted WOs
    assert central[4] == 7.5  # total internal hours
    assert central[5] == 320.0  # internal material cost
    assert central[6] == 4000.0  # quoted
    assert central[7] == 3850.0  # invoiced
    assert central[8] == 4170.0  # 320 material + 3850 invoiced (not double-counted with quoted)

    unassigned = rows[1]
    assert unassigned[0] == "Unassigned"
    assert unassigned[1] == "sewer"
    assert unassigned[2] == 0
    assert unassigned[3] == 1
    assert unassigned[6] == 1500.0
    assert unassigned[7] == 0.0
    assert unassigned[8] == 1500.0  # falls back to quoted when invoiced is None

    water_only = build_maintenance_summary_rows(
        [
            {"contractor_id": None, "category": "main_break", "asset_domain": "water", "areas": []},
            {"contractor_id": None, "category": "cleaning", "asset_domain": "sewer", "areas": []},
        ],
        domain_filter="water",
    )
    assert len(water_only) == 1
    assert water_only[0][1] == "water"


def test_maintenance_summary_csv_neutralizes_formulas():
    csv_text = "".join(
        render_csv_lines(
            ["District", "System / Domain", "Total Spend"],
            [
                ["=CMD|' /C calc'!A0", "water", 100.0],
                ["+1+1", "sewer", 25.0],
                ["-2+3", "storm", 0.0],
                ["@SUM(A1:A9)", "general", 50.0],
                ['\t=HYPERLINK("http://evil")', "water", 10.0],
            ],
        )
    )
    lines = [line.strip() for line in csv_text.splitlines()]
    assert lines[1].startswith("'=CMD")
    assert lines[2].startswith("'+1+1")
    assert lines[3].startswith("'-2+3")
    assert lines[4].startswith("'@SUM")
    assert "'	=HYPERLINK" in lines[5]
