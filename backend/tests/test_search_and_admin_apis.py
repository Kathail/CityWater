from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.extensions import db
from app.models import Inspection, ServiceRequest, WorkOrder
from tests.conftest import login_client, make_asset, make_tenant, make_user


def test_global_search_visibility_and_tenant_isolation(app, tenant, admin_user, tech_user, admin_client, tech_client):
    other_tenant = make_tenant(slug="beta", name="Beta Water")
    other_asset = make_asset(other_tenant, asset_uid="HYD-BETA-999", address_cached="999 Maple Ave")

    a1 = make_asset(tenant, asset_uid="HYD-MAPLE-101", address_cached="101 Maple Ave")
    wo_mine = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-MAPLE-1",
        type="reactive",
        category="main_break",
        priority="high",
        status="assigned",
        title="Maple Ave leak repair",
        asset_id=a1.id,
        assigned_to=tech_user.id,
    )
    wo_other = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-2026-MAPLE-2",
        type="reactive",
        category="flushing",
        priority="normal",
        status="open",
        title="Maple Ave hydrant flush (unassigned)",
        asset_id=a1.id,
        assigned_to=admin_user.id,
    )
    sr = ServiceRequest(
        tenant_id=tenant.id,
        sr_number="SR-2026-MAPLE-1",
        category="low_pressure",
        domain="water",
        status="new",
        priority="normal",
        reported_at=datetime.now(UTC),
        reported_address="101 Maple Ave",
        caller_name="Jordan Maple",
    )
    ins_mine = Inspection(
        tenant_id=tenant.id,
        inspection_number="INS-2026-MAPLE-1",
        kind="hydrant_flow",
        status="submitted",
        asset_id=a1.id,
        performed_at=datetime.now(UTC),
        performed_by=tech_user.id,
        notes="Maple flow test",
    )
    ins_other = Inspection(
        tenant_id=tenant.id,
        inspection_number="INS-2026-MAPLE-2",
        kind="hydrant_flow",
        status="submitted",
        asset_id=a1.id,
        performed_at=datetime.now(UTC),
        performed_by=admin_user.id,
        notes="Maple admin flow test",
    )
    db.session.add_all([wo_mine, wo_other, sr, ins_mine, ins_other])
    db.session.commit()

    # Admin sees all tenant A matches, never tenant B.
    resp = admin_client.get("/api/v1/search?q=Maple")
    assert resp.status_code == 200
    body = resp.get_json()
    assert [a["asset_uid"] for a in body["assets"]] == ["HYD-MAPLE-101"]
    assert other_asset.asset_uid not in [a["asset_uid"] for a in body["assets"]]
    assert {w["wo_number"] for w in body["work_orders"]} == {"WO-2026-MAPLE-1", "WO-2026-MAPLE-2"}
    assert [s["sr_number"] for s in body["service_requests"]] == ["SR-2026-MAPLE-1"]
    assert {i["inspection_number"] for i in body["inspections"]} == {"INS-2026-MAPLE-1", "INS-2026-MAPLE-2"}

    # Tech sees only their assigned WO and performed Inspection.
    t_resp = tech_client.get("/api/v1/search?q=Maple")
    assert t_resp.status_code == 200
    t_body = t_resp.get_json()
    assert [w["wo_number"] for w in t_body["work_orders"]] == ["WO-2026-MAPLE-1"]
    assert [i["inspection_number"] for i in t_body["inspections"]] == ["INS-2026-MAPLE-1"]

    # Literal LIKE wildcard does not match everything.
    wild = admin_client.get("/api/v1/search?q=%25")
    assert wild.status_code == 200
    assert wild.get_json()["assets"] == []


def test_crews_crud_members_and_tenant_guard(app, tenant, admin_user, tech_user, admin_client, tech_client):
    other_tenant = make_tenant(slug="other-crew", name="Other Water")
    other_user = make_user(other_tenant, email="outsider@other.io", role_codes=["tech"])
    db.session.commit()

    # Tech cannot create crews.
    assert tech_client.post("/api/v1/crews", json={"name": "Blocked"}).status_code == 403

    # Cross-tenant lead is rejected.
    bad_lead = admin_client.post(
        "/api/v1/crews",
        json={"name": "Cross Tenant", "lead_user_id": other_user.id},
    )
    assert bad_lead.status_code == 422

    # Create crew with lead and initial member.
    created = admin_client.post(
        "/api/v1/crews",
        json={"name": "Water A", "lead_user_id": admin_user.id, "member_user_ids": [tech_user.id]},
    )
    assert created.status_code == 201
    crew = created.get_json()
    assert crew["name"] == "Water A"
    assert crew["lead_user_id"] == admin_user.id
    assert crew["lead_user_name"] == admin_user.full_name
    assert [m["id"] for m in crew["members"]] == [tech_user.id]

    # Replace members rejects cross-tenant user.
    bad_member = admin_client.put(
        f"/api/v1/crews/{crew['id']}/members",
        json={"user_ids": [other_user.id]},
    )
    assert bad_member.status_code == 422

    # Replace members with admin + tech.
    replaced = admin_client.put(
        f"/api/v1/crews/{crew['id']}/members",
        json={"user_ids": [admin_user.id, tech_user.id]},
    )
    assert replaced.status_code == 200
    assert {m["id"] for m in replaced.get_json()["members"]} == {admin_user.id, tech_user.id}

    # Remove single member.
    removed = admin_client.delete(f"/api/v1/crews/{crew['id']}/members/{tech_user.id}")
    assert removed.status_code == 200
    assert [m["id"] for m in removed.get_json()["members"]] == [admin_user.id]

    # Patch crew: rename, clear lead, deactivate.
    patched = admin_client.patch(
        f"/api/v1/crews/{crew['id']}",
        json={"name": "Water Alpha", "lead_user_id": None, "is_active": False},
    )
    assert patched.status_code == 200
    assert patched.get_json()["name"] == "Water Alpha"
    assert patched.get_json()["lead_user_id"] is None
    assert patched.get_json()["is_active"] is False

    # Default list excludes inactive; include_inactive=true includes it.
    assert admin_client.get("/api/v1/crews").get_json() == []
    all_crews = admin_client.get("/api/v1/crews?include_inactive=true").get_json()
    assert len(all_crews) == 1
    assert all_crews[0]["name"] == "Water Alpha"


def test_wo_templates_full_crud_and_rbac(app, tenant, admin_client, supervisor_client):
    other_tenant = make_tenant(slug="tpl-other", name="Other Tpl")
    make_user(other_tenant, email="admin@other.io", role_codes=["admin"])
    db.session.commit()
    other_client = app.test_client()
    login_client(other_client, "tpl-other", "admin@other.io")

    # Supervisor cannot create templates (admin only).
    assert (
        supervisor_client.post(
            "/api/v1/wo-templates",
            json={"name": "Flush", "category": "flushing"},
        ).status_code
        == 403
    )

    create_resp = admin_client.post(
        "/api/v1/wo-templates",
        json={
            "name": "Hydrant Flush SOP",
            "category": "flushing",
            "default_priority": "high",
            "applies_to_classes": ["WAT_HYD"],
            "task_template": [{"title": "Open hydrant slowly", "sequence": 1}],
            "instructions": "Wear high-vis vest.",
        },
    )
    assert create_resp.status_code == 201
    tpl = create_resp.get_json()

    # Cross-tenant get/patch/delete returns 404.
    assert other_client.get(f"/api/v1/wo-templates/{tpl['id']}").status_code == 404
    assert other_client.patch(f"/api/v1/wo-templates/{tpl['id']}", json={"name": "Hijack"}).status_code == 404
    assert other_client.delete(f"/api/v1/wo-templates/{tpl['id']}").status_code == 404

    # Update template.
    patch_resp = admin_client.patch(
        f"/api/v1/wo-templates/{tpl['id']}",
        json={"name": "Spring Hydrant Flush", "default_priority": "normal", "instructions": None},
    )
    assert patch_resp.status_code == 200
    assert patch_resp.get_json()["name"] == "Spring Hydrant Flush"
    assert patch_resp.get_json()["instructions"] is None

    # Delete template.
    del_resp = admin_client.delete(f"/api/v1/wo-templates/{tpl['id']}")
    assert del_resp.status_code == 204
    assert admin_client.get(f"/api/v1/wo-templates/{tpl['id']}").status_code == 404


def test_admin_audit_log_date_filters_and_validation(admin_client, tech_client):
    assert tech_client.get("/api/v1/admin/audit-log").status_code == 403

    bad = admin_client.get("/api/v1/admin/audit-log?since=not-a-date")
    assert bad.status_code == 422

    future = (datetime.now(UTC) + timedelta(days=2)).isoformat()
    resp = admin_client.get(f"/api/v1/admin/audit-log?since={future}")
    assert resp.status_code == 200
    assert resp.get_json()["items"] == []


def test_work_order_bulk_update_savepoints_and_rbac(app, tenant, admin_user, tech_user, admin_client, tech_client):
    other_tenant = make_tenant(slug="bulk-other", name="Bulk Other")
    other_user = make_user(other_tenant, email="other@bulk.io", role_codes=["tech"])

    wo_open = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-BULK-1",
        type="reactive",
        category="flushing",
        priority="normal",
        status="open",
        title="Open WO",
    )
    wo_done = WorkOrder(
        tenant_id=tenant.id,
        wo_number="WO-BULK-2",
        type="reactive",
        category="flushing",
        priority="normal",
        status="completed",
        title="Closed WO",
    )
    db.session.add_all([wo_open, wo_done])
    db.session.commit()

    # Tech is forbidden.
    assert (
        tech_client.post(
            "/api/v1/work-orders/bulk",
            json={"wo_numbers": ["WO-BULK-1"], "priority": "high"},
        ).status_code
        == 403
    )

    # Cross-tenant assignee is rejected before looping.
    assert (
        admin_client.post(
            "/api/v1/work-orders/bulk",
            json={"wo_numbers": ["WO-BULK-1"], "assigned_to": other_user.id},
        ).status_code
        == 422
    )

    # Batch updates open WO and gracefully reports failure on completed WO without rolling back open WO.
    resp = admin_client.post(
        "/api/v1/work-orders/bulk",
        json={
            "wo_numbers": ["WO-BULK-1", "WO-BULK-2", "WO-MISSING"],
            "assigned_to": tech_user.id,
            "priority": "high",
            "transition_to": "assigned",
        },
    )
    assert resp.status_code == 200
    body = resp.get_json()
    assert body["updated"] == 1
    assert body["failed"] == 2
    by_num = {r["wo_number"]: r for r in body["results"]}
    assert by_num["WO-BULK-1"]["ok"] is True
    assert by_num["WO-BULK-1"]["status"] == "assigned"
    assert by_num["WO-BULK-2"]["ok"] is False
    assert by_num["WO-MISSING"]["ok"] is False

    # Verify open WO persisted its changes.
    fetched = admin_client.get("/api/v1/work-orders/WO-BULK-1").get_json()
    assert fetched["assigned_to"] == tech_user.id
    assert fetched["priority"] == "high"
    assert fetched["status"] == "assigned"
