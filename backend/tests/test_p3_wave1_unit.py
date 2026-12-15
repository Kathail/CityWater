"""Non-DB unit tests for P3 Wave 1: 811/One Call locate clearance logic &
Public Citizen Portal schema validation."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from pydantic import ValidationError as PydanticValidationError

from app.api.public_portal import PublicReportCreate
from app.services.locates import check_locate_clearance, get_locate_info


def test_locate_clearance_not_required_passes():
    ok, reason = check_locate_clearance({})
    assert ok is True
    assert reason is None
    assert get_locate_info(None)["required"] is False


def test_locate_clearance_pending_and_expired_block():
    ok, reason = check_locate_clearance(
        {
            "locate": {
                "required": True,
                "provider": "Ontario One Call",
                "ticket_number": "ON1C-100",
                "status": "pending",
            }
        }
    )
    assert ok is False
    assert reason is not None and "pending" in reason and "ON1C-100" in reason

    ok_exp, reason_exp = check_locate_clearance(
        {
            "locate": {
                "required": True,
                "provider": "811",
                "ticket_number": "811-200",
                "status": "expired",
            }
        }
    )
    assert ok_exp is False
    assert reason_exp is not None and "expired" in reason_exp


def test_locate_clearance_respects_expiry_timestamp():
    now = datetime(2026, 12, 15, 12, 0, tzinfo=UTC)
    future = (now + timedelta(days=10)).isoformat()
    past = (now - timedelta(days=1)).isoformat()

    ok_future, _ = check_locate_clearance(
        {
            "locate": {
                "required": True,
                "status": "cleared",
                "expires_at": future,
                "ticket_number": "T-OK",
            }
        },
        now=now,
    )
    assert ok_future is True

    ok_past, reason_past = check_locate_clearance(
        {
            "locate": {
                "required": True,
                "status": "cleared",
                "expires_at": past,
                "ticket_number": "T-OLD",
            }
        },
        now=now,
    )
    assert ok_past is False
    assert reason_past is not None and "expired" in reason_past


def test_public_report_create_validation():
    ok = PublicReportCreate.model_validate(
        {
            "category": "no_water",
            "description": "Water gushing from street curb box",
            "lat": 43.65,
            "lon": -79.38,
            "caller_email": "",
        }
    )
    assert ok.caller_email is None
    assert ok.category == "no_water"

    with pytest.raises(PydanticValidationError):
        PublicReportCreate.model_validate({"category": "bogus", "description": "Valid description"})

    with pytest.raises(PydanticValidationError):
        PublicReportCreate.model_validate(
            {"category": "no_water", "description": "Valid description", "lat": 95.0, "lon": 0.0}
        )
