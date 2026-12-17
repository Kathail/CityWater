from __future__ import annotations

import io
from datetime import UTC, datetime
from types import SimpleNamespace

from PIL import Image as PilImage

from app.services import incident_pdfs
from app.services.incident_pdfs import (
    render_door_hanger_pdf,
    render_locate_request_pdf,
    render_sewer_backup_pdf,
    render_watermain_break_pdf,
    sanitize_embed_photo,
)
from app.services.incident_reports import (
    classify_photo_phase,
    extract_wo_photos,
    format_locate_request_text,
    infer_mecp_category,
    safe_content_disposition_filename,
    sort_civic_addresses,
    summarize_isolation_impact,
)
from app.services.report_renderers import render_csv_lines


def _make_png_bytes(color: tuple[int, int, int] = (20, 140, 200), size: tuple[int, int] = (64, 48)) -> bytes:
    buf = io.BytesIO()
    img = PilImage.new("RGB", size, color=color)
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_infer_mecp_category():
    assert (
        infer_mecp_category(mecp_category=None, depressurization_occurred=False, boil_water_advisory=False) == "cat_1"
    )
    assert infer_mecp_category(mecp_category=None, depressurization_occurred=True, boil_water_advisory=False) == "cat_2"
    assert infer_mecp_category(mecp_category=None, depressurization_occurred=False, boil_water_advisory=True) == "cat_2"
    assert (
        infer_mecp_category(mecp_category="cat_1", depressurization_occurred=True, boil_water_advisory=True) == "cat_1"
    )
    assert (
        infer_mecp_category(mecp_category="cat_2", depressurization_occurred=False, boil_water_advisory=False)
        == "cat_2"
    )


def test_classify_and_extract_wo_photos():
    assert classify_photo_phase("before_excavation.jpg", 1, 2) == "before"
    assert classify_photo_phase("after_clamp.png", 0, 2) == "after"
    assert classify_photo_phase("IMG_0001.jpg", 0, 3) == "before"
    assert classify_photo_phase("IMG_0002.jpg", 1, 3) == "during"
    assert classify_photo_phase("IMG_0003.jpg", 2, 3) == "after"

    t1 = datetime(2026, 3, 1, 10, 0, tzinfo=UTC)
    t2 = datetime(2026, 3, 1, 12, 0, tzinfo=UTC)
    attachments = [
        SimpleNamespace(
            id=2,
            kind="photo",
            s3_key="tenants/1/wo/1/after.png",
            content_type="image/png",
            original_filename="after_repair.png",
            size_bytes=2000,
            taken_at=t2,
            created_at=t2,
            geo=None,
        ),
        SimpleNamespace(
            id=1,
            kind="photo",
            s3_key="tenants/1/wo/1/before.jpg",
            content_type="image/jpeg",
            original_filename="before_break.jpg",
            size_bytes=1500,
            taken_at=t1,
            created_at=t1,
            geo=None,
        ),
        SimpleNamespace(
            id=3,
            kind="doc",
            s3_key="tenants/1/wo/1/evil.svg",
            content_type="image/svg+xml",
            original_filename="evil.svg",
            size_bytes=500,
            taken_at=t1,
            created_at=t1,
            geo=None,
        ),
    ]
    extracted = extract_wo_photos(attachments)
    assert len(extracted["before"]) == 1
    assert len(extracted["after"]) == 1
    assert len(extracted["all"]) == 2
    assert extracted["before"][0]["original_filename"] == "before_break.jpg"
    assert extracted["after"][0]["original_filename"] == "after_repair.png"


def test_sort_civic_addresses_natural_order():
    addrs = [
        {"street_name": "Pine St N", "civic_num": "100", "full_address": "100 Pine St N"},
        {"street_name": "Algonquin Blvd", "civic_num": "22", "full_address": "22 Algonquin Blvd"},
        {"street_name": "Pine St N", "civic_num": "12", "full_address": "12 Pine St N"},
        {"street_name": "Pine St N", "civic_num": "8A", "full_address": "8A Pine St N"},
    ]
    ordered = [a["full_address"] for a in sort_civic_addresses(addrs)]
    assert ordered == [
        "22 Algonquin Blvd",
        "8A Pine St N",
        "12 Pine St N",
        "100 Pine St N",
    ]


def test_summarize_isolation_impact():
    trace = {
        "isolation_valves": [{"asset_uid": "V-1"}, {"asset_uid": "V-2"}],
        "affected_hydrants": [{"asset_uid": "H-1"}],
        "affected_mains": [{"asset_uid": "M-1"}],
        "skipped_valves": [{"asset_uid": "V-BAD"}],
    }
    addrs = [
        {"full_address": "10 Pine St", "unit_count": 1, "estimated_occupants": 3},
        {"full_address": "12 Pine St", "unit_count": 4, "estimated_occupants": 9, "critical_facility_tag": "clinic"},
    ]
    impact = summarize_isolation_impact(trace, addrs, [addrs[1]])
    assert impact == {
        "valves_to_close": 2,
        "hydrants_out_of_service": 1,
        "mains_isolated": 1,
        "buildings_affected": 2,
        "units_affected": 5,
        "estimated_people_affected": 12,
        "critical_facilities_count": 1,
        "skipped_valves_count": 1,
    }


def test_safe_content_disposition_filename():
    assert safe_content_disposition_filename("WMB-2026-0001", "pdf") == "WMB-2026-0001.pdf"
    evil = safe_content_disposition_filename('../../evil"\r\n;filename=pwned', "csv")
    assert "\r" not in evil
    assert "\n" not in evil
    assert '"' not in evil
    assert "/" not in evil
    assert evil.endswith(".csv")


def test_csv_formula_neutralization():
    headers = ["Report #", "Notes", "Address"]
    rows = [
        ["WMB-2026-0001", "=CMD|' /C calc'!A0", "+123 Main St"],
        ["WMB-2026-0002", "-2+3", "@SUM(A1:A2)"],
        ["WMB-2026-0003", "\t=1+1", "\r+2+2"],
    ]
    csv_text = "".join(render_csv_lines(headers, rows))
    assert "'=CMD" in csv_text
    assert "'+123 Main St" in csv_text
    assert "'-2+3" in csv_text
    assert "'@SUM(A1:A2)" in csv_text
    assert "'\t=1+1" in csv_text
    assert "'\r+2+2" in csv_text


def test_format_locate_request_text():
    packet = {
        "provider": "Ontario One Call",
        "locate_priority": "emergency",
        "wo_number": "WO-2026-00042",
        "ticket_number": "ON1C-998877",
        "municipality": "Timmins",
        "street_address": "101 Pine St N",
        "cross_streets": ["Algonquin Blvd E", "Second Ave"],
        "gps": {"lat": 48.4758, "lon": -81.3305},
        "asset_uid": "WM-101",
        "asset_class": "WAT_MAIN",
        "dig_type": "Emergency watermain break excavation & repair",
        "estimated_depth_m": 2.4,
        "excavation_extent": "3m x 4m cut",
        "utility_name": "City of Timmins",
        "caller_name": "Jane Ops",
        "caller_email": "jane@timmins.ca",
        "caller_phone": "705-555-0100",
        "locate_clearance": {"status": "pending"},
    }
    txt = format_locate_request_text(packet)
    assert "ONTARIO ONE CALL" in txt
    assert "WO-2026-00042" in txt
    assert "ON1C-998877" in txt
    assert "Algonquin Blvd E / Second Ave" in txt
    assert "48.475800, -81.330500" in txt


def test_sanitize_embed_photo_accepts_png_and_rejects_svg():
    png = _make_png_bytes()
    out = sanitize_embed_photo(png)
    assert out is not None
    clean_bytes, w, h = out
    assert clean_bytes.startswith(b"\xff\xd8")
    assert w == 64 and h == 48

    assert sanitize_embed_photo(b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') is None
    assert sanitize_embed_photo(b"not an image") is None
    assert sanitize_embed_photo(b"") is None


def test_pdf_renderers_escape_markup_and_embed_photos(monkeypatch):
    from reportlab import rl_config

    png_bytes = _make_png_bytes((220, 40, 40), (120, 80))

    monkeypatch.setattr(
        incident_pdfs,
        "fetch_attachment_bytes",
        lambda key, **_kw: png_bytes if "present" in key else None,
    )

    now = datetime(2026, 6, 15, 14, 30, tzinfo=UTC)
    evil_str = '<img src="http://169.254.169.254/latest"/> <script>alert(1)</script> & Co.'

    wmb_snapshot = {
        "occurred_at": now.isoformat(),
        "address": evil_str,
        "mecp_awwa": {
            "mecp_category": "cat_2",
            "break_type": "circumferential",
            "depressurization_occurred": True,
            "boil_water_advisory": True,
            "excavation_depth_m": 2.6,
            "pipe_material": "Cast Iron",
            "pipe_diameter_mm": 150,
            "repair_method": "Stainless steel repair clamp",
            "chlorine_residual_mg_l": 0.45,
            "disinfection_method": "Hypochlorite swab + flush",
            "notes": evil_str,
        },
        "asset": {"asset_uid": "WM-100", "tie_notes": "2.4m S of curb <test>"},
        "work_order": {
            "wo_number": "WO-2026-00001",
            "crew_name": "Crew <Alpha>",
            "assignee_full_name": "Sam & Tech",
            "total_hours": 6.5,
            "materials": [{"description": '6" SS Clamp', "quantity": 1, "unit": "ea"}],
            "resolution": "Repaired & flushed",
        },
        "isolation": {
            "mode": "topology",
            "isolation_valves": [
                {"asset_uid": "V-1", "address_cached": "100 Pine St", "diameter_mm": 150, "tie_notes": "3.1m N of CB"}
            ],
            "affected_hydrants": [{"asset_uid": "H-1", "address_cached": "110 Pine St", "tie_notes": "NW corner"}],
            "affected_addresses": [
                {
                    "full_address": "105 Pine St",
                    "occupancy_type": "hospital",
                    "unit_count": 1,
                    "estimated_occupants": 120,
                    "critical_facility_tag": "hospital",
                    "tie_notes": "4.0m E of lamp post",
                }
            ],
            "critical_facilities": [
                {
                    "full_address": "105 Pine St",
                    "critical_facility_tag": "hospital",
                    "unit_count": 1,
                    "estimated_occupants": 120,
                }
            ],
            "impact": {
                "valves_to_close": 1,
                "hydrants_out_of_service": 1,
                "buildings_affected": 1,
                "units_affected": 1,
                "estimated_people_affected": 120,
                "critical_facilities_count": 1,
            },
        },
        "photos": {
            "before": [
                {
                    "s3_key": "tenants/1/present-before.png",
                    "original_filename": "before_break.png",
                    "phase": "before",
                    "taken_at": now.isoformat(),
                }
            ],
            "after": [
                {
                    "s3_key": "tenants/1/missing-after.png",
                    "original_filename": "after_repair.png",
                    "phase": "after",
                    "taken_at": now.isoformat(),
                }
            ],
            "during": [],
            "all": [],
        },
    }

    wmb_pdf = render_watermain_break_pdf(
        report_number="WMB-2026-0001",
        status="finalized",
        snapshot=wmb_snapshot,
        tenant_name=evil_str,
        generated_at=now,
    )
    assert wmb_pdf.startswith(b"%PDF-")
    assert rl_config.trustedSchemes == []
    assert rl_config.trustedHosts == []

    # Verify PDF without photo is smaller than PDF with embedded PNG bytes
    monkeypatch.setattr(incident_pdfs, "fetch_attachment_bytes", lambda key, **_kw: None)
    wmb_pdf_no_photo = render_watermain_break_pdf(
        report_number="WMB-2026-0001",
        status="finalized",
        snapshot=wmb_snapshot,
        tenant_name=evil_str,
        generated_at=now,
    )
    assert wmb_pdf_no_photo.startswith(b"%PDF-")
    assert len(wmb_pdf) > len(wmb_pdf_no_photo)

    sbk_pdf = render_sewer_backup_pdf(
        report_number="SBK-2026-0001",
        status="draft",
        snapshot={
            "occurred_at": now.isoformat(),
            "address": evil_str,
            "sewer_backup": {
                "responsibility": "municipal_main",
                "blockage_cause": "grease & roots",
                "jetting_passes": 4,
                "vac_loads": 1.5,
                "basement_flooding_reported": True,
                "cleanout_accessible": True,
                "notes": evil_str,
            },
            "asset": {"asset_uid": "SM-200"},
            "work_order": {"wo_number": "WO-2026-00002", "total_hours": 3.0},
            "sewer_trace": {
                "setup_manhole": {"asset_uid": "MH-10", "address_cached": "10 Cedar St", "tie_notes": "Center lane"},
                "check_manhole": {"asset_uid": "MH-11", "address_cached": "50 Cedar St", "tie_notes": "NE curb"},
                "upstream_surcharge_risk_homes": [
                    {"full_address": "22 Cedar St", "unit_count": 1, "tie_notes": "3m W"}
                ],
                "pacp_defects": [
                    {
                        "inspection_number": "INS-1",
                        "kind": "cctv",
                        "asset_uid": "SM-200",
                        "structural_qr": 4,
                        "om_qr": 3,
                        "defect_count": 2,
                    }
                ],
            },
            "photos": {"before": [], "after": [], "during": [], "all": []},
        },
        tenant_name=evil_str,
        generated_at=now,
    )
    assert sbk_pdf.startswith(b"%PDF-")

    loc_pdf = render_locate_request_pdf(
        packet={
            "provider": "Ontario One Call",
            "locate_priority": "emergency",
            "wo_number": "WO-2026-00001",
            "municipality": "Timmins",
            "street_address": evil_str,
            "cross_streets": ["Pine St", "Algonquin Blvd"],
            "gps": {"lat": 48.4758, "lon": -81.3305},
            "asset_uid": "WM-100",
            "asset_class": "WAT_MAIN",
            "dig_type": "Watermain break repair",
            "estimated_depth_m": 2.4,
            "excavation_extent": "3m x 4m",
            "caller_name": "Ops <Lead>",
            "caller_email": "ops@timmins.ca",
        },
        tenant_name=evil_str,
        generated_at=now,
        report_number="LOC-2026-0001",
    )
    assert loc_pdf.startswith(b"%PDF-")

    dh_pdf = render_door_hanger_pdf(
        snapshot={
            "address": evil_str,
            "boil_water_advisory": True,
            "estimated_restoration_hours": 6.0,
            "crew_notes": evil_str,
            "asset": {"asset_uid": "WM-100", "class_code": "WAT_MAIN"},
            "work_order": {"wo_number": "WO-2026-00001"},
            "isolation": wmb_snapshot["isolation"],
        },
        tenant_name=evil_str,
        generated_at=now,
        report_number="DHP-2026-0001",
    )
    assert dh_pdf.startswith(b"%PDF-")


def test_fetch_attachment_bytes_rejects_cross_tenant_key(monkeypatch) -> None:
    from app.services import storage
    from app.services.incident_pdfs import fetch_attachment_bytes

    def _fail_client():
        raise AssertionError("S3 client should not be called for cross-tenant key")

    monkeypatch.setattr(storage, "_client", _fail_client)
    assert fetch_attachment_bytes("tenants/999/work-orders/1/a.jpg", tenant_id=1) is None


def test_sanitize_embed_photo_produces_compact_jpeg() -> None:
    import io

    from PIL import Image

    from app.services.incident_pdfs import sanitize_embed_photo

    buf = io.BytesIO()
    Image.new("RGBA", (200, 100), (10, 20, 30, 128)).save(buf, format="PNG")
    result = sanitize_embed_photo(buf.getvalue())
    assert result is not None
    jpeg_bytes, width, height = result
    assert jpeg_bytes[:2] == b"\xff\xd8"
    assert (width, height) == (200, 100)
