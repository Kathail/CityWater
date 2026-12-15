import { describe, expect, it } from "vitest";
import type { IsolationTraceResponse } from "../assets/api";
import type { TileLayerDescriptor } from "./api";
import {
  buildAssetLayerSpecs,
  buildTimminsServiceLayerSpecs,
  detectActivePreset,
  getLayerMinZoom,
  getLayerZoomHint,
  getPresetConfig,
  isolationBounds,
  isolationToFeatureCollection,
  polygonOutlineLayerId,
  TIMMINS_SERVICES_LAYER_IDS,
} from "./mapStyles";

const SAMPLE_LAYERS: TileLayerDescriptor[] = [
  {
    id: "assets-wat-main",
    class_code: "WAT_MAIN",
    domain: "water",
    name: "Water main",
    geometry_type: "LineString",
    color: "#38bdf8",
    icon: null,
    source: "assets",
    source_layer: "assets",
    filter: ["==", ["get", "class_code"], "WAT_MAIN"],
  },
  {
    id: "assets-wat-hyd",
    class_code: "WAT_HYD",
    domain: "water",
    name: "Hydrant",
    geometry_type: "Point",
    color: "#0284c7",
    icon: null,
    source: "assets",
    source_layer: "assets",
    filter: ["==", ["get", "class_code"], "WAT_HYD"],
  },
  {
    id: "assets-wat-mtr",
    class_code: "WAT_MTR",
    domain: "water",
    name: "Meter",
    geometry_type: "Point",
    color: "#60a5fa",
    icon: null,
    source: "assets",
    source_layer: "assets",
    filter: ["==", ["get", "class_code"], "WAT_MTR"],
  },
  {
    id: "assets-wat-res",
    class_code: "WAT_RES",
    domain: "water",
    name: "Reservoir",
    geometry_type: "Polygon",
    color: "#2563eb",
    icon: null,
    source: "assets",
    source_layer: "assets",
    filter: ["==", ["get", "class_code"], "WAT_RES"],
  },
  {
    id: "assets-san-main",
    class_code: "SAN_MAIN",
    domain: "sewer",
    name: "Sanitary sewer main",
    geometry_type: "LineString",
    color: "#a16207",
    icon: null,
    source: "assets",
    source_layer: "assets",
    filter: ["==", ["get", "class_code"], "SAN_MAIN"],
  },
];

describe("mapStyles", () => {
  it("assigns progressive minzoom tiers across trunks, street fixtures, and customer fixtures", () => {
    expect(getLayerMinZoom("WAT_MAIN", "LineString")).toBe(0);
    expect(getLayerZoomHint("WAT_MAIN", "LineString")).toBeNull();
    expect(getLayerMinZoom("WAT_HYD", "Point")).toBe(13.5);
    expect(getLayerZoomHint("WAT_HYD", "Point")).toBe("z14+");
    expect(getLayerMinZoom("WAT_MTR", "Point")).toBe(15);
    expect(getLayerZoomHint("WAT_MTR", "Point")).toBe("z15+");
    expect(getLayerMinZoom("WAT_SVC", "LineString")).toBe(15);
  });

  it("computes and detects view presets cleanly", () => {
    const ops = getPresetConfig("operations", SAMPLE_LAYERS);
    expect(ops.visibleClasses).toEqual(new Set(["WAT_MAIN", "SAN_MAIN"]));
    expect(ops.showWos).toBe(true);
    expect(ops.showSrs).toBe(true);
    expect(detectActivePreset(SAMPLE_LAYERS, ops.visibleClasses, ops.showWos, ops.showSrs)).toBe(
      "operations",
    );

    const water = getPresetConfig("water", SAMPLE_LAYERS);
    expect(water.visibleClasses).toEqual(new Set(["WAT_MAIN", "WAT_HYD", "WAT_MTR", "WAT_RES"]));
    expect(water.showSrs).toBe(false);
    expect(
      detectActivePreset(SAMPLE_LAYERS, water.visibleClasses, water.showWos, water.showSrs),
    ).toBe("water");
  });

  it("builds low-opacity fill + dashed outline specs for polygon classes", () => {
    const resLayer = SAMPLE_LAYERS.find((l) => l.class_code === "WAT_RES")!;
    const specs = buildAssetLayerSpecs(resLayer);
    expect(specs).toHaveLength(2);
    expect(specs[0].type).toBe("fill");
    expect(specs[1].id).toBe(polygonOutlineLayerId(resLayer.id));
    expect(specs[1].type).toBe("line");
  });

  it("builds minzoom-15 dark-console layers for Timmins house services and civic addresses", () => {
    const specs = buildTimminsServiceLayerSpecs();
    expect(specs.map((s) => s.id)).toEqual([...TIMMINS_SERVICES_LAYER_IDS]);
    for (const spec of specs) {
      expect("source" in spec && spec.source).toBe("timmins-services");
      expect("minzoom" in spec ? spec.minzoom : 0).toBeGreaterThanOrEqual(15);
    }
  });

  it("converts an isolation trace into GeoJSON overlay features and framing bounds", () => {
    const trace: IsolationTraceResponse = {
      mode: "topology",
      radius_m: null,
      truncated: false,
      target: {
        id: 1,
        asset_uid: "MAIN-1",
        class_code: "WAT_MAIN",
        status: "active",
        address_cached: null,
        condition: 4,
        criticality: 4,
        diameter_mm: 200,
        geometry: {
          type: "LineString",
          coordinates: [
            [-79.4, 43.65],
            [-79.399, 43.65],
          ],
        },
      },
      isolation_valves: [
        {
          id: 2,
          asset_uid: "VLV-1",
          class_code: "WAT_VLV",
          status: "active",
          address_cached: null,
          condition: 3,
          criticality: 3,
          diameter_mm: 200,
          geometry: { type: "Point", coordinates: [-79.401, 43.65] },
        },
      ],
      affected_hydrants: [
        {
          id: 3,
          asset_uid: "HYD-1",
          class_code: "WAT_HYD",
          status: "active",
          address_cached: null,
          condition: 3,
          criticality: 2,
          diameter_mm: null,
          geometry: { type: "Point", coordinates: [-79.398, 43.651] },
        },
      ],
      affected_mains: [],
      other_affected: [],
      summary: {
        valves_to_close: 1,
        affected_hydrants: 1,
        affected_mains: 0,
        other_affected: 0,
      },
    };

    const fc = isolationToFeatureCollection(trace);
    expect(fc.features).toHaveLength(3);
    expect(fc.features.map((f) => f.properties?.role)).toEqual(["hydrant", "target", "valve"]);
    expect(fc.features[2].properties?.domain).toBe("water");
    expect(fc.features[2].properties?.status).toBe("active");

    const bounds = isolationBounds(trace);
    expect(bounds).toEqual([
      [-79.401, 43.65],
      [-79.398, 43.651],
    ]);

    // Single-point fallback pads bounds so MapLibre fitBounds stays smooth.
    const singlePoint: IsolationTraceResponse = {
      ...trace,
      target: {
        id: 1,
        asset_uid: "HYD-ONLY",
        class_code: "WAT_HYD",
        status: "active",
        address_cached: null,
        condition: 3,
        criticality: 2,
        diameter_mm: null,
        geometry: { type: "Point", coordinates: [-79.4, 43.65] },
      },
      isolation_valves: [],
      affected_hydrants: [],
    };
    const padded = isolationBounds(singlePoint);
    expect(padded).not.toBeNull();
    expect(padded![0][0]).toBeLessThan(-79.4);
    expect(padded![1][0]).toBeGreaterThan(-79.4);
  });
});
