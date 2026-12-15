import { useEffect, useRef, useState } from "react";
import maplibregl, { type Map as MapLibreMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Link, useNavigate } from "react-router-dom";
import { TIMMINS_CENTER, TIMMINS_ZOOM } from "../../lib/gisApi";
import { TONE_HEX } from "../../lib/theme";
import { useMapOverlays } from "../map/hooks";
import type { DashTab } from "./DashboardTabs";

/**
 * Embedded mini-map for the dashboard center column. Same overlays the
 * full /map page uses - just smaller, with chrome stripped down so the
 * data points are the only focal element.
 *
 * Distinct from the full map:
 *  · Dark, near-monochrome basemap (no street labels) - keeps the
 *    overlay markers as the only colour against slate.
 *  · No basemap toggle, no layer panel; this is a glanceable preview.
 *  · Emergency SR pins get a slow ping ring around them.
 *  · Click anywhere → opens the full /map page at the same view.
 */

const DARK_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors",
    },
  },
  layers: [
    // Desaturated, brightness-clamped OSM basemap matching MapPage dark mode so
    // streets, rivers, and lakes remain legible behind the live utility network
    // without competing with cyan/amber/rose operational markers.
    {
      id: "osm",
      type: "raster",
      source: "osm",
      paint: {
        "raster-saturation": -0.88,
        "raster-contrast": -0.18,
        "raster-brightness-min": 0.14,
        "raster-brightness-max": 0.48,
      },
    },
    {
      id: "tint",
      type: "background",
      paint: { "background-color": "rgba(2, 6, 23, 0.32)" },
    },
  ],
};

const DEFAULT_CENTER: [number, number] = TIMMINS_CENTER;
const DEFAULT_ZOOM = TIMMINS_ZOOM;

interface Props {
  slug: string;
  tab: DashTab;
}

export function MapPreview({ slug, tab }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const fittedRef = useRef(false);
  const [mapError, setMapError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const overlaysQuery = useMapOverlays();
  const navigate = useNavigate();

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    // Stay click-only - disable every other interaction handler so
    // the operator can't accidentally pan or zoom the mini-map; the
    // map is meant to be glanceable, not navigable. Click events still
    // fire (we use them to drill into a marker or open the full map).
    let map: MapLibreMap;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: DARK_STYLE,
        center: DEFAULT_CENTER,
        zoom: DEFAULT_ZOOM,
        scrollZoom: false,
        dragPan: false,
        dragRotate: false,
        doubleClickZoom: false,
        keyboard: false,
        boxZoom: false,
      });
      map.touchZoomRotate.disable();
      mapRef.current = map;
      setMapError(false);
    } catch {
      setMapError(true);
      return;
    }

    const onMapError = (evt: { error?: unknown }) => {
      const msg =
        evt.error instanceof Error
          ? evt.error.message
          : typeof evt.error === "string"
            ? evt.error
            : "";
      if (/webgl/i.test(msg)) {
        setMapError(true);
      }
    };
    map.on("error", onMapError);
    const HOVER_LAYERS = ["wos", "srs", "wos-clusters", "srs-clusters"] as const;
    const setPointer = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const clearPointer = () => {
      map.getCanvas().style.cursor = "";
    };
    const onLoad = () => {
      // Deduplicated district footprints: subtle tint + crisp slate outline.
      map.addSource("areas", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "areas-fill",
        type: "fill",
        source: "areas",
        paint: {
          "fill-color": "#38bdf8",
          "fill-opacity": 0.04,
        },
      });
      map.addLayer({
        id: "areas-line",
        type: "line",
        source: "areas",
        paint: {
          "line-color": "#64748b",
          "line-width": 1,
          "line-dasharray": [4, 3],
          "line-opacity": 0.5,
        },
      });

      // Live utility trunk mains MVT layer (water, sanitary, storm) so the
      // homepage map reads immediately as a real GIS operations console.
      const tileOrigin =
        typeof window !== "undefined" && window.location?.origin ? window.location.origin : "";
      if (tileOrigin) {
        map.addSource("assets-preview", {
          type: "vector",
          tiles: [`${tileOrigin}/api/v1/tiles/assets/{z}/{x}/{y}.pbf`],
          minzoom: 0,
          maxzoom: 16,
        });
        map.addLayer({
          id: "preview-storm-mains",
          type: "line",
          source: "assets-preview",
          "source-layer": "assets",
          filter: ["in", ["get", "class_code"], ["literal", ["STM_MAIN", "STR_MAIN"]]],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#a78bfa",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.8, 13, 1.4, 15, 2.2],
            "line-opacity": 0.45,
          },
        });
        map.addLayer({
          id: "preview-sewer-mains",
          type: "line",
          source: "assets-preview",
          "source-layer": "assets",
          filter: ["in", ["get", "class_code"], ["literal", ["SAN_MAIN", "SEW_MAIN", "SAN_FM"]]],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#34d399",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.9, 13, 1.5, 15, 2.3],
            "line-opacity": 0.55,
          },
        });
        map.addLayer({
          id: "preview-water-mains",
          type: "line",
          source: "assets-preview",
          "source-layer": "assets",
          filter: ["==", ["get", "class_code"], "WAT_MAIN"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#22d3ee",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.0, 13, 1.75, 15, 2.6],
            "line-opacity": 0.72,
          },
        });
      }

      // Active SRs - tightly clustered so dense districts stay readable.
      map.addSource("srs", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        cluster: true,
        clusterMaxZoom: 13,
        clusterRadius: 24,
        clusterProperties: {
          emergency_count: ["+", ["case", ["==", ["get", "priority"], "emergency"], 1, 0]],
        },
      });
      map.addLayer({
        id: "srs-clusters-halo",
        type: "circle",
        source: "srs",
        filter: ["has", "point_count"],
        paint: {
          "circle-radius": ["step", ["get", "point_count"], 8, 10, 11, 40, 14],
          "circle-color": [
            "case",
            [">", ["get", "emergency_count"], 0],
            "rgba(251, 113, 133, 0.24)",
            "rgba(245, 158, 11, 0.18)",
          ],
        },
      });
      map.addLayer({
        id: "srs-clusters",
        type: "circle",
        source: "srs",
        filter: ["has", "point_count"],
        paint: {
          "circle-radius": ["step", ["get", "point_count"], 4.5, 10, 6, 40, 7.5],
          "circle-color": [
            "case",
            [">", ["get", "emergency_count"], 0],
            TONE_HEX.danger,
            TONE_HEX.warn,
          ],
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#020617",
        },
      });
      map.addLayer({
        id: "srs",
        type: "circle",
        source: "srs",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-radius": ["match", ["get", "priority"], "emergency", 5.5, "high", 4, 3],
          "circle-color": [
            "match",
            ["get", "priority"],
            "emergency",
            TONE_HEX.danger,
            "high",
            TONE_HEX.warn,
            "normal",
            TONE_HEX.warn,
            "low",
            TONE_HEX.neutral,
            TONE_HEX.neutral,
          ],
          "circle-stroke-width": 1,
          "circle-stroke-color": "#020617",
        },
      });

      // Open WOs - compact cyan pins.
      map.addSource("wos", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        cluster: true,
        clusterMaxZoom: 13,
        clusterRadius: 24,
        clusterProperties: {
          emergency_count: ["+", ["case", ["==", ["get", "priority"], "emergency"], 1, 0]],
        },
      });
      map.addLayer({
        id: "wos-clusters",
        type: "circle",
        source: "wos",
        filter: ["has", "point_count"],
        paint: {
          "circle-radius": ["step", ["get", "point_count"], 5.5, 10, 7, 30, 8.5],
          "circle-color": "#0f172a",
          "circle-stroke-width": 2,
          "circle-stroke-color": [
            "case",
            [">", ["get", "emergency_count"], 0],
            TONE_HEX.danger,
            TONE_HEX.signal,
          ],
        },
      });
      map.addLayer({
        id: "wos",
        type: "circle",
        source: "wos",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-radius": 3.75,
          "circle-color": TONE_HEX.signal,
          "circle-stroke-width": 1.25,
          "circle-stroke-color": "#020617",
          "circle-opacity": 0.95,
        },
      });

      // Emergency SR ring - a separate larger transparent circle
      // sitting under the marker.
      map.addLayer({
        id: "srs-emergency-ring",
        type: "circle",
        source: "srs",
        filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "priority"], "emergency"]],
        paint: {
          "circle-radius": 14,
          "circle-color": "transparent",
          "circle-stroke-color": TONE_HEX.danger,
          "circle-stroke-width": 1.5,
          "circle-stroke-opacity": 0.65,
        },
      });

      // Pointer cursor when hovering an interactive marker.
      for (const id of HOVER_LAYERS) {
        map.on("mouseenter", id, setPointer);
        map.on("mouseleave", id, clearPointer);
      }
    };
    map.on("load", onLoad);

    // Click - drill into the entity if the click landed on a marker,
    // otherwise open the full /map page so the operator can pan/zoom
    // freely. queryRenderedFeatures returns top-most-first; we also
    // give SRs priority over WOs since the WO outline tends to overlap
    // an SR pin at the same asset.
    function onClick(e: maplibregl.MapMouseEvent) {
      const encSlug = encodeURIComponent(slugRef.current);
      const layers = ["srs", "wos"].filter((id) => map.getLayer(id));
      const features = layers.length ? map.queryRenderedFeatures(e.point, { layers }) : [];
      if (features.length) {
        const f = features[0];
        const props = (f.properties ?? {}) as Record<string, unknown>;
        if (f.layer.id === "wos" && props.wo_number) {
          navigateRef.current(
            `/${encSlug}/work-orders/${encodeURIComponent(String(props.wo_number))}`,
          );
          return;
        }
        if (f.layer.id === "srs" && props.sr_number) {
          navigateRef.current(
            `/${encSlug}/service-requests/${encodeURIComponent(String(props.sr_number))}`,
          );
          return;
        }
      }
      // Empty canvas → open the full map.
      navigateRef.current(`/${encSlug}/map`);
    }
    map.on("click", onClick);

    // Keep MapLibre canvas sized properly when resizing between fullscreen and split-screen.
    const el = containerRef.current;
    const ro =
      typeof ResizeObserver !== "undefined" && el
        ? new ResizeObserver(() => {
            map.resize();
          })
        : null;
    if (ro && el) ro.observe(el);

    return () => {
      ro?.disconnect();
      map.off("error", onMapError);
      map.off("load", onLoad);
      map.off("click", onClick);
      for (const id of HOVER_LAYERS) {
        map.off("mouseenter", id, setPointer);
        map.off("mouseleave", id, clearPointer);
      }
      map.remove();
      mapRef.current = null;
      fittedRef.current = false;
    };
  }, [retryNonce]);

  // Ref the navigate + slug so the click handler (set up once at
  // mount) always sees the latest values without re-binding.
  const navigateRef = useRef(navigate);
  const slugRef = useRef(slug);
  useEffect(() => {
    navigateRef.current = navigate;
    slugRef.current = slug;
  });

  // Push overlay data once it's loaded, fitting the view to the
  // service-area (or overlay point) extent so the user sees their own utility footprint.
  useEffect(() => {
    const map = mapRef.current;
    const overlays = overlaysQuery.data;
    if (!map || !overlays) return;
    const apply = () => {
      (map.getSource("areas") as maplibregl.GeoJSONSource | undefined)?.setData(
        deduplicateServiceAreas(overlays.service_areas),
      );
      (map.getSource("srs") as maplibregl.GeoJSONSource | undefined)?.setData(overlays.active_srs);
      (map.getSource("wos") as maplibregl.GeoJSONSource | undefined)?.setData(overlays.open_wos);

      if (!fittedRef.current) {
        const bounds = computeOverlayBounds(overlays);
        if (bounds) {
          fittedRef.current = true;
          map.fitBounds(bounds, { padding: 28, duration: 0, maxZoom: 13.5 });
        }
      }
    };
    if (map.isStyleLoaded() && map.getSource("areas")) {
      apply();
      return;
    }
    map.once("idle", apply);
    return () => {
      map.off("idle", apply);
    };
  }, [overlaysQuery.data, retryNonce]);

  const wos = overlaysQuery.data?.open_wos.features.length ?? 0;
  const srs = overlaysQuery.data?.active_srs.features.length ?? 0;
  const emergencies =
    overlaysQuery.data?.active_srs.features.filter((f) => f.properties.priority === "emergency")
      .length ?? 0;
  const areaFeatures = overlaysQuery.data?.service_areas.features ?? [];
  // Caption the dashed polygon that bounds the cluster - without a label
  // operators read it as "selection / filter / drilldown" and hesitate.
  // Single-area deployments name it; multi-area deployments call out the
  // count.
  const areaLabel: string | null =
    areaFeatures.length === 0
      ? null
      : areaFeatures.length === 1
        ? areaFeatures[0].properties.name
        : `${areaFeatures.length} service zones`;

  const encSlug = encodeURIComponent(slug);

  return (
    <section aria-label="Map preview" className="relative console-panel">
      {/* Top strip - title + counts. Stays out of the map's visual
          frame so the data is the only thing competing for attention
          inside the canvas. */}
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-dashed border-slate-800 px-4 py-2.5">
        <h2 className="section-label-strong">Field</h2>
        <div className="flex flex-wrap items-baseline gap-3 section-label">
          {emergencies > 0 && (
            <Link
              to={`/${encSlug}/service-requests?priority=emergency&scope=all`}
              className="group/em relative inline-flex items-center gap-1.5 rounded border border-rose-500/60 bg-rose-500/15 px-2 py-0.5 font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-rose-100 hover:bg-rose-500/25"
              title={`${emergencies} active emergency service request${emergencies === 1 ? "" : "s"}`}
            >
              <span aria-hidden className="inline-flex h-2 w-2 rounded-full bg-rose-400" />
              <span className="tabular-nums">{emergencies}</span>
              <span>emergency</span>
            </Link>
          )}
          <span>
            <span className="tabular-nums text-slate-200">{wos}</span> wo
          </span>
          <span>
            <span className="tabular-nums text-slate-200">{srs}</span> sr
          </span>
        </div>
      </header>

      <div className="relative aspect-[16/9] min-h-[220px] w-full overflow-hidden">
        {mapError ? (
          <div
            role="alert"
            className="relative z-10 flex h-full min-h-[220px] w-full items-center justify-center bg-slate-950 px-4 pb-4 pt-12"
          >
            <div className="console-panel w-full max-w-md border-rose-500/40 bg-slate-900/95 p-4 text-xs text-slate-200">
              <div className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 rounded-full bg-rose-400"
                />
                <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.2em] text-rose-300">
                  Map unavailable
                </p>
              </div>
              <p className="mt-1.5 text-slate-300">
                WebGL map preview could not start in this browser. Live operational data remains
                available ({wos} open WOs · {srs} active SRs).
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMapError(false);
                    setRetryNonce((n) => n + 1);
                  }}
                  className="btn-primary btn-sm"
                >
                  Retry
                </button>
                <Link to={`/${encSlug}/assets`} className="btn-secondary btn-sm">
                  Browse Assets
                </Link>
                <Link to={`/${encSlug}/work-orders`} className="btn-ghost btn-sm">
                  Work Orders
                </Link>
              </div>
            </div>
          </div>
        ) : (
          <div ref={containerRef} className="h-full w-full" />
        )}
        {/* Top overlay bar - keeps zone caption and Open Map link cleanly
            separated without overlapping on narrower split-screen windows. */}
        <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-wrap items-start justify-between gap-2">
          {areaLabel ? (
            <div className="flex max-w-full items-center gap-1.5 rounded border border-slate-700/60 bg-slate-950/85 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.18em] text-slate-200 backdrop-blur">
              <svg
                aria-hidden="true"
                viewBox="0 0 12 12"
                fill="none"
                className="h-3 w-3 shrink-0 text-signal/80"
              >
                <rect
                  x="1.5"
                  y="2"
                  width="9"
                  height="8"
                  rx="1"
                  stroke="currentColor"
                  strokeWidth="1.25"
                  strokeDasharray="2 1.5"
                />
              </svg>
              <span className="truncate">{areaLabel}</span>
            </div>
          ) : (
            <span />
          )}
          <Link
            to={`/${encSlug}/map`}
            className="pointer-events-auto group/map ml-auto flex shrink-0 items-baseline gap-1.5 rounded border border-signal/40 bg-slate-950/80 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.22em] text-signal backdrop-blur transition-colors hover:bg-signal/15"
            aria-label="Open full map"
          >
            Open map
            <span aria-hidden className="transition-transform group-hover/map:translate-x-0.5">
              →
            </span>
          </Link>
        </div>
        {!mapError && (
          <div className="pointer-events-none absolute bottom-2.5 left-3 z-10 flex flex-wrap items-center gap-2.5 rounded border border-slate-800/80 bg-slate-950/85 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-slate-300 backdrop-blur">
            <span className="inline-flex items-center gap-1">
              <span aria-hidden="true" className="inline-block h-0.5 w-2.5 rounded bg-cyan-400" />
              Water
            </span>
            <span className="inline-flex items-center gap-1">
              <span
                aria-hidden="true"
                className="inline-block h-0.5 w-2.5 rounded bg-emerald-400"
              />
              Sewer
            </span>
            <span className="inline-flex items-center gap-1">
              <span aria-hidden="true" className="inline-block h-0.5 w-2.5 rounded bg-violet-400" />
              Storm
            </span>
            <span className="inline-flex items-center gap-1">
              <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-signal" />
              WO
            </span>
            <span className="inline-flex items-center gap-1">
              <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-amber-400" />
              SR
            </span>
            {tab === "crew" && <span className="text-slate-400">· Active queue</span>}
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * Multi-system municipalities (e.g. Timmins) often store 4 stacked polygons
 * per community (district + water + sewer + storm) with identical coordinates.
 * Deduplicate identical polygon footprints so the mini-map renders one clean
 * boundary per district instead of 4 overlapping colored dashed boxes.
 */
function deduplicateServiceAreas(
  fc: GeoJSON.FeatureCollection<GeoJSON.Polygon | GeoJSON.MultiPolygon>,
): GeoJSON.FeatureCollection<GeoJSON.Polygon | GeoJSON.MultiPolygon> {
  const seen = new Set<string>();
  const uniqueFeatures: Array<GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon>> = [];
  for (const f of fc.features) {
    const rings =
      f.geometry.type === "Polygon" ? f.geometry.coordinates : f.geometry.coordinates.flat();
    let w = Infinity;
    let s = Infinity;
    let e = -Infinity;
    let n = -Infinity;
    for (const ring of rings) {
      for (const [lon, lat] of ring) {
        if (lon < w) w = lon;
        if (lon > e) e = lon;
        if (lat < s) s = lat;
        if (lat > n) n = lat;
      }
    }
    const key = Number.isFinite(w)
      ? `${w.toFixed(3)},${s.toFixed(3)},${e.toFixed(3)},${n.toFixed(3)}`
      : String(uniqueFeatures.length);
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueFeatures.push(f);
  }
  return { type: "FeatureCollection", features: uniqueFeatures };
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function computeOverlayBounds(overlays: {
  service_areas: GeoJSON.FeatureCollection<GeoJSON.Polygon | GeoJSON.MultiPolygon>;
  open_wos: GeoJSON.FeatureCollection<GeoJSON.Point>;
  active_srs: GeoJSON.FeatureCollection<GeoJSON.Point>;
}): [[number, number], [number, number]] | null {
  const uniqueAreas = deduplicateServiceAreas(overlays.service_areas);

  // Extract bbox + centroid per unique district so a single remote rural hamlet
  // (e.g. Connaught 35 km away from Timmins urban corridor) doesn't squash 95%
  // of the municipality into one corner of the dashboard preview.
  interface AreaBox {
    w: number;
    s: number;
    e: number;
    n: number;
    cx: number;
    cy: number;
  }
  const boxes: AreaBox[] = [];
  for (const f of uniqueAreas.features) {
    const rings =
      f.geometry.type === "Polygon" ? f.geometry.coordinates : f.geometry.coordinates.flat();
    let w = Infinity;
    let s = Infinity;
    let e = -Infinity;
    let n = -Infinity;
    for (const ring of rings) {
      for (const [lon, lat] of ring) {
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        if (lon < w) w = lon;
        if (lon > e) e = lon;
        if (lat < s) s = lat;
        if (lat > n) n = lat;
      }
    }
    if (Number.isFinite(w)) {
      boxes.push({ w, s, e, n, cx: (w + e) / 2, cy: (s + n) / 2 });
    }
  }

  let selectedBoxes = boxes;
  if (boxes.length >= 4) {
    const sortedX = boxes.map((b) => b.cx).sort((a, b) => a - b);
    const sortedY = boxes.map((b) => b.cy).sort((a, b) => a - b);
    const medX = median(sortedX);
    const medY = median(sortedY);
    const dists = boxes.map((b) => Math.hypot(b.cx - medX, b.cy - medY));
    const sortedDists = [...dists].sort((a, b) => a - b);
    const medDist = median(sortedDists);
    const threshold = Math.max(medDist * 2.4, 0.08);
    const core = boxes.filter((_b, idx) => dists[idx] <= threshold);
    if (core.length >= 2) {
      selectedBoxes = core;
    }
  }

  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;

  for (const b of selectedBoxes) {
    if (b.w < west) west = b.w;
    if (b.e > east) east = b.e;
    if (b.s < south) south = b.s;
    if (b.n > north) north = b.n;
  }

  if (!Number.isFinite(west)) {
    for (const f of [...overlays.open_wos.features, ...overlays.active_srs.features]) {
      const [lon, lat] = f.geometry.coordinates;
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      if (lon < west) west = lon;
      if (lon > east) east = lon;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
    }
  }

  if (!Number.isFinite(west)) return null;
  if (west === east && south === north) {
    return [
      [west - 0.01, south - 0.01],
      [east + 0.01, north + 0.01],
    ];
  }
  return [
    [west, south],
    [east, north],
  ];
}
