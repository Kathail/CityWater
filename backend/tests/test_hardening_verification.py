"""End-to-end PostgreSQL + PostGIS security hardening verification tests.

Exercises every P0/P1 multi-tenancy, RBAC, IDOR, SSRF, upload, state-machine,
and session hardening invariant against a real migrated PostGIS database.
"""

from __future__ import annotations

import io
from datetime import UTC, datetime, timedelta

import pytest
from flask import g
from flask_migrate import upgrade as flask_migrate_upgrade
from reportlab import rl_config

from app import create_app
from app.config import Settings
from app.extensions import db
from app.models.audit import AuditLog
from app.models.crew import Crew
from app.models.entity_link import EntityLink
from app.models.inspection import Inspection
from app.models.schedule import Schedule
from app.models.service_area import ServiceArea
from app.models.wo_template import WoTemplate
from app.models.work_order import WorkOrder
from app.services.geometry import geojson_to_wkb
from tests.conftest import _PG_PASSWORD, DEFAULT_PASSWORD, make_asset, make_tenant, make_user


def _login(client, slug: str, email: str):
    resp = client.post(
        "/api/v1/auth/login",
        json={"tenant_slug": slug, "email": email, "password": DEFAULT_PASSWORD},
    )
    assert resp.status_code == 200, resp.get_json()
    return resp


def test_p0_orm_multitenant_isolation_sequential_requests(postgresql):
    """Sequential HTTP requests from Tenant A then Tenant B in the same WSGI
    worker (no shared outer app_context, matching Gunicorn) must never suffer
    SQLAlchemy loader-criteria cache poisoning."""
    info = postgresql.info
    url = f"postgresql+psycopg://{info.user}:{_PG_PASSWORD}@{info.host}:{info.port}/{info.dbname}"
    flask_app = create_app(Settings(database_url=url, environment="test", git_sha="test-sha"))
    flask_app.config["WTF_CSRF_ENABLED"] = False

    with flask_app.app_context():
        flask_migrate_upgrade()
        t_a = make_tenant(slug="alpha", name="Alpha Water")
        t_b = make_tenant(slug="beta", name="Beta Water")
        u_a = make_user(t_a, email="a@alpha.io", role_codes=["admin"])
        u_b = make_user(t_b, email="b@beta.io", role_codes=["admin"])
        make_asset(t_a, asset_uid="ALP-HYD-00001")
        make_asset(t_b, asset_uid="BET-HYD-00001")
        db.session.commit()
        email_a, email_b = u_a.email, u_b.email

    # Outside any outer app_context, each HTTP request gets its own fresh g/context.
    c_a = flask_app.test_client()
    c_b = flask_app.test_client()
    _login(c_a, "alpha", email_a)
    _login(c_b, "beta", email_b)

    r_a = c_a.get("/api/v1/assets")
    r_b = c_b.get("/api/v1/assets")
    r_a2 = c_a.get("/api/v1/assets")

    assert r_a.status_code == 200 and r_b.status_code == 200 and r_a2.status_code == 200
    assert [a["asset_uid"] for a in r_a.get_json()["items"]] == ["ALP-HYD-00001"]
    assert [a["asset_uid"] for a in r_b.get_json()["items"]] == ["BET-HYD-00001"]
    assert [a["asset_uid"] for a in r_a2.get_json()["items"]] == ["ALP-HYD-00001"]


def test_p0_schedules_tick_isolated_and_blocks_cross_tenant_template(app):
    """POST /api/v1/schedules/tick must only execute the caller's tenant and
    never allow loading another tenant's WoTemplate."""
    t_a = make_tenant(slug="alpha", name="Alpha Water")
    t_b = make_tenant(slug="beta", name="Beta Water")
    u_a = make_user(t_a, email="a@alpha.io", role_codes=["admin"])
    make_user(t_b, email="b@beta.io", role_codes=["admin"])

    g.skip_tenant_filter = True
    tpl_b = WoTemplate(
        tenant_id=t_b.id,
        name="Secret Beta Template",
        category="other",
        default_priority="high",
        instructions="CONFIDENTIAL BETA INSTRUCTIONS",
        task_template=[{"title": "Secret Beta Step"}],
    )
    db.session.add(tpl_b)
    db.session.flush()

    past = datetime.now(UTC) - timedelta(hours=1)
    sched_b = Schedule(
        tenant_id=t_b.id,
        name="Beta Due Schedule",
        kind="work_order",
        rrule="FREQ=DAILY;INTERVAL=1",
        spec={"title": "Beta WO", "category": "other"},
        active=True,
        next_run_at=past,
    )
    db.session.add(sched_b)
    db.session.commit()

    c_a = app.test_client()
    _login(c_a, "alpha", u_a.email)

    # Attempting to create a schedule referencing Tenant B's WoTemplate is rejected.
    bad_create = c_a.post(
        "/api/v1/schedules",
        json={
            "name": "Exfil Attempt",
            "kind": "work_order",
            "rrule": "FREQ=DAILY;INTERVAL=1",
            "spec": {"title": "Steal", "template_id": tpl_b.id},
        },
    )
    assert bad_create.status_code in (400, 404, 422), bad_create.get_json()

    # Ticking from Tenant A must NOT fire Tenant B's due schedule.
    tick_resp = c_a.post("/api/v1/schedules/tick")
    assert tick_resp.status_code == 200
    body = tick_resp.get_json()
    assert body["fired"] == 0
    assert body["instances"] == []

    # Verify Tenant B's schedule is still untouched and no Beta WO was spawned.
    g.skip_tenant_filter = True
    db.session.expire_all()
    b_wos = db.session.query(WorkOrder).filter(WorkOrder.tenant_id == t_b.id).all()
    assert b_wos == []


def test_p0_reportlab_ssrf_and_markup_hardened(app):
    """ReportLab trustedSchemes/trustedHosts are disabled, query params are
    validated, and RML/XML special chars in tenant name are safely escaped."""
    assert rl_config.trustedSchemes == []
    assert rl_config.trustedHosts == []

    t = make_tenant(slug="xml-co", name='<img src="file:///etc/passwd"/> & "Co"')
    u = make_user(t, email="admin@xml.io", role_codes=["admin"])
    db.session.commit()

    c = app.test_client()
    _login(c, "xml-co", u.email)

    # Malicious ?class= injection is rejected by allowlist.
    bad = c.get(
        '/api/v1/reports/break-history?format=pdf&class=<img src="http://169.254.169.254/"/>'
    )
    assert bad.status_code == 422

    # Valid report with XML-like tenant name renders a clean PDF without crashing.
    ok = c.get("/api/v1/reports/break-history?format=pdf")
    assert ok.status_code == 200
    assert ok.data.startswith(b"%PDF-")


def test_p1_readonly_blocked_from_comments_and_links(app):
    """readonly users cannot create comments, create links, or delete links."""
    t = make_tenant(slug="acme", name="Acme")
    admin = make_user(t, email="admin@acme.io", role_codes=["admin"])
    ro = make_user(t, email="ro@acme.io", role_codes=["readonly"])
    a = make_asset(t, asset_uid="ACME-HYD-00001")
    db.session.flush()
    wo = WorkOrder(
        tenant_id=t.id,
        wo_number="WO-2026-00001",
        type="planned",
        category="other",
        title="Hydrant check",
        priority="normal",
        status="open",
        asset_id=a.id,
    )
    db.session.add(wo)
    db.session.flush()
    wo2 = WorkOrder(
        tenant_id=t.id,
        wo_number="WO-2026-00002",
        type="planned",
        category="other",
        title="Follow-up hydrant check",
        priority="normal",
        status="open",
        asset_id=a.id,
    )
    db.session.add(wo2)
    db.session.flush()
    link = EntityLink(
        tenant_id=t.id,
        source_type="work_order",
        source_id=wo.id,
        target_type="work_order",
        target_id=wo2.id,
        kind="related",
        created_by=admin.id,
    )
    db.session.add(link)
    db.session.commit()

    c = app.test_client()
    _login(c, "acme", ro.email)

    assert (
        c.post(
            "/api/v1/comments",
            json={"entity_type": "work_order", "entity_id": wo.id, "body": "hi"},
        ).status_code
        == 403
    )
    assert (
        c.post(
            "/api/v1/links",
            json={
                "source_type": "work_order",
                "source_id": wo.id,
                "target_type": "work_order",
                "target_id": wo2.id,
                "kind": "related",
            },
        ).status_code
        == 403
    )
    assert c.delete(f"/api/v1/links/{link.id}").status_code == 403


def test_p1_cross_tenant_fk_injection_blocked(app):
    """Foreign-tenant crew_id, lead_user_id, and parent_id are rejected."""
    t_a = make_tenant(slug="alpha", name="Alpha")
    t_b = make_tenant(slug="beta", name="Beta")
    u_a = make_user(t_a, email="a@alpha.io", role_codes=["admin"])
    u_b = make_user(t_b, email="b@beta.io", role_codes=["admin"])

    g.skip_tenant_filter = True
    crew_b = Crew(tenant_id=t_b.id, name="Beta Crew")
    area_b = ServiceArea(
        tenant_id=t_b.id,
        code="BETA-1",
        name="Beta Area",
        kind="maintenance",
        geom=geojson_to_wkb(
            {
                "type": "MultiPolygon",
                "coordinates": [[[[-79.5, 43.6], [-79.4, 43.6], [-79.4, 43.7], [-79.5, 43.7], [-79.5, 43.6]]]],
            }
        ),
    )
    db.session.add_all([crew_b, area_b])
    db.session.commit()

    c_a = app.test_client()
    _login(c_a, "alpha", u_a.email)

    assert c_a.post("/api/v1/crews", json={"name": "A Crew", "lead_user_id": u_b.id}).status_code in (404, 422)
    assert (
        c_a.post(
            "/api/v1/work-orders",
            json={"title": "Test", "type": "planned", "category": "other", "crew_id": crew_b.id},
        ).status_code
        in (404, 422)
    )
    assert (
        c_a.post(
            "/api/v1/service-areas",
            json={
                "code": "ALPHA-1",
                "name": "Alpha Area",
                "kind": "maintenance",
                "parent_id": area_b.id,
                "geom": {
                    "type": "MultiPolygon",
                    "coordinates": [[[[-79.5, 43.6], [-79.4, 43.6], [-79.4, 43.7], [-79.5, 43.7], [-79.5, 43.6]]]],
                },
            },
        ).status_code
        in (404, 422)
    )


def test_p1_horizontal_visibility_idor_blocked(app):
    """tech users cannot read other users' WOs/inspections via /resolved,
    /history, /comments, /links, or /map/overlays."""
    t = make_tenant(slug="acme", name="Acme")
    make_user(t, email="sup@acme.io", role_codes=["supervisor"])
    tech1 = make_user(t, email="t1@acme.io", role_codes=["tech"])
    tech2 = make_user(t, email="t2@acme.io", role_codes=["tech"])
    a = make_asset(t, asset_uid="ACME-HYD-00001")
    db.session.flush()

    wo = WorkOrder(
        tenant_id=t.id,
        wo_number="WO-2026-00010",
        type="planned",
        category="other",
        title="Private tech1 WO",
        priority="normal",
        status="assigned",
        asset_id=a.id,
        assigned_to=tech1.id,
    )
    ins = Inspection(
        tenant_id=t.id,
        inspection_number="INS-2026-00010",
        kind="hydrant_flow",
        asset_id=a.id,
        performed_by=tech1.id,
        performed_at=datetime.now(UTC),
        status="submitted",
        data={},
    )
    db.session.add_all([wo, ins])
    db.session.commit()

    c2 = app.test_client()
    _login(c2, "acme", tech2.email)

    assert c2.get(f"/api/v1/inspections/{ins.inspection_number}/resolved").status_code in (403, 404)
    assert c2.get(f"/api/v1/history?entity_type=work_order&entity_id={wo.id}").status_code in (403, 404)
    assert c2.get(f"/api/v1/comments?entity_type=work_order&entity_id={wo.id}").status_code in (403, 404)
    assert c2.get(f"/api/v1/links?entity_type=work_order&entity_id={wo.id}").status_code in (403, 404)

    ov = c2.get("/api/v1/map/overlays")
    assert ov.status_code == 200
    assert ov.get_json()["open_wos"]["features"] == []


def test_p1_upload_mime_sniffing_fail_closed_and_wo_terminal_lock(postgresql):
    """Unrecognized binary payloads, SVGs, and corrupted photo EXIF uploads fail
    closed with 422; terminal WOs reject edits with 409; tech cannot create
    WOs directly in completed status."""
    info = postgresql.info
    url = f"postgresql+psycopg://{info.user}:{_PG_PASSWORD}@{info.host}:{info.port}/{info.dbname}"
    flask_app = create_app(Settings(database_url=url, environment="test", git_sha="test-sha"))
    flask_app.config["WTF_CSRF_ENABLED"] = False

    with flask_app.app_context():
        flask_migrate_upgrade()
        t = make_tenant(slug="acme", name="Acme")
        sup = make_user(t, email="sup@acme.io", role_codes=["supervisor"])
        tech = make_user(t, email="tech@acme.io", role_codes=["tech"])
        db.session.commit()
        sup_email, tech_email = sup.email, tech.email

    c_tech = flask_app.test_client()
    _login(c_tech, "acme", tech_email)

    # Direct terminal status creation rejected.
    bad_wo = c_tech.post(
        "/api/v1/work-orders",
        json={"title": "Fake done", "type": "planned", "category": "other", "status": "completed"},
    )
    assert bad_wo.status_code == 422

    # Create open WO as supervisor, test upload hardening.
    c_sup = flask_app.test_client()
    _login(c_sup, "acme", sup_email)
    created = c_sup.post(
        "/api/v1/work-orders",
        json={"title": "Upload target", "type": "planned", "category": "other"},
    )
    assert created.status_code == 201, created.get_json()
    wo_num = created.get_json()["wo_number"]

    # HTML disguised as image/png fails closed (422).
    r_html = c_sup.post(
        f"/api/v1/work-orders/{wo_num}/attachments",
        data={
            "kind": "photo",
            "file": (io.BytesIO(b"<html><script>alert(1)</script></html>"), "evil.png", "image/png"),
        },
        content_type="multipart/form-data",
    )
    assert r_html.status_code == 422

    # SVG sketch rejected (422).
    r_svg = c_sup.post(
        f"/api/v1/work-orders/{wo_num}/attachments",
        data={
            "kind": "sketch",
            "file": (io.BytesIO(b"<svg xmlns='http://www.w3.org/2000/svg'/>"), "s.svg", "image/svg+xml"),
        },
        content_type="multipart/form-data",
    )
    assert r_svg.status_code == 422

    # Malformed JPEG header fails Pillow re-encode closed (422), never falls back.
    r_corrupt = c_sup.post(
        f"/api/v1/work-orders/{wo_num}/attachments",
        data={
            "kind": "photo",
            "file": (io.BytesIO(b"\xff\xd8\xffnot-a-real-jpeg"), "bad.jpg", "image/jpeg"),
        },
        content_type="multipart/form-data",
    )
    assert r_corrupt.status_code == 422

    # Transition WO to cancelled and verify mutations are locked with 409.
    assert c_sup.post(f"/api/v1/work-orders/{wo_num}/transition", json={"to": "cancelled"}).status_code == 200
    assert c_sup.patch(f"/api/v1/work-orders/{wo_num}", json={"title": "Tampered"}).status_code == 409
    assert c_sup.post(f"/api/v1/work-orders/{wo_num}/tasks", json={"title": "Sneaky"}).status_code == 409


def test_p2_csv_formula_neutralization_headers_and_tiles_mvt(app):
    """CSV exports neutralize formula cells, export kind rejects header
    injection, spoofed XFF does not poison audit_log, and assets_mvt works."""
    t = make_tenant(slug="acme", name="Acme")
    admin = make_user(t, email="admin@acme.io", role_codes=["admin"])
    a = make_asset(t, asset_uid="ACME-HYD-00099")
    a.notes = '=HYPERLINK("http://evil.test","click")'
    db.session.commit()

    c = app.test_client()
    _login(c, "acme", admin.email)

    # CSV formula neutralized.
    csv_resp = c.get("/api/v1/assets/export?format=csv")
    assert csv_resp.status_code == 200
    assert "'=HYPERLINK" in csv_resp.get_data(as_text=True)

    # Header injection in inspection export ?kind= rejected.
    bad_kind = c.get('/api/v1/inspections/export?kind=foo";filename="evil.csv')
    assert bad_kind.status_code == 422

    # X-Request-ID sanitization + spoofed X-Forwarded-For ignored in audit_log.
    resp = c.patch(
        f"/api/v1/assets/{a.asset_uid}",
        json={"notes": "updated"},
        headers={"X-Forwarded-For": "203.0.113.99", "X-Request-ID": "bad id with spaces!"},
    )
    assert resp.status_code == 200
    assert resp.headers["X-Request-ID"] != "bad id with spaces!"
    assert len(resp.headers["X-Request-ID"]) == 32

    g.skip_tenant_filter = True
    latest_audit = db.session.query(AuditLog).order_by(AuditLog.id.desc()).first()
    assert latest_audit is not None
    assert latest_audit.ip != "203.0.113.99"

    # Updated 0036 assets_mvt function serves private vector tiles cleanly.
    tile_resp = c.get("/api/v1/tiles/assets/12/1144/1497.pbf")
    assert tile_resp.status_code in (200, 204)
    assert "private" in tile_resp.headers.get("Cache-Control", "")


def test_p2_prod_and_staging_config_hardening():
    """Short SECRET_KEY fails in production/staging; staging sets Secure cookie."""
    with pytest.raises(ValueError):
        Settings(environment="production", secret_key="too-short", _env_file=None)
    with pytest.raises(ValueError):
        Settings(environment="staging", secret_key="too-short", _env_file=None)

    staging_app = create_app(
        Settings(
            environment="staging",
            secret_key="s" * 40,
            database_url="postgresql+psycopg://localhost:5432/unused",
            _env_file=None,
        )
    )
    assert staging_app.config["SESSION_COOKIE_SECURE"] is True
    assert staging_app.config["SESSION_COOKIE_HTTPONLY"] is True
    assert staging_app.config["SESSION_COOKIE_SAMESITE"] == "Lax"
