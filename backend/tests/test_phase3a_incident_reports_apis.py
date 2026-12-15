from __future__ import annotations

import io
from datetime import UTC, datetime
from decimal import Decimal

from flask import g
from geoalchemy2.shape import from_shape
from PIL import Image as PilImage
from shapely.geometry import LineString, MultiLineString, Point
from sqlalchemy import select

from app.extensions import db as _db
from app.models import (
    Asset,
    AssetLink,
    AuditLog,
    EntityLink,
    GisAddress,
    GisServiceLateral,
    GisStreet,
    IncidentReport,
    Inspection,
    WorkOrder,
    WorkOrderAsset,
    WorkOrderAttachment,
    WorkOrderMaterial,
    WorkOrderTimeLog,
)
from app.services import incident_pdfs
from app.services.geometry import geojson_to_wkb
from app.services.locates import check_locate_clearance
from tests.conftest import login_client, make_asset, make_tenant, make_user


def _make_png_bytes() -> bytes:
    buf = io.BytesIO()
    img = PilImage.new("RGB", (60, 40), color=(0, 180, 216))
    img.save(buf, format="PNG")
    return buf.getvalue()


def _seed_watermain_scenario(tenant, user):
    g.skip_tenant_filter = True
    main = Asset(
        tenant_id=tenant.id,
        asset_uid="WM-PINE-100",
        class_code="WAT_MAIN",
        geom=geojson_to_wkb(
            {
                "type": "LineString",
                "coordinates": [[-81.3310, 48.4758], [-81.3300, 48.4758]],
            }
        ),
        material="Cast Iron",
        diameter_mm=150,
        depth_m=Decimal("2.40"),
        address_cached="100 Pine St N",
        tie_notes="2.2m E of W curb",
        status="active",
    )
    valve = make_asset(
        tenant,
        class_code="WAT_VLV",
        asset_uid="VLV-PINE-01",
        coords=(-81.3310, 48.4758),
        diameter_mm=150,
        address_cached="Pine St N & Algonquin Blvd",
        tie_notes="3.4m S of NE catch basin",
    )
    hydrant = make_asset(
        tenant,
        class_code="WAT_HYD",
        asset_uid="HYD-PINE-01",
        coords=(-81.3305, 48.4758),
        address_cached="104 Pine St N",
        tie_notes="1.5m W of sidewalk",
    )
    _db.session.add(main)
    _db.session.flush()

    _db.session.add_all(
        [
            AssetLink(tenant_id=tenant.id, from_asset_id=main.id, to_asset_id=valve.id, link_type="connected_to"),
            AssetLink(tenant_id=tenant.id, from_asset_id=main.id, to_asset_id=hydrant.id, link_type="connected_to"),
        ]
    )

    street_pine = GisStreet(
        tenant_id=tenant.id,
        source_id="ST-PINE",
        full_name="Pine St N",
        name_norm="pine st n",
        geom=from_shape(MultiLineString([LineString([(-81.3315, 48.4758), (-81.3295, 48.4758)])]), srid=4326),
        geom_utm=from_shape(MultiLineString([LineString([(475500, 5369200), (475650, 5369200)])]), srid=26917),
    )
    street_algonquin = GisStreet(
        tenant_id=tenant.id,
        source_id="ST-ALG",
        full_name="Algonquin Blvd E",
        name_norm="algonquin blvd e",
        geom=from_shape(MultiLineString([LineString([(-81.3310, 48.4750), (-81.3310, 48.4765)])]), srid=4326),
        geom_utm=from_shape(MultiLineString([LineString([(475530, 5369100), (475530, 5369300)])]), srid=26917),
    )
    _db.session.add_all([street_pine, street_algonquin])
    _db.session.flush()

    addr_home = GisAddress(
        tenant_id=tenant.id,
        loc_guid="ADDR-102",
        civic_num="102",
        street_name="Pine St N",
        community="Timmins",
        postal_code="P4N 6K6",
        full_address="102 Pine St N",
        addr_norm="102 pine st n",
        occupancy_type="residential",
        unit_count=1,
        estimated_occupants=3,
        nearest_street_id=street_pine.id,
        geom=from_shape(Point(-81.3306, 48.4759), srid=4326),
        geom_utm=from_shape(Point(475560, 5369210), srid=26917),
    )
    addr_hospital = GisAddress(
        tenant_id=tenant.id,
        loc_guid="ADDR-108",
        civic_num="108",
        street_name="Pine St N",
        community="Timmins",
        postal_code="P4N 6K6",
        full_address="108 Pine St N",
        addr_norm="108 pine st n",
        occupancy_type="commercial",
        unit_count=1,
        estimated_occupants=85,
        critical_facility_tag="clinic",
        nearest_street_id=street_pine.id,
        geom=from_shape(Point(-81.3302, 48.4759), srid=4326),
        geom_utm=from_shape(Point(475590, 5369210), srid=26917),
    )
    _db.session.add_all([addr_home, addr_hospital])
    _db.session.flush()

    _db.session.add_all(
        [
            GisServiceLateral(
                tenant_id=tenant.id,
                address_id=addr_home.id,
                service_type="water",
                main_asset_id=main.id,
                geom=from_shape(LineString([(-81.3306, 48.4758), (-81.3306, 48.4759)]), srid=4326),
                material="Copper",
                diameter_mm=19,
                tie_notes="1.8m E of driveway",
            ),
            GisServiceLateral(
                tenant_id=tenant.id,
                address_id=addr_hospital.id,
                service_type="water",
                main_asset_id=main.id,
                geom=from_shape(LineString([(-81.3302, 48.4758), (-81.3302, 48.4759)]), srid=4326),
                material="Ductile Iron",
                diameter_mm=50,
                tie_notes="2.0m N of main entrance",
            ),
        ]
    )

    now = datetime.now(UTC)
    wo = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-00101",
        type="reactive",
        category="main_break",
        priority="emergency",
        status="in_progress",
        title="Emergency 150mm CI Watermain Break",
        description="Water surfacing in roadway near 102 Pine St N",
        asset_id=main.id,
        location=from_shape(Point(-81.3305, 48.4758), srid=4326),
        started_at=now,
        assigned_to=user.id,
        reported_by=user.id,
    )
    _db.session.add(wo)
    _db.session.flush()

    _db.session.add(
        WorkOrderTimeLog(
            tenant_id=tenant.id,
            work_order_id=wo.id,
            user_id=user.id,
            started_at=now,
            ended_at=now,
            hours_decimal=Decimal("4.50"),
            notes="Excavation & clamp install",
        )
    )
    _db.session.add(
        WorkOrderMaterial(
            work_order_id=wo.id,
            material_code="CLAMP-150",
            description="150mm Stainless Full-Circle Repair Clamp",
            quantity=Decimal("1"),
            unit="ea",
            unit_cost=Decimal("245.00"),
        )
    )
    _db.session.add_all(
        [
            WorkOrderAttachment(
                work_order_id=wo.id,
                kind="photo",
                s3_key="tenants/1/wo/101/before_break.png",
                content_type="image/png",
                original_filename="before_break.png",
                size_bytes=1234,
                taken_at=now,
                uploaded_by=user.id,
            ),
            WorkOrderAttachment(
                work_order_id=wo.id,
                kind="photo",
                s3_key="tenants/1/wo/101/after_repair.png",
                content_type="image/png",
                original_filename="after_repair.png",
                size_bytes=2345,
                taken_at=now,
                uploaded_by=user.id,
            ),
        ]
    )
    _db.session.commit()
    return main, valve, hydrant, wo


def _seed_sewer_scenario(tenant, user):
    g.skip_tenant_filter = True
    sewer_main = Asset(
        tenant_id=tenant.id,
        asset_uid="SM-CEDAR-200",
        class_code="SAN_MAIN",
        geom=geojson_to_wkb(
            {
                "type": "LineString",
                "coordinates": [[-81.3320, 48.4765], [-81.3310, 48.4765]],
            }
        ),
        material="Vitrified Clay",
        diameter_mm=200,
        address_cached="200 Cedar St N",
        status="active",
    )
    setup_mh = make_asset(
        tenant,
        class_code="SAN_MH",
        asset_uid="MH-CEDAR-01",
        coords=(-81.3310, 48.4765),
        address_cached="Cedar St N & Third Ave",
        tie_notes="Center southbound lane",
    )
    check_mh = make_asset(
        tenant,
        class_code="SAN_MH",
        asset_uid="MH-CEDAR-02",
        coords=(-81.3320, 48.4765),
        address_cached="Cedar St N & Fourth Ave",
        tie_notes="1.2m W of E curb",
    )
    _db.session.add(sewer_main)
    _db.session.flush()

    addr_sewer = GisAddress(
        tenant_id=tenant.id,
        loc_guid="ADDR-204-CEDAR",
        civic_num="204",
        street_name="Cedar St N",
        community="Timmins",
        full_address="204 Cedar St N",
        addr_norm="204 cedar st n",
        occupancy_type="residential",
        unit_count=2,
        estimated_occupants=5,
        geom=from_shape(Point(-81.3315, 48.4766), srid=4326),
        geom_utm=from_shape(Point(475490, 5369280), srid=26917),
    )
    _db.session.add(addr_sewer)
    _db.session.flush()

    _db.session.add(
        GisServiceLateral(
            tenant_id=tenant.id,
            address_id=addr_sewer.id,
            service_type="sewer",
            main_asset_id=sewer_main.id,
            geom=from_shape(LineString([(-81.3315, 48.4765), (-81.3315, 48.4766)]), srid=4326),
            material="PVC",
            diameter_mm=100,
            tie_notes="Cleanout 2.1m N of porch",
        )
    )

    now = datetime.now(UTC)
    ins = Inspection(
        tenant_id=tenant.id,
        inspection_number="INS-2026-00010",
        kind="cctv",
        status="submitted",
        asset_id=sewer_main.id,
        performed_at=now,
        performed_by=user.id,
        overall_condition=4,
        data={
            "ratings": {"structural_qr": 4, "om_qr": 4},
            "observations": [{"code": "RM", "distance_m": 18.4, "grade": 4, "description": "Root mass 50% blockage"}],
        },
    )
    _db.session.add(ins)

    wo = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-00202",
        type="reactive",
        category="cleaning",
        priority="high",
        status="in_progress",
        title="Sanitary sewer backup at 204 Cedar St N",
        asset_id=sewer_main.id,
        assigned_to=user.id,
        reported_by=user.id,
    )
    _db.session.add(wo)
    _db.session.flush()

    _db.session.add_all(
        [
            WorkOrderAsset(
                tenant_id=tenant.id, work_order_id=wo.id, asset_id=sewer_main.id, role="primary", sequence=1
            ),
            WorkOrderAsset(tenant_id=tenant.id, work_order_id=wo.id, asset_id=setup_mh.id, role="affected", sequence=2),
            WorkOrderAsset(tenant_id=tenant.id, work_order_id=wo.id, asset_id=check_mh.id, role="affected", sequence=3),
            WorkOrderAttachment(
                work_order_id=wo.id,
                kind="photo",
                s3_key="tenants/1/wo/202/before_surcharge.png",
                content_type="image/png",
                original_filename="before_surcharge.png",
                size_bytes=900,
                taken_at=now,
                uploaded_by=user.id,
            ),
        ]
    )
    _db.session.commit()
    return sewer_main, setup_mh, check_mh, wo


def test_watermain_break_lifecycle_immutability_csv_and_pdf(app, tenant, admin_user, admin_client, monkeypatch):
    _seed_watermain_scenario(tenant, admin_user)
    png_bytes = _make_png_bytes()
    monkeypatch.setattr(incident_pdfs, "fetch_attachment_bytes", lambda key: png_bytes)

    # 1. Create auto-populated watermain break draft
    resp = admin_client.post(
        "/api/v1/reports/watermain-breaks",
        json={
            "wo_number": "WO-2026-00101",
            "break_type": "circumferential",
            "repair_method": "Stainless steel full-circle clamp",
            "chlorine_residual_mg_l": 0.42,
            "notes": "=CMD|' /C calc'!A0",
        },
    )
    assert resp.status_code == 201, resp.get_json()
    body = resp.get_json()
    report_number = body["report_number"]
    assert report_number.startswith("WMB-")
    assert body["status"] == "draft"
    snap = body["report_snapshot"]
    assert snap["mecp_awwa"]["mecp_category"] == "cat_1"
    assert snap["mecp_awwa"]["pipe_material"] == "Cast Iron"
    assert snap["mecp_awwa"]["pipe_diameter_mm"] == 150
    assert snap["work_order"]["total_hours"] == 4.5
    assert len(snap["work_order"]["materials"]) == 1
    assert len(snap["isolation"]["isolation_valves"]) == 1
    assert snap["isolation"]["isolation_valves"][0]["tie_notes"] == "3.4m S of NE catch basin"
    assert len(snap["isolation"]["affected_hydrants"]) == 1
    assert len(snap["isolation"]["affected_addresses"]) == 2
    assert len(snap["isolation"]["critical_facilities"]) == 1
    assert snap["isolation"]["impact"]["estimated_people_affected"] == 88
    assert len(snap["photos"]["before"]) == 1
    assert len(snap["photos"]["after"]) == 1

    # 2. Patch draft updates fields and upgrades MECP category on depressurization
    patch_resp = admin_client.patch(
        f"/api/v1/reports/watermain-breaks/{report_number}",
        json={"depressurization_occurred": True, "boil_water_advisory": True},
    )
    assert patch_resp.status_code == 200
    assert patch_resp.get_json()["report_snapshot"]["mecp_awwa"]["mecp_category"] == "cat_2"

    # 3. Finalize freezes snapshot & writes audit log
    fin_resp = admin_client.post(f"/api/v1/reports/watermain-breaks/{report_number}/finalize")
    assert fin_resp.status_code == 200
    fin_body = fin_resp.get_json()
    assert fin_body["status"] == "finalized"
    assert fin_body["finalized_at"] is not None
    assert fin_body["finalized_by"] == admin_user.id

    with app.app_context():
        audit_row = _db.session.scalar(
            select(AuditLog).where(
                AuditLog.entity_type == "IncidentReport",
                AuditLog.action == "incident_report.finalized",
            )
        )
        assert audit_row is not None
        assert audit_row.after["report_number"] == report_number

    # 4. Immutability: PATCH and re-finalize rejected with 409
    assert (
        admin_client.patch(
            f"/api/v1/reports/watermain-breaks/{report_number}",
            json={"notes": "attempted tamper"},
        ).status_code
        == 409
    )
    assert admin_client.post(f"/api/v1/reports/watermain-breaks/{report_number}/finalize").status_code == 409

    # 5. List exports: JSON (paginated + trimmed), CSV (formula neutralized), PDF
    json_list = admin_client.get("/api/v1/reports/watermain-breaks?format=json&page=1&page_size=10")
    assert json_list.status_code == 200
    list_body = json_list.get_json()
    assert list_body["total"] == 1
    assert list_body["page"] == 1
    assert list_body["page_size"] == 10
    assert "rows" not in list_body
    assert len(list_body["items"]) == 1
    assert "report_snapshot" not in list_body["items"][0]
    assert list_body["items"][0]["mecp_category"] == "cat_2"

    # Detail GET still includes full report_snapshot
    detail_json = admin_client.get(f"/api/v1/reports/watermain-breaks/{report_number}")
    assert detail_json.status_code == 200
    assert detail_json.get_json()["report_snapshot"]["mecp_awwa"]["mecp_category"] == "cat_2"

    csv_resp = admin_client.get("/api/v1/reports/watermain-breaks?format=csv")
    assert csv_resp.status_code == 200
    assert "text/csv" in csv_resp.mimetype
    assert 'attachment; filename="watermain-breaks-' in csv_resp.headers["Content-Disposition"]
    csv_body = csv_resp.get_data(as_text=True)
    assert "'=CMD" in csv_body

    list_pdf = admin_client.get("/api/v1/reports/watermain-breaks?format=pdf")
    assert list_pdf.status_code == 200
    assert list_pdf.data.startswith(b"%PDF-")

    # 6. Single report PDF with embedded before/after PNGs
    detail_pdf = admin_client.get(f"/api/v1/reports/watermain-breaks/{report_number}.pdf")
    assert detail_pdf.status_code == 200
    assert detail_pdf.mimetype == "application/pdf"
    assert detail_pdf.data.startswith(b"%PDF-")
    assert f'filename="{report_number}.pdf"' in detail_pdf.headers["Content-Disposition"]


def test_sewer_backup_lifecycle_and_spawn_cctv_preserves_finalized_immutability(
    app, tenant, admin_user, admin_client, monkeypatch
):
    _seed_sewer_scenario(tenant, admin_user)
    monkeypatch.setattr(incident_pdfs, "fetch_attachment_bytes", lambda key: _make_png_bytes())

    # Create draft sewer backup report
    resp = admin_client.post(
        "/api/v1/reports/sewer-backups",
        json={
            "wo_number": "WO-2026-00202",
            "responsibility": "municipal_main",
            "blockage_cause": "roots",
            "jetting_passes": 3,
            "vac_loads": 1.0,
            "basement_flooding_reported": True,
            "cleanout_accessible": True,
            "notes": "+SUM(1,2)",
        },
    )
    assert resp.status_code == 201, resp.get_json()
    body = resp.get_json()
    report_number = body["report_number"]
    assert report_number.startswith("SBK-")
    snap = body["report_snapshot"]
    assert snap["sewer_trace"]["setup_manhole"]["asset_uid"] == "MH-CEDAR-01"
    assert snap["sewer_trace"]["check_manhole"]["asset_uid"] == "MH-CEDAR-02"
    assert len(snap["sewer_trace"]["upstream_surcharge_risk_homes"]) == 1
    assert len(snap["sewer_trace"]["pacp_defects"]) == 1
    assert len(snap["photos"]["before"]) == 1

    # Spawn CCTV while draft -> updates draft snapshot & creates EntityLink
    cctv_resp = admin_client.post(
        f"/api/v1/reports/sewer-backups/{report_number}/spawn-cctv",
        json={"priority": "high", "notes": "Verify root removal"},
    )
    assert cctv_resp.status_code == 201, cctv_resp.get_json()
    cctv_data = cctv_resp.get_json()
    assert cctv_data["cctv_followup_wo_number"].startswith("WO-")
    assert cctv_data["entity_link_id"] is not None
    assert cctv_data["work_order"]["category"] == "inspection"

    get_draft = admin_client.get(f"/api/v1/reports/sewer-backups/{report_number}").get_json()
    assert (
        get_draft["report_snapshot"]["sewer_backup"]["cctv_followup_wo_number"] == cctv_data["cctv_followup_wo_number"]
    )

    # Finalize report
    fin_resp = admin_client.post(f"/api/v1/reports/sewer-backups/{report_number}/finalize")
    assert fin_resp.status_code == 200
    frozen_snapshot = fin_resp.get_json()["report_snapshot"]

    # Spawn a second CCTV after finalization -> succeeds (201) WITHOUT mutating frozen snapshot
    cctv2_resp = admin_client.post(
        f"/api/v1/reports/sewer-backups/{report_number}/spawn-cctv",
        json={"priority": "normal"},
    )
    assert cctv2_resp.status_code == 201
    after_get = admin_client.get(f"/api/v1/reports/sewer-backups/{report_number}").get_json()
    assert after_get["report_snapshot"] == frozen_snapshot

    with app.app_context():
        links = _db.session.scalars(select(EntityLink).where(EntityLink.kind == "related")).all()
        assert len(links) == 2
        spawn_audits = _db.session.scalars(select(AuditLog).where(AuditLog.action == "sewer_backup.cctv_spawned")).all()
        assert len(spawn_audits) == 2

    # CSV neutralization + PDF render
    csv_resp = admin_client.get("/api/v1/reports/sewer-backups?format=csv")
    assert csv_resp.status_code == 200
    assert "'+SUM(1,2)" in csv_resp.get_data(as_text=True)

    pdf_resp = admin_client.get(f"/api/v1/reports/sewer-backups/{report_number}.pdf")
    assert pdf_resp.status_code == 200
    assert pdf_resp.data.startswith(b"%PDF-")


def test_locate_request_packet_json_text_pdf_and_811_gate(app, tenant, admin_user, admin_client):
    _seed_watermain_scenario(tenant, admin_user)

    # GET json
    r_json = admin_client.get("/api/v1/work-orders/WO-2026-00101/locate-request")
    assert r_json.status_code == 200
    pkt = r_json.get_json()
    assert pkt["municipality"] == "Timmins"
    assert "102 Pine St N" in pkt["street_address"]
    assert "Algonquin Blvd E" in pkt["cross_streets"]
    assert pkt["locate_priority"] == "emergency"
    assert pkt["gps"]["lat"] is not None
    assert "ONTARIO ONE CALL" in pkt["plain_text"]

    # GET text
    r_txt = admin_client.get("/api/v1/work-orders/WO-2026-00101/locate-request?format=text")
    assert r_txt.status_code == 200
    assert "text/plain" in r_txt.mimetype
    assert "WO-2026-00101" in r_txt.get_data(as_text=True)

    # GET pdf
    r_pdf = admin_client.get("/api/v1/work-orders/WO-2026-00101/locate-request?format=pdf")
    assert r_pdf.status_code == 200
    assert r_pdf.data.startswith(b"%PDF-")

    # POST persists LOC snapshot + links 811 clearance gate on WO
    r_post = admin_client.post(
        "/api/v1/work-orders/WO-2026-00101/locate-request",
        json={
            "ticket_number": "ON1C-2026-554433",
            "link_to_wo_gate": True,
        },
    )
    assert r_post.status_code == 201, r_post.get_json()
    created = r_post.get_json()
    assert created["report_number"].startswith("LOC-")
    assert created["work_order_locate"]["required"] is True
    assert created["work_order_locate"]["status"] == "pending"
    assert created["work_order_locate"]["ticket_number"] == "ON1C-2026-554433"

    with app.app_context():
        g.skip_tenant_filter = True
        wo = _db.session.scalar(select(WorkOrder).where(WorkOrder.wo_number == "WO-2026-00101"))
        allowed, reason = check_locate_clearance(wo.attrs)
        assert allowed is False
        assert "ON1C-2026-554433" in (reason or "")
        audit = _db.session.scalar(select(AuditLog).where(AuditLog.action == "locate_request.generated"))
        assert audit is not None

        # Mark WO completed -> POST with link_to_wo_gate=True must return 409
        wo.status = "completed"
        _db.session.commit()

    r_closed = admin_client.post(
        "/api/v1/work-orders/WO-2026-00101/locate-request",
        json={"link_to_wo_gate": True},
    )
    assert r_closed.status_code == 409


def test_door_hanger_field_packet_endpoints(tenant, admin_user, admin_client):
    _seed_watermain_scenario(tenant, admin_user)

    r_asset = admin_client.get("/api/v1/assets/WM-PINE-100/door-hanger.pdf")
    assert r_asset.status_code == 200
    assert r_asset.mimetype == "application/pdf"
    assert r_asset.data.startswith(b"%PDF-")

    r_wo = admin_client.get("/api/v1/work-orders/WO-2026-00101/door-hanger.pdf")
    assert r_wo.status_code == 200
    assert r_wo.mimetype == "application/pdf"
    assert r_wo.data.startswith(b"%PDF-")

    r_save = admin_client.post(
        "/api/v1/reports/door-hanger-packet",
        json={
            "wo_number": "WO-2026-00101",
            "boil_water_advisory": True,
            "estimated_restoration_hours": 4.0,
            "crew_notes": "Notify clinic front desk immediately",
            "save_snapshot": True,
        },
    )
    assert r_save.status_code == 201
    saved = r_save.get_json()
    assert saved["report_number"].startswith("DHP-")
    assert saved["report_snapshot"]["isolation"]["impact"]["buildings_affected"] == 2

    r_post_pdf = admin_client.post(
        "/api/v1/reports/door-hanger-packet?format=pdf",
        json={"asset_uid": "WM-PINE-100", "save_snapshot": True},
    )
    assert r_post_pdf.status_code == 200
    assert r_post_pdf.data.startswith(b"%PDF-")
    assert r_post_pdf.headers.get("X-Report-Number", "").startswith("DHP-")


def test_rbac_visibility_and_cross_tenant_isolation(app, tenant, admin_user, admin_client, tech_user):
    _seed_watermain_scenario(tenant, admin_user)
    _seed_sewer_scenario(tenant, admin_user)

    # Create reports as Tenant A admin
    wmb_resp = admin_client.post(
        "/api/v1/reports/watermain-breaks",
        json={"wo_number": "WO-2026-00101"},
    )
    assert wmb_resp.status_code == 201, wmb_resp.get_json()
    wmb_num = wmb_resp.get_json()["report_number"]
    sbk_resp = admin_client.post(
        "/api/v1/reports/sewer-backups",
        json={"wo_number": "WO-2026-00202"},
    )
    assert sbk_resp.status_code == 201, sbk_resp.get_json()
    sbk_num = sbk_resp.get_json()["report_number"]

    # Unauthenticated -> 401
    g.pop("_login_user", None)
    anon = app.test_client()
    assert anon.get("/api/v1/reports/watermain-breaks").status_code == 401
    assert anon.get("/api/v1/assets/WM-PINE-100/door-hanger.pdf").status_code == 401

    # Readonly user can read/download but cannot mutate (403)
    with app.app_context():
        make_user(tenant, email="ro@acme.io", role_codes=["readonly"])
        _db.session.commit()
    g.pop("_login_user", None)
    ro_client = app.test_client()
    login_client(ro_client, "acme", "ro@acme.io")

    assert ro_client.get(f"/api/v1/reports/watermain-breaks/{wmb_num}").status_code == 200
    assert ro_client.get(f"/api/v1/reports/watermain-breaks/{wmb_num}.pdf").status_code == 200
    assert ro_client.get("/api/v1/work-orders/WO-2026-00101/locate-request").status_code == 200
    assert ro_client.get("/api/v1/assets/WM-PINE-100/door-hanger.pdf").status_code == 200
    assert ro_client.post("/api/v1/reports/watermain-breaks", json={"asset_uid": "WM-PINE-100"}).status_code == 403
    assert ro_client.patch(f"/api/v1/reports/watermain-breaks/{wmb_num}", json={"notes": "x"}).status_code == 403
    assert ro_client.post(f"/api/v1/reports/watermain-breaks/{wmb_num}/finalize").status_code == 403
    assert ro_client.post(f"/api/v1/reports/sewer-backups/{sbk_num}/spawn-cctv", json={}).status_code == 403
    assert ro_client.post("/api/v1/work-orders/WO-2026-00101/locate-request", json={}).status_code == 403
    assert ro_client.post("/api/v1/reports/door-hanger-packet", json={"asset_uid": "WM-PINE-100"}).status_code == 403

    # Tech user cannot view unassigned WO locate-request / door-hanger or another user's WO report
    g.pop("_login_user", None)
    tech_client = app.test_client()
    login_client(tech_client, "acme", "tech@acme.io")
    assert tech_client.get("/api/v1/work-orders/WO-2026-00101/locate-request").status_code == 404
    assert tech_client.get("/api/v1/work-orders/WO-2026-00101/door-hanger.pdf").status_code == 404
    assert tech_client.get(f"/api/v1/reports/watermain-breaks/{wmb_num}").status_code == 404

    # Cross-tenant isolation: Tenant B admin cannot see or mutate Tenant A's data
    with app.app_context():
        tenant_b = make_tenant(slug="beta", name="Beta Utility")
        make_user(tenant_b, email="admin@beta.io", role_codes=["admin"])
        _db.session.commit()
    g.pop("_login_user", None)
    beta_client = app.test_client()
    login_client(beta_client, "beta", "admin@beta.io")

    assert beta_client.get("/api/v1/reports/watermain-breaks").get_json()["total"] == 0
    assert beta_client.get("/api/v1/reports/sewer-backups").get_json()["total"] == 0
    assert beta_client.get(f"/api/v1/reports/watermain-breaks/{wmb_num}").status_code == 404
    assert beta_client.get(f"/api/v1/reports/watermain-breaks/{wmb_num}.pdf").status_code == 404
    assert beta_client.patch(f"/api/v1/reports/watermain-breaks/{wmb_num}", json={"notes": "hijack"}).status_code == 404
    assert beta_client.post(f"/api/v1/reports/watermain-breaks/{wmb_num}/finalize").status_code == 404
    assert beta_client.post(f"/api/v1/reports/sewer-backups/{sbk_num}/spawn-cctv", json={}).status_code == 404
    assert beta_client.post("/api/v1/reports/watermain-breaks", json={"wo_number": "WO-2026-00101"}).status_code == 404
    assert beta_client.post("/api/v1/reports/watermain-breaks", json={"asset_uid": "WM-PINE-100"}).status_code == 404
    assert beta_client.get("/api/v1/work-orders/WO-2026-00101/locate-request").status_code == 404
    assert beta_client.get("/api/v1/assets/WM-PINE-100/door-hanger.pdf").status_code == 404

    # Verify Tenant A's report is completely untouched
    with app.app_context():
        g.skip_tenant_filter = True
        r = _db.session.scalar(select(IncidentReport).where(IncidentReport.report_number == wmb_num))
        assert r is not None
        assert r.status == "draft"


def test_sewer_backup_uses_phase2_sewer_trace_when_available(tenant, admin_user, admin_client, monkeypatch):
    import sys
    from types import ModuleType

    _seed_sewer_scenario(tenant, admin_user)

    fake_mod = ModuleType("app.services.sewer_trace")
    fake_mod.run_sewer_trace = lambda asset: {
        "mode": "gravity_topology",
        "setup_manhole": {"asset_uid": "MH-P2-DOWN", "address_cached": "100 Main St", "tie_notes": "Phase 2 tie"},
        "check_manhole": {"asset_uid": "MH-P2-UP", "address_cached": "200 Main St", "tie_notes": "Phase 2 up"},
        "upstream_surcharge_risk_homes": [{"full_address": "150 Main St", "unit_count": 2, "estimated_occupants": 5}],
        "pacp_defects": [{"inspection_number": "INS-P2", "kind": "cctv", "structural_qr": 5, "defect_count": 3}],
        "affected_mains": [{"asset_uid": asset.asset_uid, "id": asset.id}],
    }
    monkeypatch.setitem(sys.modules, "app.services.sewer_trace", fake_mod)

    resp = admin_client.post(
        "/api/v1/reports/sewer-backups",
        json={"asset_uid": "SM-CEDAR-200", "responsibility": "municipal_main"},
    )
    assert resp.status_code == 201, resp.get_json()
    trace = resp.get_json()["report_snapshot"]["sewer_trace"]
    assert trace["mode"] == "gravity_topology"
    assert trace["setup_manhole"]["asset_uid"] == "MH-P2-DOWN"
    assert trace["check_manhole"]["asset_uid"] == "MH-P2-UP"
    assert trace["upstream_surcharge_risk_homes"][0]["full_address"] == "150 Main St"
    assert trace["pacp_defects"][0]["inspection_number"] == "INS-P2"


def test_migration_0044_reversible(app):
    from flask_migrate import downgrade as flask_migrate_downgrade
    from flask_migrate import upgrade as flask_migrate_upgrade
    from sqlalchemy import inspect as sa_inspect

    with app.app_context():
        assert "incident_report" in sa_inspect(_db.engine).get_table_names()
        try:
            flask_migrate_downgrade(revision="0043_water_quality_readings")
            assert "incident_report" not in sa_inspect(_db.engine).get_table_names()
        finally:
            flask_migrate_upgrade(revision="head")
        assert "incident_report" in sa_inspect(_db.engine).get_table_names()
