import { useEffect, useRef, useState } from "react";
import maplibregl, { type Map as MapLibreMap, type MapMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Button } from "../../components/Button";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { showToast } from "../../lib/toast";
import { useAuth } from "../auth/useAuth";
import { getAsset } from "../assets/api";
import { useMapOverlays, useTileLayers } from "./hooks";
import { LayerPanel } from "./LayerPanel";
import type { BasemapId } from "./basemap";
import { AssetSidePanel, type ClickedFeature } from "./AssetSidePanel";
import { MapContextMenu } from "./MapContextMenu";
import { AddAssetDialog } from "./AddAssetDialog";
import { MapSearchBar, type MapSearchHit } from "./MapSearchBar";
import { CreateWorkOrderDialog } from "../work-orders/CreateWorkOrderDialog";
import { IntakeDialog } from "../service-requests/IntakeDialog";
import { scopedStorageKey, setSerde, usePersistedState } from "../../lib/persistedState";
import { TONE_HEX } from "../../lib/theme";
import { DEFAULT_BASEMAP, HAS_SATELLITE_BASEMAP } from "./basemap";

const SATELLITE_TILE_URL = (import.meta as { env: { VITE_SATELLITE_TILE_URL?: string } }).env
  .VITE_SATELLITE_TILE_URL;

const OSM_TILES = ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"];

const BASEMAP_STYLES: Record<BasemapId, maplibregl.StyleSpecification> = {
  // Dark — desaturated brightness-clamped OSM with a deep slate tint
  // overlay so labels smear to a near-uniform dark grey while streets
  // and waterways still ghost through enough to ground the markers.
  // Same approach as the dashboard mini-map; tuned slightly less
  // aggressive here so a full-screen view still has wayfinding cues.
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
          "raster-saturation": -1,
          "raster-contrast": -0.4,
          "raster-brightness-min": 0.08,
          "raster-brightness-max": 0.32,
        },
      },
      {
        id: "tint",
        type: "background",
        paint: { "background-color": "rgba(2, 6, 23, 0.5)" },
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
  satellite: SATELLITE_TILE_URL
    ? {
        version: 8,
        sources: {
          sat: { type: "raster", tiles: [SATELLITE_TILE_URL], tileSize: 256 },
        },
        layers: [{ id: "sat", type: "raster", source: "sat" }],
      }
    : {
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

const DEFAULT_CENTER: [number, number] = [-76.5, 39.3];
const DEFAULT_ZOOM = 11;

/** Pull a representative lon/lat out of a GeoJSON geometry. Point uses
 * its own coords; Line/Polygon use the first vertex (good enough for
 * "fly to this asset" navigation; full centroid would be nicer but
 * isn't worth a turf dependency for v1). */
function representativePoint(
  geom: { type: string; coordinates: unknown } | null | undefined,
): [number, number] | null {
  if (!geom) return null;
  const c = geom.coordinates;
  if (geom.type === "Point" && Array.isArray(c) && typeof c[0] === "number") {
    return [c[0] as number, c[1] as number];
  }
  if (geom.type === "LineString" && Array.isArray(c) && Array.isArray(c[0])) {
    const first = c[0] as number[];
    return [first[0], first[1]];
  }
  if (geom.type === "Polygon" && Array.isArray(c) && Array.isArray(c[0])) {
    const ring = c[0] as number[][];
    if (ring.length > 0) return [ring[0][0], ring[0][1]];
  }
  return null;
}

/** Compute a [west, south, east, north] bbox from a Polygon or
 * MultiPolygon geometry. Used to fit the map to a service area when
 * `?area=<code>` is in the URL. Returns null on empty geometries. */
function polygonBbox(
  geom: GeoJSON.Polygon | GeoJSON.MultiPolygon,
): [[number, number], [number, number]] | null {
  const rings: number[][][] = geom.type === "Polygon" ? geom.coordinates : geom.coordinates.flat();
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const ring of rings) {
    for (const [lon, lat] of ring) {
      if (lon < west) west = lon;
      if (lon > east) east = lon;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
    }
  }
  if (!Number.isFinite(west)) return null;
  return [
    [west, south],
    [east, north],
  ];
}

/** Parse a `?ll=lon,lat&z=zoom` pair from the URL. Returns the default
 * pair when missing or malformed. */
function readCenterZoom(search: URLSearchParams): { center: [number, number]; zoom: number } {
  const ll = search.get("ll");
  const z = search.get("z");
  let center = DEFAULT_CENTER;
  let zoom = DEFAULT_ZOOM;
  if (ll) {
    const parts = ll.split(",").map((p) => Number(p.trim()));
    if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
      center = [parts[0], parts[1]];
    }
  }
  if (z) {
    const n = Number(z);
    if (Number.isFinite(n) && n >= 0 && n <= 24) zoom = n;
  }
  return { center, zoom };
}

export function MapPage() {
  const { slug } = useParams<{ slug: string }>();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const tileLayersQuery = useTileLayers();
  const overlaysQuery = useMapOverlays();
  // URL state — `?ll=lon,lat&z=zoom&focus=ASSET-UID` makes the current
  // map view sharable. Center/zoom round-trip through `moveend` so the
  // back button replays panning history. `?focus=` opens the side
  // panel for a specific asset on first paint.
  const [search, setSearch] = useSearchParams();
  // Snapshot the URL params at mount — we don't want to re-read them
  // on every render because the listener writes back to the URL
  // continuously and that would create a feedback loop.
  const initialView = useRef(readCenterZoom(search));
  // Was a `?ll=` provided in the URL? If not, we'll auto-fit the map
  // to the tenant's service-area bounds once overlays load — saves the
  // operator the manual pan-and-zoom on first visit, which has been
  // the "I don't see any assets" complaint forever.
  const hadInitialLL = useRef(search.has("ll"));
  const initialFocus = useRef(search.get("focus"));
  // `?area=<code>` deep-links from the dashboard's "By area" panel.
  // Resolved against the loaded service_areas overlay; the map fits to
  // the area's bounds and turns the matching area-kind layer on.
  const initialArea = useRef(search.get("area"));
  // Suppresses the URL-write effect when we're moving the map in
  // response to a URL change (e.g. external link). Without this, the
  // very first moveend after a navigation would overwrite the URL the
  // user just clicked.
  const suppressUrlWrite = useRef(false);

  // Layer toggles persist across refresh, scoped per tenant — operators
  // routinely turn off entire domains (e.g. only show storm assets while
  // triaging a flood) and shouldn't have to redo that every page load.
  const [storedBasemap, setBasemap] = usePersistedState<BasemapId>(
    "map.basemap",
    DEFAULT_BASEMAP,
    undefined,
    slug,
  );
  const basemap: BasemapId =
    storedBasemap === "satellite" && !HAS_SATELLITE_BASEMAP ? DEFAULT_BASEMAP : storedBasemap;
  const [visibleClasses, setVisibleClasses] = usePersistedState<Set<string>>(
    "map.visibleClasses",
    new Set(),
    setSerde,
    slug,
  );
  const [showWos, setShowWos] = usePersistedState("map.showWos", true, undefined, slug);
  const [showSrs, setShowSrs] = usePersistedState("map.showSrs", true, undefined, slug);
  const [showHydrantFlow, setShowHydrantFlow] = usePersistedState(
    "map.showHydrantFlow",
    false,
    undefined,
    slug,
  );
  const [areaKindsVisible, setAreaKindsVisible] = usePersistedState<Set<string>>(
    "map.areaKinds",
    new Set(),
    setSerde,
    slug,
  );
  const areaKindsInited = useRef(false);

  // Bumped each time ensureLayers finishes adding the asset+overlay
  // layers to the style. Visibility effects depend on this so they
  // re-run AFTER layers exist — covers the race where the visibility
  // state was set before the layer was added (effect ran but the
  // getLayer guard bailed) and the ref-based fallback inside
  // ensureLayers happened to read a stale ref because state hadn't
  // committed yet. Belt-and-suspenders.
  const [layersAddedTick, setLayersAddedTick] = useState(0);
  const { user } = useAuth();
  const canCreateWo = !!user?.roles.some((r) =>
    ["admin", "supervisor", "dispatcher", "tech"].includes(r.code),
  );
  const [routeSelectMode, setRouteSelectMode] = useState(false);
  const [routeSelectedUids, setRouteSelectedUids] = useState<string[]>([]);
  const [routeWoOpen, setRouteWoOpen] = useState(false);
  const routeSelectModeRef = useRef(routeSelectMode);
  useEffect(() => {
    routeSelectModeRef.current = routeSelectMode;
  }, [routeSelectMode]);

  // Live refs to the toggle state. ensureLayers (deferred via
  // map.once("styledata")) runs LATER than the visibility effect
  // checks `getLayer(...)` and bails if the layer isn't there yet.
  // Without these refs, the layer would be added with maplibre's
  // default visibility (visible), and the persisted "off" state would
  // never apply until the user toggled — exactly the SR-on-by-default
  // bug the operator hit.
  const showWosRef = useRef(showWos);
  const showSrsRef = useRef(showSrs);
  const showHydrantFlowRef = useRef(showHydrantFlow);
  const visibleClassesRef = useRef(visibleClasses);
  const areaKindsVisibleRef = useRef(areaKindsVisible);
  useEffect(() => {
    showWosRef.current = showWos;
  }, [showWos]);
  useEffect(() => {
    showSrsRef.current = showSrs;
  }, [showSrs]);
  useEffect(() => {
    showHydrantFlowRef.current = showHydrantFlow;
  }, [showHydrantFlow]);
  useEffect(() => {
    visibleClassesRef.current = visibleClasses;
  }, [visibleClasses]);
  useEffect(() => {
    areaKindsVisibleRef.current = areaKindsVisible;
  }, [areaKindsVisible]);
  const [selected, setSelected] = useState<ClickedFeature | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    pixel: [number, number];
    coords: [number, number];
  } | null>(null);
  const [addCoords, setAddCoords] = useState<[number, number] | null>(null);
  const [newWoCoords, setNewWoCoords] = useState<[number, number] | null>(null);
  const [newSrCoords, setNewSrCoords] = useState<[number, number] | null>(null);
  const [mapInitError, setMapInitError] = useState<string | null>(null);
  // Layers-drawer state — used on mobile (<md) and as a hide-toggle
  // on desktop. On mobile, the panel slides over the map; on desktop,
  // it's the left rail. Persisted so an operator who hides it stays
  // hidden across sessions. Default `true` (visible) so the first-
  // visit experience still surfaces the layer controls.
  const [layersOpen, setLayersOpen] = usePersistedState("map.layersOpen", true, undefined, slug);
  useEffect(() => {
    if (!layersOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      if (document.querySelector('[role="dialog"],[role="alertdialog"]')) return;
      if (contextMenu) return;
      setLayersOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [layersOpen, setLayersOpen, contextMenu]);

  // Initialize layer visibility once classes load — but ONLY on the
  // first ever visit. Once the user has interacted with the layer
  // panel, their saved set wins, even if they hid everything
  // intentionally.
  //
  // Uses a dedicated tenant-scoped `map.classesInitialized` sentinel rather than
  // checking whether `map.visibleClasses` is set: under React
  // StrictMode dev, usePersistedState's mount effect runs twice, and
  // the second run writes the initial empty Set back to localStorage
  // before this effect can read it — so a fresh visitor would see all
  // layers OFF instead of all ON.
  const layerInitRan = useRef(false);
  useEffect(() => {
    if (layerInitRan.current) return;
    if (!tileLayersQuery.data) return;
    layerInitRan.current = true;
    const SENTINEL = scopedStorageKey("map.classesInitialized", slug);
    if (window.localStorage.getItem(SENTINEL) === null) {
      setVisibleClasses(new Set(tileLayersQuery.data.map((l) => l.class_code)));
      window.localStorage.setItem(SENTINEL, "1");
    }
  }, [tileLayersQuery.data, setVisibleClasses, slug]);

  // Track the applied basemap so the swap effect below can skip its
  // first run — the map was created with this style already, and a
  // redundant setStyle while the initial load is in flight provokes
  // maplibre's "rebuilding the style from scratch" warning and can
  // leave layers in an inconsistent state.
  const appliedBasemap = useRef<BasemapId>(basemap);

  // Initialize map
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    let map: MapLibreMap;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        // Use the persisted basemap as the initial style so we don't
        // need to immediately setStyle over a still-loading style.
        style: BASEMAP_STYLES[appliedBasemap.current],
        // Initial view from `?ll=&z=` if present, otherwise our default
        // center/zoom. Captured at mount via useRef so panning the map
        // afterwards doesn't reset on re-renders.
        center: initialView.current.center,
        zoom: initialView.current.zoom,
      });
      map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }));
      map.addControl(
        new maplibregl.GeolocateControl({
          positionOptions: { enableHighAccuracy: true },
          trackUserLocation: false,
          showUserLocation: true,
        }),
      );
      map.addControl(new maplibregl.ScaleControl({ unit: "metric" }));
      mapRef.current = map;
      setMapInitError(null);
    } catch {
      setMapInitError(
        "Unable to initialize interactive WebGL map. Check browser graphics settings or reload.",
      );
      return;
    }

    // Push center/zoom to the URL on every moveend, debounced so a
    // smooth pan doesn't generate dozens of history entries. Replace
    // (not push) so the back button doesn't accumulate every nudge.
    let urlWriteTimer: number | null = null;
    function onMoveEnd() {
      if (suppressUrlWrite.current) {
        suppressUrlWrite.current = false;
        return;
      }
      if (urlWriteTimer !== null) window.clearTimeout(urlWriteTimer);
      urlWriteTimer = window.setTimeout(() => {
        const c = map.getCenter();
        const z = map.getZoom();
        // setSearch via the latest setSearch reference — captured by
        // effect closure on each render via the urlSyncRef.
        urlSyncRef.current?.(c.lng.toFixed(5), c.lat.toFixed(5), z.toFixed(2));
      }, 300);
    }
    map.on("moveend", onMoveEnd);

    return () => {
      if (urlWriteTimer !== null) window.clearTimeout(urlWriteTimer);
      map.off("moveend", onMoveEnd);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Latest setSearch reference for the moveend handler (so we don't
  // rebind it every render). Uses functional setSearch so concurrent
  // param updates (e.g. ?focus=) are never clobbered.
  const urlSyncRef = useRef<(lng: string, lat: string, z: string) => void>(() => {});
  useEffect(() => {
    urlSyncRef.current = (lng, lat, z) => {
      setSearch(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set("ll", `${lng},${lat}`);
          next.set("z", z);
          return next;
        },
        { replace: true },
      );
    };
  }, [setSearch]);

  // ?focus=ASSET-UID — fly + open the side panel for a specific asset
  // on first paint. Only runs once; subsequent ?focus changes from URL
  // navigation are handled by the search bar / context menu paths.
  const focusRan = useRef(false);
  useEffect(() => {
    if (focusRan.current) return;
    const uid = initialFocus.current;
    if (!uid) return;
    focusRan.current = true;
    let cancelled = false;
    (async () => {
      try {
        const asset = await getAsset(uid);
        if (cancelled) return;
        const map = mapRef.current;
        const point = representativePoint(asset.geometry);
        if (!map || !point) return;
        // Suppress the moveend → URL write so flyTo doesn't overwrite
        // the ?focus= we just landed on.
        suppressUrlWrite.current = true;
        map.flyTo({ center: point, zoom: Math.max(map.getZoom(), 16) });
        setSelected({
          kind: "asset",
          asset_uid: asset.asset_uid,
          class_code: asset.class_code,
          domain: asset.domain,
          status: asset.status ?? "",
          condition: asset.condition ?? null,
        });
      } catch {
        // Asset not found / unauthorized — silently leave the map at
        // its default view rather than throw a confusing error overlay.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // No `?ll=` in the URL on first load → fit the map to the union of
  // the tenant's service-area bounds. Keeps the operator from landing
  // on a default center that's nowhere near their assets. Only runs
  // when the user didn't deep-link to a specific spot, didn't deep-
  // link to a focused asset, and didn't deep-link to an area.
  const autoFitRan = useRef(false);
  useEffect(() => {
    if (autoFitRan.current) return;
    if (hadInitialLL.current) return;
    if (initialFocus.current) return;
    if (initialArea.current) return;
    const map = mapRef.current;
    const overlays = overlaysQuery.data;
    if (!map || !overlays) return;
    const features = overlays.service_areas.features;
    if (features.length === 0) return;
    autoFitRan.current = true;
    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;
    for (const f of features) {
      const bbox = polygonBbox(f.geometry);
      if (!bbox) continue;
      if (bbox[0][0] < west) west = bbox[0][0];
      if (bbox[0][1] < south) south = bbox[0][1];
      if (bbox[1][0] > east) east = bbox[1][0];
      if (bbox[1][1] > north) north = bbox[1][1];
    }
    if (!Number.isFinite(west)) return;
    suppressUrlWrite.current = true;
    map.fitBounds(
      [
        [west, south],
        [east, north],
      ],
      { padding: 60, duration: 0, maxZoom: 14 },
    );
  }, [overlaysQuery.data]);

  // ?area=<code> — fit the map to the matching service area's bounds
  // and ensure that area-kind's layer is visible. Runs once when the
  // overlays payload first arrives (the area data lives there). The
  // `?area=` is then cleared from the URL so a subsequent pan doesn't
  // overwrite it on every moveend.
  const areaRan = useRef(false);
  useEffect(() => {
    if (areaRan.current) return;
    const code = initialArea.current;
    if (!code) return;
    const overlays = overlaysQuery.data;
    if (!overlays) return;
    areaRan.current = true;
    const feature = overlays.service_areas.features.find((f) => f.properties.code === code);
    if (!feature) return;
    const bbox = polygonBbox(feature.geometry);
    if (!bbox) return;
    const map = mapRef.current;
    if (!map) return;
    suppressUrlWrite.current = true;
    map.fitBounds(bbox, { padding: 40, duration: 600, maxZoom: 16 });
    setAreaKindsVisible((prev) => {
      if (prev.has(feature.properties.area_kind)) return prev;
      const next = new Set(prev);
      next.add(feature.properties.area_kind);
      return next;
    });
    // Drop ?area from the URL — it served its purpose. Center/zoom
    // will be written by the upcoming moveend so the URL stays
    // sharable for the resulting view.
    setSearch(
      (prev) => {
        const nextSearch = new URLSearchParams(prev);
        nextSearch.delete("area");
        return nextSearch;
      },
      { replace: true },
    );
  }, [overlaysQuery.data, setAreaKindsVisible, setSearch]);

  // Sync `?focus=` to the selected asset so the URL stays sharable as
  // the operator navigates between assets via the search bar / clicks.
  useEffect(() => {
    setSearch(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (selected?.kind === "asset") {
          if (next.get("focus") === selected.asset_uid) return prev;
          next.set("focus", selected.asset_uid);
        } else {
          if (!next.has("focus")) return prev;
          next.delete("focus");
        }
        return next;
      },
      { replace: true },
    );
  }, [selected, setSearch]);

  // Switch basemap style; re-add the assets source/layers after style loads.
  // Skip the first run — the map was already created with this style
  // (see init effect) so calling setStyle here would just kick off a
  // rebuild over the in-flight initial load.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (appliedBasemap.current === basemap) return;
    appliedBasemap.current = basemap;
    map.setStyle(BASEMAP_STYLES[basemap]);
  }, [basemap]);

  // Add assets source + per-class layers once the style is ready
  useEffect(() => {
    const map = mapRef.current;
    const layers = tileLayersQuery.data;
    if (!map || !layers) return;

    function ensureLayers() {
      if (!map || !layers) return;
      if (map.getSource("assets")) return;
      // Operational overlay sources (empty until overlaysQuery resolves;
      // a separate effect syncs the data).
      map.addSource("op-wos", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addSource("op-srs", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addSource("op-hydrants", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addSource("op-areas", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addSource("assets", {
        type: "vector",
        tiles: [`${window.location.origin}/api/v1/tiles/assets/{z}/{x}/{y}.pbf`],
        minzoom: 0,
        maxzoom: 22,
        promoteId: "asset_uid",
      });

      // Service area polygons render BEFORE asset/op layers so they
      // sit underneath everything else and don't block clicks.
      map.addLayer({
        id: "op-areas-fill",
        type: "fill",
        source: "op-areas",
        paint: {
          "fill-color": ["coalesce", ["get", "color"], "#475569"],
          "fill-opacity": 0.15,
        },
      });
      map.addLayer({
        id: "op-areas-line",
        type: "line",
        source: "op-areas",
        paint: {
          "line-color": ["coalesce", ["get", "color"], "#475569"],
          "line-width": 2,
          "line-dasharray": [3, 2],
        },
      });
      for (const layer of layers) {
        const color = layer.color ?? "#475569";
        const filter = layer.filter as maplibregl.FilterSpecification;
        if (layer.geometry_type === "Point") {
          map.addLayer({
            id: layer.id,
            type: "circle",
            source: "assets",
            "source-layer": layer.source_layer,
            filter,
            paint: {
              "circle-radius": 5,
              "circle-color": color,
              "circle-stroke-width": 1,
              "circle-stroke-color": "#ffffff",
            },
          });
        } else if (layer.geometry_type === "LineString") {
          map.addLayer({
            id: layer.id,
            type: "line",
            source: "assets",
            "source-layer": layer.source_layer,
            filter,
            paint: { "line-color": color, "line-width": 2 },
          });
        } else {
          map.addLayer({
            id: layer.id,
            type: "fill",
            source: "assets",
            "source-layer": layer.source_layer,
            filter,
            paint: {
              "fill-color": color,
              "fill-opacity": 0.4,
              "fill-outline-color": "#1f2937",
            },
          });
        }
      }

      // Operational overlay layers — open WOs (ring, color by priority)
      // and active SRs (filled pin, color by priority), aligned with TONE_HEX.
      // Drawn on top of assets so they're always clickable first.
      const priorityColor: maplibregl.ExpressionSpecification = [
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
      ];
      map.addLayer({
        id: "op-hydrants-layer",
        type: "circle",
        source: "op-hydrants",
        paint: {
          "circle-radius": 7,
          "circle-color": [
            "match",
            ["get", "color_class"],
            "blue",
            "#3b82f6",
            "green",
            "#22c55e",
            "orange",
            "#f97316",
            "red",
            "#ef4444",
            "#64748b",
          ],
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#020617",
        },
      });
      map.addLayer({
        id: "op-wos-layer",
        type: "circle",
        source: "op-wos",
        paint: {
          "circle-radius": 7,
          "circle-color": "#1e293b",
          "circle-stroke-width": 3,
          "circle-stroke-color": priorityColor,
        },
      });
      map.addLayer({
        id: "op-srs-layer",
        type: "circle",
        source: "op-srs",
        paint: {
          "circle-radius": 6,
          "circle-color": priorityColor,
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#0f172a",
        },
      });

      // Apply the persisted toggle state to the freshly-added layers.
      // Without this, the layer is created with maplibre's default
      // visibility (visible), and the visibility effect doesn't catch
      // up until the user toggles the checkbox — so a user who had
      // SRs hidden last session sees them re-appear until they toggle.
      // Read from refs so a state change between the effect setup and
      // styledata firing still wins.
      for (const l of layers) {
        if (map.getLayer(l.id)) {
          map.setLayoutProperty(
            l.id,
            "visibility",
            visibleClassesRef.current.has(l.class_code) ? "visible" : "none",
          );
        }
      }
      map.setLayoutProperty("op-wos-layer", "visibility", showWosRef.current ? "visible" : "none");
      map.setLayoutProperty("op-srs-layer", "visibility", showSrsRef.current ? "visible" : "none");
      map.setLayoutProperty(
        "op-hydrants-layer",
        "visibility",
        showHydrantFlowRef.current ? "visible" : "none",
      );

      // Service-area filter — empty Set means "show no areas" (the
      // explicit __NONE__ filter the area-kinds effect uses below).
      // Without this, the layer is added with no filter and every
      // service area polygon paints, which the operator sees as
      // "service areas on by default" even though the checkboxes
      // are off.
      const areaKinds = Array.from(areaKindsVisibleRef.current);
      const areaFilter: maplibregl.FilterSpecification = areaKinds.length
        ? ["in", ["get", "area_kind"], ["literal", areaKinds]]
        : ["==", ["get", "area_kind"], "__NONE__"];
      if (map.getLayer("op-areas-fill")) map.setFilter("op-areas-fill", areaFilter);
      if (map.getLayer("op-areas-line")) map.setFilter("op-areas-line", areaFilter);

      // Tell the visibility effects below that layers are present
      // and they should re-apply the latest state.
      setLayersAddedTick((n) => n + 1);
    }

    // The original `map.once("styledata", ensureLayers)` was racy —
    // styledata can fire BEFORE the React effect attaches the
    // listener, leaving the listener never invoked and the layers
    // never added. Using `map.loaded()` + `on("load")` is the
    // canonical maplibre pattern for "do this once the map's style
    // is ready." Cleanup removes the listener so subsequent re-runs
    // (basemap change) don't stack listeners.
    function maybeRun() {
      if (map && map.isStyleLoaded()) ensureLayers();
    }
    if (map.loaded() || map.isStyleLoaded()) {
      ensureLayers();
    } else {
      map.on("load", maybeRun);
      // styledata fires multiple times during loading; the maybeRun
      // guard means we only attach layers once the style is ready.
      map.on("styledata", maybeRun);
    }
    return () => {
      map.off("load", maybeRun);
      map.off("styledata", maybeRun);
    };
  }, [tileLayersQuery.data, basemap]);

  // Sync layer visibility. `layersAddedTick` ensures this runs once
  // ensureLayers has actually added the layers — without that, this
  // effect could fire before the layer existed and silently skip
  // every iteration via the getLayer guard.
  useEffect(() => {
    const map = mapRef.current;
    const layers = tileLayersQuery.data;
    if (!map || !layers) return;
    for (const layer of layers) {
      if (!map.getLayer(layer.id)) continue;
      map.setLayoutProperty(
        layer.id,
        "visibility",
        visibleClasses.has(layer.class_code) ? "visible" : "none",
      );
    }
  }, [visibleClasses, tileLayersQuery.data, basemap, layersAddedTick]);

  // Push overlay GeoJSON into the map sources whenever the query refetches.
  useEffect(() => {
    const map = mapRef.current;
    const overlays = overlaysQuery.data;
    if (!map || !overlays) return;
    function update() {
      if (!map || !overlays) return;
      (map.getSource("op-wos") as maplibregl.GeoJSONSource | undefined)?.setData(overlays.open_wos);
      (map.getSource("op-srs") as maplibregl.GeoJSONSource | undefined)?.setData(
        overlays.active_srs,
      );
      (map.getSource("op-areas") as maplibregl.GeoJSONSource | undefined)?.setData(
        overlays.service_areas,
      );
      if (overlays.hydrant_flow) {
        (map.getSource("op-hydrants") as maplibregl.GeoJSONSource | undefined)?.setData(
          overlays.hydrant_flow,
        );
      }
    }
    if (map.isStyleLoaded() && map.getSource("op-wos")) {
      update();
      return;
    }
    map.once("idle", update);
    return () => {
      map.off("idle", update);
    };
  }, [overlaysQuery.data, basemap, layersAddedTick]);

  // Initialize area visibility — start with everything OFF (less noise);
  // user toggles on the kinds they care about.
  useEffect(() => {
    if (overlaysQuery.data && areaKindsVisible.size === 0 && !areaKindsInited.current) {
      areaKindsInited.current = true;
      // start empty by intent; could pre-select 'maintenance' if desired.
    }
  }, [overlaysQuery.data, areaKindsVisible.size]);

  // Apply area visibility (filter expression). Same layersAddedTick
  // dep so we re-apply once the area layers actually exist.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const visible = Array.from(areaKindsVisible);
    const filter: maplibregl.FilterSpecification = visible.length
      ? ["in", ["get", "area_kind"], ["literal", visible]]
      : ["==", ["get", "area_kind"], "__NONE__"];
    if (map.getLayer("op-areas-fill")) map.setFilter("op-areas-fill", filter);
    if (map.getLayer("op-areas-line")) map.setFilter("op-areas-line", filter);
  }, [areaKindsVisible, tileLayersQuery.data, basemap, layersAddedTick]);

  // WO / SR / NFPA hydrant flow overlay visibility (re-applies on layersAddedTick too).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (map.getLayer("op-wos-layer")) {
      map.setLayoutProperty("op-wos-layer", "visibility", showWos ? "visible" : "none");
    }
    if (map.getLayer("op-srs-layer")) {
      map.setLayoutProperty("op-srs-layer", "visibility", showSrs ? "visible" : "none");
    }
    if (map.getLayer("op-hydrants-layer")) {
      map.setLayoutProperty(
        "op-hydrants-layer",
        "visibility",
        showHydrantFlow ? "visible" : "none",
      );
    }
  }, [showWos, showSrs, showHydrantFlow, tileLayersQuery.data, basemap, layersAddedTick]);

  // Bind click + contextmenu handlers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const onClick = (e: MapMouseEvent) => {
      if (routeSelectModeRef.current) {
        const assetFeatures = map.queryRenderedFeatures(e.point, {
          filter: ["has", "asset_uid"],
        });
        if (assetFeatures.length > 0) {
          const uid = String(assetFeatures[0].properties?.asset_uid ?? "");
          if (uid) {
            setRouteSelectedUids((prev) => {
              if (prev.includes(uid)) return prev.filter((x) => x !== uid);
              if (prev.length >= 200) {
                showToast({ tone: "info", message: "Maximum 200 stops per route work order." });
                return prev;
              }
              return [...prev, uid];
            });
          }
        }
        setContextMenu(null);
        return;
      }

      // First look for WO/SR pins — they're drawn on top and almost
      // always what the operator means to click.
      const opLayers = ["op-wos-layer", "op-srs-layer"].filter((id) => map.getLayer(id));
      const opFeatures = opLayers.length
        ? map.queryRenderedFeatures(e.point, { layers: opLayers })
        : [];
      if (opFeatures.length > 0) {
        const f = opFeatures[0];
        const props = (f.properties ?? {}) as Record<string, unknown>;
        const kind = String(props.kind ?? "");
        if (kind === "work_order") {
          setSelected({
            kind: "work_order",
            wo_number: String(props.wo_number),
            title: String(props.title ?? ""),
            category: String(props.category ?? ""),
            priority: String(props.priority ?? ""),
            status: String(props.status ?? ""),
            asset_uid: props.asset_uid ? String(props.asset_uid) : null,
          });
        } else if (kind === "service_request") {
          setSelected({
            kind: "service_request",
            sr_number: String(props.sr_number),
            category: String(props.category ?? ""),
            priority: String(props.priority ?? ""),
            status: String(props.status ?? ""),
            reported_address: props.reported_address ? String(props.reported_address) : null,
            asset_uid: props.asset_uid ? String(props.asset_uid) : null,
          });
        }
        setContextMenu(null);
        return;
      }
      // Otherwise, fall back to asset click.
      const features = map.queryRenderedFeatures(e.point, {
        filter: ["has", "asset_uid"],
      });
      if (features.length > 0) {
        const f = features[0];
        const props = f.properties ?? {};
        setSelected({
          kind: "asset",
          asset_uid: String(props.asset_uid),
          class_code: String(props.class_code ?? ""),
          domain: String(props.domain ?? ""),
          status: String(props.status ?? ""),
          condition: props.condition !== undefined ? Number(props.condition) : null,
        });
      } else {
        setSelected(null);
      }
      setContextMenu(null);
    };
    const onContext = (e: MapMouseEvent) => {
      e.preventDefault();
      setContextMenu({
        pixel: [e.point.x, e.point.y],
        coords: [e.lngLat.lng, e.lngLat.lat],
      });
    };
    map.on("click", onClick);
    map.on("contextmenu", onContext);
    // Pointer cursor over operational pins via layer mouseenter/mouseleave
    // (avoids running queryRenderedFeatures on every mousemove frame).
    const onOpEnter = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const onOpLeave = () => {
      map.getCanvas().style.cursor = "";
    };
    map.on("mouseenter", "op-wos-layer", onOpEnter);
    map.on("mouseleave", "op-wos-layer", onOpLeave);
    map.on("mouseenter", "op-srs-layer", onOpEnter);
    map.on("mouseleave", "op-srs-layer", onOpLeave);
    return () => {
      map.off("click", onClick);
      map.off("contextmenu", onContext);
      map.off("mouseenter", "op-wos-layer", onOpEnter);
      map.off("mouseleave", "op-wos-layer", onOpLeave);
      map.off("mouseenter", "op-srs-layer", onOpEnter);
      map.off("mouseleave", "op-srs-layer", onOpLeave);
    };
  }, []);

  function flyToHit(hit: MapSearchHit) {
    const map = mapRef.current;
    if (!map) return;
    map.flyTo({ center: [hit.lon, hit.lat], zoom: Math.max(map.getZoom(), 16) });
    if (hit.kind === "asset") {
      setSelected({
        kind: "asset",
        asset_uid: hit.uid,
        class_code: hit.class_code ?? "",
        domain: hit.domain ?? "",
        status: hit.status ?? "",
        condition: null,
      });
    } else if (hit.kind === "work_order") {
      setSelected({
        kind: "work_order",
        wo_number: hit.uid,
        title: hit.label,
        category: "",
        priority: hit.priority ?? "",
        status: hit.status ?? "",
        asset_uid: null,
      });
    } else if (hit.kind === "service_request") {
      setSelected({
        kind: "service_request",
        sr_number: hit.uid,
        category: hit.class_code ?? "",
        priority: hit.priority ?? "",
        status: hit.status ?? "",
        reported_address: hit.label,
        asset_uid: null,
      });
    }
  }

  function toggleClass(classCode: string, visible: boolean) {
    setVisibleClasses((prev) => {
      const next = new Set(prev);
      if (visible) next.add(classCode);
      else next.delete(classCode);
      return next;
    });
  }

  function selectVisibleAssetsInViewport() {
    const map = mapRef.current;
    const layers = tileLayersQuery.data ?? [];
    if (!map) return;
    const activeLayerIds = layers
      .filter((l) => visibleClasses.has(l.class_code) && map.getLayer(l.id))
      .map((l) => l.id);
    if (activeLayerIds.length === 0) {
      showToast({ tone: "info", message: "Turn on at least one asset layer first." });
      return;
    }
    const features = map.queryRenderedFeatures({ layers: activeLayerIds });
    const found: string[] = [];
    const seen = new Set(routeSelectedUids);
    for (const f of features) {
      const uid = f.properties?.asset_uid ? String(f.properties.asset_uid) : "";
      if (uid && !seen.has(uid)) {
        seen.add(uid);
        found.push(uid);
        if (seen.size >= 200) break;
      }
    }
    if (found.length === 0) {
      showToast({ tone: "info", message: "No additional visible assets found in viewport." });
      return;
    }
    setRouteSelectedUids((prev) => [...prev, ...found].slice(0, 200));
    showToast({
      tone: "success",
      message: `Added ${found.length} visible asset${found.length === 1 ? "" : "s"} to route.`,
    });
  }

  return (
    <div className="relative flex h-[calc(100dvh-6.25rem)] min-h-[28rem] flex-1 overflow-hidden md:h-[calc(100dvh-2.25rem)]">
      <h1 className="sr-only">Map</h1>
      <LayerPanel
        layers={tileLayersQuery.data ?? []}
        visibleClasses={visibleClasses}
        onToggle={toggleClass}
        basemap={basemap}
        onBasemapChange={setBasemap}
        showWos={showWos}
        showSrs={showSrs}
        showHydrantFlow={showHydrantFlow}
        onToggleWos={setShowWos}
        onToggleSrs={setShowSrs}
        onToggleHydrantFlow={setShowHydrantFlow}
        woCount={overlaysQuery.data?.open_wos.features.length ?? 0}
        srCount={overlaysQuery.data?.active_srs.features.length ?? 0}
        hydrantFlowCount={overlaysQuery.data?.hydrant_flow?.features.length ?? 0}
        serviceAreas={overlaysQuery.data?.service_areas.features ?? []}
        areaKindsVisible={areaKindsVisible}
        onToggleAreaKind={(kind, on) =>
          setAreaKindsVisible((prev) => {
            const next = new Set(prev);
            if (on) next.add(kind);
            else next.delete(kind);
            return next;
          })
        }
        open={layersOpen}
        onClose={() => setLayersOpen(false)}
      />
      <div className="relative flex flex-1 flex-col min-h-0">
        {/* h-full w-full (not absolute inset-0): maplibre-gl.css sets
            `.maplibregl-map { position: relative }` once the map mounts,
            which would override `absolute` and collapse the container
            to 0 height (the canvas inside is itself absolute, so the
            container has no in-flow content). With flex-1 w-full the
            container fills its parent regardless of position. */}
        <ErrorBoundary>
          {mapInitError ? (
            <div
              role="alert"
              className="flex flex-1 w-full items-center justify-center bg-slate-950 p-6"
            >
              <div className="max-w-md rounded-md border border-rose-500/40 bg-slate-900 p-5 text-sm text-slate-200">
                <p className="section-label text-rose-300">Map unavailable</p>
                <p className="mt-2">{mapInitError}</p>
              </div>
            </div>
          ) : (
            <div ref={containerRef} className="flex-1 w-full min-h-0" data-testid="map-container" />
          )}
        </ErrorBoundary>
        {/* Responsive top overlay bar — stacks Layers/Home above Search on
            mobile (<md) so pills never collide, and lays out cleanly across
            the top on desktop while leaving room for MapLibre's top-right
            NavigationControl. */}
        <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-col gap-2 pr-12 md:flex-row md:items-start md:justify-between">
          <div className="pointer-events-auto flex flex-wrap items-center gap-2">
            {!layersOpen && (
              <button
                type="button"
                onClick={() => setLayersOpen(true)}
                aria-label="Show layers panel"
                className="flex items-baseline gap-2 rounded border border-slate-800 bg-slate-950/90 px-3 py-1.5 backdrop-blur transition-colors hover:border-signal/40 hover:text-signal"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  className="h-3.5 w-3.5 self-center text-signal"
                  aria-hidden
                >
                  <polyline points="9 18 15 12 9 6" />
                </svg>
                <span className="section-label-strong">Layers</span>
              </button>
            )}
            <MapHeader />
            {canCreateWo && (
              <button
                type="button"
                aria-pressed={routeSelectMode}
                onClick={() => {
                  setRouteSelectMode((prev) => {
                    const next = !prev;
                    if (next) setSelected(null);
                    else setRouteSelectedUids([]);
                    return next;
                  });
                }}
                className={`flex items-baseline gap-2 rounded border px-3 py-1.5 backdrop-blur transition-colors ${
                  routeSelectMode
                    ? "border-signal/60 bg-signal/20 text-signal"
                    : "border-slate-800 bg-slate-950/90 text-slate-300 hover:border-signal/40 hover:text-signal"
                }`}
              >
                <span className="section-label-strong">
                  {routeSelectMode
                    ? `Selecting route (${routeSelectedUids.length})`
                    : "Select route"}
                </span>
              </button>
            )}
          </div>
          <div className="pointer-events-auto w-full md:max-w-md md:flex-1">
            <MapSearchBar onPick={flyToHit} className="w-full" />
          </div>
        </div>
        {routeSelectMode && (
          <div
            role="region"
            aria-label="Route selection bar"
            className="absolute bottom-4 left-1/2 z-20 flex w-[calc(100%-1.5rem)] max-w-2xl -translate-x-1/2 flex-wrap items-center gap-2 rounded-md border border-signal/40 bg-slate-950/95 px-3 py-2.5 text-xs text-slate-100 backdrop-blur"
          >
            <div className="min-w-0 flex-1">
              <p className="font-mono font-medium text-signal">
                {routeSelectedUids.length} asset{routeSelectedUids.length === 1 ? "" : "s"} selected
              </p>
              <p className="truncate text-[11px] text-slate-400">
                {routeSelectedUids.length === 0
                  ? "Click assets on the map or select all visible assets in view."
                  : `${routeSelectedUids.slice(0, 5).join(", ")}${
                      routeSelectedUids.length > 5 ? ` +${routeSelectedUids.length - 5} more` : ""
                    }`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant="secondary" onClick={selectVisibleAssetsInViewport}>
                Select visible
              </Button>
              <Button
                size="sm"
                disabled={routeSelectedUids.length === 0}
                onClick={() => setRouteWoOpen(true)}
              >
                Create route WO
              </Button>
              {routeSelectedUids.length > 0 && (
                <Button size="sm" variant="ghost" onClick={() => setRouteSelectedUids([])}>
                  Clear
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setRouteSelectMode(false);
                  setRouteSelectedUids([]);
                }}
              >
                Done
              </Button>
            </div>
          </div>
        )}
        {routeWoOpen && routeSelectedUids.length > 0 && (
          <CreateWorkOrderDialog
            routeAssetUids={routeSelectedUids}
            onClose={() => setRouteWoOpen(false)}
          />
        )}
        {selected && <AssetSidePanel feature={selected} onClose={() => setSelected(null)} />}
        {contextMenu && (
          <MapContextMenu
            pixelX={contextMenu.pixel[0]}
            pixelY={contextMenu.pixel[1]}
            coords={contextMenu.coords}
            onAddAsset={(c) => setAddCoords(c)}
            onCreateWorkOrder={(c) => setNewWoCoords(c)}
            onCreateServiceRequest={(c) => setNewSrCoords(c)}
            onClose={() => setContextMenu(null)}
          />
        )}
        {newWoCoords && (
          <CreateWorkOrderDialog
            initialLocation={newWoCoords}
            onClose={() => setNewWoCoords(null)}
          />
        )}
        {newSrCoords && (
          <IntakeDialog defaultCoords={newSrCoords} onClose={() => setNewSrCoords(null)} />
        )}
        {addCoords && (
          <AddAssetDialog
            coords={addCoords}
            onClose={() => setAddCoords(null)}
            onCreated={() => {
              setAddCoords(null);
              // Trigger MapLibre to refetch tiles
              const map = mapRef.current;
              if (map) {
                const source = map.getSource("assets");
                // @ts-expect-error setTiles exists at runtime on vector sources
                source?.setTiles?.([
                  `${window.location.origin}/api/v1/tiles/assets/{z}/{x}/{y}.pbf?ts=${Date.now()}`,
                ]);
              }
            }}
          />
        )}
      </div>
    </div>
  );
}

function MapHeader() {
  const { slug } = useParams<{ slug: string }>();
  return (
    <div className="flex items-baseline gap-2 rounded border border-slate-800 bg-slate-950/90 px-3 py-1.5 backdrop-blur">
      <Link
        to={`/${encodeURIComponent(slug ?? "")}/`}
        className="section-label hover:text-signal"
        aria-label="Back to home"
      >
        ← Home
      </Link>
      <span className="text-slate-700">/</span>
      <span className="section-label-strong">Map</span>
    </div>
  );
}
