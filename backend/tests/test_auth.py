from __future__ import annotations

import json
from datetime import UTC, datetime

from sqlalchemy import delete, select
from sqlalchemy.orm.attributes import flag_modified

from app.api import auth as auth_api
from app.cli.timmins_gis import wipe_tenant_operational_data
from app.config import Settings
from app.extensions import db
from app.models import AuditLog, User, UserRole
from app.services.auth import hash_password, verify_password
from tests.conftest import DEFAULT_PASSWORD, login_client, make_tenant, make_user


def test_register_tenant_happy_path(client):
    resp = client.post(
        "/api/v1/auth/register-tenant",
        json={
            "tenant_name": "Acme Water",
            "slug": "acme",
            "admin_email": "admin@acme.io",
            "admin_password": "VeryStrongP@ss123",
            "full_name": "Admin User",
        },
    )
    assert resp.status_code == 201, resp.get_json()
    body = resp.get_json()
    assert body["tenant"]["slug"] == "acme"
    assert body["user"]["email"] == "admin@acme.io"
    assert any(r["code"] == "admin" for r in body["user"]["roles"])

    # Should be logged in immediately
    me = client.get("/api/v1/auth/me")
    assert me.status_code == 200


def test_register_tenant_duplicate_slug_409(client, tenant):
    resp = client.post(
        "/api/v1/auth/register-tenant",
        json={
            "tenant_name": "Other Co",
            "slug": "acme",
            "admin_email": "other@elsewhere.io",
            "admin_password": "VeryStrongP@ss123",
            "full_name": "Other Admin",
        },
    )
    assert resp.status_code == 409
    assert resp.get_json()["error"]["code"] == "slug_taken"


def test_register_tenant_weak_password_422(client):
    resp = client.post(
        "/api/v1/auth/register-tenant",
        json={
            "tenant_name": "Acme",
            "slug": "acme",
            "admin_email": "admin@acme.io",
            "admin_password": "short",
            "full_name": "Admin",
        },
    )
    assert resp.status_code == 422


def test_login_success(client, admin_user):
    resp = client.post(
        "/api/v1/auth/login",
        json={
            "tenant_slug": "acme",
            "email": "admin@acme.io",
            "password": DEFAULT_PASSWORD,
        },
    )
    assert resp.status_code == 200
    body = resp.get_json()
    assert body["user"]["email"] == "admin@acme.io"
    assert body["tenant"]["slug"] == "acme"


def test_login_session_cookie_attributes(client, admin_user):
    resp = client.post(
        "/api/v1/auth/login",
        json={
            "tenant_slug": "acme",
            "email": "admin@acme.io",
            "password": DEFAULT_PASSWORD,
        },
    )
    set_cookie = resp.headers.get_all("Set-Cookie")
    session_cookie = next((c for c in set_cookie if c.startswith("session=")), "")
    assert "HttpOnly" in session_cookie
    assert "SameSite=Lax" in session_cookie


def test_login_bad_password(client, admin_user):
    resp = client.post(
        "/api/v1/auth/login",
        json={
            "tenant_slug": "acme",
            "email": "admin@acme.io",
            "password": "wrong-password",
        },
    )
    assert resp.status_code == 401
    assert resp.get_json()["error"]["code"] == "bad_credentials"


def test_login_unknown_tenant(client, admin_user):
    resp = client.post(
        "/api/v1/auth/login",
        json={
            "tenant_slug": "nope",
            "email": "admin@acme.io",
            "password": DEFAULT_PASSWORD,
        },
    )
    assert resp.status_code == 401


def test_login_inactive_account(app, client, tenant):
    from tests.conftest import make_user

    make_user(
        tenant,
        email="off@acme.io",
        role_codes=["tech"],
        is_active=False,
    )
    db.session.commit()

    resp = client.post(
        "/api/v1/auth/login",
        json={
            "tenant_slug": "acme",
            "email": "off@acme.io",
            "password": DEFAULT_PASSWORD,
        },
    )
    assert resp.status_code == 401
    assert resp.get_json()["error"]["code"] == "inactive"


def test_logout_clears_session(admin_client):
    resp = admin_client.post("/api/v1/auth/logout")
    assert resp.status_code == 204

    me = admin_client.get("/api/v1/auth/me")
    assert me.status_code == 401


def test_me_unauthenticated_401(client):
    resp = client.get("/api/v1/auth/me")
    assert resp.status_code == 401


def test_me_returns_user_and_tenant(admin_client):
    resp = admin_client.get("/api/v1/auth/me")
    assert resp.status_code == 200
    body = resp.get_json()
    assert body["user"]["email"] == "admin@acme.io"
    assert body["tenant"]["slug"] == "acme"
    assert any(r["code"] == "admin" for r in body["user"]["roles"])


def test_password_change_happy(admin_client):
    resp = admin_client.post(
        "/api/v1/auth/password/change",
        json={"current": DEFAULT_PASSWORD, "new": "NewStrongP@ss567"},
    )
    assert resp.status_code == 204


def test_password_change_wrong_current(admin_client):
    resp = admin_client.post(
        "/api/v1/auth/password/change",
        json={"current": "wrong", "new": "NewStrongP@ss567"},
    )
    assert resp.status_code == 401


def test_password_change_weak_new(admin_client):
    resp = admin_client.post(
        "/api/v1/auth/password/change",
        json={"current": DEFAULT_PASSWORD, "new": "short"},
    )
    assert resp.status_code == 422


def test_argon2_hash_format(admin_user):
    user = db.session.scalar(
        select(User).where(User.email == "admin@acme.io").execution_options(skip_tenant_filter=True)
    )
    assert user is not None
    assert user.password_hash.startswith("$argon2id$"), user.password_hash


def test_auth_endpoints_redact_scada_webhook_secret(client, tenant, tech_user):
    secret = "c" * 64
    tenant.settings = {
        **(tenant.settings or {}),
        "scada_webhook_secret": secret,
        "scada_auto_intake": False,
    }
    flag_modified(tenant, "settings")
    db.session.commit()

    login_resp = client.post(
        "/api/v1/auth/login",
        json={"tenant_slug": "acme", "email": tech_user.email, "password": DEFAULT_PASSWORD},
    )
    assert login_resp.status_code == 200
    login_body = login_resp.get_json()
    assert login_body["tenant"]["settings"]["scada_webhook_configured"] is True
    assert "scada_webhook_secret" not in login_body["tenant"]["settings"]
    assert secret not in json.dumps(login_body)

    me_resp = client.get("/api/v1/auth/me")
    assert me_resp.status_code == 200
    me_body = me_resp.get_json()
    assert me_body["tenant"]["settings"]["scada_webhook_configured"] is True
    assert "scada_webhook_secret" not in me_body["tenant"]["settings"]
    assert secret not in json.dumps(me_body)


def test_register_tenant_closed_when_disabled(app, client, monkeypatch):
    monkeypatch.setattr(app.config["SETTINGS"], "allow_public_registration", False)
    resp = client.post(
        "/api/v1/auth/register-tenant",
        json={
            "tenant_name": "Squatted Town",
            "slug": "timmins",
            "admin_email": "squat@example.com",
            "admin_password": "VeryStrongP@ss123",
            "full_name": "Squatter",
        },
    )
    assert resp.status_code == 403
    assert resp.get_json()["error"]["code"] == "registration_closed"


def test_allow_public_registration_environment_defaults():
    assert Settings(environment="development").effective_allow_public_registration is True
    assert Settings(environment="test").effective_allow_public_registration is True
    prod_settings = Settings(environment="production", secret_key="x" * 40)
    assert prod_settings.effective_allow_public_registration is False
    prod_opt_in = Settings(environment="production", secret_key="x" * 40, allow_public_registration=True)
    assert prod_opt_in.effective_allow_public_registration is True


def test_demo_session_happy_path_without_argon2(app, client, monkeypatch):
    demo_tenant = make_tenant(slug="demo", name="City of Timmins (Demo)")
    demo_tenant.settings = {"scada_webhook_secret": "d" * 64}
    flag_modified(demo_tenant, "settings")
    demo_admin = make_user(
        demo_tenant,
        email="admin@demo.citywater.io",
        password="DemoPassword123!",
        role_codes=["admin"],
    )
    db.session.commit()

    def _fail_verify(*args, **kwargs):
        raise AssertionError("demo-session must not invoke Argon2id verify_password")

    monkeypatch.setattr(auth_api, "verify_password", _fail_verify)

    resp = client.post("/api/v1/auth/demo-session")
    assert resp.status_code == 200, resp.get_json()
    body = resp.get_json()
    assert body["tenant"]["slug"] == "demo"
    assert body["user"]["email"] == "admin@demo.citywater.io"
    assert body["tenant"]["settings"]["scada_webhook_configured"] is True
    assert "scada_webhook_secret" not in body["tenant"]["settings"]

    me = client.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.get_json()["user"]["email"] == "admin@demo.citywater.io"

    audit = db.session.scalar(
        select(AuditLog)
        .where(
            AuditLog.tenant_id == demo_tenant.id,
            AuditLog.action == "demo_login",
            AuditLog.user_id == demo_admin.id,
        )
        .execution_options(skip_tenant_filter=True)
    )
    assert audit is not None


def test_demo_session_unavailable_when_missing_or_inactive(client):
    assert client.post("/api/v1/auth/demo-session").status_code == 404

    demo_tenant = make_tenant(slug="demo", name="City of Timmins (Demo)")
    demo_admin = make_user(
        demo_tenant,
        email="admin@demo.citywater.io",
        role_codes=["admin"],
        is_active=False,
    )
    db.session.commit()

    resp_inactive = client.post("/api/v1/auth/demo-session")
    assert resp_inactive.status_code == 401
    assert resp_inactive.get_json()["error"]["code"] == "demo_unavailable"

    demo_admin.is_active = True
    demo_admin.deleted_at = datetime.now(UTC)
    db.session.commit()

    resp_deleted = client.post("/api/v1/auth/demo-session")
    assert resp_deleted.status_code == 401
    assert resp_deleted.get_json()["error"]["code"] == "demo_unavailable"


def test_password_change_blocked_in_demo_sandbox(app, client):
    demo_tenant = make_tenant(slug="demo", name="City of Timmins (Demo)")
    make_user(
        demo_tenant,
        email="admin@demo.citywater.io",
        password="DemoPassword123!",
        role_codes=["admin"],
    )
    make_user(
        demo_tenant,
        email="tech@demo.citywater.io",
        password=DEFAULT_PASSWORD,
        role_codes=["tech"],
    )
    db.session.commit()

    # Blocked for demo admin
    assert client.post("/api/v1/auth/demo-session").status_code == 200
    resp_admin = client.post(
        "/api/v1/auth/password/change",
        json={"current": "DemoPassword123!", "new": "HijackedPass123!"},
    )
    assert resp_admin.status_code == 403
    assert resp_admin.get_json()["error"]["code"] == "demo_account_protected"

    # Also blocked for any other user inside the demo tenant
    client.post("/api/v1/auth/logout")
    login_client(client, "demo", "tech@demo.citywater.io")
    resp_tech = client.post(
        "/api/v1/auth/password/change",
        json={"current": DEFAULT_PASSWORD, "new": "HijackedPass123!"},
    )
    assert resp_tech.status_code == 403
    assert resp_tech.get_json()["error"]["code"] == "demo_account_protected"


def test_wipe_demo_data_restores_canonical_demo_admin(app, client):
    demo_tenant = make_tenant(slug="demo", name="City of Timmins (Demo)")
    demo_admin = make_user(
        demo_tenant,
        email="admin@demo.citywater.io",
        password="TamperedPassword999!",
        role_codes=["admin"],
        is_active=False,
    )
    make_user(demo_tenant, email="extra@demo.citywater.io", role_codes=["tech"])
    db.session.flush()
    # Strip admin role and soft-delete the demo admin to simulate worst-case corruption
    db.session.execute(delete(UserRole).where(UserRole.user_id == demo_admin.id))
    demo_admin.deleted_at = datetime.now(UTC)
    demo_admin.password_hash = hash_password("TamperedPassword999!")
    db.session.commit()

    wipe_tenant_operational_data(demo_tenant)
    db.session.expire_all()

    users = db.session.scalars(
        select(User)
        .where(User.tenant_id == demo_tenant.id)
        .execution_options(skip_tenant_filter=True, include_deleted=True)
    ).all()
    assert len(users) == 1
    restored = users[0]
    assert restored.email == "admin@demo.citywater.io"
    assert restored.is_active is True
    assert restored.deleted_at is None
    assert any(r.code == "admin" for r in restored.roles)
    assert verify_password(restored.password_hash, "DemoPassword123!")

    login_resp = client.post(
        "/api/v1/auth/login",
        json={
            "tenant_slug": "demo",
            "email": "admin@demo.citywater.io",
            "password": "DemoPassword123!",
        },
    )
    assert login_resp.status_code == 200
