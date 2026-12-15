import type maplibregl from "maplibre-gl";
import type {
  OroAssetSummary,
  OroIsolationTraceResponse,
  SewerTraceResponse,
} from "../../lib/oroApi";
import type { IsolationTraceResponse } from "../assets/api";
import type { TileLayerDescriptor } from "./api";
import { MAP_ICON_IDS } from "./mapIcons";

/**
 * Append a tenant-scoped query parameter to MVT vector tile URL templates
 * so browser cache entries cannot collide across tenants on shared devices.
 */
export function buildTenantTileUrl(path: string, tenantSlug: string): string {
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}t=${encodeURIComponent(tenantSlug)}`;
}

export type MapPresetId = "operations" | "water" | "sewer" | "storm" | "all";

export interface MapPreset {
  id: MapPresetId;
  label: string;
  description: string;
}

export const MAP_PRESETS: MapPreset[] = [
  {
    id: "operations",
    label: "Ops",
    description: "Open WOs, clustered SRs, and primary trunk mains",
  },
  {
    id: "water",
    label: "Water",
    description: "Water distribution network & work orders",
  },
  {
    id: "sewer",
    label: "Sewer",
    description: "Sanitary collection network & work orders",
  },
  {
    id: "storm",
    label: "Storm",
    description: "Storm drainage network & work orders",
  },
  {
    id: "all",
    label: "All",
    description: "All asset classes with zoom-based detail",
  },
];

/** Primary trunk lines visible at city/regional zoom. */
export const PRIMARY_TRUNK_CLASSES = new Set([
  "WAT_MAIN",
  "SAN_MAIN",
  "SAN_FM",
  "STM_MAIN",
  "STR_MAIN",
]);

/** Major pump/station/facility assets visible at regional zoom. */
export const MAJOR_FACILITY_CLASSES = new Set([
  "WAT_PMP",
  "WAT_PRV",
  "WAT_RES",
  "SAN_LFT",
  "STR_POND",
]);

/** High-density lot/customer fixtures hidden until parcel zoom (z15+). */
export const FINE_FIXTURE_CLASSES = new Set(["WAT_SVC", "SAN_LAT", "WAT_MTR", "SAN_CO", "SAN_GT"]);

/** Minimum zoom level at which an asset class starts rendering.
 * Keeps city/district views clean while revealing street and lot detail
 * smoothly as the operator zooms in. */
export function getLayerMinZoom(classCode: string, geometryType: string): number {
  if (PRIMARY_TRUNK_CLASSES.has(classCode) || MAJOR_FACILITY_CLASSES.has(classCode)) {
    return 0;
  }
  if (FINE_FIXTURE_CLASSES.has(classCode)) {
    return 15;
  }
  if (geometryType === "Point") {
    return 13.5;
  }
  return 12;
}

/** Human-readable zoom badge shown in LayerPanel for zoom-gated layers. */
export function getLayerZoomHint(classCode: string, geometryType: string): string | null {
  const mz = getLayerMinZoom(classCode, geometryType);
  if (mz <= 0) return null;
  return `z${Math.ceil(mz)}+`;
}

/** Compute layer & overlay visibility for a 1-click view preset. */
export function getPresetConfig(
  preset: MapPresetId,
  layers: TileLayerDescriptor[],
): {
  visibleClasses: Set<string>;
  showWos: boolean;
  showSrs: boolean;
  showHydrantFlow: boolean;
} {
  if (preset === "operations") {
    const primary = layers
      .filter(
        (l) =>
          PRIMARY_TRUNK_CLASSES.has(l.class_code) ||
          (MAJOR_FACILITY_CLASSES.has(l.class_code) && l.geometry_type === "Point"),
      )
      .map((l) => l.class_code);
    return {
      visibleClasses: new Set(primary.length > 0 ? primary : layers.map((l) => l.class_code)),
      showWos: true,
      showSrs: true,
      showHydrantFlow: false,
    };
  }
  if (preset === "water" || preset === "sewer" || preset === "storm") {
    return {
      visibleClasses: new Set(layers.filter((l) => l.domain === preset).map((l) => l.class_code)),
      showWos: true,
      showSrs: false,
      showHydrantFlow: false,
    };
  }
  return {
    visibleClasses: new Set(layers.map((l) => l.class_code)),
    showWos: true,
    showSrs: true,
    showHydrantFlow: false,
  };
}

/** Detect which preset matches the current layer/overlay toggles, or null if custom. */
export function detectActivePreset(
  layers: TileLayerDescriptor[],
  visibleClasses: Set<string>,
  showWos: boolean,
  showSrs: boolean,
): MapPresetId | null {
  if (layers.length === 0) return null;
  for (const preset of MAP_PRESETS) {
    const cfg = getPresetConfig(preset.id, layers);
    if (cfg.showWos !== showWos || cfg.showSrs !== showSrs) continue;
    if (cfg.visibleClasses.size !== visibleClasses.size) continue;
    let same = true;
    for (const c of cfg.visibleClasses) {
      if (!visibleClasses.has(c)) {
        same = false;
        break;
      }
    }
    if (same) return preset.id;
  }
  return null;
}

/** Layer IDs rendered from the `timmins-services` MVT source (minzoom 15). */
export const TIMMINS_SERVICES_LAYER_IDS = [
  "timmins-laterals-water",
  "timmins-laterals-sewer",
  "timmins-shutoffs-points",
  "timmins-addresses-points",
] as const;

/** Dark-console MapLibre specs for per-house water/sewer laterals, curb stops /
 * cleanouts, and civic address points (minzoom 15 so city-wide zoom stays clean). */
export function buildTimminsServiceLayerSpecs(): maplibregl.AddLayerObject[] {
  return [
    {
      id: "timmins-laterals-water",
      type: "line",
      source: "timmins-services",
      "source-layer": "laterals",
      minzoom: 15,
      filter: ["==", ["get", "service_type"], "water"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#38bdf8",
        "line-width": ["interpolate", ["linear"], ["zoom"], 15, 1, 17, 1.75, 19, 2.5],
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 15, 0.45, 16.5, 0.85],
      },
    },
    {
      id: "timmins-laterals-sewer",
      type: "line",
      source: "timmins-services",
      "source-layer": "laterals",
      minzoom: 15,
      filter: ["==", ["get", "service_type"], "sewer"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#34d399",
        "line-width": ["interpolate", ["linear"], ["zoom"], 15, 1, 17, 1.75, 19, 2.5],
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 15, 0.45, 16.5, 0.85],
        "line-dasharray": [2, 1.5],
      },
    },
    {
      id: "timmins-shutoffs-points",
      type: "circle",
      source: "timmins-services",
      "source-layer": "shutoffs",
      minzoom: 16,
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 16, 2.4, 18, 4.2],
        "circle-color": [
          "match",
          ["get", "service_type"],
          "water",
          "#67e8f9",
          "sewer",
          "#34d399",
          "#94a3b8",
        ],
        "circle-stroke-width": 1.25,
        "circle-stroke-color": "#020617",
        "circle-opacity": ["interpolate", ["linear"], ["zoom"], 16, 0.55, 17, 0.95],
      },
    },
    {
      id: "timmins-addresses-points",
      type: "circle",
      source: "timmins-services",
      "source-layer": "addresses",
      minzoom: 15,
      paint: {
        "circle-radius": [
          "case",
          ["boolean", ["feature-state", "selected"], false],
          7.5,
          ["interpolate", ["linear"], ["zoom"], 15, 2.4, 17, 4.2, 19, 5.8],
        ],
        "circle-color": [
          "case",
          ["boolean", ["feature-state", "selected"], false],
          "#67e8f9",
          ["!=", ["coalesce", ["get", "critical_facility_tag"], ""], ""],
          "#f59e0b",
          "#cbd5e1",
        ],
        "circle-stroke-width": [
          "case",
          ["boolean", ["feature-state", "selected"], false],
          2.5,
          1.25,
        ],
        "circle-stroke-color": "#020617",
        "circle-opacity": [
          "case",
          ["boolean", ["feature-state", "selected"], false],
          1,
          ["interpolate", ["linear"], ["zoom"], 15, 0.4, 16.5, 0.9],
        ],
      },
    },
  ];
}

/** Companion outline layer ID for polygon asset classes. */
export function polygonOutlineLayerId(layerId: string): string {
  return `${layerId}-outline`;
}

/** Companion symbol layer ID for standout point fixtures (hydrants, valves). */
export function assetSymbolLayerId(layerId: string): string {
  return `${layerId}-symbol`;
}

/** All companion sub-layer IDs that toggle visibility in lockstep with a primary asset layer. */
export function companionAssetLayerIds(layerId: string): string[] {
  return [polygonOutlineLayerId(layerId), assetSymbolLayerId(layerId)];
}

/** Build MapLibre style layer specification(s) with zoom-tiered cartography. */
export function buildAssetLayerSpecs(layer: TileLayerDescriptor): maplibregl.AddLayerObject[] {
  const color = layer.color ?? "#64748b";
  const filter = layer.filter as maplibregl.FilterSpecification;
  const minzoom = getLayerMinZoom(layer.class_code, layer.geometry_type);
  const isFine = FINE_FIXTURE_CLASSES.has(layer.class_code);
  const isMajor = MAJOR_FACILITY_CLASSES.has(layer.class_code);

  if (layer.geometry_type === "Point" && layer.class_code === "WAT_HYD") {
    return [
      {
        id: layer.id,
        type: "circle",
        source: "assets",
        "source-layer": layer.source_layer,
        filter,
        minzoom,
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 13.5, 5.5, 15.5, 7.5, 18, 10],
          "circle-color": [
            "case",
            ["==", ["get", "status"], "out_of_service"],
            "#881337",
            "#dc2626",
          ],
          "circle-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            minzoom,
            0.75,
            minzoom + 0.75,
            0.98,
          ],
          "circle-stroke-width": 2,
          "circle-stroke-color": [
            "case",
            ["==", ["get", "status"], "out_of_service"],
            "#fb7185",
            "#fecaca",
          ],
        },
      },
      {
        id: assetSymbolLayerId(layer.id),
        type: "symbol",
        source: "assets",
        "source-layer": layer.source_layer,
        filter,
        minzoom,
        layout: {
          "icon-image": [
            "case",
            ["==", ["get", "status"], "out_of_service"],
            MAP_ICON_IDS.hydrantOos,
            MAP_ICON_IDS.hydrant,
          ],
          "icon-size": ["interpolate", ["linear"], ["zoom"], 13.5, 0.62, 15.5, 0.82, 18, 1.02],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
        paint: {
          "icon-opacity": ["interpolate", ["linear"], ["zoom"], minzoom, 0.82, minzoom + 0.75, 1],
        },
      },
    ];
  }

  if (layer.geometry_type === "Point" && layer.class_code === "WAT_VLV") {
    const isSeizedExpr: maplibregl.ExpressionSpecification = [
      "in",
      ["coalesce", ["get", "status"], ""],
      ["literal", ["seized", "inoperable", "out_of_service"]],
    ];
    return [
      {
        id: layer.id,
        type: "circle",
        source: "assets",
        "source-layer": layer.source_layer,
        filter,
        minzoom,
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 13.5, 5, 15.5, 7, 18, 9.5],
          "circle-color": ["case", isSeizedExpr, "#451a03", "#082f49"],
          "circle-opacity": [
            "interpolate",
            ["linear"],
            ["zoom"],
            minzoom,
            0.75,
            minzoom + 0.75,
            0.98,
          ],
          "circle-stroke-width": 2.25,
          "circle-stroke-color": ["case", isSeizedExpr, "#f59e0b", "#67e8f9"],
        },
      },
      {
        id: assetSymbolLayerId(layer.id),
        type: "symbol",
        source: "assets",
        "source-layer": layer.source_layer,
        filter,
        minzoom,
        layout: {
          "icon-image": ["case", isSeizedExpr, MAP_ICON_IDS.valveSeized, MAP_ICON_IDS.valve],
          "icon-size": ["interpolate", ["linear"], ["zoom"], 13.5, 0.6, 15.5, 0.8, 18, 1.0],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
        paint: {
          "icon-opacity": ["interpolate", ["linear"], ["zoom"], minzoom, 0.82, minzoom + 0.75, 1],
        },
      },
    ];
  }

  if (layer.geometry_type === "Point") {
    return [
      {
        id: layer.id,
        type: "circle",
        source: "assets",
        "source-layer": layer.source_layer,
        filter,
        minzoom,
        paint: {
          "circle-radius": isMajor
            ? ["interpolate", ["linear"], ["zoom"], 10, 3, 14, 5, 17, 7.5]
            : isFine
              ? ["interpolate", ["linear"], ["zoom"], 15, 2.2, 17, 3.8, 19, 5]
              : ["interpolate", ["linear"], ["zoom"], 13.5, 2.5, 15.5, 4.5, 18, 6.5],
          "circle-color": color,
          "circle-opacity": isMajor
            ? 0.92
            : ["interpolate", ["linear"], ["zoom"], minzoom, 0.35, minzoom + 1, 0.92],
          "circle-stroke-width": isFine ? 0.75 : 1.25,
          "circle-stroke-color": "rgba(2, 6, 23, 0.88)",
        },
      },
    ];
  }

  if (layer.geometry_type === "LineString") {
    return [
      {
        id: layer.id,
        type: "line",
        source: "assets",
        "source-layer": layer.source_layer,
        filter,
        minzoom,
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": color,
          "line-width": isFine
            ? ["interpolate", ["linear"], ["zoom"], 15, 0.9, 18, 2]
            : ["interpolate", ["linear"], ["zoom"], 10, 1.1, 13, 1.8, 16, 3.2],
          "line-opacity": isFine
            ? 0.55
            : ["interpolate", ["linear"], ["zoom"], 10, 0.55, 13.5, 0.85],
        },
      },
    ];
  }

  // Polygon: subtle low-opacity footprint + crisp dashed engineering border
  // so overlapping tanks/ponds/chambers never stack into opaque solid blocks.
  return [
    {
      id: layer.id,
      type: "fill",
      source: "assets",
      "source-layer": layer.source_layer,
      filter,
      minzoom,
      paint: {
        "fill-color": color,
        "fill-opacity": 0.12,
      },
    },
    {
      id: polygonOutlineLayerId(layer.id),
      type: "line",
      source: "assets",
      "source-layer": layer.source_layer,
      filter,
      minzoom,
      paint: {
        "line-color": color,
        "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1, 15, 1.75],
        "line-opacity": 0.65,
        "line-dasharray": [2, 1.5],
      },
    },
  ];
}

export type IsolationOverlayRole =
  | "target"
  | "valve"
  | "skipped_valve"
  | "hydrant"
  | "main"
  | "other";

export type SewerOverlayRole =
  | "target"
  | "setup_manhole"
  | "check_manhole"
  | "downstream_manhole"
  | "upstream_manhole"
  | "upstream_main";

function _collectLonLatPairs(coords: unknown, out: [number, number][]): void {
  if (!Array.isArray(coords) || coords.length === 0) return;
  if (typeof coords[0] === "number" && typeof coords[1] === "number") {
    out.push([coords[0], coords[1]]);
    return;
  }
  for (const item of coords) {
    _collectLonLatPairs(item, out);
  }
}

function _boundsFromAssets(
  items: Array<OroAssetSummary | null | undefined>,
): [[number, number], [number, number]] | null {
  const pts: [number, number][] = [];
  for (const item of items) {
    if (item?.geometry?.coordinates) {
      _collectLonLatPairs(item.geometry.coordinates, pts);
    }
  }
  if (pts.length === 0) return null;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [lon, lat] of pts) {
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  if (!Number.isFinite(west)) return null;
  if (west === east && south === north) {
    return [
      [west - 0.001, south - 0.001],
      [east + 0.001, north + 0.001],
    ];
  }
  return [
    [west, south],
    [east, north],
  ];
}

/** Convert an IsolationTraceResponse / OroIsolationTraceResponse into a GeoJSON
 * FeatureCollection for MapLibre highlighting of target asset, operable shutoff
 * valves, skipped seized valves, affected hydrants, and affected water mains. */
export function isolationToFeatureCollection(
  trace: IsolationTraceResponse | OroIsolationTraceResponse | null,
): GeoJSON.FeatureCollection {
  if (!trace) return { type: "FeatureCollection", features: [] };

  const features: GeoJSON.Feature[] = [];
  const push = (item: OroAssetSummary, role: IsolationOverlayRole) => {
    const geom = item.geometry;
    if (!geom || !geom.type || !geom.coordinates) return;
    const domain = item.class_code.startsWith("SAN_")
      ? "sewer"
      : item.class_code.startsWith("STM_")
        ? "storm"
        : "water";
    features.push({
      type: "Feature",
      geometry: geom as unknown as GeoJSON.Geometry,
      properties: {
        role,
        asset_uid: item.asset_uid,
        class_code: item.class_code,
        domain,
        status: item.status,
        diameter_mm: item.diameter_mm ?? null,
        distance_m: item.distance_m ?? null,
        address_cached: item.address_cached ?? null,
        tie_notes: item.tie_notes ?? null,
        inoperable_reason: item.inoperable_reason ?? null,
      },
    });
  };

  const skipped = "skipped_valves" in trace && trace.skipped_valves ? trace.skipped_valves : [];
  for (const m of trace.affected_mains) push(m, "main");
  for (const o of trace.other_affected) push(o, "other");
  for (const h of trace.affected_hydrants) push(h, "hydrant");
  push(trace.target, "target");
  for (const sv of skipped) push(sv, "skipped_valve");
  for (const v of trace.isolation_valves) push(v, "valve");

  return { type: "FeatureCollection", features };
}

/** Compute [[west, south], [east, north]] bounds framing an isolation trace. */
export function isolationBounds(
  trace: IsolationTraceResponse | OroIsolationTraceResponse | null,
): [[number, number], [number, number]] | null {
  if (!trace) return null;
  const skipped = "skipped_valves" in trace && trace.skipped_valves ? trace.skipped_valves : [];
  return _boundsFromAssets([
    trace.target,
    ...trace.isolation_valves,
    ...skipped,
    ...trace.affected_hydrants,
    ...trace.affected_mains,
    ...trace.other_affected,
  ]);
}

/** Convert a SewerTraceResponse into a GeoJSON FeatureCollection for MapLibre
 * highlighting of SETUP MH (downstream vac/jetter), CHECK MH (upstream), target
 * sewer main, and upstream surcharge-risk mains. */
export function sewerTraceToFeatureCollection(
  trace: SewerTraceResponse | null,
): GeoJSON.FeatureCollection {
  if (!trace) return { type: "FeatureCollection", features: [] };

  const features: GeoJSON.Feature[] = [];
  const push = (item: OroAssetSummary | null | undefined, role: SewerOverlayRole) => {
    if (!item) return;
    const geom = item.geometry;
    if (!geom || !geom.type || !geom.coordinates) return;
    features.push({
      type: "Feature",
      geometry: geom as unknown as GeoJSON.Geometry,
      properties: {
        role,
        asset_uid: item.asset_uid,
        class_code: item.class_code,
        domain: "sewer",
        status: item.status,
        diameter_mm: item.diameter_mm ?? null,
        distance_m: item.distance_m ?? null,
        address_cached: item.address_cached ?? null,
        tie_notes: item.tie_notes ?? null,
      },
    });
  };

  const setupId = trace.setup_manhole?.id ?? null;
  const checkId = trace.check_manhole?.id ?? null;

  for (const m of trace.upstream_mains) push(m, "upstream_main");
  for (const mh of trace.upstream_manholes) {
    if (mh.id !== checkId && mh.id !== setupId) push(mh, "upstream_manhole");
  }
  for (const mh of trace.downstream_manholes) {
    if (mh.id !== setupId && mh.id !== checkId) push(mh, "downstream_manhole");
  }
  push(trace.target, "target");
  push(trace.check_manhole, "check_manhole");
  push(trace.setup_manhole, "setup_manhole");

  return { type: "FeatureCollection", features };
}

/** Compute [[west, south], [east, north]] bounds framing a sewer clearing trace. */
export function sewerTraceBounds(
  trace: SewerTraceResponse | null,
): [[number, number], [number, number]] | null {
  if (!trace) return null;
  return _boundsFromAssets([
    trace.target,
    trace.setup_manhole,
    trace.check_manhole,
    ...trace.downstream_manholes,
    ...trace.upstream_manholes,
    ...trace.upstream_mains,
  ]);
}
