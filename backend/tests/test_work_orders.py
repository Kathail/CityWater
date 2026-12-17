from __future__ import annotations

import io
import os
from datetime import UTC, datetime, timedelta

import pytest

from app.extensions import db
from tests.conftest import login_client, make_asset, make_tenant, make_user


def _create_wo(client, **overrides) -> dict:
    payload = {"title": "Test WO", "type": "reactive", "category": "repair"}
    payload.update(overrides)
    resp = client.post("/api/v1/work-orders", json=payload)
    assert resp.status_code == 201, resp.get_json()
    return resp.get_json()


def test_create_work_order_basic(admin_client):
    body = _create_wo(admin_client)
    assert body["wo_number"].startswith("WO-")
    assert body["status"] == "draft"
    assert body["title"] == "Test WO"


def test_create_from_asset(admin_client, tenant):
    _ = make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-WO1")
    db.session.commit()
    body = _create_wo(admin_client, asset_uid="HYD-WO1", title="Inspect HYD-WO1")
    assert body["asset_uid"] == "HYD-WO1"


def test_create_unknown_asset_uid_422(admin_client):
    resp = admin_client.post(
        "/api/v1/work-orders",
        json={"title": "x", "asset_uid": "NOPE-99"},
    )
    assert resp.status_code == 422
    assert resp.get_json()["error"]["code"] == "unknown_asset"


def test_wo_number_per_tenant_per_year(admin_client):
    a = _create_wo(admin_client)
    b = _create_wo(admin_client)
    assert a["wo_number"] != b["wo_number"]
    year = datetime.now(UTC).year
    assert a["wo_number"].startswith(f"WO-{year}-")
    assert b["wo_number"].startswith(f"WO-{year}-")


def test_get_work_order(admin_client):
    body = _create_wo(admin_client, title="Lookup")
    resp = admin_client.get(f"/api/v1/work-orders/{body['wo_number']}")
    assert resp.status_code == 200
    assert resp.get_json()["title"] == "Lookup"


def test_list_filters_and_pagination(admin_client):
    for i in range(3):
        _create_wo(admin_client, title=f"WO {i}")
    body = admin_client.get("/api/v1/work-orders?page_size=2").get_json()
    assert body["page"] == 1
    assert body["page_size"] == 2
    assert len(body["items"]) == 2
    assert body["total"] >= 3


def test_filter_by_status(admin_client):
    a = _create_wo(admin_client)
    admin_client.post(f"/api/v1/work-orders/{a['wo_number']}/transition", json={"to": "open"})
    body = admin_client.get("/api/v1/work-orders?status=open").get_json()
    assert all(w["status"] == "open" for w in body["items"])


def test_filter_status_in_multi(admin_client):
    """status_in lets the dashboard's "Active" filter ask for the full
    {open,assigned,in_progress,on_hold} set in one query. Without this
    the frontend was filtering a single page client-side and KPIs
    diverged from the displayed list."""
    a = _create_wo(admin_client)
    b = _create_wo(admin_client)
    c = _create_wo(admin_client)
    admin_client.post(f"/api/v1/work-orders/{a['wo_number']}/transition", json={"to": "open"})
    admin_client.post(f"/api/v1/work-orders/{b['wo_number']}/transition", json={"to": "open"})
    admin_client.post(f"/api/v1/work-orders/{b['wo_number']}/transition", json={"to": "assigned"})
    admin_client.post(f"/api/v1/work-orders/{c['wo_number']}/transition", json={"to": "open"})
    admin_client.post(f"/api/v1/work-orders/{c['wo_number']}/transition", json={"to": "assigned"})
    admin_client.post(f"/api/v1/work-orders/{c['wo_number']}/transition", json={"to": "in_progress"})
    admin_client.post(f"/api/v1/work-orders/{c['wo_number']}/transition", json={"to": "completed"})

    body = admin_client.get("/api/v1/work-orders?status_in=open,assigned,in_progress,on_hold").get_json()
    statuses = {w["status"] for w in body["items"]}
    assert "completed" not in statuses
    assert {a["wo_number"], b["wo_number"]}.issubset({w["wo_number"] for w in body["items"]})
    assert all(w["wo_number"] != c["wo_number"] for w in body["items"])


def test_filter_overdue(admin_client):
    """overdue=1 returns only WOs whose due_by has passed and which are
    still in an active status. The frontend's overdue tile relies on
    this matching the dashboard's overdue KPI."""
    past = (datetime.now(UTC) - timedelta(days=2)).isoformat()
    future = (datetime.now(UTC) + timedelta(days=2)).isoformat()
    overdue_wo = _create_wo(admin_client, due_by=past)
    on_time_wo = _create_wo(admin_client, due_by=future)
    admin_client.post(f"/api/v1/work-orders/{overdue_wo['wo_number']}/transition", json={"to": "open"})
    admin_client.post(f"/api/v1/work-orders/{on_time_wo['wo_number']}/transition", json={"to": "open"})

    body = admin_client.get("/api/v1/work-orders?overdue=1").get_json()
    nums = {w["wo_number"] for w in body["items"]}
    assert overdue_wo["wo_number"] in nums
    assert on_time_wo["wo_number"] not in nums


def test_filter_assigned_to_me(admin_client, admin_user):
    body = _create_wo(admin_client, assigned_to=admin_user.id)
    listing = admin_client.get("/api/v1/work-orders?assigned_to=me").get_json()
    assert any(w["wo_number"] == body["wo_number"] for w in listing["items"])


def test_legal_transitions_chain(admin_client):
    wo = _create_wo(admin_client)
    n = wo["wo_number"]
    for to in ("open", "assigned", "in_progress", "completed"):
        resp = admin_client.post(f"/api/v1/work-orders/{n}/transition", json={"to": to})
        assert resp.status_code == 200, resp.get_json()
        assert resp.get_json()["status"] == to


def test_illegal_transition_409(admin_client):
    wo = _create_wo(admin_client)
    resp = admin_client.post(
        f"/api/v1/work-orders/{wo['wo_number']}/transition",
        json={"to": "completed"},
    )
    assert resp.status_code == 409
    assert resp.get_json()["error"]["code"] == "invalid_transition"


def test_reopen_rejected_for_supervisor(admin_client, supervisor_client):
    """Reopen is admin-only — a supervisor can drive a WO to completed
    but cannot un-close it."""
    wo = _create_wo(admin_client)
    n = wo["wo_number"]
    for to in ("open", "assigned", "in_progress", "completed"):
        admin_client.post(f"/api/v1/work-orders/{n}/transition", json={"to": to})
    resp = supervisor_client.post(
        f"/api/v1/work-orders/{n}/transition",
        json={"to": "open"},
    )
    assert resp.status_code == 409
    assert resp.get_json()["error"]["code"] == "reopen_requires_admin"


def test_completed_reopen_admin_only(admin_client):
    """Admin can reopen completed → open; clears completed_at and the
    other terminal targets (assigned/in_progress/...) still 409."""
    wo = _create_wo(admin_client)
    n = wo["wo_number"]
    for to in ("open", "assigned", "in_progress", "completed"):
        admin_client.post(f"/api/v1/work-orders/{n}/transition", json={"to": to})
    # Non-open terminal target → still illegal (only open is reopenable).
    resp = admin_client.post(f"/api/v1/work-orders/{n}/transition", json={"to": "assigned"})
    assert resp.status_code == 409
    # Admin reopen succeeds.
    resp = admin_client.post(f"/api/v1/work-orders/{n}/transition", json={"to": "open"})
    assert resp.status_code == 200, resp.get_json()
    body = resp.get_json()
    assert body["status"] == "open"
    assert body["completed_at"] is None


def test_in_progress_sets_started_at(admin_client):
    wo = _create_wo(admin_client)
    n = wo["wo_number"]
    for to in ("open", "assigned", "in_progress"):
        admin_client.post(f"/api/v1/work-orders/{n}/transition", json={"to": to})
    body = admin_client.get(f"/api/v1/work-orders/{n}").get_json()
    assert body["started_at"] is not None


def test_completed_sets_completed_at(admin_client):
    wo = _create_wo(admin_client)
    n = wo["wo_number"]
    for to in ("open", "assigned", "in_progress", "completed"):
        admin_client.post(f"/api/v1/work-orders/{n}/transition", json={"to": to})
    body = admin_client.get(f"/api/v1/work-orders/{n}").get_json()
    assert body["completed_at"] is not None


def test_add_task_and_complete(admin_client, admin_user):
    wo = _create_wo(admin_client)
    n = wo["wo_number"]
    resp = admin_client.post(f"/api/v1/work-orders/{n}/tasks", json={"title": "Step 1"})
    assert resp.status_code == 201
    task_id = resp.get_json()["id"]

    upd = admin_client.patch(f"/api/v1/work-orders/{n}/tasks/{task_id}", json={"is_complete": True})
    body = upd.get_json()
    assert body["is_complete"] is True
    assert body["completed_at"] is not None


def test_log_time_computes_hours(admin_client):
    wo = _create_wo(admin_client)
    start = datetime.now(UTC) - timedelta(hours=2, minutes=30)
    end = start + timedelta(hours=2, minutes=30)
    resp = admin_client.post(
        f"/api/v1/work-orders/{wo['wo_number']}/time",
        json={"started_at": start.isoformat(), "ended_at": end.isoformat()},
    )
    assert resp.status_code == 201
    assert float(resp.get_json()["hours_decimal"]) == 2.5


def test_log_time_bad_range_422(admin_client):
    wo = _create_wo(admin_client)
    end = datetime.now(UTC)
    start = end + timedelta(hours=1)
    resp = admin_client.post(
        f"/api/v1/work-orders/{wo['wo_number']}/time",
        json={"started_at": start.isoformat(), "ended_at": end.isoformat()},
    )
    assert resp.status_code == 422


def test_log_material_and_total(admin_client):
    wo = _create_wo(admin_client)
    n = wo["wo_number"]
    admin_client.post(
        f"/api/v1/work-orders/{n}/materials",
        json={"description": "bolts", "quantity": "10", "unit_cost": "1.50"},
    )
    admin_client.post(
        f"/api/v1/work-orders/{n}/materials",
        json={"description": "pipe", "quantity": "2", "unit_cost": "5"},
    )
    body = admin_client.get(f"/api/v1/work-orders/{n}").get_json()
    assert float(body["materials_total"]) == 25.0


def test_tech_only_sees_assigned(app, client, tenant, admin_user):
    other = make_user(tenant, email="bob@acme.io", role_codes=["tech"])
    db.session.commit()

    login_client(client, "acme", "admin@acme.io")
    a = client.post(
        "/api/v1/work-orders",
        json={"title": "for-other", "assigned_to": other.id},
    ).get_json()
    b = client.post(
        "/api/v1/work-orders",
        json={"title": "for-admin", "assigned_to": admin_user.id},
    ).get_json()
    client.post("/api/v1/auth/logout")

    login_client(client, "acme", "bob@acme.io")
    listed = client.get("/api/v1/work-orders").get_json()
    uids = {w["wo_number"] for w in listed["items"]}
    assert a["wo_number"] in uids
    assert b["wo_number"] not in uids


def test_tech_cannot_change_assigned(app, client, tenant, admin_user):
    other = make_user(tenant, email="bob@acme.io", role_codes=["tech"])
    db.session.commit()

    login_client(client, "acme", "admin@acme.io")
    wo = client.post(
        "/api/v1/work-orders",
        json={"title": "x", "assigned_to": other.id},
    ).get_json()
    client.post("/api/v1/auth/logout")

    login_client(client, "acme", "bob@acme.io")
    resp = client.patch(
        f"/api/v1/work-orders/{wo['wo_number']}",
        json={"assigned_to": admin_user.id},
    )
    assert resp.status_code == 422
    assert resp.get_json()["error"]["code"] == "forbidden_fields"


def test_tech_can_edit_description(app, client, tenant, admin_user):
    other = make_user(tenant, email="bob@acme.io", role_codes=["tech"])
    db.session.commit()
    login_client(client, "acme", "admin@acme.io")
    wo = client.post(
        "/api/v1/work-orders",
        json={"title": "x", "assigned_to": other.id},
    ).get_json()
    client.post("/api/v1/auth/logout")

    login_client(client, "acme", "bob@acme.io")
    resp = client.patch(
        f"/api/v1/work-orders/{wo['wo_number']}",
        json={"description": "found a leak"},
    )
    assert resp.status_code == 200
    assert resp.get_json()["description"] == "found a leak"


def test_cross_tenant_404(app, client, admin_user):
    other = make_tenant(slug="globex", name="Globex Inc")
    make_user(other, email="g@globex.io", role_codes=["admin"])
    db.session.commit()

    login_client(client, "globex", "g@globex.io")
    wo = client.post("/api/v1/work-orders", json={"title": "globex-wo"}).get_json()
    client.post("/api/v1/auth/logout")

    login_client(client, "acme", "admin@acme.io")
    resp = client.get(f"/api/v1/work-orders/{wo['wo_number']}")
    assert resp.status_code == 404


def test_template_create_and_apply(admin_client):
    template = admin_client.post(
        "/api/v1/wo-templates",
        json={
            "name": "Hydrant flush",
            "category": "flushing",
            "default_priority": "normal",
            "task_template": [
                {"title": "Verify isolation", "sequence": 0},
                {"title": "Open hydrant", "sequence": 1},
                {"title": "Flow until clear", "sequence": 2},
            ],
        },
    ).get_json()

    wo = admin_client.post(
        "/api/v1/work-orders",
        json={"title": "Routine flush", "from_template_id": template["id"]},
    ).get_json()

    assert len(wo["tasks"]) == 3
    assert wo["tasks"][0]["title"] == "Verify isolation"


def test_create_crew(admin_client):
    resp = admin_client.post("/api/v1/crews", json={"name": "North side"})
    assert resp.status_code == 201
    assert resp.get_json()["name"] == "North side"


def test_attachment_upload_minio_or_skip(app, admin_client):
    """Smoke test against moto's mock S3."""
    pytest.importorskip("moto")
    from moto import mock_aws

    from app.services.storage import _cached_client, ensure_bucket

    orig_settings = app.config["SETTINGS"]
    with mock_aws():
        os.environ.update(
            {
                "S3_ACCESS_KEY_ID": "test",
                "S3_SECRET_ACCESS_KEY": "test",
                "S3_REGION": "us-east-1",
                "S3_BUCKET": "citywater-test",
            }
        )
        os.environ.pop("S3_ENDPOINT_URL", None)
        app.config["SETTINGS"] = orig_settings.model_copy(
            update={
                "s3_endpoint": "",
                "s3_region": "us-east-1",
                "s3_access_key": "test",
                "s3_secret_key": "test",
                "s3_bucket": "citywater-test",
            }
        )
        _cached_client.cache_clear()
        try:
            ensure_bucket()

            wo = _create_wo(admin_client)
            resp = admin_client.post(
                f"/api/v1/work-orders/{wo['wo_number']}/attachments",
                data={
                    "kind": "doc",
                    "file": (io.BytesIO(b"hello world"), "note.txt"),
                },
                content_type="multipart/form-data",
            )
            assert resp.status_code == 201, resp.get_json()
            body = resp.get_json()
            assert body["original_filename"] == "note.txt"
            assert body["size_bytes"] == 11
        finally:
            app.config["SETTINGS"] = orig_settings
            _cached_client.cache_clear()


def test_non_lead_crew_member_visibility_across_endpoints(app, client, tenant, admin_user):
    from app.models import Comment, Crew, CrewMember, Inspection, WorkOrder
    from app.services.geometry import geojson_to_wkb
    from app.services.permissions import can_view_inspection, can_view_work_order, user_crew_ids

    lead = make_user(tenant, email="lead@acme.io", role_codes=["tech"])
    member = make_user(tenant, email="member@acme.io", role_codes=["tech"])
    outsider = make_user(tenant, email="outsider@acme.io", role_codes=["tech"])
    home_crew_tech = make_user(tenant, email="homecrew@acme.io", role_codes=["tech"])

    other_tenant = make_tenant(slug="cross-crew", name="Cross Crew")
    other_crew = Crew(tenant_id=other_tenant.id, name="Other Tenant Crew", is_active=True)

    crew = Crew(tenant_id=tenant.id, name="Water Crew A", lead_user_id=lead.id, is_active=True)
    db.session.add_all([other_crew, crew])
    db.session.flush()

    db.session.add(CrewMember(crew_id=crew.id, user_id=member.id))
    home_crew_tech.shift_profile = {"home_crew_id": crew.id}
    outsider.shift_profile = {"home_crew_id": other_crew.id}

    asset = make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-CREW-1", coords=(-81.33, 48.47))
    crew_wo = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-CREW-1",
        type="reactive",
        category="repair",
        priority="high",
        status="assigned",
        title="Crew Valve Repair",
        asset_id=asset.id,
        location=geojson_to_wkb({"type": "Point", "coordinates": [-81.33, 48.47]}),
        assigned_to=lead.id,
        crew_id=crew.id,
    )
    private_wo = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-PRIV-1",
        type="reactive",
        category="repair",
        priority="normal",
        status="assigned",
        title="Admin Only Valve Repair",
        asset_id=asset.id,
        location=geojson_to_wkb({"type": "Point", "coordinates": [-81.33, 48.47]}),
        assigned_to=admin_user.id,
        crew_id=None,
    )
    db.session.add_all([crew_wo, private_wo])
    db.session.flush()

    crew_ins = Inspection(
        tenant_id=tenant.id,
        inspection_number="INS-2026-CREW-1",
        kind="hydrant_flow",
        status="submitted",
        asset_id=asset.id,
        work_order_id=crew_wo.id,
        performed_at=datetime.now(UTC),
        performed_by=lead.id,
        notes="Crew Valve Inspection",
    )
    private_ins = Inspection(
        tenant_id=tenant.id,
        inspection_number="INS-2026-PRIV-1",
        kind="hydrant_flow",
        status="submitted",
        asset_id=asset.id,
        work_order_id=private_wo.id,
        performed_at=datetime.now(UTC),
        performed_by=admin_user.id,
        notes="Admin Valve Inspection",
    )
    db.session.add_all([crew_ins, private_ins])
    db.session.add(
        Comment(
            tenant_id=tenant.id,
            entity_type="work_order",
            entity_id=crew_wo.id,
            created_by=lead.id,
            body="Crew comment visible to members",
        )
    )
    db.session.add(
        Comment(
            tenant_id=tenant.id,
            entity_type="work_order",
            entity_id=private_wo.id,
            created_by=admin_user.id,
            body="Private admin comment",
        )
    )
    db.session.commit()

    # Cross-tenant home_crew_id must not leak into user_crew_ids
    assert user_crew_ids(member) == {crew.id}
    assert user_crew_ids(home_crew_tech) == {crew.id}
    assert user_crew_ids(outsider) == set()
    assert can_view_work_order(member, crew_wo) is True
    assert can_view_work_order(outsider, crew_wo) is False
    assert can_view_inspection(member, crew_ins) is True
    assert can_view_inspection(outsider, crew_ins) is False

    # Non-lead CrewMember sees crew WO across list, detail, dashboard, overlays, and search
    login_client(client, "acme", "member@acme.io")
    list_nums = {w["wo_number"] for w in client.get("/api/v1/work-orders").get_json()["items"]}
    assert "WO-2026-CREW-1" in list_nums
    assert "WO-2026-PRIV-1" not in list_nums

    assert client.get("/api/v1/work-orders/WO-2026-CREW-1").status_code == 200
    assert client.get("/api/v1/work-orders/WO-2026-PRIV-1").status_code == 404

    dash = client.get("/api/v1/dashboard").get_json()
    queue_nums = {w["wo_number"] for w in dash["today_queue"]}
    assert "WO-2026-CREW-1" in queue_nums
    assert "WO-2026-PRIV-1" not in queue_nums
    act_codes = {a["entity_code"] for a in dash["recent_activity"]}
    assert "WO-2026-CREW-1" in act_codes
    assert "WO-2026-PRIV-1" not in act_codes

    overlays = client.get("/api/v1/map/overlays?layers=open_wos").get_json()
    overlay_nums = {f["properties"]["wo_number"] for f in overlays["open_wos"]["features"]}
    assert "WO-2026-CREW-1" in overlay_nums
    assert "WO-2026-PRIV-1" not in overlay_nums

    search = client.get("/api/v1/search?q=Valve").get_json()
    assert [w["wo_number"] for w in search["work_orders"]] == ["WO-2026-CREW-1"]
    assert [i["inspection_number"] for i in search["inspections"]] == ["INS-2026-CREW-1"]

    client.post("/api/v1/auth/logout")

    # home_crew_id in same tenant also grants visibility
    login_client(client, "acme", "homecrew@acme.io")
    assert client.get("/api/v1/work-orders/WO-2026-CREW-1").status_code == 200
    client.post("/api/v1/auth/logout")

    # Outsider tech (even with a cross-tenant home_crew_id) cannot see crew WO
    login_client(client, "acme", "outsider@acme.io")
    assert client.get("/api/v1/work-orders/WO-2026-CREW-1").status_code == 404
    out_list = {w["wo_number"] for w in client.get("/api/v1/work-orders").get_json()["items"]}
    assert "WO-2026-CREW-1" not in out_list
    out_search = client.get("/api/v1/search?q=Valve").get_json()
    assert out_search["work_orders"] == []
    assert out_search["inspections"] == []


def test_strip_non_gps_exif_transposes_orientation_tag_6() -> None:
    import io

    from PIL import Image

    from app.services.exif import strip_non_gps_exif

    img = Image.new("RGB", (100, 50), color=(255, 0, 0))
    exif = img.getexif()
    exif[274] = 6  # Orientation: Rotate 90 CW
    buf = io.BytesIO()
    img.save(buf, format="JPEG", exif=exif)
    buf.seek(0)

    stripped_bytes = strip_non_gps_exif(buf)
    with Image.open(io.BytesIO(stripped_bytes)) as out_img:
        assert out_img.size == (50, 100)
        assert len(out_img.getexif()) == 0
