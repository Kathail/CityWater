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
 * full /map page uses — just smaller, with chrome stripped down so the
 * data points are the only focal element.
 *
 * Distinct from the full map:
 *  · Dark, near-monochrome basemap (no street labels) — keeps the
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
    // OSM raster as the base, fully desaturated and brightness-clamped.
    // raster-brightness-min/max compresses the visible range so the
    // place-name labels (which are dark text on light backgrounds)
    // get smeared into a near-uniform dark grey. Streets + coastlines
    // still ghost through enough to ground the pins.
    {
      id: "osm",
      type: "raster",
      source: "osm",
      paint: {
        "raster-saturation": -1,
        "raster-contrast": -0.5,
        "raster-brightness-min": 0.1,
        "raster-brightness-max": 0.35,
      },
    },
    {
      id: "tint",
      type: "background",
      paint: { "background-color": "rgba(2, 6, 23, 0.7)" },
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
    // Stay click-only — disable every other interaction handler so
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
    map.on("load", () => {
      // Service area outlines — drawn first, sit underneath everything.
      map.addSource("areas", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "areas-line",
        type: "line",
        source: "areas",
        paint: {
          "line-color": ["coalesce", ["get", "color"], "#475569"],
          "line-width": 1,
          "line-dasharray": [2, 2],
          "line-opacity": 0.4,
        },
      });

      // Active SRs — natively clustered so 400+ requests read cleanly at a glance.
      map.addSource("srs", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        cluster: true,
        clusterMaxZoom: 14,
        clusterRadius: 34,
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
          "circle-radius": ["step", ["get", "point_count"], 11, 10, 15, 40, 20],
          "circle-color": [
            "case",
            [">", ["get", "emergency_count"], 0],
            "rgba(251, 113, 133, 0.28)",
            "rgba(245, 158, 11, 0.20)",
          ],
        },
      });
      map.addLayer({
        id: "srs-clusters",
        type: "circle",
        source: "srs",
        filter: ["has", "point_count"],
        paint: {
          "circle-radius": ["step", ["get", "point_count"], 6.5, 10, 8.5, 40, 11],
          "circle-color": "rgba(15, 23, 42, 0.92)",
          "circle-stroke-width": 2,
          "circle-stroke-color": [
            "case",
            [">", ["get", "emergency_count"], 0],
            TONE_HEX.danger,
            TONE_HEX.warn,
          ],
        },
      });
      map.addLayer({
        id: "srs",
        type: "circle",
        source: "srs",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-radius": ["match", ["get", "priority"], "emergency", 6, "high", 4.5, 3.5],
          "circle-color": [
            "match",
            ["get", "priority"],
            "emergency",
            TONE_HEX.danger,
            "high",
            TONE_HEX.warn,
            "normal",
            TONE_HEX.signal,
            "low",
            TONE_HEX.neutral,
            TONE_HEX.neutral,
          ],
          "circle-stroke-width": 1,
          "circle-stroke-color": "#020617",
        },
      });

      // Open WOs — clustered cyan rings.
      map.addSource("wos", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        cluster: true,
        clusterMaxZoom: 14,
        clusterRadius: 34,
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
          "circle-radius": ["step", ["get", "point_count"], 7.5, 10, 10, 30, 12],
          "circle-color": "#0f172a",
          "circle-stroke-width": 2.25,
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
          "circle-radius": 4,
          "circle-color": "#0f172a",
          "circle-stroke-width": 1.75,
          "circle-stroke-color": TONE_HEX.signal,
          "circle-opacity": 0.95,
        },
      });

      // Emergency SR ring — a separate larger transparent circle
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
      const setPointer = () => (map.getCanvas().style.cursor = "pointer");
      const clearPointer = () => (map.getCanvas().style.cursor = "");
      for (const id of ["wos", "srs", "wos-clusters", "srs-clusters"]) {
        map.on("mouseenter", id, setPointer);
        map.on("mouseleave", id, clearPointer);
      }
    });

    // Click — drill into the entity if the click landed on a marker,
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
      map.off("click", onClick);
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
        overlays.service_areas,
      );
      (map.getSource("srs") as maplibregl.GeoJSONSource | undefined)?.setData(overlays.active_srs);
      (map.getSource("wos") as maplibregl.GeoJSONSource | undefined)?.setData(overlays.open_wos);

      if (!fittedRef.current) {
        const bounds = computeOverlayBounds(overlays);
        if (bounds) {
          fittedRef.current = true;
          map.fitBounds(bounds, { padding: 24, duration: 0, maxZoom: 14 });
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
  }, [overlaysQuery.data]);

  const wos = overlaysQuery.data?.open_wos.features.length ?? 0;
  const srs = overlaysQuery.data?.active_srs.features.length ?? 0;
  const emergencies =
    overlaysQuery.data?.active_srs.features.filter((f) => f.properties.priority === "emergency")
      .length ?? 0;
  const areaFeatures = overlaysQuery.data?.service_areas.features ?? [];
  // Caption the dashed polygon that bounds the cluster — without a label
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
      {/* Top strip — title + counts. Stays out of the map's visual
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
        {/* Top overlay bar — keeps zone caption and Open Map link cleanly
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
        {tab === "crew" && (
          <div className="pointer-events-none absolute bottom-3 left-3 rounded border border-slate-700/60 bg-slate-900/80 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.18em] text-slate-300 backdrop-blur">
            Active work orders &amp; requests
          </div>
        )}
      </div>
    </section>
  );
}

function computeOverlayBounds(overlays: {
  service_areas: GeoJSON.FeatureCollection<GeoJSON.Polygon | GeoJSON.MultiPolygon>;
  open_wos: GeoJSON.FeatureCollection<GeoJSON.Point>;
  active_srs: GeoJSON.FeatureCollection<GeoJSON.Point>;
}): [[number, number], [number, number]] | null {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;

  const pushCoord = (lon: number, lat: number) => {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  };

  for (const f of overlays.service_areas.features) {
    const rings =
      f.geometry.type === "Polygon" ? f.geometry.coordinates : f.geometry.coordinates.flat();
    for (const ring of rings) {
      for (const [lon, lat] of ring) pushCoord(lon, lat);
    }
  }

  if (!Number.isFinite(west)) {
    for (const f of [...overlays.open_wos.features, ...overlays.active_srs.features]) {
      const [lon, lat] = f.geometry.coordinates;
      pushCoord(lon, lat);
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
