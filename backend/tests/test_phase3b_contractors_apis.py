"""Postgres integration tests for Phase 3B: Contractors Directory CRUD,
WorkOrder contracting & cross-tenant isolation, contractor sign-off,
1-click Spawn Restoration WO, Contractor Work Packet PDF, and
Maintenance & Operations Spend Rollup (JSON/CSV/PDF)."""

from __future__ import annotations

import csv
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from io import StringIO

from flask import g
from sqlalchemy import select

from app.extensions import db
from app.models import AuditLog, Contractor, EntityLink, ServiceArea, WorkOrder
from app.services.geometry import geojson_to_wkb
from tests.conftest import login_client, make_asset, make_tenant, make_user


def _make_other_tenant_contractor(app):
    """Create a second tenant with its own admin + contractor for isolation checks."""
    other_tenant = make_tenant(slug="other-city", name="Other City Utilities")
    make_user(other_tenant, email="admin@other.io", role_codes=["admin"])
    contractor = Contractor(
        tenant_id=other_tenant.id,
        name="Other City Hydrovac",
        trade="hydrovac",
        active_po_number="PO-OTHER-1",
    )
    db.session.add(contractor)
    db.session.commit()
    return other_tenant, contractor


def test_contractors_crud_filters_rbac_and_tenant_isolation(
    app,
    admin_client,
    supervisor_client,
    tech_client,
    tenant,
):
    # Tech cannot create a contractor.
    assert (
        tech_client.post(
            "/api/v1/contractors",
            json={"name": "Unauthorized Co", "trade": "general"},
        ).status_code
        == 403
    )

    # Supervisor creates a paving contractor.
    r1 = supervisor_client.post(
        "/api/v1/contractors",
        json={
            "name": "Timmins Asphalt & Curb",
            "trade": "paving_restoration",
            "contact_name": "Luc Gagnon",
            "phone": "705-555-0101",
            "email": "luc@timminsasphalt.ca",
            "active_po_number": "PO-2026-100",
            "contract_ref": "RFP-2026-PAVE",
            "notes": "Spring hot-mix priority",
        },
    )
    assert r1.status_code == 201, r1.get_json()
    c1 = r1.get_json()
    assert c1["name"] == "Timmins Asphalt & Curb"
    assert c1["trade"] == "paving_restoration"
    assert c1["is_active"] is True

    # Duplicate name rejected with 409.
    dup = admin_client.post(
        "/api/v1/contractors",
        json={"name": "timmins asphalt & curb", "trade": "general"},
    )
    assert dup.status_code == 409
    assert dup.get_json()["error"]["code"] == "contractor_name_taken"

    # Admin creates an inactive hydrovac contractor.
    r2 = admin_client.post(
        "/api/v1/contractors",
        json={
            "name": "Boreal Hydrovac",
            "trade": "hydrovac",
            "is_active": False,
        },
    )
    assert r2.status_code == 201
    c2 = r2.get_json()

    # Cross-tenant contractor must not appear in list or GET/PATCH/DELETE.
    _other_tenant, other_c = _make_other_tenant_contractor(app)

    listed = tech_client.get("/api/v1/contractors").get_json()
    assert listed["total"] == 2
    assert {i["name"] for i in listed["items"]} == {"Timmins Asphalt & Curb", "Boreal Hydrovac"}

    # Filters: trade, active, q.
    by_trade = admin_client.get("/api/v1/contractors?trade=paving_restoration").get_json()
    assert by_trade["total"] == 1
    assert by_trade["items"][0]["id"] == c1["id"]

    active_only = admin_client.get("/api/v1/contractors?active=true").get_json()
    assert [i["id"] for i in active_only["items"]] == [c1["id"]]

    inactive_only = admin_client.get("/api/v1/contractors?active=false").get_json()
    assert [i["id"] for i in inactive_only["items"]] == [c2["id"]]

    by_q = admin_client.get("/api/v1/contractors?q=PO-2026-100").get_json()
    assert [i["id"] for i in by_q["items"]] == [c1["id"]]

    # Cross-tenant isolation on direct ID lookup & mutations.
    assert admin_client.get(f"/api/v1/contractors/{other_c.id}").status_code == 404
    assert admin_client.patch(f"/api/v1/contractors/{other_c.id}", json={"trade": "general"}).status_code == 404
    assert admin_client.delete(f"/api/v1/contractors/{other_c.id}").status_code == 404

    # PATCH updates fields cleanly.
    patched = supervisor_client.patch(
        f"/api/v1/contractors/{c1['id']}",
        json={"active_po_number": "PO-2026-105", "phone": "705-555-0199"},
    )
    assert patched.status_code == 200
    assert patched.get_json()["active_po_number"] == "PO-2026-105"
    assert patched.get_json()["phone"] == "705-555-0199"

    # Tech cannot PATCH; supervisor cannot DELETE.
    assert tech_client.patch(f"/api/v1/contractors/{c1['id']}", json={"notes": "nope"}).status_code == 403
    assert supervisor_client.delete(f"/api/v1/contractors/{c2['id']}").status_code == 403

    # Admin soft-deletes c2.
    deleted = admin_client.delete(f"/api/v1/contractors/{c2['id']}")
    assert deleted.status_code == 204
    assert admin_client.get(f"/api/v1/contractors/{c2['id']}").status_code == 404
    assert admin_client.get("/api/v1/contractors").get_json()["total"] == 1


def test_wo_contracting_fields_cross_tenant_rejection_and_signoff(
    app,
    admin_client,
    supervisor_client,
    tech_client,
    admin_user,
    tech_user,
    tenant,
):
    c_resp = admin_client.post(
        "/api/v1/contractors",
        json={"name": "Northern Excavating", "trade": "excavation", "active_po_number": "PO-EXC-1"},
    )
    assert c_resp.status_code == 201
    contractor_id = c_resp.get_json()["id"]

    _other_tenant, other_contractor = _make_other_tenant_contractor(app)

    # Cross-tenant contractor_id rejected on WO create!
    bad_create = admin_client.post(
        "/api/v1/work-orders",
        json={
            "title": "Cross-tenant contractor attempt",
            "contractor_id": other_contractor.id,
        },
    )
    assert bad_create.status_code == 422
    assert bad_create.get_json()["error"]["code"] == "unknown_contractor"

    # Tech cannot set contracting fields on create.
    tech_create = tech_client.post(
        "/api/v1/work-orders",
        json={
            "title": "Tech contracting attempt",
            "contractor_id": contractor_id,
            "quoted_cost": "500.00",
        },
    )
    assert tech_create.status_code == 422
    assert tech_create.get_json()["error"]["code"] == "forbidden_fields"

    # Admin creates WO with contractor fields.
    wo_resp = admin_client.post(
        "/api/v1/work-orders",
        json={
            "title": "Excavate valve chamber",
            "type": "reactive",
            "category": "repair",
            "status": "open",
            "assigned_to": tech_user.id,
            "contractor_id": contractor_id,
            "po_number": "PO-EXC-99",
            "quoted_cost": "3250.00",
        },
    )
    assert wo_resp.status_code == 201, wo_resp.get_json()
    wo_body = wo_resp.get_json()
    wo_number = wo_body["wo_number"]
    assert wo_body["contractor_id"] == contractor_id
    assert wo_body["contractor_name"] == "Northern Excavating"
    assert wo_body["po_number"] == "PO-EXC-99"
    assert Decimal(wo_body["quoted_cost"]) == Decimal("3250.00")
    assert wo_body["invoiced_cost"] is None
    assert wo_body["contractor_signed_off_at"] is None

    # List endpoint exposes contractor_name and filters by contractor_id.
    listed = admin_client.get(f"/api/v1/work-orders?contractor_id={contractor_id}").get_json()
    assert listed["total"] == 1
    assert listed["items"][0]["contractor_name"] == "Northern Excavating"
    assert listed["items"][0]["po_number"] == "PO-EXC-99"

    # Cross-tenant contractor_id rejected on PATCH.
    bad_patch = admin_client.patch(
        f"/api/v1/work-orders/{wo_number}",
        json={"contractor_id": other_contractor.id},
    )
    assert bad_patch.status_code == 422
    assert bad_patch.get_json()["error"]["code"] == "unknown_contractor"

    # Tech cannot sign off contractor.
    assert (
        tech_client.post(
            f"/api/v1/work-orders/{wo_number}/sign-off-contractor",
            json={"invoiced_cost": "3100.00"},
        ).status_code
        == 403
    )

    # Supervisor signs off contractor with final invoiced cost.
    signoff = supervisor_client.post(
        f"/api/v1/work-orders/{wo_number}/sign-off-contractor",
        json={"invoiced_cost": "3125.50", "note": "Backfill & compaction inspected"},
    )
    assert signoff.status_code == 200, signoff.get_json()
    signed_body = signoff.get_json()
    assert signed_body["contractor_signed_off_at"] is not None
    assert signed_body["contractor_signed_off_by"] is not None
    assert Decimal(signed_body["invoiced_cost"]) == Decimal("3125.50")

    # Audit log captured the sign-off.
    g.skip_tenant_filter = True
    audit_row = db.session.scalar(
        select(AuditLog).where(
            AuditLog.action == "wo_contractor_sign_off",
            AuditLog.entity_id == str(signed_body["id"]),
        )
    )
    assert audit_row is not None
    assert audit_row.after["invoiced_cost"] == "3125.50"

    # Completed WO enforces state-machine lock on PATCH and sign-off.
    admin_client.post(f"/api/v1/work-orders/{wo_number}/transition", json={"to": "assigned"})
    admin_client.post(f"/api/v1/work-orders/{wo_number}/transition", json={"to": "in_progress"})
    admin_client.post(f"/api/v1/work-orders/{wo_number}/transition", json={"to": "completed"})

    assert admin_client.patch(f"/api/v1/work-orders/{wo_number}", json={"quoted_cost": "999.00"}).status_code == 409
    assert (
        admin_client.post(
            f"/api/v1/work-orders/{wo_number}/sign-off-contractor",
            json={"invoiced_cost": "999.00"},
        ).status_code
        == 409
    )


def test_spawn_restoration_wo_and_contractor_packet_pdf(
    app,
    admin_client,
    supervisor_client,
    tech_client,
    tech_user,
    tenant,
):
    asset = make_asset(
        tenant,
        class_code="WAT_MAIN",
        asset_uid="WM-SPRING-1",
        coords=(-81.3305, 48.4758),
        address_cached="450 Cedar St N",
        material="CI",
        diameter_mm=150,
    )
    db.session.commit()

    contractor_resp = admin_client.post(
        "/api/v1/contractors",
        json={
            "name": "Porcupine Paving & Sod",
            "trade": "paving_restoration",
            "contact_name": "Marie Roy",
            "phone": "705-555-0177",
            "active_po_number": "PO-SPRING-2026",
        },
    )
    assert contractor_resp.status_code == 201
    contractor_id = contractor_resp.get_json()["id"]

    _other_tenant, other_contractor = _make_other_tenant_contractor(app)

    # Create and close a winter watermain break WO.
    break_resp = admin_client.post(
        "/api/v1/work-orders",
        json={
            "title": "150mm Cast Iron Main Break - Cedar St N",
            "type": "reactive",
            "category": "main_break",
            "priority": "emergency",
            "status": "open",
            "asset_uid": asset.asset_uid,
            "location": {"type": "Point", "coordinates": [-81.3305, 48.4758]},
        },
    )
    assert break_resp.status_code == 201
    parent_wo = break_resp.get_json()
    parent_num = parent_wo["wo_number"]

    # Complete parent break WO.
    admin_client.post(f"/api/v1/work-orders/{parent_num}/transition", json={"to": "assigned"})
    admin_client.post(f"/api/v1/work-orders/{parent_num}/transition", json={"to": "in_progress"})
    admin_client.post(f"/api/v1/work-orders/{parent_num}/transition", json={"to": "completed"})

    # Tech cannot spawn restoration.
    assert tech_client.post(f"/api/v1/work-orders/{parent_num}/spawn-restoration", json={}).status_code == 403

    # Cross-tenant contractor rejected on spawn-restoration.
    bad_spawn = supervisor_client.post(
        f"/api/v1/work-orders/{parent_num}/spawn-restoration",
        json={"contractor_id": other_contractor.id, "surface_type": "asphalt"},
    )
    assert bad_spawn.status_code == 422
    assert bad_spawn.get_json()["error"]["code"] == "unknown_contractor"

    # Supervisor spawns spring restoration WO from completed break WO.
    spawn_resp = supervisor_client.post(
        f"/api/v1/work-orders/{parent_num}/spawn-restoration",
        json={
            "contractor_id": contractor_id,
            "quoted_cost": "4800.00",
            "surface_type": "asphalt",
            "dimensions": "4m x 3m",
            "notes": "Match curb lip & restore boulevard sod",
        },
    )
    assert spawn_resp.status_code == 201, spawn_resp.get_json()
    child = spawn_resp.get_json()
    assert child["category"] == "repair"
    assert child["type"] == "planned"
    assert child["status"] == "open"
    assert child["asset_uid"] == "WM-SPRING-1"
    assert child["contractor_id"] == contractor_id
    assert child["contractor_name"] == "Porcupine Paving & Sod"
    # Fell back to contractor's active_po_number since po_number was omitted.
    assert child["po_number"] == "PO-SPRING-2026"
    assert Decimal(child["quoted_cost"]) == Decimal("4800.00")
    assert child["attrs"]["restoration"]["surface_type"] == "asphalt"
    assert child["attrs"]["restoration"]["parent_wo_number"] == parent_num
    assert child["attrs"]["restoration"]["dimensions"] == "4m x 3m"

    # EntityLink connects parent -> child.
    g.skip_tenant_filter = True
    link = db.session.scalar(
        select(EntityLink).where(
            EntityLink.source_type == "work_order",
            EntityLink.source_id == parent_wo["id"],
            EntityLink.target_type == "work_order",
            EntityLink.target_id == child["id"],
            EntityLink.kind == "parent_of",
        )
    )
    assert link is not None

    # Audit log recorded wo_spawn_restoration.
    spawn_audit = db.session.scalar(
        select(AuditLog).where(
            AuditLog.action == "wo_spawn_restoration",
            AuditLog.entity_id == str(child["id"]),
        )
    )
    assert spawn_audit is not None

    # Add a task and locate info, then download Contractor Work Packet PDF.
    admin_client.post(
        f"/api/v1/work-orders/{child['wo_number']}/tasks",
        json={"title": "Saw-cut & compact Granular A", "description": "98% SPMDD"},
    )
    admin_client.patch(
        f"/api/v1/work-orders/{child['wo_number']}/locate",
        json={
            "required": True,
            "provider": "Ontario One Call",
            "ticket_number": "ON1C-2026-777",
            "status": "cleared",
        },
    )

    # Tech who is NOT assigned to the restoration WO gets 404 (visibility enforced).
    assert tech_client.get(f"/api/v1/work-orders/{child['wo_number']}/contractor-packet.pdf").status_code == 404

    # Assign tech and verify tech can now download the packet.
    admin_client.patch(f"/api/v1/work-orders/{child['wo_number']}", json={"assigned_to": tech_user.id})
    pdf_resp = tech_client.get(f"/api/v1/work-orders/{child['wo_number']}/contractor-packet.pdf")
    assert pdf_resp.status_code == 200
    assert pdf_resp.mimetype == "application/pdf"
    assert pdf_resp.headers.get("Cache-Control") == "private, no-store"
    assert f'filename="contractor-packet-{child["wo_number"]}.pdf"' in pdf_resp.headers.get("Content-Disposition", "")
    pdf_bytes = pdf_resp.get_data()
    assert pdf_bytes[:5] == b"%PDF-"
    assert len(pdf_bytes) > 1500


def test_maintenance_summary_report_json_csv_pdf_and_isolation(
    app,
    admin_client,
    tech_client,
    admin_user,
    tenant,
):
    # Create a maintenance service area polygon covering Timmins Central.
    g.skip_tenant_filter = True
    poly = {
        "type": "MultiPolygon",
        "coordinates": [
            [
                [
                    [-81.36, 48.45],
                    [-81.30, 48.45],
                    [-81.30, 48.50],
                    [-81.36, 48.50],
                    [-81.36, 48.45],
                ]
            ]
        ],
    }
    area = ServiceArea(
        tenant_id=tenant.id,
        code="DIST-TC",
        name="Timmins Central",
        kind="maintenance",
        geom=geojson_to_wkb(poly),
    )
    db.session.add(area)
    water_asset = make_asset(
        tenant,
        class_code="WAT_MAIN",
        asset_uid="WM-RPT-1",
        coords=(-81.33, 48.47),
    )
    db.session.commit()

    c_resp = admin_client.post(
        "/api/v1/contractors",
        json={"name": "Central Paving", "trade": "paving_restoration"},
    )
    contractor_id = c_resp.get_json()["id"]

    # 1. Internal WO inside Timmins Central with time log (4.0h) and material (2 * $150 = $300).
    wo_int = admin_client.post(
        "/api/v1/work-orders",
        json={
            "title": "Internal break repair",
            "category": "main_break",
            "status": "open",
            "asset_uid": water_asset.asset_uid,
            "location": {"type": "Point", "coordinates": [-81.33, 48.47]},
        },
    ).get_json()
    t0 = datetime(2026, 6, 1, 8, 0, tzinfo=UTC)
    t1 = t0 + timedelta(hours=4)
    assert (
        admin_client.post(
            f"/api/v1/work-orders/{wo_int['wo_number']}/time",
            json={"started_at": t0.isoformat(), "ended_at": t1.isoformat()},
        ).status_code
        == 201
    )
    assert (
        admin_client.post(
            f"/api/v1/work-orders/{wo_int['wo_number']}/materials",
            json={"description": "200mm repair clamp", "quantity": "2", "unit": "ea", "unit_cost": "150.00"},
        ).status_code
        == 201
    )

    # 2. Contracted restoration WO inside Timmins Central (quoted $5000, invoiced $4750).
    wo_ext = admin_client.post(
        "/api/v1/work-orders",
        json={
            "title": "Contracted asphalt restoration",
            "category": "repair",
            "type": "planned",
            "status": "open",
            "asset_uid": water_asset.asset_uid,
            "location": {"type": "Point", "coordinates": [-81.33, 48.47]},
            "contractor_id": contractor_id,
            "quoted_cost": "5000.00",
            "invoiced_cost": "4750.00",
        },
    ).get_json()
    assert wo_ext["contractor_id"] == contractor_id

    # 3. Cancelled WO should be excluded from spend summary.
    wo_cancel = admin_client.post(
        "/api/v1/work-orders",
        json={
            "title": "Cancelled job",
            "category": "repair",
            "status": "open",
            "contractor_id": contractor_id,
            "quoted_cost": "9999.00",
        },
    ).get_json()
    admin_client.post(f"/api/v1/work-orders/{wo_cancel['wo_number']}/transition", json={"to": "cancelled"})

    # 4. Other tenant's WO must never leak into Acme's maintenance summary.
    other_tenant, other_c = _make_other_tenant_contractor(app)
    g.skip_tenant_filter = True
    db.session.add(
        WorkOrder(
            tenant_id=other_tenant.id,
            wo_number="WO-OTHER-1",
            type="planned",
            category="repair",
            priority="normal",
            status="open",
            title="Other tenant contracted work",
            contractor_id=other_c.id,
            quoted_cost=Decimal("77777.00"),
            invoiced_cost=Decimal("77777.00"),
        )
    )
    db.session.commit()

    # Tech is forbidden on reports.
    assert tech_client.get("/api/v1/reports/maintenance-summary").status_code == 403

    # JSON response checks.
    json_resp = admin_client.get("/api/v1/reports/maintenance-summary")
    assert json_resp.status_code == 200, json_resp.get_json()
    body = json_resp.get_json()
    assert body["headers"] == [
        "District",
        "System / Domain",
        "Internal WOs",
        "Contracted WOs",
        "Internal Hours",
        "Internal Material Cost",
        "Contracted Quoted Cost",
        "Contracted Invoiced Cost",
        "Total Spend",
    ]
    assert len(body["rows"]) == 1
    row = body["rows"][0]
    assert row[0] == "Timmins Central"
    assert row[1] == "water"
    assert row[2] == 1  # internal WO
    assert row[3] == 1  # contracted WO
    assert row[4] == 4.0  # internal hours
    assert row[5] == 300.0  # material cost
    assert row[6] == 5000.0  # quoted
    assert row[7] == 4750.0  # invoiced
    assert row[8] == 5050.0  # 300 + 4750

    # CSV response matches JSON and sets no-store.
    csv_resp = admin_client.get("/api/v1/reports/maintenance-summary?format=csv")
    assert csv_resp.status_code == 200
    assert csv_resp.mimetype == "text/csv"
    assert csv_resp.headers.get("Cache-Control") == "private, no-store"
    csv_rows = list(csv.reader(StringIO(csv_resp.get_data(as_text=True))))
    assert len(csv_rows) == 2
    assert csv_rows[1][0] == "Timmins Central"

    # PDF response renders cleanly.
    pdf_resp = admin_client.get("/api/v1/reports/maintenance-summary?format=pdf")
    assert pdf_resp.status_code == 200
    assert pdf_resp.mimetype == "application/pdf"
    assert pdf_resp.headers.get("Cache-Control") == "private, no-store"
    assert pdf_resp.get_data()[:5] == b"%PDF-"

    # Readonly user can access report.
    g.skip_tenant_filter = True
    make_user(tenant, email="ro3b@acme.io", role_codes=["readonly"])
    db.session.commit()
    ro_client = app.test_client()
    login_client(ro_client, "acme", "ro3b@acme.io")
    assert ro_client.get("/api/v1/reports/maintenance-summary").status_code == 200
