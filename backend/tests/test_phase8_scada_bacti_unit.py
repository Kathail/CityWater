"""Unit tests for Phase 8 Read-Only SCADA/AMI telemetry and O. Reg. 170/03 2-step bacti checklists."""

from __future__ import annotations

import importlib.util
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

import pytest
from pydantic import ValidationError as PydanticValidationError

from app.models.service_request import VALID_CATEGORIES, VALID_DOMAINS, VALID_PRIORITIES
from app.schemas.scada_bacti import (
    BactiChecklistCreate,
    BactiChecklistUpdate,
    ScadaIngestBatch,
    ScadaPointIngest,
)
from app.services.scada_bacti import (
    compute_bacti_due_dates,
    compute_bacti_status,
    compute_scada_signature,
    generate_scada_webhook_secret,
    map_scada_alarm_to_sr_defaults,
    verify_scada_signature,
)


def test_generate_and_verify_scada_hmac_signature():
    secret = generate_scada_webhook_secret()
    assert len(secret) == 64
    int(secret, 16)  # valid hex
    assert generate_scada_webhook_secret() != secret

    body = b'{"point_key":"ZONE-N-P1","value":42.5}'
    sig = compute_scada_signature(secret, body)
    assert sig.startswith("sha256=")
    assert verify_scada_signature(secret, body, sig) is True
    assert verify_scada_signature(secret, body, sig.upper().replace("SHA256=", "sha256=")) is True

    # Fail-closed cases
    assert verify_scada_signature(None, body, sig) is False
    assert verify_scada_signature("", body, sig) is False
    assert verify_scada_signature(secret, body, None) is False
    assert verify_scada_signature(secret, body, "") is False
    assert verify_scada_signature(secret, body, sig.removeprefix("sha256=")) is False
    assert verify_scada_signature(secret, body, "md5=" + "0" * 64) is False
    assert verify_scada_signature(secret, body + b" ", sig) is False
    assert verify_scada_signature(generate_scada_webhook_secret(), body, sig) is False
    assert verify_scada_signature(secret, body, "sha256=deadbeef") is False


@pytest.mark.parametrize(
    ("point_type", "severity", "expected"),
    [
        ("zone_pressure", "critical", ("water", "low_pressure", "emergency")),
        ("zone_pressure", "alarm", ("water", "low_pressure", "high")),
        ("zone_pressure", "warning", ("water", "low_pressure", "normal")),
        ("lift_station_wet_well", "critical", ("sewer", "sewer_backup", "emergency")),
        ("lift_station_wet_well", "warning", ("sewer", "sewer_backup", "normal")),
        ("reservoir_level", "alarm", ("water", "other", "high")),
        ("tank_level", "warning", ("water", "other", "normal")),
        ("booster_pump", "critical", ("water", "other", "emergency")),
    ],
)
def test_map_scada_alarm_to_sr_defaults_valid_constraints(
    point_type: str, severity: str, expected: tuple[str, str, str]
):
    domain, category, priority = map_scada_alarm_to_sr_defaults(point_type, severity)
    assert (domain, category, priority) == expected
    assert domain in VALID_DOMAINS
    assert category in VALID_CATEGORIES
    assert priority in VALID_PRIORITIES


def test_compute_bacti_due_dates_utc():
    repaired_local = datetime(2026, 12, 15, 10, 0, 0, tzinfo=timezone(timedelta(hours=-5)))
    due1, due2 = compute_bacti_due_dates(repaired_local)
    assert due1 == datetime(2026, 12, 16, 15, 0, 0, tzinfo=UTC)
    assert due2 == datetime(2026, 12, 17, 15, 0, 0, tzinfo=UTC)

    naive = datetime(2026, 12, 15, 12, 30, 0)
    due1_n, due2_n = compute_bacti_due_dates(naive)
    assert due1_n == datetime(2026, 12, 16, 12, 30, 0, tzinfo=UTC)
    assert due2_n == datetime(2026, 12, 17, 12, 30, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    ("s1", "s2", "expected"),
    [
        ("pending", "pending", "awaiting_1st_sample"),
        ("clear", "pending", "awaiting_2nd_clear_sample"),
        # Must NEVER auto-clear without explicit ORO sign-off
        ("clear", "clear", "awaiting_2nd_clear_sample"),
        ("positive", "pending", "failed_resample_required"),
        ("clear", "positive", "failed_resample_required"),
        ("positive", "clear", "failed_resample_required"),
        ("positive", "positive", "failed_resample_required"),
        ("pending", "positive", "failed_resample_required"),
    ],
)
def test_compute_bacti_status_never_auto_clears(s1: str, s2: str, expected: str):
    status = compute_bacti_status(s1, s2)
    assert status == expected
    assert status != "cleared"


def test_scada_and_bacti_schema_validation():
    pt = ScadaPointIngest.model_validate(
        {
            "point_key": "  ZONE-N-P1  ",
            "label": "North Pressure Zone",
            "point_type": "zone_pressure",
            "value": "54.250",
            "unit": "psi",
            "lat": 48.4776,
            "lng": -81.3302,
        }
    )
    assert pt.point_key == "ZONE-N-P1"
    assert pt.value == Decimal("54.250")
    assert pt.status == "normal"

    # Reject unknown point_type
    with pytest.raises(PydanticValidationError):
        ScadaPointIngest.model_validate(
            {
                "point_key": "P1",
                "label": "Valve Control",
                "point_type": "valve_command",
                "value": 1,
                "unit": "bool",
            }
        )

    # Reject lat without lng
    with pytest.raises(PydanticValidationError):
        ScadaPointIngest.model_validate(
            {
                "point_key": "P1",
                "label": "North PRV",
                "point_type": "zone_pressure",
                "value": 40,
                "unit": "psi",
                "lat": 48.5,
            }
        )

    # Reject extra fields
    with pytest.raises(PydanticValidationError):
        ScadaPointIngest.model_validate(
            {
                "point_key": "P1",
                "label": "North PRV",
                "point_type": "zone_pressure",
                "value": 40,
                "unit": "psi",
                "setpoint_override": 80,
            }
        )

    # Reject empty batch
    with pytest.raises(PydanticValidationError):
        ScadaIngestBatch.model_validate({"points": []})

    # Bacti create defaults and update validation
    bc = BactiChecklistCreate.model_validate({})
    assert bc.category == "cat_2"

    with pytest.raises(PydanticValidationError):
        BactiChecklistUpdate.model_validate({})


def test_audit_actions_and_migration_0046_metadata():
    actions = (
        "scada.secret_rotated",
        "scada.alarm_acked",
        "scada.alarm_auto_sr",
        "bacti.created",
        "bacti.updated",
        "bacti.oro_cleared",
    )
    for action in actions:
        assert len(action) <= 32, f"AuditLog.action {action!r} exceeds 32 chars"

    mig_path = Path(__file__).resolve().parents[1] / "migrations" / "versions" / "0046_scada_and_bacti.py"
    spec = importlib.util.spec_from_file_location("mig_0046", mig_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    assert mod.revision == "0046_scada_and_bacti"
    assert len(mod.revision) <= 32
    assert mod.down_revision == "0044_incident_reports"
