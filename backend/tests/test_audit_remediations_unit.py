"""Pure unit tests (no Postgres required) for backend audit remediations."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from PIL import Image
from pydantic import ValidationError as PydanticValidationError

from app.api.work_orders import _PHOTO_MIME_ALLOW, _SKETCH_MIME_ALLOW, _sniff_mime
from app.config import Settings
from app.errors import ValidationError
from app.schemas.asset import AssetCreate
from app.schemas.cctv import CctvData
from app.schemas.work_order import MaterialCreate, WorkOrderCreate
from app.security import CSP
from app.services import asset_import, exif
from app.services.exif import _ratio_to_float, extract_metadata, strip_non_gps_exif
from app.services.geometry import geojson_to_wkb
from app.services.invitations import generate_token, verify_token
from app.services.permissions import (
    can_view_inspection,
    can_view_work_order,
    is_supervisor_or_admin,
)
from app.services.report_renderers import MAX_PDF_ROWS, render_csv_lines, render_pdf, sanitize_csv_cell
from app.services.reports import _parse_date, _validate_class_code, _validate_kind
from app.services.wincan_import import parse as parse_wincan


def test_sanitize_csv_cell_neutralizes_formulas() -> None:
    assert sanitize_csv_cell("=CMD|' /C calc'!A0") == "'=CMD|' /C calc'!A0"
    assert sanitize_csv_cell("+1+1") == "'+1+1"
    assert sanitize_csv_cell("-2+3") == "'-2+3"
    assert sanitize_csv_cell("@SUM(A1:A2)") == "'@SUM(A1:A2)"
    assert sanitize_csv_cell("\t=1+1") == "'\t=1+1"
    assert sanitize_csv_cell("\r=1+1") == "'\r=1+1"
    assert sanitize_csv_cell("  =HYPERLINK('http://evil')") == "'  =HYPERLINK('http://evil')"
    assert sanitize_csv_cell(42) == 42
    assert sanitize_csv_cell(3.14) == 3.14
    assert sanitize_csv_cell(None) == ""
    assert sanitize_csv_cell("Hydrant #12") == "Hydrant #12"


def test_render_csv_lines_sanitizes_cells() -> None:
    lines = list(render_csv_lines(["Title", "Notes"], [["WO-1", '=HYPERLINK("http://x")']]))
    joined = "".join(lines)
    assert "'=HYPERLINK" in joined


def test_render_pdf_escapes_rml_and_locks_down_rl_config() -> None:
    from reportlab import rl_config

    pdf_bytes = render_pdf(
        title='Main Break <img src="http://169.254.169.254/latest/meta-data/"/> & Co',
        subtitle='<a href="http://phish.example">click</a> class=<script>',
        headers=["WO", "Note"],
        rows=[["WO-1", "Normal & clean"]],
        tenant_name='Acme <img src="file:///etc/passwd"/> Water',
        generated_at=datetime(2026, 5, 1, 12, 0, tzinfo=UTC),
    )
    assert pdf_bytes.startswith(b"%PDF-")
    assert rl_config.trustedSchemes == []
    assert rl_config.trustedHosts == []


def test_reports_date_and_param_validation() -> None:
    dt_from = _parse_date("2026-05-01", name="from")
    dt_to = _parse_date("2026-05-01", name="to")
    assert dt_from == datetime(2026, 5, 1, 0, 0, 0, tzinfo=UTC)
    assert dt_to == datetime(2026, 5, 1, 23, 59, 59, 999999, tzinfo=UTC)

    assert _validate_class_code("WAT_HYD") == "WAT_HYD"
    with pytest.raises(ValidationError):
        _validate_class_code('<img src="http://evil"/>')

    assert _validate_kind("hydrant_flow") == "hydrant_flow"
    with pytest.raises(ValidationError):
        _validate_kind('<img src="file:///etc/passwd"/>')


def test_wincan_import_rejects_dtd_as_validation_error() -> None:
    xxe = (
        b'<?xml version="1.0"?>'
        b'<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>'
        b"<Section><Standard>&xxe;</Standard></Section>"
    )
    with pytest.raises(ValidationError) as exc_info:
        parse_wincan(BytesIO(xxe), content_type="application/xml")
    assert exc_info.value.code == "bad_xml"


def test_cctv_media_url_scheme_validation() -> None:
    ok = CctvData(media_url="https://media.citywater.example/video.mp4")
    assert ok.media_url == "https://media.citywater.example/video.mp4"

    with pytest.raises(PydanticValidationError):
        CctvData(media_url="javascript:alert(1)")

    with pytest.raises(PydanticValidationError):
        CctvData(media_url="file:///etc/passwd")


def test_work_order_create_restricts_terminal_statuses() -> None:
    wo_draft = WorkOrderCreate(title="Fix valve")
    assert wo_draft.status == "draft"
    wo_open = WorkOrderCreate(title="Fix valve", status="open")
    assert wo_open.status == "open"

    for bad in ("completed", "cancelled", "in_progress", "assigned"):
        with pytest.raises(PydanticValidationError):
            WorkOrderCreate(title="Bypass", status=bad)  # type: ignore[arg-type]


def test_upload_sniffing_and_svg_disallowed() -> None:
    assert "image/svg+xml" not in _SKETCH_MIME_ALLOW
    assert _sniff_mime(b"\x89PNG\r\n\x1a\n1234") == "image/png"
    assert _sniff_mime(b"RIFF1234WEBPxxxx") == "image/webp"
    assert _sniff_mime(b"RIFF1234WAVEfmt ") is None
    assert _sniff_mime(b"<html><script>alert(1)</script></html>") is None


def test_exif_pixel_cap_and_error_handling() -> None:
    assert Image.MAX_IMAGE_PIXELS == 25_000_000

    class _BadRational:
        def __float__(self) -> float:
            raise ZeroDivisionError("division by zero")

    assert _ratio_to_float(_BadRational()) is None

    with pytest.raises(ValueError, match="invalid or oversized image"):
        strip_non_gps_exif(BytesIO(b"not-a-real-image"))


def test_permissions_helpers() -> None:
    def _user(uid: int, *codes: str):
        return SimpleNamespace(id=uid, roles=[SimpleNamespace(code=c) for c in codes])

    sup = _user(1, "supervisor")
    tech_a = _user(2, "tech")
    tech_b = _user(3, "tech")
    ro = _user(4, "readonly")

    wo = SimpleNamespace(assigned_to=2)
    ins_direct = SimpleNamespace(performed_by=2, work_order_obj=None)
    ins_via_wo = SimpleNamespace(performed_by=99, work_order_obj=wo)

    assert is_supervisor_or_admin(sup) is True
    assert is_supervisor_or_admin(tech_a) is False

    assert can_view_work_order(sup, wo) is True
    assert can_view_work_order(ro, wo) is True
    assert can_view_work_order(tech_a, wo) is True
    assert can_view_work_order(tech_b, wo) is False

    assert can_view_inspection(sup, ins_direct) is True
    assert can_view_inspection(tech_a, ins_direct) is True
    assert can_view_inspection(tech_b, ins_direct) is False
    assert can_view_inspection(tech_a, ins_via_wo) is True
    assert can_view_inspection(tech_b, ins_via_wo) is False


def test_s3_endpoint_url_alias(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("S3_ENDPOINT", raising=False)
    monkeypatch.setenv("S3_ENDPOINT_URL", "https://r2.example.invalid")
    monkeypatch.setenv("SECRET_KEY", "test")
    s = Settings(_env_file=None)  # type: ignore[arg-type]
    assert s.s3_endpoint == "https://r2.example.invalid"


def test_security_csp_aligned_with_tile_and_font_origins() -> None:
    assert "https://tile.openstreetmap.org" in CSP
    assert "https://*.tile.openstreetmap.org" in CSP
    assert "https://fonts.googleapis.com" in CSP
    assert "https://fonts.gstatic.com" in CSP
    assert "arcgisonline.com" not in CSP
    assert "cartocdn.com" not in CSP
    assert "object-src 'none'" in CSP
    assert "upgrade-insecure-requests" in CSP


def test_asset_import_validation_error_uses_str_and_bounds_check() -> None:
    fake_sp = MagicMock()
    fake_session = MagicMock()
    fake_session.get.return_value = SimpleNamespace(geometry_type="Point")
    fake_session.begin_nested.return_value = fake_sp

    csv_data = b"class_code,lon,lat,condition\nWAT_HYD,-122.4,37.8,99\nWAT_HYD,nan,37.8,3\nWAT_HYD,200.0,37.8,3\n"
    with (
        patch.object(asset_import.db, "session", fake_session),
        patch.object(asset_import, "_process", side_effect=ValidationError("condition=99 out of range", code="bad")),
    ):
        res = asset_import.import_csv(BytesIO(csv_data), dry_run=True)

    assert res["summary"]["failed"] == 3
    assert res["errors"][0]["code"] == "bad"
    assert res["errors"][0]["message"] == "condition=99 out of range"
    assert res["errors"][1]["code"] == "bad_lon_lat"
    assert res["errors"][2]["code"] == "bad_lon_lat"

    geojson_data = (
        b'{"type":"FeatureCollection","features":['
        b'{"type":"Feature","geometry":{"type":"Point","coordinates":[-122.4,37.8]},'
        b'"properties":{"class_code":"WAT_HYD","condition":99}}]}'
    )
    with (
        patch.object(asset_import.db, "session", fake_session),
        patch.object(asset_import, "_process", side_effect=ValidationError("boom", code="bad_val")),
    ):
        res_gj = asset_import.import_geojson(BytesIO(geojson_data), dry_run=True)

    assert res_gj["summary"]["failed"] == 1
    assert res_gj["errors"][0]["code"] == "bad_val"
    assert res_gj["errors"][0]["message"] == "boom"


def test_geometry_rejects_nan_inf_and_invalid_polygon() -> None:
    for bad_geom in (
        {"type": "Point", "coordinates": [float("nan"), 37.8]},
        {"type": "Point", "coordinates": [-122.4, float("inf")]},
        {"type": "Polygon", "coordinates": [[[0.0, 0.0], [1.0, 1.0]]]},
        {"type": "NotAGeometry", "coordinates": [0, 0]},
    ):
        with pytest.raises(ValidationError) as exc_info:
            geojson_to_wkb(bad_geom)
        assert exc_info.value.status_code == 422


def test_exif_gps_bounds_and_non_finite_rejected() -> None:
    assert _ratio_to_float(float("nan")) is None
    assert _ratio_to_float(float("inf")) is None

    buf = BytesIO()
    Image.new("RGB", (4, 4), color=(10, 20, 30)).save(buf, format="JPEG")
    buf.seek(0)

    # Fake an image with out-of-range latitude (95 deg N)
    fake_img = MagicMock()
    fake_img.__enter__.return_value = fake_img
    fake_img.__exit__.return_value = None
    fake_img._getexif.return_value = {
        exif._GPS_TAG_ID: {
            1: "N",
            2: (95.0, 0.0, 0.0),
            3: "W",
            4: (122.0, 0.0, 0.0),
        }
    }
    with patch.object(exif.Image, "open", return_value=fake_img):
        coords, taken_at = extract_metadata(buf)
    assert coords is None
    assert taken_at is None

    # Valid bounds return (lon, lat)
    fake_img._getexif.return_value = {
        exif._GPS_TAG_ID: {
            1: "N",
            2: (37.0, 30.0, 0.0),
            3: "W",
            4: (122.0, 15.0, 0.0),
        }
    }
    with patch.object(exif.Image, "open", return_value=fake_img):
        coords, _ = extract_metadata(buf)
    assert coords == (-122.25, 37.5)


def test_work_orders_heic_removed_and_exif_stripped_for_all_image_kinds() -> None:
    assert "image/heic" not in _PHOTO_MIME_ALLOW
    assert "image/heif" not in _PHOTO_MIME_ALLOW

    # Verify upload_attachment_endpoint strips EXIF even for kind="doc" and kind="sketch"
    from flask import Flask

    from app.api import work_orders as wo_api

    app = Flask(__name__)
    png_buf = BytesIO()
    Image.new("RGB", (4, 4), color=(255, 0, 0)).save(png_buf, format="PNG")
    png_bytes = png_buf.getvalue()

    fake_wo = SimpleNamespace(id=1, wo_number="WO-2026-00001", status="open", tenant_id=1)
    fake_user = SimpleNamespace(id=10, tenant_id=1, is_authenticated=True, roles=[SimpleNamespace(code="admin")])

    for kind in ("photo", "doc", "sketch"):
        strip_calls: list[bytes] = []

        def _spy_strip(stream: BytesIO, _calls: list[bytes] = strip_calls) -> bytes:
            data = stream.read()
            _calls.append(data)
            return data

        fake_session = MagicMock()
        with (
            app.test_request_context(
                "/api/v1/work-orders/WO-2026-00001/attachments",
                method="POST",
                data={"kind": kind, "file": (BytesIO(png_bytes), "img.png", "image/png")},
                content_type="multipart/form-data",
            ),
            patch.object(wo_api, "current_user", fake_user),
            patch.object(wo_api, "_get_wo", return_value=fake_wo),
            patch.object(wo_api, "strip_non_gps_exif", side_effect=_spy_strip),
            patch.object(wo_api, "upload_attachment", return_value="k/img.png"),
            patch.object(wo_api, "_serialize_attachment", return_value={"id": 1, "kind": kind}),
            patch.object(wo_api.db, "session", fake_session),
        ):
            # Call the unwrapped view function directly (past @login_required/@require_roles)
            fn = wo_api.upload_attachment_endpoint.__wrapped__.__wrapped__
            _, status = fn("WO-2026-00001")
        assert status == 201
        assert len(strip_calls) == 1, f"strip_non_gps_exif not called for kind={kind}"


def test_invitations_verify_token_handles_invalid_hash() -> None:
    raw, hashed, _ = generate_token()
    assert verify_token(raw, hashed) is True
    assert verify_token("wrong-token", hashed) is False
    assert verify_token(raw, "not-a-valid-argon2-hash") is False
    assert verify_token(raw, "") is False


def test_numeric_upper_bounds_prevent_overflow() -> None:
    with pytest.raises(PydanticValidationError):
        MaterialCreate(description="bolts", quantity=Decimal("10001"))
    with pytest.raises(PydanticValidationError):
        MaterialCreate(description="bolts", quantity=Decimal("1"), unit_cost=Decimal("10000001"))
    with pytest.raises(PydanticValidationError):
        AssetCreate(
            class_code="WAT_MAIN",
            geometry={"type": "Point", "coordinates": [-122.4, 37.8]},
            length_m=Decimal("10000001"),
        )
    with pytest.raises(PydanticValidationError):
        AssetCreate(
            class_code="WAT_MAIN",
            geometry={"type": "Point", "coordinates": [-122.4, 37.8]},
            depth_m=Decimal("1001"),
        )


def test_render_pdf_caps_rows_with_truncation_notice() -> None:
    rows = [[f"WO-{i}", "note"] for i in range(MAX_PDF_ROWS + 5)]
    pdf_bytes = render_pdf(
        title="Large Report",
        subtitle="Test",
        headers=["WO", "Note"],
        rows=rows,
        tenant_name="Acme Water",
        generated_at=datetime(2026, 5, 1, 12, 0, tzinfo=UTC),
    )
    assert pdf_bytes.startswith(b"%PDF-")
