from __future__ import annotations

import json

from sqlalchemy.orm.attributes import flag_modified

from app.extensions import db
from app.models import Tenant


def test_get_tenant_any_role(tech_client):
    resp = tech_client.get("/api/v1/tenant")
    assert resp.status_code == 200
    body = resp.get_json()
    assert body["slug"] == "acme"
    assert body["settings"]["scada_webhook_configured"] is False
    assert "scada_webhook_secret" not in body["settings"]


def test_patch_tenant_admin(admin_client):
    resp = admin_client.patch(
        "/api/v1/tenant",
        json={"name": "New Name", "settings": {"locale": "en-US"}},
    )
    assert resp.status_code == 200
    body = resp.get_json()
    assert body["name"] == "New Name"
    assert body["settings"]["locale"] == "en-US"


def test_patch_tenant_non_admin_403(tech_client):
    resp = tech_client.patch("/api/v1/tenant", json={"name": "Nope"})
    assert resp.status_code == 403


def test_patch_tenant_unauthenticated_401(client):
    resp = client.patch("/api/v1/tenant", json={"name": "Nope"})
    assert resp.status_code == 401


def test_tenant_read_redacts_scada_webhook_secret(admin_client, tech_client, tenant):
    secret = "a" * 64
    tenant.settings = {
        **(tenant.settings or {}),
        "scada_webhook_secret": secret,
        "scada_auto_intake": True,
    }
    flag_modified(tenant, "settings")
    db.session.commit()

    for active_client in (admin_client, tech_client):
        resp = active_client.get("/api/v1/tenant")
        assert resp.status_code == 200
        body = resp.get_json()
        assert body["settings"]["scada_webhook_configured"] is True
        assert "scada_webhook_secret" not in body["settings"]
        assert secret not in json.dumps(body)


def test_patch_tenant_rejects_scada_managed_keys(admin_client):
    resp_secret = admin_client.patch(
        "/api/v1/tenant",
        json={"settings": {"scada_webhook_secret": "forged-secret"}},
    )
    assert resp_secret.status_code == 422

    resp_auto = admin_client.patch(
        "/api/v1/tenant",
        json={"settings": {"scada_auto_intake": True}},
    )
    assert resp_auto.status_code == 422


def test_patch_tenant_preserves_managed_settings_keys(admin_client, tenant):
    secret = "f" * 64
    tenant.settings = {
        "scada_webhook_secret": secret,
        "scada_auto_intake": True,
        "asset_class_overrides": {"WAT_HYD": {"label": "Fire Hydrant"}},
        "cba_rules": {"timezone": "America/Toronto", "call_in_min_hours": 3.0},
        "citizen_portal_enabled": False,
        "locale": "en-CA",
    }
    flag_modified(tenant, "settings")
    db.session.commit()

    resp = admin_client.patch(
        "/api/v1/tenant",
        json={
            "settings": {
                "units": "metric",
                "logo_url": "https://example.com/logo.png",
                "asset_class_overrides": {"WAT_HYD": {"label": "Attempted Overwrite"}},
                "cba_rules": {"timezone": "UTC"},
            }
        },
    )
    assert resp.status_code == 200, resp.get_json()
    body = resp.get_json()
    assert body["settings"]["units"] == "metric"
    assert body["settings"]["logo_url"] == "https://example.com/logo.png"
    assert body["settings"]["citizen_portal_enabled"] is False
    assert body["settings"]["locale"] == "en-CA"
    assert body["settings"]["scada_webhook_configured"] is True
    assert "scada_webhook_secret" not in body["settings"]
    assert body["settings"]["asset_class_overrides"] == {"WAT_HYD": {"label": "Fire Hydrant"}}
    assert body["settings"]["cba_rules"] == {"timezone": "America/Toronto", "call_in_min_hours": 3.0}

    db.session.expire_all()
    stored = db.session.get(Tenant, tenant.id)
    assert stored is not None
    assert stored.settings["scada_webhook_secret"] == secret
    assert stored.settings["scada_auto_intake"] is True
    assert stored.settings["asset_class_overrides"] == {"WAT_HYD": {"label": "Fire Hydrant"}}
    assert stored.settings["cba_rules"] == {"timezone": "America/Toronto", "call_in_min_hours": 3.0}
    assert stored.settings["citizen_portal_enabled"] is False
    assert stored.settings["units"] == "metric"
    assert stored.settings["logo_url"] == "https://example.com/logo.png"
    assert "scada_webhook_configured" not in stored.settings
