"""Integration tests for per-tenant copy-on-customize AssetClass overrides."""

from __future__ import annotations

from app.extensions import db
from tests.conftest import login_client, make_tenant, make_user


def _switch_user(client, slug: str, email: str) -> None:
    client.post("/api/v1/auth/logout")
    login_client(client, slug, email)


def test_asset_class_customization_is_tenant_isolated_and_resettable(client, tenant, admin_user):
    other_tenant = make_tenant(slug="ac-other", name="Other Utility")
    make_user(other_tenant, email="admin@ac-other.io", role_codes=["admin"])
    db.session.commit()

    # Tenant A customizes WAT_HYD (works by default without ALLOW_ASSET_CLASS_EDITS).
    login_client(client, "acme", "admin@acme.io")
    new_schema = {
        "type": "object",
        "properties": {
            "bonnet_color": {"type": "string", "enum": ["blue", "green", "orange", "red"]},
        },
        "required": ["bonnet_color"],
    }
    resp = client.patch(
        "/api/v1/asset-classes/WAT_HYD",
        json={
            "name": "Acme Hydrant",
            "color": "#10b981",
            "icon": "fire-hydrant",
            "attribute_schema": new_schema,
        },
    )
    assert resp.status_code == 200, resp.get_json()
    body = resp.get_json()
    assert body["is_customized"] is True
    assert body["name"] == "Acme Hydrant"
    assert body["color"] == "#10b981"
    assert body["icon"] == "fire-hydrant"
    assert body["attribute_schema"]["properties"]["bonnet_color"]["enum"][0] == "blue"

    # Tile layers reflect tenant A's customized name & color.
    layers_a = client.get("/api/v1/tile-layers").get_json()
    hyd_layer_a = next(layer for layer in layers_a if layer["class_code"] == "WAT_HYD")
    assert hyd_layer_a["name"] == "Acme Hydrant"
    assert hyd_layer_a["color"] == "#10b981"

    # Asset creation for tenant A enforces tenant A's custom schema.
    bad_asset = client.post(
        "/api/v1/assets",
        json={
            "class_code": "WAT_HYD",
            "geometry": {"type": "Point", "coordinates": [-79.38, 43.65]},
            "attrs": {},
        },
    )
    assert bad_asset.status_code == 422
    assert bad_asset.get_json()["error"]["code"] == "attrs_invalid"

    ok_asset = client.post(
        "/api/v1/assets",
        json={
            "class_code": "WAT_HYD",
            "geometry": {"type": "Point", "coordinates": [-79.38, 43.65]},
            "attrs": {"bonnet_color": "blue"},
        },
    )
    assert ok_asset.status_code == 201

    # Updating general tenant settings preserves asset_class_overrides.
    assert client.patch("/api/v1/tenant", json={"settings": {"units": "imperial"}}).status_code == 200
    after_tenant_patch = client.get("/api/v1/asset-classes/WAT_HYD").get_json()
    assert after_tenant_patch["is_customized"] is True
    assert after_tenant_patch["name"] == "Acme Hydrant"

    # Tenant B is completely unaffected by Tenant A's customization.
    _switch_user(client, "ac-other", "admin@ac-other.io")
    other_class = client.get("/api/v1/asset-classes/WAT_HYD").get_json()
    assert other_class["is_customized"] is False
    assert other_class["name"] != "Acme Hydrant"
    other_asset = client.post(
        "/api/v1/assets",
        json={
            "class_code": "WAT_HYD",
            "geometry": {"type": "Point", "coordinates": [-79.38, 43.65]},
            "attrs": {},
        },
    )
    assert other_asset.status_code == 201

    # Tenant A resets override back to catalog default.
    _switch_user(client, "acme", "admin@acme.io")
    reset_resp = client.delete("/api/v1/asset-classes/WAT_HYD/override")
    assert reset_resp.status_code == 200
    assert reset_resp.get_json()["is_customized"] is False
    assert reset_resp.get_json()["name"] != "Acme Hydrant"


def test_invalid_json_schema_returns_422(admin_client):
    resp = admin_client.patch(
        "/api/v1/asset-classes/WAT_HYD",
        json={"attribute_schema": {"type": "not-a-real-type"}},
    )
    assert resp.status_code == 422
    assert resp.get_json()["error"]["code"] == "bad_schema"


def test_non_admin_cannot_patch_or_reset(supervisor_client):
    resp = supervisor_client.patch(
        "/api/v1/asset-classes/WAT_HYD",
        json={"name": "Hydrant (custom)"},
    )
    assert resp.status_code == 403
    assert supervisor_client.delete("/api/v1/asset-classes/WAT_HYD/override").status_code == 403


def test_patch_unknown_class_404(admin_client):
    resp = admin_client.patch(
        "/api/v1/asset-classes/NOT_A_CLASS",
        json={"name": "x"},
    )
    assert resp.status_code == 404
