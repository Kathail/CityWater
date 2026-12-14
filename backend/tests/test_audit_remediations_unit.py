"""Pure unit tests (no Postgres required) for backend audit remediations."""

from __future__ import annotations

from datetime import UTC, datetime
from io import BytesIO
from types import SimpleNamespace

import pytest
from PIL import Image
from pydantic import ValidationError as PydanticValidationError

from app.api.work_orders import _SKETCH_MIME_ALLOW, _sniff_mime
from app.errors import ValidationError
from app.schemas.cctv import CctvData
from app.schemas.work_order import WorkOrderCreate
from app.services.exif import _ratio_to_float, strip_non_gps_exif
from app.services.permissions import (
    can_view_inspection,
    can_view_work_order,
    is_supervisor_or_admin,
)
from app.services.report_renderers import render_csv_lines, render_pdf, sanitize_csv_cell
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
    lines = list(render_csv_lines(["Title", "Notes"], [["WO-1", "=HYPERLINK(\"http://x\")"]]))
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
