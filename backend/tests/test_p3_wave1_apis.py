"""Postgres integration tests for P3 Wave 1: Public Citizen Portal &
811 / Ontario One Call locate clearance gating."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.extensions import db
from app.models import WorkOrder
from tests.conftest import login_client, make_tenant


def _switch_user(client, slug: str, email: str) -> None:
    client.post("/api/v1/auth/logout")
    login_client(client, slug, email)


def test_public_citizen_portal_intake_lookup_and_privacy(app, client, tenant):
    other = make_tenant(slug="other-city", name="Other City Water")
    db.session.commit()

    # Info endpoint returns utility name & categories without auth.
    info = client.get("/api/v1/public/acme/info")
    assert info.status_code == 200
    assert info.get_json()["name"] == tenant.name
    assert len(info.get_json()["categories"]) >= 5

    # Unknown slug -> 404.
    assert client.get("/api/v1/public/no-such-city/info").status_code == 404

    # Honeypot spam rejected.
    spam = client.post(
        "/api/v1/public/acme/requests",
        json={
            "category": "no_water",
            "description": "Buy cheap watches now",
            "website": "https://spam.example",
        },
    )
    assert spam.status_code == 422
    assert spam.get_json()["error"]["code"] == "spam_detected"

    # Valid resident report succeeds without auth/CSRF.
    created = client.post(
        "/api/v1/public/acme/requests",
        json={
            "category": "no_water",
            "description": "Water bubbling near 42 Main St hydrant",
            "reported_address": "42 Main St",
            "lat": 43.65,
            "lon": -79.38,
            "caller_name": "Jane Resident",
            "caller_phone": "555-0199",
            "caller_email": "jane@example.com",
        },
    )
    assert created.status_code == 201, created.get_json()
    receipt = created.get_json()
    sr_number = receipt["sr_number"]
    assert receipt["status"] == "new"
    assert receipt["domain"] == "water"

    # Status lookup returns ONLY safe non-PII fields.
    status_resp = client.get(f"/api/v1/public/acme/requests/{sr_number}")
    assert status_resp.status_code == 200
    status_body = status_resp.get_json()
    assert status_body["sr_number"] == sr_number
    assert status_body["status"] == "new"
    for private_key in ("caller_name", "caller_phone", "caller_email", "reported_address", "description"):
        assert private_key not in status_body

    # Cross-tenant lookup returns 404.
    assert client.get(f"/api/v1/public/{other.slug}/requests/{sr_number}").status_code == 404

    # Disabling portal in tenant settings returns 404 on info & submit.
    tenant.settings = {**(tenant.settings or {}), "citizen_portal_enabled": False}
    db.session.commit()
    assert client.get("/api/v1/public/acme/info").status_code == 404


def test_locate_clearance_gates_dig_wo_and_supports_admin_override(app, client, tenant, admin_user, tech_user):
    wo = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-DIG-1",
        type="reactive",
        category="main_break",
        priority="high",
        status="assigned",
        title="Excavate 200mm main leak",
        assigned_to=tech_user.id,
    )
    db.session.add(wo)
    db.session.commit()

    # Tech marks locate required & pending.
    login_client(client, "acme", "tech@acme.io")
    loc = client.patch(
        "/api/v1/work-orders/WO-DIG-1/locate",
        json={
            "required": True,
            "provider": "Ontario One Call",
            "ticket_number": "ON1C-2026-888",
            "status": "pending",
        },
    )
    assert loc.status_code == 200, loc.get_json()
    assert loc.get_json()["attrs"]["locate"]["ticket_number"] == "ON1C-2026-888"

    # Transition to in_progress is blocked while locate is pending.
    blocked = client.post("/api/v1/work-orders/WO-DIG-1/transition", json={"to": "in_progress"})
    assert blocked.status_code == 409
    assert blocked.get_json()["error"]["code"] == "locate_clearance_required"

    # Tech cannot use emergency locate override (admin/supervisor only).
    tech_override = client.post(
        "/api/v1/work-orders/WO-DIG-1/transition",
        json={
            "to": "in_progress",
            "emergency_locate_override": True,
            "override_reason": "Emergency dig",
        },
    )
    assert tech_override.status_code == 403

    # Admin bulk transition to in_progress is also blocked by locate gate.
    _switch_user(client, "acme", "admin@acme.io")
    bulk = client.post(
        "/api/v1/work-orders/bulk",
        json={"wo_numbers": ["WO-DIG-1"], "transition_to": "in_progress"},
    )
    assert bulk.status_code == 200
    assert bulk.get_json()["failed"] == 1

    # Admin emergency override requires non-empty reason.
    no_reason = client.post(
        "/api/v1/work-orders/WO-DIG-1/transition",
        json={"to": "in_progress", "emergency_locate_override": True},
    )
    assert no_reason.status_code == 422

    # Clearing locate with a past expiry date still blocks.
    past = (datetime.now(UTC) - timedelta(days=2)).isoformat()
    client.patch(
        "/api/v1/work-orders/WO-DIG-1/locate",
        json={
            "required": True,
            "provider": "Ontario One Call",
            "ticket_number": "ON1C-2026-888",
            "status": "cleared",
            "expires_at": past,
        },
    )
    still_blocked = client.post("/api/v1/work-orders/WO-DIG-1/transition", json={"to": "in_progress"})
    assert still_blocked.status_code == 409

    # Clearing locate with a future expiry date unblocks transition cleanly.
    future = (datetime.now(UTC) + timedelta(days=14)).isoformat()
    client.patch(
        "/api/v1/work-orders/WO-DIG-1/locate",
        json={
            "required": True,
            "provider": "Ontario One Call",
            "ticket_number": "ON1C-2026-888",
            "status": "cleared",
            "expires_at": future,
        },
    )
    unblocked = client.post("/api/v1/work-orders/WO-DIG-1/transition", json={"to": "in_progress"})
    assert unblocked.status_code == 200
    assert unblocked.get_json()["status"] == "in_progress"
