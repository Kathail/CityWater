from __future__ import annotations

import base64
import io
from datetime import UTC, datetime

import pytest
from PIL import Image
from pydantic import ValidationError as PydanticValidationError

from app.schemas.tenant import TenantUpdate
from app.schemas.work_order import WorkOrderBulkAction
from app.services.report_renderers import decode_safe_pdf_logo, render_pdf


def _tiny_png_data_uri() -> str:
    img = Image.new("RGB", (4, 4), color=(103, 232, 249))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def test_work_order_bulk_action_schema():
    ok = WorkOrderBulkAction.model_validate(
        {
            "wo_numbers": ["WO-1", "WO-2"],
            "assigned_to": None,
            "priority": "high",
            "transition_to": "assigned",
        }
    )
    assert "assigned_to" in ok.model_fields_set
    assert ok.assigned_to is None

    with pytest.raises(PydanticValidationError):
        WorkOrderBulkAction.model_validate({"wo_numbers": []})

    with pytest.raises(PydanticValidationError):
        WorkOrderBulkAction.model_validate({"wo_numbers": [f"WO-{i}" for i in range(101)]})


def test_tenant_update_validates_logo_url_and_units():
    valid_png = _tiny_png_data_uri()
    assert TenantUpdate.model_validate({"settings": {"units": "imperial", "logo_url": valid_png}})
    assert TenantUpdate.model_validate(
        {"settings": {"units": "metric", "logo_url": "https://cdn.example.com/logo.png"}}
    )
    assert TenantUpdate.model_validate({"settings": {"logo_url": None}})

    for bad_logo in (
        "javascript:alert(1)",
        "file:///etc/passwd",
        "http://insecure.example.com/logo.png",
        "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
    ):
        with pytest.raises(PydanticValidationError):
            TenantUpdate.model_validate({"settings": {"logo_url": bad_logo}})

    with pytest.raises(PydanticValidationError):
        TenantUpdate.model_validate({"settings": {"units": "furlongs"}})


def test_decode_safe_pdf_logo_and_render_pdf():
    data_uri = _tiny_png_data_uri()
    decoded = decode_safe_pdf_logo(data_uri)
    assert decoded is not None
    png_bytes, w, h = decoded
    assert (w, h) == (4, 4)
    assert png_bytes.startswith(b"\x89PNG")

    assert decode_safe_pdf_logo("https://example.com/logo.png") is None
    assert decode_safe_pdf_logo("data:image/png;base64,not-valid-base64!!!") is None
    assert decode_safe_pdf_logo("data:image/png;base64," + base64.b64encode(b"not a png").decode()) is None

    pdf = render_pdf(
        title="Hydrant Report",
        subtitle="Annual summary",
        headers=["UID", "Status"],
        rows=[["HYD-001", "active"]],
        tenant_name="Acme <Water> & Sewer",
        generated_at=datetime(2026, 12, 15, 12, 0, tzinfo=UTC),
        logo_data_uri=data_uri,
    )
    assert pdf.startswith(b"%PDF")
