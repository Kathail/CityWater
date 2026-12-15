import { useEffect, useRef, useState } from "react";
import maplibregl, { type Map as MapLibreMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Link, useNavigate } from "react-router-dom";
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

const DEFAULT_CENTER: [number, number] = [-76.485, 38.972];
const DEFAULT_ZOOM = 12.4;

interface Props {
  slug: string;
  tab: DashTab;
}

export function MapPreview({ slug, tab }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const fittedRef = useRef(false);
  const [mapError, setMapError] = useState(false);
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

      // Active SRs — small pins, color by priority.
      map.addSource("srs", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: "srs",
        type: "circle",
        source: "srs",
        paint: {
          "circle-radius": ["match", ["get", "priority"], "emergency", 6, "high", 5, 4],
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
          "circle-stroke-color": "#0f172a",
        },
      });

      // Open WOs — outlined dots.
      map.addSource("wos", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: "wos",
        type: "circle",
        source: "wos",
        paint: {
          "circle-radius": 4,
          "circle-color": "transparent",
          "circle-stroke-width": 1.5,
          "circle-stroke-color": TONE_HEX.signal,
          "circle-opacity": 0.9,
        },
      });

      // Emergency SR ring — a separate larger transparent circle
      // sitting under the marker.
      map.addLayer({
        id: "srs-emergency-ring",
        type: "circle",
        source: "srs",
        filter: ["==", ["get", "priority"], "emergency"],
        paint: {
          "circle-radius": 14,
          "circle-color": "transparent",
          "circle-stroke-color": TONE_HEX.danger,
          "circle-stroke-width": 1,
          "circle-stroke-opacity": 0.5,
        },
      });

      // Pointer cursor when hovering an interactive marker.
      const setPointer = () => (map.getCanvas().style.cursor = "pointer");
      const clearPointer = () => (map.getCanvas().style.cursor = "");
      for (const id of ["wos", "srs"]) {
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

    return () => {
      map.off("click", onClick);
      map.remove();
      mapRef.current = null;
      fittedRef.current = false;
    };
  }, []);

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

      <div className="relative aspect-[16/9] w-full overflow-hidden">
        {mapError ? (
          <div className="flex h-full w-full items-center justify-center bg-slate-950 p-4 text-xs text-slate-400">
            Map preview unavailable in this browser.
          </div>
        ) : (
          <div ref={containerRef} className="h-full w-full" />
        )}
        {/* Service-area legend — the dashed polygon outline bounding the
            cluster otherwise reads as a filter/selection rectangle. The
            label tells the operator what scope they're looking at. */}
        {areaLabel && (
          <div
            aria-hidden
            className="pointer-events-none absolute left-3 top-3 z-10 flex items-baseline gap-1.5 rounded border border-slate-700/60 bg-slate-950/80 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.18em] text-slate-300 backdrop-blur"
          >
            <span
              aria-hidden
              className="inline-block h-px w-3 border-b border-dashed border-slate-400"
            />
            <span>{areaLabel}</span>
          </div>
        )}
        <Link
          to={`/${encSlug}/map`}
          className="group/map absolute right-3 top-3 z-10 flex items-baseline gap-1.5 rounded border border-signal/40 bg-slate-950/80 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.22em] text-signal backdrop-blur transition-colors hover:bg-signal/15"
          aria-label="Open full map"
        >
          Open map
          <span aria-hidden className="transition-transform group-hover/map:translate-x-0.5">
            →
          </span>
        </Link>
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
