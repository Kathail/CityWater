from __future__ import annotations

from app.cli.timmins_gis import (
    TIMMINS_BBOX,
    TIMMINS_COMMUNITIES,
    _classify_nar_occupancy,
    _classify_osm_occupancy,
    _is_safe_zip_csv_member,
    _parse_street_components,
    _to_multilinestring_geojson,
    infer_timmins_community,
    project_point_onto_polyline,
    split_bbox_quadrants,
    synthesize_civic_number,
)
from app.services.gis import normalize_gis_text


def test_normalize_gis_text_accent_folds_and_normalizes():
    assert normalize_gis_text("Thériault Blvd") == "theriault blvd"
    assert normalize_gis_text("  220  Algonquin Blvd E. ") == "220 algonquin blvd e"
    assert normalize_gis_text("Côté-Saint-Paul") == "cote-saint-paul"
    assert normalize_gis_text("") == ""


def test_infer_timmins_community_by_name_and_coords():
    assert infer_timmins_community(48.4776, -81.3302) == ("Timmins", "P4N")
    assert infer_timmins_community(48.4734, -81.2988) == ("Schumacher", "P0N")
    assert infer_timmins_community(48.4812, -81.2039) == ("South Porcupine", "P0N")
    assert infer_timmins_community(48.4754, -81.3665) == ("Mountjoy", "P4R")
    assert infer_timmins_community(48.6224, -80.9412) == ("Connaught", "P0N")
    assert infer_timmins_community(48.47, -81.33, "Porcupine") == ("Porcupine", "P0N")


def test_parse_street_components():
    assert _parse_street_components("Algonquin Blvd E") == ("Algonquin", "Blvd", "E")
    assert _parse_street_components("Thériault Blvd") == ("Thériault", "Blvd", None)
    assert _parse_street_components("Father Costello Dr") == ("Father Costello", "Dr", None)


def test_classify_osm_occupancy_tags():
    assert _classify_osm_occupancy({"amenity": "hospital"}, None) == ("institutional", 1, 250, "hospital")
    assert _classify_osm_occupancy({"amenity": "school"}, None) == ("institutional", 1, 180, "school")
    assert _classify_osm_occupancy({"amenity": "fire_station"}, None) == ("institutional", 1, 18, "fire_station")
    assert _classify_osm_occupancy({"building": "apartments", "building:flats": "24"}, None) == (
        "multi_unit",
        24,
        48,
        None,
    )
    assert _classify_osm_occupancy({}, None) == ("residential", 1, 2, None)


def test_to_multilinestring_geojson():
    line = {"type": "LineString", "coordinates": [[-81.33, 48.47], [-81.32, 48.47]]}
    assert _to_multilinestring_geojson(line) == {
        "type": "MultiLineString",
        "coordinates": [[[-81.33, 48.47], [-81.32, 48.47]]],
    }
    assert _to_multilinestring_geojson({"type": "LineString", "coordinates": [[-81.33, 48.47]]}) is None
    assert _to_multilinestring_geojson({"type": "Point", "coordinates": [-81.33, 48.47]}) is None


def test_split_bbox_quadrants_covers_all_timmins_communities():
    quads = split_bbox_quadrants(TIMMINS_BBOX)
    assert len(quads) == 4
    min_lon, min_lat, max_lon, max_lat = TIMMINS_BBOX
    assert min(q[0] for q in quads) == min_lon
    assert min(q[1] for q in quads) == min_lat
    assert max(q[2] for q in quads) == max_lon
    assert max(q[3] for q in quads) == max_lat

    for _name, lat, lon, _fsa in TIMMINS_COMMUNITIES:
        assert any(q[0] <= lon <= q[2] and q[1] <= lat <= q[3] for q in quads)


def test_is_safe_zip_csv_member_rejects_traversal_and_junk():
    assert _is_safe_zip_csv_member("Locations_ON.csv") is True
    assert _is_safe_zip_csv_member("NAR_2026/Addresses_35.csv") is True
    assert _is_safe_zip_csv_member("../Locations_ON.csv") is False
    assert _is_safe_zip_csv_member("NAR/../../etc/passwd.csv") is False
    assert _is_safe_zip_csv_member("/abs/Locations.csv") is False
    assert _is_safe_zip_csv_member("\\win\\Locations.csv") is False
    assert _is_safe_zip_csv_member("__MACOSX/._Locations.csv") is False
    assert _is_safe_zip_csv_member("NAR/._Addresses.csv") is False
    assert _is_safe_zip_csv_member("NAR/readme.txt") is False


def test_project_point_onto_polyline_and_synthesize_civic_number():
    # West-to-East street segment along 48.4775
    line = [(-81.3340, 48.4775), (-81.3260, 48.4775)]
    # Point north of midpoint -> left side (+1), fraction ~0.5
    frac_l, dist_l, side_l = project_point_onto_polyline(-81.3300, 48.4777, line)
    assert 0.45 <= frac_l <= 0.55
    assert 15.0 < dist_l < 30.0
    assert side_l == 1

    # Point south of midpoint -> right side (-1)
    frac_r, dist_r, side_r = project_point_onto_polyline(-81.3300, 48.4773, line)
    assert 0.45 <= frac_r <= 0.55
    assert 15.0 < dist_r < 30.0
    assert side_r == -1

    # Left side even range 100..300 -> 200 (even); right side odd range 101..301 -> 201 (odd)
    num_l = synthesize_civic_number(0.5, 1, 100, 300, 101, 301, street_id=10)
    num_r = synthesize_civic_number(0.5, -1, 100, 300, 101, 301, street_id=10)
    assert num_l == 200
    assert num_r == 201

    # Null-range street falls back to deterministic block-derived even/odd civic numbers
    fb_l = synthesize_civic_number(0.25, 1, None, None, None, None, street_id=42)
    fb_r = synthesize_civic_number(0.25, -1, None, None, None, None, street_id=42)
    assert 100 <= fb_l <= 998 and fb_l % 2 == 0
    assert 101 <= fb_r <= 999 and fb_r % 2 == 1


def test_classify_nar_occupancy():
    assert _classify_nar_occupancy(1, None) == ("residential", 1, 2, None)
    assert _classify_nar_occupancy(6, None) == ("multi_unit", 6, 12, None)
    assert _classify_nar_occupancy(1, "commercial") == ("commercial", 1, 10, None)


def test_normalize_gis_text_strips_underscores():
    assert normalize_gis_text("foo_bar_123") == "foo bar 123"
    assert normalize_gis_text("__algonquin__") == "algonquin"
    assert _classify_nar_occupancy(1, "industrial") == ("industrial", 1, 12, None)
    assert _classify_nar_occupancy(1, "institutional") == ("institutional", 1, 50, None)
