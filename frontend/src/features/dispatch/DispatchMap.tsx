import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import maplibregl, { type Map as MapLibreMap, type MapMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Link } from "react-router-dom";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import type {
  CrewDispatchStatus,
  DispatchActiveWo,
  DispatchCrew,
  IncomingQueueItem,
} from "../../lib/dispatchApi";
import { prefersReducedMotion, TIMMINS_CENTER, TIMMINS_ZOOM } from "../../lib/gisApi";
import { TONE_HEX } from "../../lib/theme";
import type { BasemapId } from "../map/basemap";

export type DispatchMapFocusTarget =
  | { kind: "crew"; id: number; coordinates: [number, number]; label?: string }
  | { kind: "sr"; srNumber: string; coordinates: [number, number]; label?: string }
  | { kind: "wo"; woNumber: string; coordinates: [number, number]; label?: string };

export interface DispatchMapProps {
  slug: string;
  crews: DispatchCrew[];
  incomingQueue: IncomingQueueItem[];
  activeWorkOrders: DispatchActiveWo[];
  focusedTarget?: DispatchMapFocusTarget | null;
  onSelectCrew?: (crew: DispatchCrew) => void;
  onSelectQueueItem?: (item: IncomingQueueItem) => void;
  onSelectWorkOrder?: (wo: DispatchActiveWo) => void;
  className?: string;
}

const OSM_TILES = ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"];

const DISPATCH_BASEMAP_STYLES: Record<
  Extract<BasemapId, "dark" | "osm" | "blank">,
  maplibregl.StyleSpecification
> = {
  dark: {
    version: 8,
    sources: {
      osm: {
        type: "raster",
        tiles: OSM_TILES,
        tileSize: 256,
        attribution: "© OpenStreetMap contributors",
      },
    },
    layers: [
      {
        id: "osm",
        type: "raster",
        source: "osm",
        paint: {
          "raster-saturation": -0.9,
          "raster-contrast": -0.25,
          "raster-brightness-min": 0.1,
          "raster-brightness-max": 0.4,
        },
      },
      {
        id: "tint",
        type: "background",
        paint: { "background-color": "rgba(2, 6, 23, 0.4)" },
      },
    ],
  },
  osm: {
    version: 8,
    sources: {
      osm: {
        type: "raster",
        tiles: OSM_TILES,
        tileSize: 256,
        attribution: "© OpenStreetMap contributors",
      },
    },
    layers: [{ id: "osm", type: "raster", source: "osm" }],
  },
  blank: {
    version: 8,
    sources: {},
    layers: [
      {
        id: "background",
        type: "background",
        paint: { "background-color": "#0f172a" },
      },
    ],
  },
};

const CREW_STATUS_HEX: Record<CrewDispatchStatus, string> = {
  available: "#10b981", // emerald-500
  en_route: TONE_HEX.signal, // cyan-300
  on_site: TONE_HEX.warn, // amber-500
  out_of_service: "#f43f5e", // rose-500
};

const SR_PRIORITY_HEX: Record<string, string> = {
  emergency: "#f43f5e", // rose-500
  high: TONE_HEX.warn, // amber-500
  normal: TONE_HEX.signal, // cyan-300
  low: TONE_HEX.neutral, // slate-400
};

const SOURCE_CREWS = "dispatch-crews";
const SOURCE_SRS = "dispatch-srs";
const SOURCE_WOS = "dispatch-wos";
const SOURCE_FOCUS = "dispatch-focus";

const LAYER_WO_MARKERS = "dispatch-wos-circle";
const LAYER_SR_EMERGENCY_HALO = "dispatch-srs-emergency-halo";
const LAYER_SR_MARKERS = "dispatch-srs-circle";
const LAYER_CREW_HALO = "dispatch-crews-halo";
const LAYER_CREW_MARKERS = "dispatch-crews-circle";
const LAYER_FOCUS_RING = "dispatch-focus-ring";

const INTERACTIVE_LAYERS = [LAYER_CREW_MARKERS, LAYER_SR_MARKERS, LAYER_WO_MARKERS] as const;

type MapSelection =
  | { kind: "crew"; crew: DispatchCrew }
  | { kind: "sr"; item: IncomingQueueItem }
  | { kind: "wo"; wo: DispatchActiveWo };

function isValidCoords(coords: unknown): coords is [number, number] {
  return (
    Array.isArray(coords) &&
    coords.length >= 2 &&
    typeof coords[0] === "number" &&
    typeof coords[1] === "number" &&
    Number.isFinite(coords[0]) &&
    Number.isFinite(coords[1])
  );
}

function buildCrewsGeoJson(crews: DispatchCrew[]): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features: Array<GeoJSON.Feature<GeoJSON.Point>> = [];
  for (const crew of crews) {
    if (!crew.location || !isValidCoords(crew.location.coordinates)) continue;
    features.push({
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [crew.location.coordinates[0], crew.location.coordinates[1]],
      },
      properties: {
        id: crew.id,
        name: crew.name,
        dispatch_status: crew.dispatch_status,
        clocked_in_count: crew.clocked_in_count,
        active_wo_number: crew.active_wo_number ?? "",
      },
    });
  }
  return { type: "FeatureCollection", features };
}

function buildSrsGeoJson(items: IncomingQueueItem[]): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features: Array<GeoJSON.Feature<GeoJSON.Point>> = [];
  for (const item of items) {
    if (!item.location || !isValidCoords(item.location.coordinates)) continue;
    features.push({
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [item.location.coordinates[0], item.location.coordinates[1]],
      },
      properties: {
        id: item.id,
        sr_number: item.sr_number,
        priority: item.priority,
        category: item.category,
        sla_state: item.sla_state,
      },
    });
  }
  return { type: "FeatureCollection", features };
}

function buildWosGeoJson(wos: DispatchActiveWo[]): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features: Array<GeoJSON.Feature<GeoJSON.Point>> = [];
  for (const wo of wos) {
    if (!wo.location || !isValidCoords(wo.location.coordinates)) continue;
    features.push({
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [wo.location.coordinates[0], wo.location.coordinates[1]],
      },
      properties: {
        id: wo.id,
        wo_number: wo.wo_number,
        title: wo.title,
        priority: wo.priority,
        status: wo.status,
      },
    });
  }
  return { type: "FeatureCollection", features };
}

function buildFocusGeoJson(
  target: DispatchMapFocusTarget | null | undefined,
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  if (!target || !isValidCoords(target.coordinates)) {
    return { type: "FeatureCollection", features: [] };
  }
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: target.coordinates },
        properties: { kind: target.kind },
      },
    ],
  };
}

function crewStatusTone(status: CrewDispatchStatus): PillTone {
  switch (status) {
    case "available":
      return "success";
    case "en_route":
      return "info";
    case "on_site":
      return "warning";
    case "out_of_service":
      return "danger";
    default:
      return "neutral";
  }
}

function priorityTone(priority: string): PillTone {
  switch (priority) {
    case "emergency":
      return "danger";
    case "high":
      return "warning";
    case "normal":
      return "info";
    default:
      return "muted";
  }
}

function DispatchMapCanvas({
  slug,
  crews,
  incomingQueue,
  activeWorkOrders,
  focusedTarget = null,
  onSelectCrew,
  onSelectQueueItem,
  onSelectWorkOrder,
  className = "",
}: DispatchMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [basemap, setBasemap] = useState<Extract<BasemapId, "dark" | "osm" | "blank">>("dark");
  const appliedBasemapRef = useRef<Extract<BasemapId, "dark" | "osm" | "blank">>("dark");
  const [showCrews, setShowCrews] = useState(true);
  const [showSrs, setShowSrs] = useState(true);
  const [showWos, setShowWos] = useState(true);
  const [styleReadyTick, setStyleReadyTick] = useState(0);
  const [mapInitError, setMapInitError] = useState<string | null>(null);
  const [mapRetryNonce, setMapRetryNonce] = useState(0);
  const [selected, setSelected] = useState<MapSelection | null>(null);

  const encSlug = encodeURIComponent(slug);

  const crewsGeoJson = useMemo(() => buildCrewsGeoJson(crews), [crews]);
  const srsGeoJson = useMemo(() => buildSrsGeoJson(incomingQueue), [incomingQueue]);
  const wosGeoJson = useMemo(() => buildWosGeoJson(activeWorkOrders), [activeWorkOrders]);
  const focusGeoJson = useMemo(() => buildFocusGeoJson(focusedTarget), [focusedTarget]);

  // Keep latest data & callbacks in refs so MapLibre click listeners stay stable.
  const latestRef = useRef({
    crews,
    incomingQueue,
    activeWorkOrders,
    crewsGeoJson,
    srsGeoJson,
    wosGeoJson,
    focusGeoJson,
    showCrews,
    showSrs,
    showWos,
    onSelectCrew,
    onSelectQueueItem,
    onSelectWorkOrder,
  });
  useEffect(() => {
    latestRef.current = {
      crews,
      incomingQueue,
      activeWorkOrders,
      crewsGeoJson,
      srsGeoJson,
      wosGeoJson,
      focusGeoJson,
      showCrews,
      showSrs,
      showWos,
      onSelectCrew,
      onSelectQueueItem,
      onSelectWorkOrder,
    };
  });

  const ensureLayers = useCallback((map: MapLibreMap) => {
    const snap = latestRef.current;

    if (!map.getSource(SOURCE_WOS)) {
      map.addSource(SOURCE_WOS, { type: "geojson", data: snap.wosGeoJson });
    }
    if (!map.getSource(SOURCE_SRS)) {
      map.addSource(SOURCE_SRS, { type: "geojson", data: snap.srsGeoJson });
    }
    if (!map.getSource(SOURCE_CREWS)) {
      map.addSource(SOURCE_CREWS, { type: "geojson", data: snap.crewsGeoJson });
    }
    if (!map.getSource(SOURCE_FOCUS)) {
      map.addSource(SOURCE_FOCUS, { type: "geojson", data: snap.focusGeoJson });
    }

    if (!map.getLayer(LAYER_WO_MARKERS)) {
      map.addLayer({
        id: LAYER_WO_MARKERS,
        type: "circle",
        source: SOURCE_WOS,
        layout: { visibility: snap.showWos ? "visible" : "none" },
        paint: {
          "circle-radius": 6,
          "circle-color": "#0f172a",
          "circle-stroke-width": 2.25,
          "circle-stroke-color": [
            "match",
            ["get", "priority"],
            "emergency",
            SR_PRIORITY_HEX.emergency,
            "high",
            SR_PRIORITY_HEX.high,
            TONE_HEX.signal,
          ],
          "circle-opacity": 0.95,
        },
      });
    }

    if (!map.getLayer(LAYER_SR_EMERGENCY_HALO)) {
      map.addLayer({
        id: LAYER_SR_EMERGENCY_HALO,
        type: "circle",
        source: SOURCE_SRS,
        filter: ["==", ["get", "priority"], "emergency"],
        layout: { visibility: snap.showSrs ? "visible" : "none" },
        paint: {
          "circle-radius": 15,
          "circle-color": "rgba(244, 63, 94, 0.18)",
          "circle-stroke-width": 1.5,
          "circle-stroke-color": SR_PRIORITY_HEX.emergency,
          "circle-stroke-opacity": 0.75,
        },
      });
    }

    if (!map.getLayer(LAYER_SR_MARKERS)) {
      map.addLayer({
        id: LAYER_SR_MARKERS,
        type: "circle",
        source: SOURCE_SRS,
        layout: { visibility: snap.showSrs ? "visible" : "none" },
        paint: {
          "circle-radius": ["match", ["get", "priority"], "emergency", 8, "high", 7, 5.5],
          "circle-color": [
            "match",
            ["get", "priority"],
            "emergency",
            SR_PRIORITY_HEX.emergency,
            "high",
            SR_PRIORITY_HEX.high,
            "normal",
            SR_PRIORITY_HEX.normal,
            "low",
            SR_PRIORITY_HEX.low,
            SR_PRIORITY_HEX.low,
          ],
          "circle-stroke-width": 1.75,
          "circle-stroke-color": "#020617",
        },
      });
    }

    if (!map.getLayer(LAYER_CREW_HALO)) {
      map.addLayer({
        id: LAYER_CREW_HALO,
        type: "circle",
        source: SOURCE_CREWS,
        layout: { visibility: snap.showCrews ? "visible" : "none" },
        paint: {
          "circle-radius": 13,
          "circle-color": [
            "match",
            ["get", "dispatch_status"],
            "available",
            "rgba(16, 185, 129, 0.22)",
            "en_route",
            "rgba(103, 232, 249, 0.22)",
            "on_site",
            "rgba(245, 158, 11, 0.22)",
            "out_of_service",
            "rgba(244, 63, 94, 0.22)",
            "rgba(148, 163, 184, 0.2)",
          ],
        },
      });
    }

    if (!map.getLayer(LAYER_CREW_MARKERS)) {
      map.addLayer({
        id: LAYER_CREW_MARKERS,
        type: "circle",
        source: SOURCE_CREWS,
        layout: { visibility: snap.showCrews ? "visible" : "none" },
        paint: {
          "circle-radius": 7.5,
          "circle-color": [
            "match",
            ["get", "dispatch_status"],
            "available",
            CREW_STATUS_HEX.available,
            "en_route",
            CREW_STATUS_HEX.en_route,
            "on_site",
            CREW_STATUS_HEX.on_site,
            "out_of_service",
            CREW_STATUS_HEX.out_of_service,
            TONE_HEX.neutral,
          ],
          "circle-stroke-width": 2,
          "circle-stroke-color": "#f8fafc",
        },
      });
    }

    if (!map.getLayer(LAYER_FOCUS_RING)) {
      map.addLayer({
        id: LAYER_FOCUS_RING,
        type: "circle",
        source: SOURCE_FOCUS,
        paint: {
          "circle-radius": 18,
          "circle-color": "transparent",
          "circle-stroke-width": 2,
          "circle-stroke-color": TONE_HEX.signal,
          "circle-stroke-opacity": 0.9,
        },
      });
    }

    setStyleReadyTick((t) => t + 1);
  }, []);

  // Initialize MapLibre once on mount.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || mapRef.current) return;

    let map: MapLibreMap;
    try {
      map = new maplibregl.Map({
        container,
        style: DISPATCH_BASEMAP_STYLES[appliedBasemapRef.current],
        center: TIMMINS_CENTER,
        zoom: TIMMINS_ZOOM,
      });
      map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
      map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");
      mapRef.current = map;
      setMapInitError(null);
    } catch {
      setMapInitError(
        "Unable to initialize interactive WebGL dispatch map. Operational tabs remain fully active.",
      );
      return;
    }

    const handleMapError = (evt: { error?: unknown }) => {
      const msg =
        evt.error instanceof Error
          ? evt.error.message
          : typeof evt.error === "string"
            ? evt.error
            : "";
      if (/webgl/i.test(msg)) {
        setMapInitError(
          "Unable to initialize interactive WebGL dispatch map. Operational tabs remain fully active.",
        );
      }
    };
    map.on("error", handleMapError);

    const handleLoad = () => {
      ensureLayers(map);
    };
    map.on("load", handleLoad);

    const setPointer = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const clearPointer = () => {
      map.getCanvas().style.cursor = "";
    };
    for (const layerId of INTERACTIVE_LAYERS) {
      map.on("mouseenter", layerId, setPointer);
      map.on("mouseleave", layerId, clearPointer);
    }

    const handleClick = (e: MapMouseEvent) => {
      const existingLayers = INTERACTIVE_LAYERS.filter((id) => map.getLayer(id));
      if (existingLayers.length === 0) return;
      const features = map.queryRenderedFeatures(e.point, { layers: [...existingLayers] });
      if (features.length === 0) {
        setSelected(null);
        return;
      }

      const feature = features[0];
      const props = (feature.properties ?? {}) as Record<string, unknown>;
      const snap = latestRef.current;

      if (feature.layer.id === LAYER_CREW_MARKERS) {
        const crewId = Number(props.id);
        const crew = snap.crews.find((c) => c.id === crewId);
        if (crew) {
          setSelected({ kind: "crew", crew });
          snap.onSelectCrew?.(crew);
        }
        return;
      }

      if (feature.layer.id === LAYER_SR_MARKERS) {
        const srNum = String(props.sr_number ?? "");
        const item = snap.incomingQueue.find((q) => q.sr_number === srNum);
        if (item) {
          setSelected({ kind: "sr", item });
          snap.onSelectQueueItem?.(item);
        }
        return;
      }

      if (feature.layer.id === LAYER_WO_MARKERS) {
        const woNum = String(props.wo_number ?? "");
        const wo = snap.activeWorkOrders.find((w) => w.wo_number === woNum);
        if (wo) {
          setSelected({ kind: "wo", wo });
          snap.onSelectWorkOrder?.(wo);
        }
      }
    };
    map.on("click", handleClick);

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            map.resize();
          })
        : null;
    ro?.observe(container);

    return () => {
      ro?.disconnect();
      map.off("error", handleMapError);
      map.off("load", handleLoad);
      map.off("click", handleClick);
      for (const layerId of INTERACTIVE_LAYERS) {
        map.off("mouseenter", layerId, setPointer);
        map.off("mouseleave", layerId, clearPointer);
      }
      map.remove();
      mapRef.current = null;
    };
  }, [ensureLayers, mapRetryNonce]);

  // Swap basemap style and restore GeoJSON layers once style reloads.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || appliedBasemapRef.current === basemap) return;
    appliedBasemapRef.current = basemap;
    const onStyleLoad = () => {
      ensureLayers(map);
    };
    map.once("style.load", onStyleLoad);
    map.setStyle(DISPATCH_BASEMAP_STYLES[basemap]);
    return () => {
      map.off("style.load", onStyleLoad);
    };
  }, [basemap, ensureLayers]);

  // Sync each GeoJSON source independently so focusing a pin never re-uploads
  // the three unchanged operational layers to MapLibre's worker thread.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    (map.getSource(SOURCE_CREWS) as maplibregl.GeoJSONSource | undefined)?.setData(crewsGeoJson);
  }, [crewsGeoJson, styleReadyTick]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    (map.getSource(SOURCE_SRS) as maplibregl.GeoJSONSource | undefined)?.setData(srsGeoJson);
  }, [srsGeoJson, styleReadyTick]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    (map.getSource(SOURCE_WOS) as maplibregl.GeoJSONSource | undefined)?.setData(wosGeoJson);
  }, [wosGeoJson, styleReadyTick]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    (map.getSource(SOURCE_FOCUS) as maplibregl.GeoJSONSource | undefined)?.setData(focusGeoJson);
  }, [focusGeoJson, styleReadyTick]);

  // Sync layer visibility toggles.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const setVis = (layerId: string, visible: boolean) => {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, "visibility", visible ? "visible" : "none");
      }
    };
    setVis(LAYER_CREW_HALO, showCrews);
    setVis(LAYER_CREW_MARKERS, showCrews);
    setVis(LAYER_SR_EMERGENCY_HALO, showSrs);
    setVis(LAYER_SR_MARKERS, showSrs);
    setVis(LAYER_WO_MARKERS, showWos);
  }, [showCrews, showSrs, showWos, styleReadyTick]);

  // Fly to programmatic focus target when selected from side panels.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusedTarget || !isValidCoords(focusedTarget.coordinates)) return;
    const targetZoom = Math.max(map.getZoom(), 14.5);
    if (prefersReducedMotion()) {
      map.jumpTo({ center: focusedTarget.coordinates, zoom: targetZoom });
    } else {
      map.flyTo({ center: focusedTarget.coordinates, zoom: targetZoom, duration: 550 });
    }
  }, [focusedTarget]);

  const handleFitAll = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const coords: Array<[number, number]> = [];
    if (showCrews) {
      for (const f of crewsGeoJson.features) {
        coords.push(f.geometry.coordinates as [number, number]);
      }
    }
    if (showSrs) {
      for (const f of srsGeoJson.features) {
        coords.push(f.geometry.coordinates as [number, number]);
      }
    }
    if (showWos) {
      for (const f of wosGeoJson.features) {
        coords.push(f.geometry.coordinates as [number, number]);
      }
    }
    if (coords.length === 0) {
      map.jumpTo({ center: TIMMINS_CENTER, zoom: TIMMINS_ZOOM });
      return;
    }
    if (coords.length === 1) {
      map.flyTo({ center: coords[0], zoom: 14.5, duration: prefersReducedMotion() ? 0 : 450 });
      return;
    }
    let minLng = Infinity;
    let minLat = Infinity;
    let maxLng = -Infinity;
    let maxLat = -Infinity;
    for (const [lng, lat] of coords) {
      if (lng < minLng) minLng = lng;
      if (lat < minLat) minLat = lat;
      if (lng > maxLng) maxLng = lng;
      if (lat > maxLat) maxLat = lat;
    }
    map.fitBounds(
      [
        [minLng, minLat],
        [maxLng, maxLat],
      ],
      { padding: 64, maxZoom: 15, duration: prefersReducedMotion() ? 0 : 500 },
    );
  }, [crewsGeoJson, srsGeoJson, wosGeoJson, showCrews, showSrs, showWos]);

  const handleResetTimmins = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    if (prefersReducedMotion()) {
      map.jumpTo({ center: TIMMINS_CENTER, zoom: TIMMINS_ZOOM });
    } else {
      map.flyTo({ center: TIMMINS_CENTER, zoom: TIMMINS_ZOOM, duration: 500 });
    }
  }, []);

  if (mapInitError) {
    return (
      <div
        role="alert"
        aria-label="Live operational dispatch map unavailable"
        className={`relative z-10 flex min-h-[380px] w-full items-center justify-center rounded-md border border-slate-800 bg-slate-950 p-6 ${className}`.trim()}
      >
        <div className="console-panel w-full max-w-lg border-rose-500/40 bg-slate-900/95 p-6 text-sm text-slate-200">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="inline-block h-2 w-2 shrink-0 rounded-full bg-rose-400"
            />
            <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.22em] text-rose-300">
              Map unavailable
            </p>
          </div>
          <h3 className="mt-2 text-base font-semibold tracking-tight text-slate-100">
            Interactive WebGL dispatch map could not start
          </h3>
          <p className="mt-1.5 text-sm text-slate-300">{mapInitError}</p>
          <div className="mt-4 grid grid-cols-3 gap-2 border-y border-dashed border-slate-800 py-3 font-mono text-xs">
            <div>
              <p className="text-slate-400">PLOTTED CREWS</p>
              <p className="mt-0.5 text-base font-semibold text-slate-100">
                {crewsGeoJson.features.length}
              </p>
            </div>
            <div>
              <p className="text-slate-400">QUEUE PINS</p>
              <p className="mt-0.5 text-base font-semibold text-slate-100">
                {srsGeoJson.features.length}
              </p>
            </div>
            <div>
              <p className="text-slate-400">ACTIVE WOS</p>
              <p className="mt-0.5 text-base font-semibold text-slate-100">
                {wosGeoJson.features.length}
              </p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setMapInitError(null);
                setMapRetryNonce((n) => n + 1);
              }}
              className="btn-primary btn-sm"
            >
              Retry map
            </button>
            <Link to={`/${encSlug}/work-orders`} className="btn-secondary btn-sm">
              Work Orders
            </Link>
            <Link to={`/${encSlug}/assets`} className="btn-ghost btn-sm">
              Browse Assets
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label="Live operational dispatch map"
      className={`relative overflow-hidden rounded-md border border-slate-800 bg-slate-950 ${className}`.trim()}
    >
      <div ref={containerRef} className="h-full w-full min-h-[380px]" />

      {/* Top-left operational layer & view toolbar */}
      <div className="pointer-events-none absolute left-3 top-3 z-10 flex max-w-[calc(100%-4rem)] flex-wrap items-center gap-1.5">
        <div
          role="group"
          aria-label="Dispatch map layers"
          className="pointer-events-auto flex flex-wrap items-center gap-1 rounded border border-slate-800 bg-slate-950/90 p-1 backdrop-blur-sm"
        >
          <button
            type="button"
            aria-pressed={showCrews}
            onClick={() => setShowCrews((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded px-2 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors ${
              showCrews
                ? "bg-emerald-500/15 text-emerald-200 ring-1 ring-emerald-500/40"
                : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
            }`}
          >
            <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
            <span>Crews</span>
            <span className="tabular-nums">{crewsGeoJson.features.length}</span>
          </button>
          <button
            type="button"
            aria-pressed={showSrs}
            onClick={() => setShowSrs((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded px-2 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors ${
              showSrs
                ? "bg-rose-500/15 text-rose-200 ring-1 ring-rose-500/40"
                : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
            }`}
          >
            <span className="h-2 w-2 rounded-full bg-rose-400" aria-hidden="true" />
            <span>Queue</span>
            <span className="tabular-nums">{srsGeoJson.features.length}</span>
          </button>
          <button
            type="button"
            aria-pressed={showWos}
            onClick={() => setShowWos((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded px-2 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors ${
              showWos
                ? "bg-signal/15 text-signal ring-1 ring-signal/40"
                : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
            }`}
          >
            <span
              className="h-2 w-2 rounded-full border border-signal bg-slate-900"
              aria-hidden="true"
            />
            <span>Active WOs</span>
            <span className="tabular-nums">{wosGeoJson.features.length}</span>
          </button>
        </div>

        <div className="pointer-events-auto flex items-center gap-1 rounded border border-slate-800 bg-slate-950/90 p-1 backdrop-blur-sm">
          <button
            type="button"
            onClick={handleFitAll}
            className="rounded px-2 py-1 font-mono text-[11px] uppercase tracking-wider text-slate-300 transition-colors hover:bg-slate-900 hover:text-signal"
          >
            Fit
          </button>
          <button
            type="button"
            onClick={handleResetTimmins}
            className="rounded px-2 py-1 font-mono text-[11px] uppercase tracking-wider text-slate-300 transition-colors hover:bg-slate-900 hover:text-signal"
          >
            Timmins
          </button>
          <span className="mx-0.5 h-3.5 w-px bg-slate-800" aria-hidden="true" />
          {(["dark", "osm", "blank"] as const).map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={basemap === id}
              onClick={() => setBasemap(id)}
              className={`rounded px-1.5 py-1 font-mono text-[10px] uppercase tracking-wider transition-colors ${
                basemap === id
                  ? "bg-signal/15 text-signal"
                  : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
              }`}
            >
              {id === "osm" ? "Light" : id}
            </button>
          ))}
        </div>
      </div>

      {/* Bottom-left selected feature HUD card */}
      {selected && (
        <div
          role="status"
          aria-live="polite"
          className="absolute bottom-11 left-3 z-10 w-72 max-w-[calc(100%-1.5rem)] rounded-md border border-slate-700 bg-slate-950/95 p-3 backdrop-blur-sm"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              {selected.kind === "crew" && (
                <>
                  <p className="section-label">Crew</p>
                  <p className="truncate text-sm font-semibold text-slate-100">
                    {selected.crew.name}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <StatusPill dot tone={crewStatusTone(selected.crew.dispatch_status)}>
                      {selected.crew.dispatch_status.replaceAll("_", " ")}
                    </StatusPill>
                    {selected.crew.active_wo_number && (
                      <Link
                        to={`/${encSlug}/work-orders/${encodeURIComponent(selected.crew.active_wo_number)}`}
                        className="font-mono text-[11px] text-signal hover:underline"
                      >
                        {selected.crew.active_wo_number}
                      </Link>
                    )}
                  </div>
                </>
              )}
              {selected.kind === "sr" && (
                <>
                  <p className="section-label">Incoming Service Request</p>
                  <Link
                    to={`/${encSlug}/service-requests/${encodeURIComponent(selected.item.sr_number)}`}
                    className="font-mono text-sm font-semibold text-signal hover:underline"
                  >
                    {selected.item.sr_number}
                  </Link>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <StatusPill dot tone={priorityTone(selected.item.priority)}>
                      {selected.item.priority}
                    </StatusPill>
                    <span className="font-mono text-[11px] text-slate-300">
                      {selected.item.category.replaceAll("_", " ")}
                    </span>
                  </div>
                  {(selected.item.resolved_address || selected.item.reported_address) && (
                    <p className="mt-1 truncate text-xs text-slate-300">
                      {selected.item.resolved_address || selected.item.reported_address}
                    </p>
                  )}
                </>
              )}
              {selected.kind === "wo" && (
                <>
                  <p className="section-label">Active Work Order</p>
                  <Link
                    to={`/${encSlug}/work-orders/${encodeURIComponent(selected.wo.wo_number)}`}
                    className="font-mono text-sm font-semibold text-signal hover:underline"
                  >
                    {selected.wo.wo_number}
                  </Link>
                  <p className="mt-0.5 truncate text-xs text-slate-200">{selected.wo.title}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <StatusPill dot tone={priorityTone(selected.wo.priority)}>
                      {selected.wo.priority}
                    </StatusPill>
                    {selected.wo.crew_name && (
                      <span className="font-mono text-[11px] text-slate-300">
                        {selected.wo.crew_name}
                      </span>
                    )}
                  </div>
                </>
              )}
            </div>
            <button
              type="button"
              aria-label="Close map selection"
              onClick={() => setSelected(null)}
              className="field-target flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded border border-slate-700 bg-slate-900/80 text-slate-300 transition-colors hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100"
            >
              <svg
                aria-hidden="true"
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.25"
                strokeLinecap="round"
                className="h-3.5 w-3.5"
              >
                <line x1="6" y1="6" x2="18" y2="18" />
                <line x1="18" y1="6" x2="6" y2="18" />
              </svg>
            </button>
          </div>
        </div>
      )}

      {/* Bottom-left compact operational legend */}
      <div className="pointer-events-none absolute bottom-2 left-3 z-10 hidden flex-wrap items-center gap-3 rounded border border-slate-800/90 bg-slate-950/90 px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider text-slate-300 sm:flex">
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-emerald-500 ring-1 ring-slate-100" />
          Avail
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-signal ring-1 ring-slate-100" />
          En Route
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-amber-500 ring-1 ring-slate-100" />
          On Site
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-rose-500 ring-1 ring-slate-100" />
          OOS / Emergency
        </span>
      </div>
    </div>
  );
}

export function DispatchMap(props: DispatchMapProps) {
  return (
    <ErrorBoundary>
      <DispatchMapCanvas {...props} />
    </ErrorBoundary>
  );
}
