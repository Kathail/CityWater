from __future__ import annotations

from datetime import UTC, datetime

from app.extensions import db
from app.models import Inspection
from app.services.geometry import geojson_to_wkb
from tests.conftest import login_client, make_asset, make_tenant, make_user


def _switch_user(client, slug: str, email: str) -> None:
    client.post("/api/v1/auth/logout")
    login_client(client, slug, email)


def test_asset_connections_and_isolation_trace(app, client, tenant, admin_user, tech_user):
    other_tenant = make_tenant(slug="iso-other", name="Other Iso")
    make_user(other_tenant, email="admin@iso-other.io", role_codes=["admin"])
    make_asset(other_tenant, class_code="WAT_VLV", asset_uid="VLV-OTHER", coords=(-79.40, 43.65))

    main = make_asset(tenant, class_code="WAT_MAIN", asset_uid="MAIN-ISO-1", coords=(-79.40, 43.65))
    make_asset(tenant, class_code="WAT_VLV", asset_uid="VLV-ISO-1", coords=(-79.4005, 43.65))
    make_asset(tenant, class_code="WAT_HYD", asset_uid="HYD-ISO-1", coords=(-79.4002, 43.6502))
    main_line = make_asset(tenant, class_code="WAT_MAIN", asset_uid="MAIN-ISO-LINE", coords=(-79.4001, 43.6501))
    main_line.geom = geojson_to_wkb({"type": "LineString", "coordinates": [[-79.4004, 43.6501], [-79.3998, 43.6501]]})
    make_asset(tenant, class_code="WAT_MAIN", asset_uid="MAIN-ISO-SAFE", coords=(-79.4020, 43.65))
    db.session.commit()

    login_client(client, "acme", "admin@acme.io")

    # Before any links exist, spatial fallback finds nearby valve, hydrant, and LineString main within 150m.
    fb = client.get("/api/v1/assets/MAIN-ISO-1/isolation?radius_m=150").get_json()
    assert fb["mode"] == "spatial_fallback"
    assert [v["asset_uid"] for v in fb["isolation_valves"]] == ["VLV-ISO-1"]
    assert [h["asset_uid"] for h in fb["affected_hydrants"]] == ["HYD-ISO-1"]
    assert [m["asset_uid"] for m in fb["affected_mains"]] == ["MAIN-ISO-LINE"]
    assert fb["target"]["geometry"]["type"] == "Point"
    assert fb["isolation_valves"][0]["geometry"]["type"] == "Point"
    assert fb["affected_hydrants"][0]["geometry"]["type"] == "Point"
    assert fb["affected_mains"][0]["geometry"]["type"] == "LineString"

    # Connect topology: MAIN-ISO-1 -> VLV-ISO-1 -> MAIN-ISO-SAFE, MAIN-ISO-1 -> HYD-ISO-1.
    r1 = client.post(
        "/api/v1/assets/MAIN-ISO-1/connections",
        json={"target_asset_uid": "VLV-ISO-1", "link_type": "connected_to"},
    )
    assert r1.status_code == 201
    link_id = r1.get_json()["id"]

    assert (
        client.post(
            "/api/v1/assets/MAIN-ISO-1/connections",
            json={"target_asset_uid": "HYD-ISO-1", "link_type": "feeds"},
        ).status_code
        == 201
    )
    assert (
        client.post(
            "/api/v1/assets/VLV-ISO-1/connections",
            json={"target_asset_uid": "MAIN-ISO-SAFE", "link_type": "connected_to"},
        ).status_code
        == 201
    )

    # Self-link and cross-tenant link rejected.
    assert (
        client.post(
            "/api/v1/assets/MAIN-ISO-1/connections",
            json={"target_asset_uid": "MAIN-ISO-1"},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/assets/MAIN-ISO-1/connections",
            json={"target_asset_uid": "VLV-OTHER"},
        ).status_code
        == 422
    )

    # Topology trace stops at VLV-ISO-1 and does not include MAIN-ISO-SAFE.
    topo = client.get(f"/api/v1/assets/{main.asset_uid}/isolation").get_json()
    assert topo["mode"] == "topology"
    assert [v["asset_uid"] for v in topo["isolation_valves"]] == ["VLV-ISO-1"]
    assert [h["asset_uid"] for h in topo["affected_hydrants"]] == ["HYD-ISO-1"]
    assert topo["affected_mains"] == []

    # Unlink works for admin.
    assert client.delete(f"/api/v1/assets/MAIN-ISO-1/connections/{link_id}").status_code == 204


def test_pacp_xml_export_endpoint_and_visibility(app, client, tenant, admin_user, tech_user):
    pipe = make_asset(tenant, class_code="SAN_MAIN", asset_uid="SAN-EXP-1")
    cctv = Inspection(
        tenant_id=tenant.id,
        inspection_number="INS-XML-1",
        kind="cctv",
        status="approved",
        asset_id=pipe.id,
        performed_at=datetime.now(UTC),
        performed_by=admin_user.id,
        data={
            "standard": "PACP",
            "upstream_mh": "MH-1",
            "downstream_mh": "MH-2",
            "observations": [{"distance_m": 10.0, "code": "CR", "severity": 3}],
        },
    )
    hyd = Inspection(
        tenant_id=tenant.id,
        inspection_number="INS-HYD-1",
        kind="hydrant_flow",
        status="submitted",
        performed_at=datetime.now(UTC),
        performed_by=admin_user.id,
        data={},
    )
    db.session.add_all([cctv, hyd])
    db.session.commit()

    login_client(client, "acme", "admin@acme.io")
    resp = client.get("/api/v1/inspections/INS-XML-1/pacp.xml")
    assert resp.status_code == 200
    assert resp.mimetype == "application/xml"
    assert b"<Code>CR</Code>" in resp.data
    assert "INS-XML-1-pacp.xml" in resp.headers["Content-Disposition"]

    # Non-CCTV inspection rejected with 422.
    assert client.get("/api/v1/inspections/INS-HYD-1/pacp.xml").status_code == 422

    # Restricted tech cannot download another user's inspection XML.
    _switch_user(client, "acme", "tech@acme.io")
    assert client.get("/api/v1/inspections/INS-XML-1/pacp.xml").status_code == 404
