from __future__ import annotations

import math
import random

import pytest
from pydantic import ValidationError

from app.cli.timmins_network import (
    DEFAULT_LATERAL_RADIUS_M,
    DEFAULT_TARGETS,
    HYDRANT_SPACING_M,
    LEGACY_TARGETS,
    TIMMINS_CLUSTERS,
    build_service_area_specs,
    compute_parallel_lateral_utm,
    generate_tie_note,
    interpolate_point_along_line,
    line_length_meters,
    line_substring,
    offset_point_meters,
    snap_node_key,
)
from app.models import Asset, AuditableMixin, GisServiceLateral, TenantScopedMixin, TimestampMixin
from app.schemas.asset import AssetCreate, AssetRead, AssetUpdate
from app.schemas.gis import GisServiceLateralUpdate


def test_build_service_area_specs_covers_six_clusters_and_four_kinds():
    specs = build_service_area_specs()
    assert len(specs) == 24

    kinds = {s["kind"] for s in specs}
    assert kinds == {"maintenance", "water_system", "sewer_system", "storm_system"}

    maint_names = {s["name"] for s in specs if s["kind"] == "maintenance"}
    assert maint_names == {
        "Timmins Central",
        "Schumacher",
        "South Porcupine",
        "Porcupine",
        "Mountjoy",
        "Connaught",
    }
    assert len({s["code"] for s in specs}) == 24
    for s in specs:
        geom = s["geojson"]
        assert geom["type"] == "MultiPolygon"
        ring = geom["coordinates"][0][0]
        assert ring[0] == ring[-1]
        assert len(ring) >= 4
    assert len(TIMMINS_CLUSTERS) == 6


def test_line_geometry_helpers_length_interpolation_offset_and_substring():
    # ~200m East-West segment along Algonquin Blvd E in Timmins
    line = [(-81.3330, 48.4775), (-81.3303, 48.4775)]
    length = line_length_meters(line)
    assert 180.0 < length < 220.0

    mid_lon, mid_lat, ux, uy = interpolate_point_along_line(line, 0.5)
    assert math.isclose(mid_lon, -81.33165, abs_tol=1e-5)
    assert math.isclose(mid_lat, 48.4775, abs_tol=1e-6)
    assert ux > 0.99
    assert abs(uy) < 0.01

    off_lon, off_lat = offset_point_meters(mid_lon, mid_lat, ux, uy, 4.5)
    # Offset perpendicular to east-going line shifts north (~4.5m in latitude)
    assert math.isclose(off_lon, mid_lon, abs_tol=1e-6)
    assert (off_lat - mid_lat) * 111_320.0 == pytest.approx(4.5, abs=0.25)

    first_half = line_substring(line, 0.0, 0.5)
    second_half = line_substring(line, 0.5, 1.0)
    assert line_length_meters(first_half) + line_length_meters(second_half) == pytest.approx(length, abs=1.0)

    # Points within ~3m snap to the same intersection key; points 80m apart do not
    assert snap_node_key(-81.33001, 48.47751) == snap_node_key(-81.33002, 48.47752)
    assert snap_node_key(-81.3300, 48.4775) != snap_node_key(-81.3315, 48.4775)


def test_compute_parallel_lateral_utm_separates_water_and_sewer_and_handles_zero_length():
    # House 15m north of an E-W water/sewer main in UTM 17N
    hx, hy = 475_600.0, 5_369_415.0
    tx, ty = 475_600.0, 5_369_400.0

    w_start, w_end, w_shutoff = compute_parallel_lateral_utm(hx, hy, tx, ty, offset_m=-0.75, shutoff_frac=0.72)
    s_start, s_end, s_shutoff = compute_parallel_lateral_utm(hx, hy, tx, ty, offset_m=0.75, shutoff_frac=0.25)

    # Exact 1.5m trench separation between parallel water and sewer laterals
    assert math.hypot(w_start[0] - s_start[0], w_start[1] - s_start[1]) == pytest.approx(1.5, abs=1e-6)
    assert math.hypot(w_end[0] - s_end[0], w_end[1] - s_end[1]) == pytest.approx(1.5, abs=1e-6)

    # Curb stop sits closer to the street (72%); cleanout sits closer to the house (25%)
    assert abs(w_shutoff[1] - ty) < abs(s_shutoff[1] - ty)

    # Degenerate zero-length case synthesizes a 6m stub
    d_start, d_end, d_shutoff = compute_parallel_lateral_utm(hx, hy, hx, hy, offset_m=-0.75, shutoff_frac=0.72)
    assert math.hypot(d_end[0] - d_start[0], d_end[1] - d_start[1]) == pytest.approx(6.0, abs=1e-6)
    assert d_shutoff != d_start


def test_generate_tie_note_deterministic_and_kind_specific():
    r1 = random.Random(42)
    r2 = random.Random(42)
    for kind in ("valve", "hydrant", "manhole", "water_lateral", "sewer_lateral"):
        n1 = generate_tie_note(r1, kind, "Algonquin Blvd E", "Timmins")
        n2 = generate_tie_note(r2, kind, "Algonquin Blvd E", "Timmins")
        assert n1 == n2
        assert len(n1) > 15

    r3 = random.Random(7)
    assert "Curb stop" in generate_tie_note(r3, "water_lateral", "Cedar St S", "Timmins")
    assert "Cleanout" in generate_tie_note(r3, "sewer_lateral", "Cedar St S", "Timmins")
    assert "aux valve" in generate_tie_note(r3, "hydrant", "Cedar St S", "Timmins")


def test_schemas_validate_tie_notes_and_lateral_updates():
    create = AssetCreate(
        class_code="WAT_VLV",
        geometry={"type": "Point", "coordinates": [-81.3302, 48.4776]},
        tie_notes="2.4m N of curb, 1.1m E of hydro pole #112",
    )
    assert create.tie_notes == "2.4m N of curb, 1.1m E of hydro pole #112"

    upd = AssetUpdate(tie_notes="Updated valve tie note")
    assert upd.tie_notes == "Updated valve tie note"
    assert "tie_notes" in AssetRead.model_fields

    lat_upd = GisServiceLateralUpdate(tie_notes="Curb stop 2.1m E of driveway", material="copper", diameter_mm=25)
    assert lat_upd.material == "copper"
    assert lat_upd.diameter_mm == 25

    with pytest.raises(ValidationError):
        GisServiceLateralUpdate(tenant_id=99)  # type: ignore[call-arg]

    with pytest.raises(ValidationError):
        GisServiceLateralUpdate(diameter_mm=0)


def test_gis_service_lateral_and_asset_model_metadata():
    assert issubclass(GisServiceLateral, TenantScopedMixin)
    assert issubclass(GisServiceLateral, TimestampMixin)
    assert issubclass(GisServiceLateral, AuditableMixin)
    assert GisServiceLateral.__tablename__ == "gis_service_laterals"
    cols = set(GisServiceLateral.__table__.columns.keys())
    assert {
        "id",
        "tenant_id",
        "address_id",
        "service_type",
        "main_asset_id",
        "shutoff_geom",
        "geom",
        "material",
        "diameter_mm",
        "tie_notes",
        "status",
    }.issubset(cols)
    assert "tie_notes" in Asset.__table__.columns


def test_default_targets_full_coverage_removes_artificial_main_and_node_caps():
    assert DEFAULT_TARGETS["water_mains"] is None
    assert DEFAULT_TARGETS["sanitary_mains"] is None
    assert DEFAULT_TARGETS["valves"] is None
    assert DEFAULT_TARGETS["hydrants"] is None
    assert DEFAULT_TARGETS["manholes"] is None
    assert DEFAULT_TARGETS["lift_stations"] == 15
    assert LEGACY_TARGETS["water_mains"] == 350
    assert LEGACY_TARGETS["sanitary_mains"] == 250
    assert DEFAULT_LATERAL_RADIUS_M == 80.0
    assert HYDRANT_SPACING_M == 120.0
