from __future__ import annotations

import io
from datetime import UTC, datetime

from app.services.isolation import AssetSummary, trace_isolation_zone
from app.services.pacp_export import export_pacp_xml, safe_pacp_filename
from app.services.wincan_import import parse as parse_wincan


def test_trace_isolation_zone_stops_at_valves_and_does_not_cross():
    # Topology:
    #   VLV-1 --- MAIN-1 (break) --- HYD-1
    #                |
    #             MAIN-2 --- VLV-2 --- MAIN-BEYOND --- HYD-SAFE
    assets = {
        1: AssetSummary(id=1, asset_uid="MAIN-1", class_code="WAT_MAIN", status="active"),
        2: AssetSummary(id=2, asset_uid="VLV-1", class_code="WAT_VLV", status="active"),
        3: AssetSummary(id=3, asset_uid="HYD-1", class_code="WAT_HYD", status="active"),
        4: AssetSummary(id=4, asset_uid="MAIN-2", class_code="WAT_MAIN", status="active"),
        5: AssetSummary(id=5, asset_uid="VLV-2", class_code="WAT_VLV", status="active"),
        6: AssetSummary(id=6, asset_uid="MAIN-BEYOND", class_code="WAT_MAIN", status="active"),
        7: AssetSummary(id=7, asset_uid="HYD-SAFE", class_code="WAT_HYD", status="active"),
        8: AssetSummary(id=8, asset_uid="VLV-DEAD", class_code="WAT_VLV", status="abandoned"),
    }
    edges = [(1, 2), (1, 3), (1, 4), (4, 5), (5, 6), (6, 7), (1, 8)]

    res = trace_isolation_zone(start_asset_id=1, edges=edges, assets_by_id=assets)
    assert res.mode == "topology"
    assert [v.asset_uid for v in res.isolation_valves] == ["VLV-1", "VLV-2"]
    assert [h.asset_uid for h in res.affected_hydrants] == ["HYD-1"]
    assert [m.asset_uid for m in res.affected_mains] == ["MAIN-2"]
    assert res.truncated is False


def test_asset_summary_emits_optional_geojson_geometry():
    without_geom = AssetSummary(id=1, asset_uid="VLV-1", class_code="WAT_VLV", status="active")
    assert "geometry" not in without_geom.to_dict()

    with_geom = AssetSummary(
        id=2,
        asset_uid="VLV-2",
        class_code="WAT_VLV",
        status="active",
        geometry={"type": "Point", "coordinates": [-79.4, 43.65]},
    )
    payload = with_geom.to_dict()
    assert payload["geometry"] == {"type": "Point", "coordinates": [-79.4, 43.65]}


def test_pacp_xml_export_round_trips_through_wincan_parser():
    xml_bytes = export_pacp_xml(
        inspection_number="INS-2026-0099",
        performed_at=datetime(2026, 12, 15, 10, 0, tzinfo=UTC),
        asset_uid="SAN-MAIN-01",
        data={
            "standard": "PACP",
            "version": "7.0",
            "upstream_mh": "MH-10 & North",
            "downstream_mh": "MH-11",
            "direction": "downstream",
            "length_surveyed_m": "85.5",
            "length_total_m": "90.0",
            "ratings": {"structural_qr": 4, "om_qr": 2},
            "observations": [
                {
                    "distance_m": "12.5",
                    "code": "BR",
                    "clock_from": 10,
                    "clock_to": 2,
                    "joint": True,
                    "severity": 4,
                    "remarks": "Crack <heavy> & root intrusion",
                }
            ],
        },
    )
    assert xml_bytes.startswith(b"<?xml")
    parsed = parse_wincan(io.BytesIO(xml_bytes), content_type="application/xml")
    assert parsed["standard"] == "PACP"
    assert parsed["upstream_mh"] == "MH-10 & North"
    assert parsed["downstream_mh"] == "MH-11"
    assert parsed["direction"] == "downstream"
    assert len(parsed["observations"]) == 1
    assert parsed["observations"][0]["code"] == "BR"
    assert parsed["observations"][0]["remarks"] == "Crack <heavy> & root intrusion"

    assert safe_pacp_filename("INS-2026/001..bad") == "INS-2026-001..bad-pacp.xml"
