from __future__ import annotations


def test_openapi_spec_requires_auth(client):
    resp = client.get("/api/v1/openapi.json")
    assert resp.status_code == 401


def test_openapi_spec_lists_known_schemas_for_tech(tech_client):
    resp = tech_client.get("/api/v1/openapi.json")
    assert resp.status_code == 200
    body = resp.get_json()
    assert body["openapi"].startswith("3.")
    assert body["info"]["version"] == "1.0.0"
    schemas = body["components"]["schemas"]
    for expected in [
        "LoginRequest",
        "AssetCreate",
        "AssetRead",
        "AssetClassRead",
        "UserRead",
        "TenantRead",
    ]:
        assert expected in schemas, f"missing schema: {expected}"


def test_openapi_spec_exposes_sha_to_admin(admin_client, app):
    resp = admin_client.get("/api/v1/openapi.json")
    assert resp.status_code == 200
    body = resp.get_json()
    expected_version = app.config["SETTINGS"].effective_git_sha or "dev"
    assert body["info"]["version"] == expected_version
