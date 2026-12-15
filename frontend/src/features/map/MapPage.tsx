import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import maplibregl, { type Map as MapLibreMap, type MapMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Button } from "../../components/Button";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { gisReverse, prefersReducedMotion, TIMMINS_CENTER, TIMMINS_ZOOM } from "../../lib/gisApi";
import {
  bagHydrant,
  type DispatchedWorkOrderSummary,
  dispatchIsolationWorkOrder,
  dispatchSewerClearingWorkOrder,
  doorHangerPdfUrl,
  getOroIsolationTrace,
  getSewerClearingTrace,
  type OroAssetSummary,
  type OroIsolationTraceResponse,
  type SewerTraceResponse,
  unbagHydrant,
} from "../../lib/oroApi";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useAuth } from "../auth/useAuth";
import { useFieldMode } from "../field/useFieldMode";
import { getAsset } from "../assets/api";
import { useMapOverlays, useTileLayers } from "./hooks";
import { LayerPanel } from "./LayerPanel";
import type { BasemapId } from "./basemap";
import { AssetSidePanel, type ClickedFeature } from "./AssetSidePanel";
import { HouseServicePanel } from "./HouseServicePanel";
import { type ContextMenuAssetTarget, MapContextMenu } from "./MapContextMenu";
import { AddAssetDialog } from "./AddAssetDialog";
import { MapSearchBar, type MapSearchHit } from "./MapSearchBar";
import { OroImpactActionsProvider } from "./OroImpactCard";
import { QuickResidualModal } from "./QuickResidualModal";
import { ScadaContextPanel } from "../scada";
import { CreateWorkOrderDialog } from "../work-orders/CreateWorkOrderDialog";
import { LocateRequestModal } from "../work-orders/LocateRequestModal";
import type { WorkOrderDetail, WoStatus } from "../work-orders/api";
import { IntakeDialog } from "../service-requests/IntakeDialog";
import { scopedStorageKey, setSerde, usePersistedState } from "../../lib/persistedState";
import { TONE_HEX } from "../../lib/theme";
import { DEFAULT_BASEMAP, HAS_SATELLITE_BASEMAP } from "./basemap";
import { MAP_ICON_IDS, registerAssetMapIcons } from "./mapIcons";
import {
  buildAssetLayerSpecs,
  buildTimminsServiceLayerSpecs,
  companionAssetLayerIds,
  detectActivePreset,
  getPresetConfig,
  isolationBounds,
  isolationToFeatureCollection,
  MAP_PRESETS,
  type MapPresetId,
  sewerTraceBounds,
  sewerTraceToFeatureCollection,
  TIMMINS_SERVICES_LAYER_IDS,
} from "./mapStyles";

const SATELLITE_TILE_URL = (import.meta as { env: { VITE_SATELLITE_TILE_URL?: string } }).env
  .VITE_SATELLITE_TILE_URL;

const OSM_TILES = ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"];

const BASEMAP_STYLES: Record<BasemapId, maplibregl.StyleSpecification> = {
  // Dark - desaturated brightness-clamped OSM with a deep slate tint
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
          "raster-saturation": -0.9,
          "raster-contrast": -0.22,
          "raster-brightness-min": 0.1,
          "raster-brightness-max": 0.42,
        },
      },
      {
        id: "tint",
        type: "background",
        paint: { "background-color": "rgba(2, 6, 23, 0.35)" },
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

const DEFAULT_CENTER: [number, number] = TIMMINS_CENTER;
const DEFAULT_ZOOM = TIMMINS_ZOOM;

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

/** Enrich the base isolation FeatureCollection with turns_to_close, hydrant bag
 * state, affected service laterals, and affected building / critical-facility
 * points so the live MapLibre overlay matches FIG. 01 visual fidelity. */
function buildIsolationOverlayCollection(
  trace: OroIsolationTraceResponse | null,
  baggedHydrantUids: ReadonlySet<string>,
): GeoJSON.FeatureCollection {
  const base = isolationToFeatureCollection(trace);
  if (!trace) return base;

  const valveTurnsByUid = new Map<string, number>();
  for (const v of trace.isolation_valves) {
    if (v.turns_to_close != null) valveTurnsByUid.set(v.asset_uid, v.turns_to_close);
  }
  const hydrantBaggedByUid = new Map<string, boolean>();
  for (const h of trace.affected_hydrants) {
    hydrantBaggedByUid.set(
      h.asset_uid,
      Boolean(h.bagged) || h.status === "out_of_service" || baggedHydrantUids.has(h.asset_uid),
    );
  }

  const features: GeoJSON.Feature[] = base.features.map((f) => {
    const props = { ...(f.properties ?? {}) } as Record<string, unknown>;
    const uid = typeof props.asset_uid === "string" ? props.asset_uid : "";
    if (props.role === "valve" && uid && valveTurnsByUid.has(uid)) {
      props.turns_to_close = valveTurnsByUid.get(uid);
    }
    if (props.role === "hydrant" && uid) {
      props.bagged = hydrantBaggedByUid.get(uid) ?? false;
    }
    return { ...f, properties: props };
  });

  for (const addr of trace.affected_addresses ?? []) {
    if (addr.lateral_geometry && addr.lateral_geometry.type && addr.lateral_geometry.coordinates) {
      features.push({
        type: "Feature",
        geometry: addr.lateral_geometry as unknown as GeoJSON.Geometry,
        properties: {
          role: "lateral",
          address_id: addr.address_id,
          full_address: addr.full_address,
          is_critical_facility: Boolean(addr.is_critical_facility),
          critical_facility_type: addr.critical_facility_type ?? null,
        },
      });
    }
    if (
      typeof addr.lng === "number" &&
      Number.isFinite(addr.lng) &&
      typeof addr.lat === "number" &&
      Number.isFinite(addr.lat)
    ) {
      features.push({
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [addr.lng, addr.lat],
        },
        properties: {
          role: "affected_building",
          address_id: addr.address_id,
          full_address: addr.full_address,
          unit_count: addr.unit_count,
          estimated_occupants: addr.estimated_occupants,
          is_critical_facility: Boolean(addr.is_critical_facility),
          critical_facility_type: addr.critical_facility_type ?? null,
        },
      });
    }
  }

  return { type: "FeatureCollection", features };
}

/** Expand isolation bounds to include affected building coordinates when present. */
function enrichedIsolationBounds(
  trace: OroIsolationTraceResponse | null,
): [[number, number], [number, number]] | null {
  if (!trace) return null;
  const base = isolationBounds(trace);
  let west = base ? base[0][0] : Infinity;
  let south = base ? base[0][1] : Infinity;
  let east = base ? base[1][0] : -Infinity;
  let north = base ? base[1][1] : -Infinity;
  for (const addr of trace.affected_addresses ?? []) {
    if (
      typeof addr.lng === "number" &&
      Number.isFinite(addr.lng) &&
      typeof addr.lat === "number" &&
      Number.isFinite(addr.lat)
    ) {
      if (addr.lng < west) west = addr.lng;
      if (addr.lng > east) east = addr.lng;
      if (addr.lat < south) south = addr.lat;
      if (addr.lat > north) north = addr.lat;
    }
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

/** Build a prefilled WorkOrderDetail for LocateRequestModal from an active ORO
 * isolation trace (using the dispatched WO when available, or a draft summary
 * for the selected broken water main). */
function buildIsolationLocateWorkOrder(
  trace: OroIsolationTraceResponse,
  dispatchedWo: DispatchedWorkOrderSummary | null,
): WorkOrderDetail {
  const pt = representativePoint(trace.target.geometry);
  const primaryAddress =
    trace.target.address_cached ?? trace.affected_addresses?.[0]?.full_address ?? null;
  const valveList = trace.isolation_valves.map((v) => v.asset_uid).join(", ");
  const nowIso = new Date().toISOString();
  const statusVal = (dispatchedWo?.status ?? "open") as WoStatus;

  return {
    id: dispatchedWo?.id ?? 0,
    wo_number: dispatchedWo?.wo_number ?? `ISO-${trace.target.asset_uid}`,
    type: "reactive",
    category: "main_break",
    priority: "emergency",
    status: statusVal,
    title: dispatchedWo?.title ?? `Watermain Break Isolation - ${trace.target.asset_uid}`,
    description:
      dispatchedWo?.description ??
      `Emergency watermain break isolation for ${trace.target.asset_uid}${primaryAddress ? ` at ${primaryAddress}` : ""}. Valves to close: ${valveList || "none"}.`,
    asset_uid: trace.target.asset_uid,
    assigned_to: dispatchedWo?.assigned_to ?? null,
    assignee_full_name: null,
    assignee_employee_number: null,
    crew_id: dispatchedWo?.crew_id ?? null,
    due_by: null,
    created_at: dispatchedWo?.created_at ?? nowIso,
    updated_at: dispatchedWo?.updated_at ?? nowIso,
    location: pt ? { type: "Point", coordinates: pt } : null,
    template_id: null,
    scheduled_for: null,
    started_at: null,
    completed_at: null,
    reported_by: dispatchedWo?.reported_by ?? null,
    resolution: null,
    attrs: dispatchedWo?.attrs ?? {},
    task_definition_code: null,
    task_data: {},
    tasks: [],
    assets: [
      {
        asset_uid: trace.target.asset_uid,
        class_code: trace.target.class_code,
        address_cached: primaryAddress,
        role: "primary",
        sequence: 1,
        completed_at: null,
        completion_notes: null,
        notes: null,
        task_data: {},
      },
      ...trace.isolation_valves.map((v, idx) => ({
        asset_uid: v.asset_uid,
        class_code: v.class_code,
        address_cached: v.address_cached,
        role: "isolated_by" as const,
        sequence: idx + 2,
        completed_at: null,
        completion_notes: null,
        notes: v.tie_notes ?? null,
        task_data: {},
      })),
    ],
    areas: [],
    time_logs: [],
    materials: [],
    attachments: [],
    materials_total: null,
  };
}

export function MapPage() {
  const { slug } = useParams<{ slug: string }>();
  const encSlug = encodeURIComponent(slug ?? "");
  const queryClient = useQueryClient();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const tileLayersQuery = useTileLayers();
  const overlaysQuery = useMapOverlays();
  // URL state - `?ll=lon,lat&z=zoom&focus=ASSET-UID` makes the current
  // map view sharable. Center/zoom round-trip through `moveend` so the
  // back button replays panning history. `?focus=` opens the side
  // panel for a specific asset on first paint.
  const [search, setSearch] = useSearchParams();
  // Snapshot the URL params at mount - we don't want to re-read them
  // on every render because the listener writes back to the URL
  // continuously and that would create a feedback loop.
  const initialView = useRef(readCenterZoom(search));
  // Was a `?ll=` provided in the URL? If not, we'll auto-fit the map
  // to the tenant's service-area bounds once overlays load - saves the
  // operator the manual pan-and-zoom on first visit, which has been
  // the "I don't see any assets" complaint forever.
  const hadInitialLL = useRef(search.has("ll"));
  const initialFocus = useRef(
    search.get("focus") || search.get("isolate") || search.get("sewer_trace"),
  );
  // `?area=<code>` deep-links from the dashboard's "By area" panel.
  // Resolved against the loaded service_areas overlay; the map fits to
  // the area's bounds and turns the matching area-kind layer on.
  const initialArea = useRef(search.get("area"));
  // Suppresses the URL-write effect when we're moving the map in
  // response to a URL change (e.g. external link). Without this, the
  // very first moveend after a navigation would overwrite the URL the
  // user just clicked.
  const suppressUrlWrite = useRef(false);

  // Layer toggles persist across refresh, scoped per tenant - operators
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
  const [showServices, setShowServices] = usePersistedState(
    "map.showServices",
    true,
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
  // re-run AFTER layers exist - covers the race where the visibility
  // state was set before the layer was added (effect ran but the
  // getLayer guard bailed) and the ref-based fallback inside
  // ensureLayers happened to read a stale ref because state hadn't
  // committed yet. Belt-and-suspenders.
  const [layersAddedTick, setLayersAddedTick] = useState(0);
  const { user } = useAuth();
  const { fieldMode, viewportTier } = useFieldMode();
  const canCreateWo = !!user?.roles.some((r) =>
    ["admin", "supervisor", "dispatcher", "tech"].includes(r.code),
  );
  const canEditAssets = !!user?.roles.some((r) => ["admin", "supervisor", "tech"].includes(r.code));
  const [routeSelectMode, setRouteSelectMode] = useState(false);
  const [routeSelectedUids, setRouteSelectedUids] = useState<string[]>([]);
  const [routeWoOpen, setRouteWoOpen] = useState(false);
  const [scadaOpen, setScadaOpen] = useState(false);
  const [isolationTrace, setIsolationTrace] = useState<OroIsolationTraceResponse | null>(null);
  const [isolationLoading, setIsolationLoading] = useState(false);
  const [isolationError, setIsolationError] = useState<string | null>(null);
  const [isolationRadiusM, setIsolationRadiusM] = useState(150);
  const [bypassValveIds, setBypassValveIds] = useState<number[]>([]);
  const [isolationDispatching, setIsolationDispatching] = useState(false);
  const [dispatchedIsolationWo, setDispatchedIsolationWo] = useState<string | null>(null);
  const [dispatchedIsolationWoDetail, setDispatchedIsolationWoDetail] =
    useState<DispatchedWorkOrderSummary | null>(null);
  const [baggingHydrantUid, setBaggingHydrantUid] = useState<string | null>(null);
  const [baggedHydrantUids, setBaggedHydrantUids] = useState<Set<string>>(() => new Set());
  const [locateModalOpen, setLocateModalOpen] = useState(false);
  const bypassValveIdsRef = useRef<number[]>(bypassValveIds);
  const isolationTargetUidRef = useRef<string | null>(null);
  useEffect(() => {
    bypassValveIdsRef.current = bypassValveIds;
  }, [bypassValveIds]);
  useEffect(() => {
    isolationTargetUidRef.current = isolationTrace?.target.asset_uid ?? null;
  }, [isolationTrace]);
  const [sewerTrace, setSewerTrace] = useState<SewerTraceResponse | null>(null);
  const [sewerLoading, setSewerLoading] = useState(false);
  const [sewerError, setSewerError] = useState<string | null>(null);
  const [sewerDispatching, setSewerDispatching] = useState(false);
  const [dispatchedSewerWo, setDispatchedSewerWo] = useState<string | null>(null);
  const [selectedHouse, setSelectedHouse] = useState<{
    addressId: number;
    fullAddress?: string | null;
  } | null>(() => {
    const rawAddrId = search.get("address_id");
    if (!rawAddrId) return null;
    const id = Number(rawAddrId);
    if (!Number.isFinite(id) || id <= 0) return null;
    return { addressId: id, fullAddress: search.get("addr") };
  });
  const [residualAssetUid, setResidualAssetUid] = useState<string | null>(null);
  const [locationPin, setLocationPin] = useState<{
    label: string;
    subtitle?: string | null;
    lng: number;
    lat: number;
    streetId?: number | null;
  } | null>(() => {
    const addr = search.get("addr");
    const ll = search.get("ll");
    if (!addr || !ll) return null;
    const parts = ll.split(",").map((p) => Number(p.trim()));
    if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return null;
    const rawStreet = search.get("street_id");
    const streetId = rawStreet && Number.isFinite(Number(rawStreet)) ? Number(rawStreet) : null;
    return { label: addr, lng: parts[0], lat: parts[1], streetId };
  });
  const highlightedStreetIdRef = useRef<number | null>(null);
  const highlightedAddressIdRef = useRef<number | null>(null);
  const reverseReqIdRef = useRef(0);
  const routeSelectModeRef = useRef(routeSelectMode);
  useEffect(() => {
    routeSelectModeRef.current = routeSelectMode;
  }, [routeSelectMode]);

  // Live refs to the toggle state. ensureLayers (deferred via
  // map.once("styledata")) runs LATER than the visibility effect
  // checks `getLayer(...)` and bails if the layer isn't there yet.
  // Without these refs, the layer would be added with maplibre's
  // default visibility (visible), and the persisted "off" state would
  // never apply until the user toggled - exactly the SR-on-by-default
  // bug the operator hit.
  const showWosRef = useRef(showWos);
  const showSrsRef = useRef(showSrs);
  const showHydrantFlowRef = useRef(showHydrantFlow);
  const showServicesRef = useRef(showServices);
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
    showServicesRef.current = showServices;
  }, [showServices]);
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
    targetAsset: ContextMenuAssetTarget | null;
  } | null>(null);
  const [addCoords, setAddCoords] = useState<[number, number] | null>(null);
  const [newWoCoords, setNewWoCoords] = useState<[number, number] | null>(null);
  const [newWoTitle, setNewWoTitle] = useState<string | null>(null);
  const [newSrCoords, setNewSrCoords] = useState<[number, number] | null>(null);
  const [mapInitError, setMapInitError] = useState<string | null>(null);
  const [mapRetryNonce, setMapRetryNonce] = useState(0);
  const [mapReadyTick, setMapReadyTick] = useState(0);
  const [currentZoom, setCurrentZoom] = useState<number>(initialView.current.zoom);
  const defaultLayersOpen =
    typeof window === "undefined" ? true : window.innerWidth >= 1280 && !fieldMode;
  const [layersOpen, setLayersOpen] = usePersistedState(
    "map.layersOpen",
    defaultLayersOpen,
    undefined,
    slug,
  );
  // On Laptop (<1280px) or Field Mode, collapse the left Layers panel when a
  // right-hand detail/context panel opens so the map canvas never collapses
  // into a narrow sliver.
  useEffect(() => {
    if ((viewportTier !== "desktop" || fieldMode) && (selected || selectedHouse || scadaOpen)) {
      setLayersOpen(false);
    }
  }, [viewportTier, fieldMode, selected, selectedHouse, scadaOpen, setLayersOpen]);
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

  // Initialize layer visibility once classes load - but ONLY on the
  // first ever visit. Once the user has interacted with the layer
  // panel, their saved set wins, even if they hid everything
  // intentionally.
  //
  // Uses a dedicated tenant-scoped `map.classesInitialized` sentinel rather than
  // checking whether `map.visibleClasses` is set: under React
  // StrictMode dev, usePersistedState's mount effect runs twice, and
  // the second run writes the initial empty Set back to localStorage
  // before this effect can read it - so a fresh visitor would see all
  // layers OFF instead of all ON.
  const layerInitRan = useRef(false);
  useEffect(() => {
    if (layerInitRan.current) return;
    if (!tileLayersQuery.data) return;
    layerInitRan.current = true;
    // v2 sentinel defaults operators into the clean "operations" preset
    // (primary trunk mains + clustered WOs/SRs) instead of turning all 20+
    // asset classes on at once.
    const SENTINEL = scopedStorageKey("map.classesInitV2", slug);
    let alreadyInitialized = false;
    try {
      alreadyInitialized =
        typeof window.localStorage?.getItem === "function" &&
        window.localStorage.getItem(SENTINEL) !== null;
    } catch {
      alreadyInitialized = false;
    }
    if (!alreadyInitialized) {
      const preset = getPresetConfig("operations", tileLayersQuery.data);
      setVisibleClasses(preset.visibleClasses);
      setShowWos(preset.showWos);
      setShowSrs(preset.showSrs);
      setShowHydrantFlow(preset.showHydrantFlow);
      try {
        window.localStorage?.setItem?.(SENTINEL, "1");
      } catch {
        // Ignore storage errors in private browsing or restricted contexts.
      }
    }
  }, [tileLayersQuery.data, setVisibleClasses, setShowWos, setShowSrs, setShowHydrantFlow, slug]);

  // Track the applied basemap so the swap effect below can skip its
  // first run - the map was created with this style already, and a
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
      setMapReadyTick((t) => t + 1);
    } catch {
      setMapInitError(
        "Unable to initialize interactive WebGL map. Check browser graphics settings or reload.",
      );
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
        setMapInitError(
          "Unable to initialize interactive WebGL map. Check browser graphics settings or reload.",
        );
      }
    };
    map.on("error", onMapError);

    // Push center/zoom to the URL on every moveend, debounced so a
    // smooth pan doesn't generate dozens of history entries. Replace
    // (not push) so the back button doesn't accumulate every nudge.
    let urlWriteTimer: number | null = null;
    function onMoveEnd() {
      setCurrentZoom(map.getZoom());
      if (suppressUrlWrite.current) {
        suppressUrlWrite.current = false;
        return;
      }
      if (urlWriteTimer !== null) window.clearTimeout(urlWriteTimer);
      urlWriteTimer = window.setTimeout(() => {
        const c = map.getCenter();
        const z = map.getZoom();
        // setSearch via the latest setSearch reference - captured by
        // effect closure on each render via the urlSyncRef.
        urlSyncRef.current?.(c.lng.toFixed(5), c.lat.toFixed(5), z.toFixed(2));
      }, 300);
    }
    const onZoom = () => setCurrentZoom(map.getZoom());
    map.on("moveend", onMoveEnd);
    map.on("zoomend", onZoom);

    // Keep MapLibre canvas sized properly on iPad orientation, Split View,
    // and Layers/side-panel toggles that resize the container without firing
    // window.resize.
    const el = containerRef.current;
    let resizeRaf: number | null = null;
    const ro =
      typeof ResizeObserver !== "undefined" && el
        ? new ResizeObserver(() => {
            if (resizeRaf !== null) window.cancelAnimationFrame(resizeRaf);
            resizeRaf = window.requestAnimationFrame(() => {
              resizeRaf = null;
              map.resize();
            });
          })
        : null;
    if (ro && el) ro.observe(el);

    return () => {
      if (resizeRaf !== null) window.cancelAnimationFrame(resizeRaf);
      ro?.disconnect();
      if (urlWriteTimer !== null) window.clearTimeout(urlWriteTimer);
      map.off("error", onMapError);
      map.off("moveend", onMoveEnd);
      map.off("zoomend", onZoom);
      highlightedAddressIdRef.current = null;
      highlightedStreetIdRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, [mapRetryNonce]);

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

  const focusAssetByUid = useCallback(async (uid: string) => {
    try {
      const asset = await getAsset(uid);
      const map = mapRef.current;
      const point = representativePoint(asset.geometry);
      if (map && point) {
        suppressUrlWrite.current = true;
        if (prefersReducedMotion()) {
          map.jumpTo({ center: point, zoom: Math.max(map.getZoom(), 16) });
        } else {
          map.flyTo({ center: point, zoom: Math.max(map.getZoom(), 16) });
        }
      }
      setSelectedHouse(null);
      setLocationPin(null);
      setSelected({
        kind: "asset",
        asset_uid: asset.asset_uid,
        class_code: asset.class_code,
        domain: asset.domain,
        status: asset.status ?? "",
        condition: asset.condition ?? null,
        tie_notes: asset.tie_notes ?? null,
      });
    } catch {
      // Asset not found / unauthorized - leave map at current view.
    }
  }, []);

  const runIsolationForAsset = useCallback(
    async (assetUid: string, radiusM = isolationRadiusM, nextBypassIds?: number[]) => {
      const sameTarget = isolationTargetUidRef.current === assetUid;
      const effectiveBypassIds =
        nextBypassIds !== undefined ? nextBypassIds : sameTarget ? bypassValveIdsRef.current : [];
      setIsolationRadiusM(radiusM);
      setBypassValveIds(effectiveBypassIds);
      if (!sameTarget) {
        setBaggedHydrantUids(new Set());
        setLocateModalOpen(false);
      }
      setIsolationLoading(true);
      setIsolationError(null);
      setDispatchedIsolationWo(null);
      setDispatchedIsolationWoDetail(null);
      setSewerTrace(null);
      setSewerError(null);
      try {
        const trace = await getOroIsolationTrace(assetUid, {
          spatial_fallback: true,
          radius_m: radiusM,
          bypass_valve_ids: effectiveBypassIds,
        });
        setIsolationTrace(trace);
        const map = mapRef.current;
        const bounds = enrichedIsolationBounds(trace);
        if (map && bounds) {
          map.fitBounds(bounds, {
            padding: 90,
            maxZoom: 17,
            duration: prefersReducedMotion() ? 0 : 500,
          });
        }
        if (trace.summary.valves_to_close === 0) {
          showToast({
            tone: "info",
            message: `No operable valves found within ${radiusM}m of ${assetUid}.`,
          });
        }
      } catch (err) {
        setIsolationError(translateApiError(err));
      } finally {
        setIsolationLoading(false);
      }
    },
    [isolationRadiusM],
  );

  // Reset simulated valve bypasses when switching to a different selected asset.
  const selectedAssetUidForBypass = selected?.kind === "asset" ? selected.asset_uid : null;
  const prevSelectedAssetUidRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      prevSelectedAssetUidRef.current !== null &&
      selectedAssetUidForBypass !== prevSelectedAssetUidRef.current
    ) {
      setBypassValveIds([]);
      setLocateModalOpen(false);
    }
    prevSelectedAssetUidRef.current = selectedAssetUidForBypass;
  }, [selectedAssetUidForBypass]);

  const runSewerTraceForAsset = useCallback(async (assetUid: string, radiusM = 150) => {
    setSewerLoading(true);
    setSewerError(null);
    setDispatchedSewerWo(null);
    setIsolationTrace(null);
    setIsolationError(null);
    try {
      const trace = await getSewerClearingTrace(assetUid, {
        spatial_fallback: true,
        radius_m: radiusM,
      });
      setSewerTrace(trace);
      const map = mapRef.current;
      const bounds = sewerTraceBounds(trace);
      if (map && bounds) {
        map.fitBounds(bounds, {
          padding: 90,
          maxZoom: 17,
          duration: prefersReducedMotion() ? 0 : 500,
        });
      }
    } catch (err) {
      setSewerError(translateApiError(err));
    } finally {
      setSewerLoading(false);
    }
  }, []);

  // React to URL query params (`?focus=`, `?isolate=`, `?sewer_trace=`, `?address_id=`)
  // so both initial deep links AND in-app CommandPalette / Reports click-to-replay work seamlessly.
  const searchFocusParam = search.get("focus");
  const searchIsolateParam = search.get("isolate");
  const searchSewerTraceParam = search.get("sewer_trace");
  const searchAddressIdParam = search.get("address_id");
  const lastHandledFocusRef = useRef<string | null>(null);
  const lastHandledIsolateRef = useRef<string | null>(null);
  const lastHandledSewerRef = useRef<string | null>(null);
  const lastHandledAddressRef = useRef<string | null>(null);

  useEffect(() => {
    if (!searchIsolateParam) lastHandledIsolateRef.current = null;
    if (!searchSewerTraceParam) lastHandledSewerRef.current = null;
    if (!searchAddressIdParam) lastHandledAddressRef.current = null;
    if (!searchFocusParam) lastHandledFocusRef.current = null;

    if (searchIsolateParam && lastHandledIsolateRef.current !== searchIsolateParam) {
      lastHandledIsolateRef.current = searchIsolateParam;
      lastHandledFocusRef.current = searchIsolateParam;
      void focusAssetByUid(searchIsolateParam).then(() =>
        runIsolationForAsset(searchIsolateParam, 150),
      );
      setSearch(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("isolate");
          next.set("focus", searchIsolateParam);
          return next;
        },
        { replace: true },
      );
      return;
    }
    if (searchSewerTraceParam && lastHandledSewerRef.current !== searchSewerTraceParam) {
      lastHandledSewerRef.current = searchSewerTraceParam;
      lastHandledFocusRef.current = searchSewerTraceParam;
      void focusAssetByUid(searchSewerTraceParam).then(() =>
        runSewerTraceForAsset(searchSewerTraceParam, 150),
      );
      setSearch(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("sewer_trace");
          next.set("focus", searchSewerTraceParam);
          return next;
        },
        { replace: true },
      );
      return;
    }
    if (searchAddressIdParam && lastHandledAddressRef.current !== searchAddressIdParam) {
      lastHandledAddressRef.current = searchAddressIdParam;
      const addrId = Number(searchAddressIdParam);
      if (Number.isFinite(addrId) && addrId > 0) {
        setSelected(null);
        setSelectedHouse({ addressId: addrId, fullAddress: search.get("addr") });
      }
      return;
    }
    if (searchFocusParam && lastHandledFocusRef.current !== searchFocusParam) {
      lastHandledFocusRef.current = searchFocusParam;
      void focusAssetByUid(searchFocusParam);
    }
  }, [
    searchFocusParam,
    searchIsolateParam,
    searchSewerTraceParam,
    searchAddressIdParam,
    search,
    setSearch,
    focusAssetByUid,
    runIsolationForAsset,
    runSewerTraceForAsset,
  ]);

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

  // ?area=<code> - fit the map to the matching service area's bounds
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
    map.fitBounds(bbox, {
      padding: 40,
      duration: prefersReducedMotion() ? 0 : 600,
      maxZoom: 16,
    });
    setAreaKindsVisible((prev) => {
      if (prev.has(feature.properties.area_kind)) return prev;
      const next = new Set(prev);
      next.add(feature.properties.area_kind);
      return next;
    });
    // Drop ?area from the URL - it served its purpose. Center/zoom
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
  // Skip the first run - the map was already created with this style
  // (see init effect) so calling setStyle here would just kick off a
  // rebuild over the in-flight initial load.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (appliedBasemap.current === basemap) return;
    appliedBasemap.current = basemap;
    highlightedAddressIdRef.current = null;
    highlightedStreetIdRef.current = null;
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
      // Operational overlay sources - cluster WOs and SRs at district zoom so
      // hundreds of pins collapse into clean proportional cluster circles
      // instead of visual confetti, expanding smoothly as the operator zooms in.
      map.addSource("op-wos", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        cluster: true,
        clusterMaxZoom: 14,
        clusterRadius: 44,
        clusterProperties: {
          emergency_count: ["+", ["case", ["==", ["get", "priority"], "emergency"], 1, 0]],
        },
      });
      map.addSource("op-srs", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        cluster: true,
        clusterMaxZoom: 14,
        clusterRadius: 50,
        clusterProperties: {
          emergency_count: ["+", ["case", ["==", ["get", "priority"], "emergency"], 1, 0]],
        },
      });
      map.addSource("op-hydrants", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addSource("op-areas", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addSource("isolation-overlay", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addSource("sewer-trace-overlay", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addSource("location-pin", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addSource("timmins-streets", {
        type: "vector",
        tiles: [`${window.location.origin}/api/v1/tiles/streets/{z}/{x}/{y}.pbf`],
        minzoom: 11,
        maxzoom: 16,
        promoteId: "id",
      });
      map.addSource("timmins-services", {
        type: "vector",
        tiles: [`${window.location.origin}/api/v1/tiles/services/{z}/{x}/{y}.pbf`],
        minzoom: 15,
        maxzoom: 17,
        promoteId: "id",
      });
      map.addSource("assets", {
        type: "vector",
        tiles: [`${window.location.origin}/api/v1/tiles/assets/{z}/{x}/{y}.pbf`],
        minzoom: 0,
        maxzoom: 16,
        promoteId: "asset_uid",
      });

      // Service area polygons render BEFORE streets and utility assets.
      map.addLayer({
        id: "op-areas-fill",
        type: "fill",
        source: "op-areas",
        paint: {
          "fill-color": ["coalesce", ["get", "color"], "#475569"],
          "fill-opacity": 0.1,
        },
      });
      map.addLayer({
        id: "op-areas-line",
        type: "line",
        source: "op-areas",
        paint: {
          "line-color": ["coalesce", ["get", "color"], "#475569"],
          "line-width": 1.5,
          "line-dasharray": [3, 2],
        },
      });

      // Dark-console street network (ORN MVT) beneath utility assets:
      // quiet slate-800/slate-700 road hierarchy so water/sewer/storm assets
      // and NFPA 291 ratings carry contrast; signal cyan (#67e8f9) highlight
      // appears ONLY when feature-state `selected` is true.
      map.addLayer({
        id: "timmins-streets-casing",
        type: "line",
        source: "timmins-streets",
        "source-layer": "streets",
        minzoom: 11,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#020617",
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            11,
            2,
            14,
            [
              "match",
              ["get", "road_class"],
              "Arterial",
              5.5,
              "Expressway / Highway",
              6.5,
              "Collector",
              4.5,
              3,
            ],
            17,
            [
              "match",
              ["get", "road_class"],
              "Arterial",
              9,
              "Expressway / Highway",
              10,
              "Collector",
              7,
              5,
            ],
          ],
          "line-opacity": 0.6,
        },
      });
      map.addLayer({
        id: "timmins-streets-lines",
        type: "line",
        source: "timmins-streets",
        "source-layer": "streets",
        minzoom: 11,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": [
            "case",
            ["boolean", ["feature-state", "selected"], false],
            TONE_HEX.signal,
            [
              "match",
              ["get", "road_class"],
              "Expressway / Highway",
              "#475569",
              "Arterial",
              "#334155",
              "Collector",
              "#334155",
              "#1e293b",
            ],
          ],
          "line-width": [
            "case",
            ["boolean", ["feature-state", "selected"], false],
            4.5,
            [
              "interpolate",
              ["linear"],
              ["zoom"],
              11,
              1,
              14,
              [
                "match",
                ["get", "road_class"],
                "Arterial",
                3,
                "Expressway / Highway",
                3.5,
                "Collector",
                2.25,
                1.4,
              ],
              17,
              [
                "match",
                ["get", "road_class"],
                "Arterial",
                5.5,
                "Expressway / Highway",
                6,
                "Collector",
                4,
                2.5,
              ],
            ],
          ],
          "line-opacity": ["case", ["boolean", ["feature-state", "selected"], false], 0.95, 0.85],
        },
      });
      // Register custom Retina hydrant & valve icons before adding asset/isolation layers.
      registerAssetMapIcons(map);
      // Street-level per-house water/sewer laterals, curb stops/cleanouts, and
      // civic address points (minzoom 15) beneath utility mains & operational pins.
      for (const spec of buildTimminsServiceLayerSpecs()) {
        map.addLayer(spec);
      }
      for (const layer of layers) {
        for (const spec of buildAssetLayerSpecs(layer)) {
          map.addLayer(spec);
        }
      }

      // Operational overlay layers - clustered at low zoom, individual priority-colored
      // pins as you zoom in. No external glyphs needed (CSP & offline safe):
      // hover tooltip shows exact counts and click zooms straight into the cluster.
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
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 3.5, 14, 5.5, 17, 7.5],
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
          "circle-stroke-width": 1.25,
          "circle-stroke-color": "#020617",
        },
      });

      // Clustered SRs - translucent amber halo + crisp core (crimson ring if any emergency inside)
      map.addLayer({
        id: "op-srs-clusters-halo",
        type: "circle",
        source: "op-srs",
        filter: ["has", "point_count"],
        paint: {
          "circle-radius": ["step", ["get", "point_count"], 15, 10, 21, 50, 28],
          "circle-color": [
            "case",
            [">", ["get", "emergency_count"], 0],
            "rgba(251, 113, 133, 0.22)",
            "rgba(245, 158, 11, 0.20)",
          ],
        },
      });
      map.addLayer({
        id: "op-srs-clusters",
        type: "circle",
        source: "op-srs",
        filter: ["has", "point_count"],
        paint: {
          "circle-radius": ["step", ["get", "point_count"], 9, 10, 12, 50, 16],
          "circle-color": "rgba(15, 23, 42, 0.92)",
          "circle-stroke-width": 2.25,
          "circle-stroke-color": [
            "case",
            [">", ["get", "emergency_count"], 0],
            TONE_HEX.danger,
            TONE_HEX.warn,
          ],
        },
      });
      map.addLayer({
        id: "op-srs-layer",
        type: "circle",
        source: "op-srs",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 4.5, 15, 6.5],
          "circle-color": priorityColor,
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#020617",
        },
      });

      // Clustered WOs - translucent cyan halo + crisp ringed badge
      map.addLayer({
        id: "op-wos-clusters-halo",
        type: "circle",
        source: "op-wos",
        filter: ["has", "point_count"],
        paint: {
          "circle-radius": ["step", ["get", "point_count"], 16, 10, 22, 30, 28],
          "circle-color": [
            "case",
            [">", ["get", "emergency_count"], 0],
            "rgba(251, 113, 133, 0.26)",
            "rgba(103, 232, 249, 0.20)",
          ],
        },
      });
      map.addLayer({
        id: "op-wos-clusters",
        type: "circle",
        source: "op-wos",
        filter: ["has", "point_count"],
        paint: {
          "circle-radius": ["step", ["get", "point_count"], 10, 10, 13, 30, 16],
          "circle-color": "#0f172a",
          "circle-stroke-width": 2.75,
          "circle-stroke-color": [
            "case",
            [">", ["get", "emergency_count"], 0],
            TONE_HEX.danger,
            TONE_HEX.signal,
          ],
        },
      });
      map.addLayer({
        id: "op-wos-layer",
        type: "circle",
        source: "op-wos",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 5.5, 15, 7.5],
          "circle-color": "#0f172a",
          "circle-stroke-width": 2.5,
          "circle-stroke-color": priorityColor,
        },
      });

      // Live valve isolation highlight layers (FIG. 01 fidelity) - rendered on top
      // of everything when an operator traces shutoff valves for a water asset.
      map.addLayer({
        id: "isolation-affected-laterals",
        type: "line",
        source: "isolation-overlay",
        filter: ["==", ["get", "role"], "lateral"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": [
            "case",
            ["==", ["get", "is_critical_facility"], true],
            "#f59e0b",
            "#f43f5e",
          ],
          "line-width": ["case", ["==", ["get", "is_critical_facility"], true], 2.5, 1.8],
          "line-opacity": 0.9,
        },
      });
      map.addLayer({
        id: "isolation-affected-lines-halo",
        type: "line",
        source: "isolation-overlay",
        filter: [
          "all",
          ["==", ["geometry-type"], "LineString"],
          ["in", ["get", "role"], ["literal", ["main", "target"]]],
        ],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#f43f5e",
          "line-width": 11,
          "line-opacity": 0.22,
        },
      });
      map.addLayer({
        id: "isolation-affected-lines",
        type: "line",
        source: "isolation-overlay",
        filter: [
          "all",
          ["==", ["geometry-type"], "LineString"],
          ["in", ["get", "role"], ["literal", ["main", "other"]]],
        ],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#f43f5e",
          "line-width": 4.5,
          "line-opacity": 0.95,
        },
      });
      map.addLayer({
        id: "isolation-target-line",
        type: "line",
        source: "isolation-overlay",
        filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "role"], "target"]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#fb7185",
          "line-width": 5.5,
          "line-opacity": 1,
        },
      });
      map.addLayer({
        id: "isolation-affected-buildings",
        type: "circle",
        source: "isolation-overlay",
        filter: [
          "all",
          ["==", ["get", "role"], "affected_building"],
          ["!=", ["get", "is_critical_facility"], true],
        ],
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 3, 16, 4.8, 18, 6],
          "circle-color": "#f43f5e",
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#020617",
        },
      });
      map.addLayer({
        id: "isolation-critical-facilities-halo",
        type: "circle",
        source: "isolation-overlay",
        filter: [
          "all",
          ["==", ["get", "role"], "affected_building"],
          ["==", ["get", "is_critical_facility"], true],
        ],
        paint: {
          "circle-radius": 14,
          "circle-color": "rgba(245, 158, 11, 0.22)",
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#f59e0b",
        },
      });
      map.addLayer({
        id: "isolation-critical-facilities",
        type: "circle",
        source: "isolation-overlay",
        filter: [
          "all",
          ["==", ["get", "role"], "affected_building"],
          ["==", ["get", "is_critical_facility"], true],
        ],
        paint: {
          "circle-radius": 6.5,
          "circle-color": "#451a03",
          "circle-stroke-width": 2.5,
          "circle-stroke-color": "#f59e0b",
        },
      });
      map.addLayer({
        id: "isolation-target-halo",
        type: "circle",
        source: "isolation-overlay",
        filter: ["all", ["==", ["get", "role"], "target"], ["==", ["geometry-type"], "Point"]],
        paint: {
          "circle-radius": 16,
          "circle-color": "rgba(251, 113, 133, 0.25)",
          "circle-stroke-width": 2.5,
          "circle-stroke-color": "#fb7185",
        },
      });
      map.addLayer({
        id: "isolation-hydrants-halo",
        type: "circle",
        source: "isolation-overlay",
        filter: ["==", ["get", "role"], "hydrant"],
        paint: {
          "circle-radius": 15,
          "circle-color": [
            "case",
            ["==", ["get", "bagged"], true],
            "rgba(244, 63, 94, 0.28)",
            "rgba(245, 158, 11, 0.24)",
          ],
        },
      });
      map.addLayer({
        id: "isolation-hydrants",
        type: "circle",
        source: "isolation-overlay",
        filter: ["==", ["get", "role"], "hydrant"],
        paint: {
          "circle-radius": 10,
          "circle-color": ["case", ["==", ["get", "bagged"], true], "#881337", "#dc2626"],
          "circle-stroke-width": 2.5,
          "circle-stroke-color": ["case", ["==", ["get", "bagged"], true], "#fb7185", "#fecaca"],
        },
      });
      map.addLayer({
        id: "isolation-hydrants-symbol",
        type: "symbol",
        source: "isolation-overlay",
        filter: ["==", ["get", "role"], "hydrant"],
        layout: {
          "icon-image": [
            "case",
            ["==", ["get", "bagged"], true],
            MAP_ICON_IDS.hydrantOos,
            MAP_ICON_IDS.hydrant,
          ],
          "icon-size": 1.05,
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });
      map.addLayer({
        id: "isolation-skipped-valves-halo",
        type: "circle",
        source: "isolation-overlay",
        filter: ["==", ["get", "role"], "skipped_valve"],
        paint: {
          "circle-radius": 19,
          "circle-color": "rgba(245, 158, 11, 0.3)",
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "rgba(245, 158, 11, 0.75)",
        },
      });
      map.addLayer({
        id: "isolation-skipped-valves",
        type: "circle",
        source: "isolation-overlay",
        filter: ["==", ["get", "role"], "skipped_valve"],
        paint: {
          "circle-radius": 11,
          "circle-color": "#451a03",
          "circle-stroke-width": 3,
          "circle-stroke-color": "#f59e0b",
        },
      });
      map.addLayer({
        id: "isolation-skipped-valves-symbol",
        type: "symbol",
        source: "isolation-overlay",
        filter: ["==", ["get", "role"], "skipped_valve"],
        layout: {
          "icon-image": MAP_ICON_IDS.valveSeized,
          "icon-size": 1.15,
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });
      map.addLayer({
        id: "isolation-valves-halo",
        type: "circle",
        source: "isolation-overlay",
        filter: ["==", ["get", "role"], "valve"],
        paint: {
          "circle-radius": 19,
          "circle-color": "rgba(103, 232, 249, 0.28)",
        },
      });
      map.addLayer({
        id: "isolation-valves",
        type: "circle",
        source: "isolation-overlay",
        filter: ["==", ["get", "role"], "valve"],
        paint: {
          "circle-radius": 10.5,
          "circle-color": "#020617",
          "circle-stroke-width": 3.5,
          "circle-stroke-color": TONE_HEX.signal,
        },
      });
      map.addLayer({
        id: "isolation-valves-symbol",
        type: "symbol",
        source: "isolation-overlay",
        filter: ["==", ["get", "role"], "valve"],
        layout: {
          "icon-image": MAP_ICON_IDS.valve,
          "icon-size": 1.12,
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });

      // Sewer clearing map overlay - highlights upstream surcharge-risk mains,
      // target blocked sewer main, CHECK MH (upstream), and SETUP MH (downstream vac/jetter).
      map.addLayer({
        id: "sewer-trace-upstream-mains",
        type: "line",
        source: "sewer-trace-overlay",
        filter: ["all", ["==", ["geometry-type"], "LineString"], ["!=", ["get", "role"], "target"]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#f59e0b",
          "line-width": 4,
          "line-opacity": 0.9,
          "line-dasharray": [2, 1.5],
        },
      });
      map.addLayer({
        id: "sewer-trace-target-line",
        type: "line",
        source: "sewer-trace-overlay",
        filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "role"], "target"]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#fb7185",
          "line-width": 5.5,
          "line-opacity": 0.95,
        },
      });
      map.addLayer({
        id: "sewer-trace-upstream-mhs",
        type: "circle",
        source: "sewer-trace-overlay",
        filter: ["in", ["get", "role"], ["literal", ["upstream_manhole", "downstream_manhole"]]],
        paint: {
          "circle-radius": 6.5,
          "circle-color": "#020617",
          "circle-stroke-width": 2,
          "circle-stroke-color": "#f59e0b",
        },
      });
      map.addLayer({
        id: "sewer-trace-check-mh-halo",
        type: "circle",
        source: "sewer-trace-overlay",
        filter: ["==", ["get", "role"], "check_manhole"],
        paint: {
          "circle-radius": 18,
          "circle-color": "rgba(103, 232, 249, 0.25)",
        },
      });
      map.addLayer({
        id: "sewer-trace-check-mh",
        type: "circle",
        source: "sewer-trace-overlay",
        filter: ["==", ["get", "role"], "check_manhole"],
        paint: {
          "circle-radius": 8.5,
          "circle-color": "#020617",
          "circle-stroke-width": 3.5,
          "circle-stroke-color": TONE_HEX.signal,
        },
      });
      map.addLayer({
        id: "sewer-trace-setup-mh-halo",
        type: "circle",
        source: "sewer-trace-overlay",
        filter: ["==", ["get", "role"], "setup_manhole"],
        paint: {
          "circle-radius": 20,
          "circle-color": "rgba(52, 211, 153, 0.28)",
        },
      });
      map.addLayer({
        id: "sewer-trace-setup-mh",
        type: "circle",
        source: "sewer-trace-overlay",
        filter: ["==", ["get", "role"], "setup_manhole"],
        paint: {
          "circle-radius": 9.5,
          "circle-color": "#020617",
          "circle-stroke-width": 3.5,
          "circle-stroke-color": "#34d399",
        },
      });
      map.addLayer({
        id: "location-pin-halo",
        type: "circle",
        source: "location-pin",
        paint: {
          "circle-radius": 15,
          "circle-color": "rgba(103, 232, 249, 0.22)",
          "circle-stroke-width": 1.5,
          "circle-stroke-color": TONE_HEX.signal,
        },
      });
      map.addLayer({
        id: "location-pin-core",
        type: "circle",
        source: "location-pin",
        paint: {
          "circle-radius": 5,
          "circle-color": TONE_HEX.signal,
          "circle-stroke-width": 2,
          "circle-stroke-color": "#020617",
        },
      });

      // Apply the persisted toggle state to the freshly-added layers.
      for (const l of layers) {
        const vis = visibleClassesRef.current.has(l.class_code) ? "visible" : "none";
        if (map.getLayer(l.id)) {
          map.setLayoutProperty(l.id, "visibility", vis);
        }
        for (const subId of companionAssetLayerIds(l.id)) {
          if (map.getLayer(subId)) {
            map.setLayoutProperty(subId, "visibility", vis);
          }
        }
      }
      const woVis = showWosRef.current ? "visible" : "none";
      const srVis = showSrsRef.current ? "visible" : "none";
      for (const id of ["op-wos-layer", "op-wos-clusters", "op-wos-clusters-halo"]) {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", woVis);
      }
      for (const id of ["op-srs-layer", "op-srs-clusters", "op-srs-clusters-halo"]) {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", srVis);
      }
      map.setLayoutProperty(
        "op-hydrants-layer",
        "visibility",
        showHydrantFlowRef.current ? "visible" : "none",
      );
      const svcVis = showServicesRef.current ? "visible" : "none";
      for (const id of TIMMINS_SERVICES_LAYER_IDS) {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", svcVis);
      }

      // Service-area filter - empty Set means "show no areas" (the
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
      map.off("load", maybeRun);
      map.off("styledata", maybeRun);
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
  }, [tileLayersQuery.data, basemap, mapReadyTick]);

  // Sync layer visibility. `layersAddedTick` ensures this runs once
  // ensureLayers has actually added the layers - without that, this
  // effect could fire before the layer existed and silently skip
  // every iteration via the getLayer guard.
  useEffect(() => {
    const map = mapRef.current;
    const layers = tileLayersQuery.data;
    if (!map || !layers) return;
    for (const layer of layers) {
      const vis = visibleClasses.has(layer.class_code) ? "visible" : "none";
      if (map.getLayer(layer.id)) {
        map.setLayoutProperty(layer.id, "visibility", vis);
      }
      for (const subId of companionAssetLayerIds(layer.id)) {
        if (map.getLayer(subId)) {
          map.setLayoutProperty(subId, "visibility", vis);
        }
      }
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

  // Initialize area visibility - start with everything OFF (less noise);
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
    const woVis = showWos ? "visible" : "none";
    const srVis = showSrs ? "visible" : "none";
    for (const id of ["op-wos-layer", "op-wos-clusters", "op-wos-clusters-halo"]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", woVis);
    }
    for (const id of ["op-srs-layer", "op-srs-clusters", "op-srs-clusters-halo"]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", srVis);
    }
    if (map.getLayer("op-hydrants-layer")) {
      map.setLayoutProperty(
        "op-hydrants-layer",
        "visibility",
        showHydrantFlow ? "visible" : "none",
      );
    }
    const svcVis = showServices ? "visible" : "none";
    for (const id of TIMMINS_SERVICES_LAYER_IDS) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", svcVis);
    }
  }, [
    showWos,
    showSrs,
    showHydrantFlow,
    showServices,
    tileLayersQuery.data,
    basemap,
    layersAddedTick,
  ]);

  // Sync live isolation overlay GeoJSON whenever the trace updates (or basemap reloads).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const fc = buildIsolationOverlayCollection(isolationTrace, baggedHydrantUids);
    const apply = () => {
      (map.getSource("isolation-overlay") as maplibregl.GeoJSONSource | undefined)?.setData(fc);
    };
    if (map.isStyleLoaded() && map.getSource("isolation-overlay")) {
      apply();
      return;
    }
    map.once("idle", apply);
    return () => {
      map.off("idle", apply);
    };
  }, [isolationTrace, baggedHydrantUids, basemap, layersAddedTick]);

  // Sync live sewer clearing overlay GeoJSON whenever the trace updates (or basemap reloads).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const fc = sewerTraceToFeatureCollection(sewerTrace);
    const apply = () => {
      (map.getSource("sewer-trace-overlay") as maplibregl.GeoJSONSource | undefined)?.setData(fc);
    };
    if (map.isStyleLoaded() && map.getSource("sewer-trace-overlay")) {
      apply();
      return;
    }
    map.once("idle", apply);
    return () => {
      map.off("idle", apply);
    };
  }, [sewerTrace, basemap, layersAddedTick]);

  // Sync selected Timmins house feature-state highlight on `timmins-services` addresses.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      if (!map.getSource("timmins-services")) return;
      if (highlightedAddressIdRef.current !== null) {
        try {
          map.setFeatureState(
            {
              source: "timmins-services",
              sourceLayer: "addresses",
              id: highlightedAddressIdRef.current,
            },
            { selected: false },
          );
        } catch {
          // Tile may not be loaded.
        }
        highlightedAddressIdRef.current = null;
      }
      if (selectedHouse?.addressId) {
        try {
          map.setFeatureState(
            {
              source: "timmins-services",
              sourceLayer: "addresses",
              id: selectedHouse.addressId,
            },
            { selected: true },
          );
          highlightedAddressIdRef.current = selectedHouse.addressId;
        } catch {
          // Tile may not be loaded yet.
        }
      }
    };
    if (map.isStyleLoaded() && map.getSource("timmins-services")) {
      apply();
      return;
    }
    map.once("idle", apply);
    return () => {
      map.off("idle", apply);
    };
  }, [selectedHouse, basemap, layersAddedTick]);

  // Sync location pin GeoJSON + selected street feature-state highlight.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const src = map.getSource("location-pin") as maplibregl.GeoJSONSource | undefined;
      if (src) {
        src.setData(
          locationPin
            ? {
                type: "FeatureCollection",
                features: [
                  {
                    type: "Feature",
                    geometry: {
                      type: "Point",
                      coordinates: [locationPin.lng, locationPin.lat],
                    },
                    properties: { label: locationPin.label },
                  },
                ],
              }
            : { type: "FeatureCollection", features: [] },
        );
      }
      if (map.getSource("timmins-streets")) {
        if (highlightedStreetIdRef.current !== null) {
          try {
            map.setFeatureState(
              {
                source: "timmins-streets",
                sourceLayer: "streets",
                id: highlightedStreetIdRef.current,
              },
              { selected: false },
            );
          } catch {
            // Source tile may not be loaded yet.
          }
          highlightedStreetIdRef.current = null;
        }
        if (locationPin?.streetId != null) {
          try {
            map.setFeatureState(
              {
                source: "timmins-streets",
                sourceLayer: "streets",
                id: locationPin.streetId,
              },
              { selected: true },
            );
            highlightedStreetIdRef.current = locationPin.streetId;
          } catch {
            // Source tile may not be loaded yet.
          }
        }
      }
    };
    if (map.isStyleLoaded() && map.getSource("location-pin")) {
      apply();
      return;
    }
    map.once("idle", apply);
    return () => {
      map.off("idle", apply);
    };
  }, [locationPin, basemap, layersAddedTick]);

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

      // Check cluster circles first - clicking a cluster smoothly expands it.
      const clusterLayers = ["op-wos-clusters", "op-srs-clusters"].filter((id) => map.getLayer(id));
      const clusterHits = clusterLayers.length
        ? map.queryRenderedFeatures(e.point, { layers: clusterLayers })
        : [];
      if (clusterHits.length > 0) {
        const hit = clusterHits[0];
        const clusterId = Number(hit.properties?.cluster_id);
        const sourceId = hit.layer.id === "op-wos-clusters" ? "op-wos" : "op-srs";
        const src = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined;
        const coords =
          hit.geometry.type === "Point"
            ? (hit.geometry.coordinates as [number, number])
            : [e.lngLat.lng, e.lngLat.lat];
        if (src && Number.isFinite(clusterId)) {
          const duration = prefersReducedMotion() ? 0 : 350;
          void src
            .getClusterExpansionZoom(clusterId)
            .then((zoom) => {
              if (mapRef.current !== map) return;
              map.easeTo({
                center: coords as [number, number],
                zoom: Math.min(18, Math.max(zoom, map.getZoom() + 1.5)),
                duration,
              });
            })
            .catch(() => {
              if (mapRef.current !== map) return;
              map.easeTo({
                center: coords as [number, number],
                zoom: Math.min(18, map.getZoom() + 2),
                duration,
              });
            });
        }
        setContextMenu(null);
        return;
      }

      // First look for WO/SR pins - they're drawn on top and almost
      // always what the operator means to click.
      const opLayers = ["op-wos-layer", "op-srs-layer"].filter((id) => map.getLayer(id));
      const opFeatures = opLayers.length
        ? map.queryRenderedFeatures(e.point, { layers: opLayers })
        : [];
      if (opFeatures.length > 0) {
        const f = opFeatures[0];
        const props = (f.properties ?? {}) as Record<string, unknown>;
        const kind = String(props.kind ?? "");
        setSelectedHouse(null);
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
      // Next look for utility assets (mains, valves, hydrants, manholes, etc.).
      const features = map.queryRenderedFeatures(e.point, {
        filter: ["has", "asset_uid"],
      });
      if (features.length > 0) {
        const f = features[0];
        const props = f.properties ?? {};
        setSelectedHouse(null);
        setSelected({
          kind: "asset",
          asset_uid: String(props.asset_uid),
          class_code: String(props.class_code ?? ""),
          domain: String(props.domain ?? ""),
          status: String(props.status ?? ""),
          condition: props.condition !== undefined ? Number(props.condition) : null,
        });
        setContextMenu(null);
        return;
      }
      // Next check selectable Timmins houses, curb stops/cleanouts, and service laterals.
      const svcLayers = TIMMINS_SERVICES_LAYER_IDS.filter((id) => map.getLayer(id));
      const svcFeatures = svcLayers.length
        ? map.queryRenderedFeatures(e.point, { layers: svcLayers })
        : [];
      if (svcFeatures.length > 0) {
        const f = svcFeatures[0];
        const props = (f.properties ?? {}) as Record<string, unknown>;
        const isAddrLayer = f.layer.id === "timmins-addresses-points";
        const rawAddrId = isAddrLayer ? (f.id ?? props.id) : props.address_id;
        const addrId = Number(rawAddrId);
        if (Number.isFinite(addrId) && addrId > 0) {
          setSelected(null);
          setLocationPin(null);
          setSelectedHouse({
            addressId: addrId,
            fullAddress: props.full_address ? String(props.full_address) : null,
          });
          setContextMenu(null);
          return;
        }
      }
      // Empty canvas click: reverse-geocode against Timmins GIS.
      setSelected(null);
      setSelectedHouse(null);
      const clickLng = e.lngLat.lng;
      const clickLat = e.lngLat.lat;
      const reqId = ++reverseReqIdRef.current;
      void gisReverse(clickLat, clickLng)
        .then((hit) => {
          if (reverseReqIdRef.current !== reqId || mapRef.current !== map) return;
          if (!hit) {
            setLocationPin(null);
            return;
          }
          const meta = [hit.community, hit.postal_code, `${Math.round(hit.dist_m)}m`]
            .filter(Boolean)
            .join(" · ");
          setLocationPin({
            label: hit.full_address,
            subtitle: meta,
            lng: clickLng,
            lat: clickLat,
            streetId: hit.kind === "street" ? hit.id : null,
          });
        })
        .catch(() => {
          // Non-blocking: ignore transient reverse-geocode misses.
        });
      setContextMenu(null);
    };
    const onContext = (e: MapMouseEvent) => {
      e.preventDefault();
      const assetHits = map.queryRenderedFeatures(e.point, {
        filter: ["has", "asset_uid"],
      });
      let targetAsset: ContextMenuAssetTarget | null = null;
      if (assetHits.length > 0) {
        const props = assetHits[0].properties ?? {};
        const uid = String(props.asset_uid ?? "");
        if (uid) {
          targetAsset = {
            asset_uid: uid,
            class_code: String(props.class_code ?? ""),
            domain: String(props.domain ?? ""),
            status: props.status ? String(props.status) : undefined,
          };
        }
      }
      setContextMenu({
        pixel: [e.point.x, e.point.y],
        coords: [e.lngLat.lng, e.lngLat.lat],
        targetAsset,
      });
    };
    map.on("click", onClick);
    map.on("contextmenu", onContext);
    // Pointer cursor + cluster count tooltip on hover (no external glyph server needed).
    const clusterPopup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 14,
    });
    const onOpEnter = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const onOpLeave = () => {
      map.getCanvas().style.cursor = "";
    };
    const onClusterEnter =
      (label: string) => (e: MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] }) => {
        map.getCanvas().style.cursor = "pointer";
        const f = e.features?.[0];
        if (!f || f.geometry.type !== "Point") return;
        const count = Number(f.properties?.point_count ?? 0);
        const emergencies = Number(f.properties?.emergency_count ?? 0);
        const coords = f.geometry.coordinates as [number, number];
        const text =
          emergencies > 0
            ? `${count} ${label} (${emergencies} emergency) · click to zoom`
            : `${count} ${label} · click to zoom`;
        clusterPopup.setLngLat(coords).setText(text).addTo(map);
      };
    const onClusterLeave = () => {
      map.getCanvas().style.cursor = "";
      clusterPopup.remove();
    };
    const onWoClusterEnter = onClusterEnter("open work orders");
    const onSrClusterEnter = onClusterEnter("active service requests");
    const onIsolationValveEnter = (
      e: MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] },
    ) => {
      map.getCanvas().style.cursor = "pointer";
      const f = e.features?.[0];
      if (!f || f.geometry.type !== "Point") return;
      const uid = String(f.properties?.asset_uid ?? "");
      const turns =
        f.properties?.turns_to_close !== undefined && f.properties?.turns_to_close !== null
          ? ` (${Number(f.properties.turns_to_close)} turns)`
          : "";
      const diam = f.properties?.diameter_mm ? ` · ${f.properties.diameter_mm}mm` : "";
      const dist =
        f.properties?.distance_m !== undefined && f.properties?.distance_m !== null
          ? ` · ${Math.round(Number(f.properties.distance_m))}m`
          : "";
      clusterPopup
        .setLngLat(f.geometry.coordinates as [number, number])
        .setText(`SHUT VALVE · ${uid}${turns}${diam}${dist}`)
        .addTo(map);
    };
    const onSkippedValveEnter = (
      e: MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] },
    ) => {
      map.getCanvas().style.cursor = "pointer";
      const f = e.features?.[0];
      if (!f || f.geometry.type !== "Point") return;
      const uid = String(f.properties?.asset_uid ?? "");
      const reason = f.properties?.inoperable_reason
        ? ` · ${String(f.properties.inoperable_reason)}`
        : "";
      clusterPopup
        .setLngLat(f.geometry.coordinates as [number, number])
        .setText(`SEIZED / BYPASSED VALVE · ${uid}${reason}`)
        .addTo(map);
    };
    const onIsolationHydrantEnter = (
      e: MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] },
    ) => {
      map.getCanvas().style.cursor = "pointer";
      const f = e.features?.[0];
      if (!f || f.geometry.type !== "Point") return;
      const uid = String(f.properties?.asset_uid ?? "");
      const bagged = f.properties?.bagged === true || f.properties?.bagged === "true";
      const addr = f.properties?.address_cached ? ` · ${String(f.properties.address_cached)}` : "";
      clusterPopup
        .setLngLat(f.geometry.coordinates as [number, number])
        .setText(`${bagged ? "BAGGED OOS HYDRANT" : "OOS HYDRANT"} · ${uid}${addr}`)
        .addTo(map);
    };
    const onIsolationBuildingEnter = (
      e: MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] },
    ) => {
      map.getCanvas().style.cursor = "pointer";
      const f = e.features?.[0];
      if (!f || f.geometry.type !== "Point") return;
      const addr = String(f.properties?.full_address ?? "");
      const isCrit =
        f.properties?.is_critical_facility === true ||
        f.properties?.is_critical_facility === "true";
      const critType = f.properties?.critical_facility_type
        ? String(f.properties.critical_facility_type).replace(/_/g, " ").toUpperCase()
        : "CRITICAL FACILITY";
      const units = Number(f.properties?.unit_count ?? 1);
      const occ = Number(f.properties?.estimated_occupants ?? 0);
      const prefix = isCrit ? `CRITICAL (${critType})` : "AFFECTED";
      clusterPopup
        .setLngLat(f.geometry.coordinates as [number, number])
        .setText(`${prefix} · ${addr} (${units}u · ~${occ}p)`)
        .addTo(map);
    };
    const onSewerMhEnter =
      (prefix: string) => (e: MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] }) => {
        map.getCanvas().style.cursor = "pointer";
        const f = e.features?.[0];
        if (!f || f.geometry.type !== "Point") return;
        const uid = String(f.properties?.asset_uid ?? "");
        const tie = f.properties?.tie_notes ? ` · ${String(f.properties.tie_notes)}` : "";
        clusterPopup
          .setLngLat(f.geometry.coordinates as [number, number])
          .setText(`${prefix} · ${uid}${tie}`)
          .addTo(map);
      };
    const onSetupMhEnter = onSewerMhEnter("SETUP MH (VAC/JETTER)");
    const onCheckMhEnter = onSewerMhEnter("CHECK MH (UPSTREAM)");

    map.on("mouseenter", "op-wos-layer", onOpEnter);
    map.on("mouseleave", "op-wos-layer", onOpLeave);
    map.on("mouseenter", "op-srs-layer", onOpEnter);
    map.on("mouseleave", "op-srs-layer", onOpLeave);
    for (const id of TIMMINS_SERVICES_LAYER_IDS) {
      map.on("mouseenter", id, onOpEnter);
      map.on("mouseleave", id, onOpLeave);
    }
    map.on("mouseenter", "op-wos-clusters", onWoClusterEnter);
    map.on("mouseleave", "op-wos-clusters", onClusterLeave);
    map.on("mouseenter", "op-srs-clusters", onSrClusterEnter);
    map.on("mouseleave", "op-srs-clusters", onClusterLeave);
    map.on("mouseenter", "isolation-valves", onIsolationValveEnter);
    map.on("mouseleave", "isolation-valves", onClusterLeave);
    map.on("mouseenter", "isolation-skipped-valves", onSkippedValveEnter);
    map.on("mouseleave", "isolation-skipped-valves", onClusterLeave);
    map.on("mouseenter", "isolation-hydrants", onIsolationHydrantEnter);
    map.on("mouseleave", "isolation-hydrants", onClusterLeave);
    map.on("mouseenter", "isolation-affected-buildings", onIsolationBuildingEnter);
    map.on("mouseleave", "isolation-affected-buildings", onClusterLeave);
    map.on("mouseenter", "isolation-critical-facilities", onIsolationBuildingEnter);
    map.on("mouseleave", "isolation-critical-facilities", onClusterLeave);
    map.on("mouseenter", "sewer-trace-setup-mh", onSetupMhEnter);
    map.on("mouseleave", "sewer-trace-setup-mh", onClusterLeave);
    map.on("mouseenter", "sewer-trace-check-mh", onCheckMhEnter);
    map.on("mouseleave", "sewer-trace-check-mh", onClusterLeave);
    return () => {
      clusterPopup.remove();
      map.off("click", onClick);
      map.off("contextmenu", onContext);
      map.off("mouseenter", "op-wos-layer", onOpEnter);
      map.off("mouseleave", "op-wos-layer", onOpLeave);
      map.off("mouseenter", "op-srs-layer", onOpEnter);
      map.off("mouseleave", "op-srs-layer", onOpLeave);
      for (const id of TIMMINS_SERVICES_LAYER_IDS) {
        map.off("mouseenter", id, onOpEnter);
        map.off("mouseleave", id, onOpLeave);
      }
      map.off("mouseenter", "op-wos-clusters", onWoClusterEnter);
      map.off("mouseleave", "op-wos-clusters", onClusterLeave);
      map.off("mouseenter", "op-srs-clusters", onSrClusterEnter);
      map.off("mouseleave", "op-srs-clusters", onClusterLeave);
      map.off("mouseenter", "isolation-valves", onIsolationValveEnter);
      map.off("mouseleave", "isolation-valves", onClusterLeave);
      map.off("mouseenter", "isolation-skipped-valves", onSkippedValveEnter);
      map.off("mouseleave", "isolation-skipped-valves", onClusterLeave);
      map.off("mouseenter", "isolation-hydrants", onIsolationHydrantEnter);
      map.off("mouseleave", "isolation-hydrants", onClusterLeave);
      map.off("mouseenter", "isolation-affected-buildings", onIsolationBuildingEnter);
      map.off("mouseleave", "isolation-affected-buildings", onClusterLeave);
      map.off("mouseenter", "isolation-critical-facilities", onIsolationBuildingEnter);
      map.off("mouseleave", "isolation-critical-facilities", onClusterLeave);
      map.off("mouseenter", "sewer-trace-setup-mh", onSetupMhEnter);
      map.off("mouseleave", "sewer-trace-setup-mh", onClusterLeave);
      map.off("mouseenter", "sewer-trace-check-mh", onCheckMhEnter);
      map.off("mouseleave", "sewer-trace-check-mh", onClusterLeave);
    };
  }, [mapReadyTick]);

  function flyToHit(hit: MapSearchHit) {
    const map = mapRef.current;
    if (!map) return;
    const targetZoom =
      hit.kind === "address"
        ? Math.max(map.getZoom(), 17)
        : hit.kind === "street"
          ? Math.max(map.getZoom(), 15)
          : Math.max(map.getZoom(), 16);
    if (prefersReducedMotion()) {
      map.jumpTo({ center: [hit.lon, hit.lat], zoom: targetZoom });
    } else {
      map.flyTo({ center: [hit.lon, hit.lat], zoom: targetZoom });
    }
    if (hit.kind === "address" || hit.kind === "street") {
      setSelected(null);
      if (hit.kind === "address" && hit.address_id) {
        setLocationPin(null);
        setSelectedHouse({ addressId: hit.address_id, fullAddress: hit.uid });
      } else {
        setSelectedHouse(null);
        setLocationPin({
          label: hit.uid,
          subtitle: hit.label,
          lng: hit.lon,
          lat: hit.lat,
          streetId: hit.street_id ?? null,
        });
      }
      return;
    }
    setSelectedHouse(null);
    setLocationPin(null);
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

  function applyPreset(preset: MapPresetId) {
    const layers = tileLayersQuery.data ?? [];
    const cfg = getPresetConfig(preset, layers);
    setVisibleClasses(cfg.visibleClasses);
    setShowWos(cfg.showWos);
    setShowSrs(cfg.showSrs);
    setShowHydrantFlow(cfg.showHydrantFlow);
  }

  const activePreset = detectActivePreset(
    tileLayersQuery.data ?? [],
    visibleClasses,
    showWos,
    showSrs,
  );

  function clearIsolation() {
    setIsolationTrace(null);
    setIsolationError(null);
    setDispatchedIsolationWo(null);
    setDispatchedIsolationWoDetail(null);
    setBypassValveIds([]);
    setBaggedHydrantUids(new Set());
    setLocateModalOpen(false);
  }

  function clearSewerTrace() {
    setSewerTrace(null);
    setSewerError(null);
    setDispatchedSewerWo(null);
  }

  function focusOroAsset(asset: OroAssetSummary) {
    const map = mapRef.current;
    const pt = representativePoint(asset.geometry);
    if (map && pt) {
      if (prefersReducedMotion()) {
        map.jumpTo({ center: pt, zoom: Math.max(map.getZoom(), 17) });
      } else {
        map.flyTo({ center: pt, zoom: Math.max(map.getZoom(), 17), duration: 400 });
      }
    }
  }

  async function handleDispatchIsolation(trace: OroIsolationTraceResponse) {
    setIsolationDispatching(true);
    try {
      const res = await dispatchIsolationWorkOrder(trace.target.asset_uid, {
        spatial_fallback: trace.mode === "spatial_fallback",
        radius_m: trace.radius_m ?? isolationRadiusM,
        priority: "emergency",
        bypass_valve_ids: bypassValveIds.length > 0 ? bypassValveIds : undefined,
      });
      setDispatchedIsolationWo(res.work_order.wo_number);
      setDispatchedIsolationWoDetail(res.work_order);
      await queryClient.invalidateQueries({ queryKey: ["map-overlays"] });
      showToast({
        tone: "success",
        message: `Dispatched ${res.work_order.wo_number} for ${trace.target.asset_uid}.`,
      });
    } catch (err) {
      showToast({ tone: "danger", message: translateApiError(err) });
    } finally {
      setIsolationDispatching(false);
    }
  }

  const handleToggleBypassValve = useCallback(
    (valveId: number) => {
      if (!isolationTrace) return;
      const nextBypass = bypassValveIds.includes(valveId)
        ? bypassValveIds.filter((id) => id !== valveId)
        : [...bypassValveIds, valveId];
      void runIsolationForAsset(
        isolationTrace.target.asset_uid,
        isolationTrace.radius_m ?? isolationRadiusM,
        nextBypass,
      );
    },
    [isolationTrace, bypassValveIds, isolationRadiusM, runIsolationForAsset],
  );

  const handleOroBagHydrant = useCallback(
    async (hydrant: OroAssetSummary) => {
      setBaggingHydrantUid(hydrant.asset_uid);
      try {
        await bagHydrant(hydrant.asset_uid, {
          reason: `Out of service - main break isolation (${isolationTrace?.target.asset_uid ?? "watermain"})`,
          fire_dept_notified: true,
          fire_dept_notified_at: new Date().toISOString(),
        });
        setBaggedHydrantUids((prev) => {
          const next = new Set(prev);
          next.add(hydrant.asset_uid);
          return next;
        });
        setIsolationTrace((prev) =>
          prev
            ? {
                ...prev,
                affected_hydrants: prev.affected_hydrants.map((h) =>
                  h.asset_uid === hydrant.asset_uid
                    ? { ...h, bagged: true, status: "out_of_service" }
                    : h,
                ),
              }
            : prev,
        );
        refreshAssetTiles();
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["map-asset-detail", hydrant.asset_uid] }),
          queryClient.invalidateQueries({ queryKey: ["map-overlays"] }),
        ]);
        showToast({
          tone: "warning",
          message: `${hydrant.asset_uid} bagged out of service (Fire Dept notified).`,
          action: {
            label: "Undo",
            onClick: () => {
              void unbagHydrant(hydrant.asset_uid, {
                fire_dept_notified: true,
                fire_dept_return_notified_at: new Date().toISOString(),
              })
                .then(() => {
                  setBaggedHydrantUids((prev) => {
                    const next = new Set(prev);
                    next.delete(hydrant.asset_uid);
                    return next;
                  });
                  setIsolationTrace((prev) =>
                    prev
                      ? {
                          ...prev,
                          affected_hydrants: prev.affected_hydrants.map((h) =>
                            h.asset_uid === hydrant.asset_uid
                              ? { ...h, bagged: false, status: "active" }
                              : h,
                          ),
                        }
                      : prev,
                  );
                  refreshAssetTiles();
                  void queryClient.invalidateQueries({
                    queryKey: ["map-asset-detail", hydrant.asset_uid],
                  });
                  void queryClient.invalidateQueries({ queryKey: ["map-overlays"] });
                })
                .catch((err) => showToast({ tone: "danger", message: translateApiError(err) }));
            },
          },
        });
      } catch (err) {
        showToast({ tone: "danger", message: translateApiError(err) });
      } finally {
        setBaggingHydrantUid(null);
      }
    },
    [isolationTrace?.target.asset_uid, queryClient],
  );

  const handleOroBagAllHydrants = useCallback(
    async (hydrants: OroAssetSummary[]) => {
      if (hydrants.length === 0) return;
      const baggedNow: string[] = [];
      try {
        for (const hydrant of hydrants) {
          setBaggingHydrantUid(hydrant.asset_uid);
          await bagHydrant(hydrant.asset_uid, {
            reason: `Out of service - main break isolation (${isolationTrace?.target.asset_uid ?? "watermain"})`,
            fire_dept_notified: true,
            fire_dept_notified_at: new Date().toISOString(),
          });
          baggedNow.push(hydrant.asset_uid);
        }
        if (baggedNow.length > 0) {
          const baggedNowSet = new Set(baggedNow);
          setBaggedHydrantUids((prev) => {
            const next = new Set(prev);
            for (const uid of baggedNow) next.add(uid);
            return next;
          });
          setIsolationTrace((prev) =>
            prev
              ? {
                  ...prev,
                  affected_hydrants: prev.affected_hydrants.map((h) =>
                    baggedNowSet.has(h.asset_uid)
                      ? { ...h, bagged: true, status: "out_of_service" }
                      : h,
                  ),
                }
              : prev,
          );
          refreshAssetTiles();
          await queryClient.invalidateQueries({ queryKey: ["map-overlays"] });
          showToast({
            tone: "warning",
            message: `Bagged ${baggedNow.length} OOS hydrant${baggedNow.length === 1 ? "" : "s"} (Fire Dept notified).`,
          });
        }
      } catch (err) {
        showToast({ tone: "danger", message: translateApiError(err) });
      } finally {
        setBaggingHydrantUid(null);
      }
    },
    [isolationTrace?.target.asset_uid, queryClient],
  );

  const oroImpactActions = useMemo(
    () => ({
      bypassedValveIds: bypassValveIds,
      baggingHydrantUid,
      baggedHydrantUids,
      onToggleBypassValve: handleToggleBypassValve,
      onBagHydrant: canEditAssets
        ? (hydrant: OroAssetSummary) => void handleOroBagHydrant(hydrant)
        : undefined,
      onBagAllHydrants: canEditAssets
        ? (hydrants: OroAssetSummary[]) => void handleOroBagAllHydrants(hydrants)
        : undefined,
      onOpenLocate: () => setLocateModalOpen(true),
    }),
    [
      bypassValveIds,
      baggingHydrantUid,
      baggedHydrantUids,
      handleToggleBypassValve,
      canEditAssets,
      handleOroBagHydrant,
      handleOroBagAllHydrants,
    ],
  );

  const isolationLocateWo = useMemo(
    () =>
      locateModalOpen && isolationTrace
        ? buildIsolationLocateWorkOrder(isolationTrace, dispatchedIsolationWoDetail)
        : null,
    [locateModalOpen, isolationTrace, dispatchedIsolationWoDetail],
  );

  async function handleDispatchSewerVac(trace: SewerTraceResponse) {
    setSewerDispatching(true);
    try {
      const res = await dispatchSewerClearingWorkOrder(trace.target.asset_uid, {
        spatial_fallback: trace.mode === "spatial_fallback",
        radius_m: trace.radius_m ?? 150,
        priority: "high",
      });
      setDispatchedSewerWo(res.work_order.wo_number);
      await queryClient.invalidateQueries({ queryKey: ["map-overlays"] });
      showToast({
        tone: "success",
        message: `Dispatched Vac Truck ${res.work_order.wo_number} for ${trace.target.asset_uid}.`,
      });
    } catch (err) {
      showToast({ tone: "danger", message: translateApiError(err) });
    } finally {
      setSewerDispatching(false);
    }
  }

  function refreshAssetTiles() {
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource("assets");
    // @ts-expect-error setTiles exists at runtime on vector sources
    source?.setTiles?.([
      `${window.location.origin}/api/v1/tiles/assets/{z}/{x}/{y}.pbf?ts=${Date.now()}`,
    ]);
  }

  function refreshServicesTiles() {
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource("timmins-services");
    // @ts-expect-error setTiles exists at runtime on vector sources
    source?.setTiles?.([
      `${window.location.origin}/api/v1/tiles/services/{z}/{x}/{y}.pbf?ts=${Date.now()}`,
    ]);
  }

  async function handleContextBagHydrant(assetUid: string, isCurrentlyOos: boolean) {
    try {
      if (isCurrentlyOos) {
        await unbagHydrant(assetUid, {
          fire_dept_notified: true,
          fire_dept_return_notified_at: new Date().toISOString(),
        });
        refreshAssetTiles();
        await queryClient.invalidateQueries({ queryKey: ["map-asset-detail", assetUid] });
        showToast({
          tone: "success",
          message: `${assetUid} returned to service.`,
          action: {
            label: "Undo",
            onClick: () => {
              void bagHydrant(assetUid, {
                reason: "Undo return to service",
                fire_dept_notified: true,
                fire_dept_notified_at: new Date().toISOString(),
              })
                .then(() => {
                  refreshAssetTiles();
                  void queryClient.invalidateQueries({ queryKey: ["map-asset-detail", assetUid] });
                })
                .catch((err) => showToast({ tone: "danger", message: translateApiError(err) }));
            },
          },
        });
      } else {
        await bagHydrant(assetUid, {
          reason: "Out of service",
          fire_dept_notified: true,
          fire_dept_notified_at: new Date().toISOString(),
        });
        refreshAssetTiles();
        await queryClient.invalidateQueries({ queryKey: ["map-asset-detail", assetUid] });
        showToast({
          tone: "warning",
          message: `${assetUid} bagged out of service (Fire Dept notified).`,
          action: {
            label: "Undo",
            onClick: () => {
              void unbagHydrant(assetUid, {
                fire_dept_notified: true,
                fire_dept_return_notified_at: new Date().toISOString(),
              })
                .then(() => {
                  refreshAssetTiles();
                  void queryClient.invalidateQueries({ queryKey: ["map-asset-detail", assetUid] });
                })
                .catch((err) => showToast({ tone: "danger", message: translateApiError(err) }));
            },
          },
        });
      }
    } catch (err) {
      showToast({ tone: "danger", message: translateApiError(err) });
    }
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
    <div
      className={
        fieldMode
          ? "relative flex h-[calc(100dvh-11rem-env(safe-area-inset-bottom,0px))] min-h-[24rem] flex-1 overflow-hidden"
          : "relative flex h-[calc(100dvh-6.25rem)] min-h-[28rem] flex-1 overflow-hidden md:h-[calc(100dvh-2.25rem)]"
      }
    >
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
        showServices={showServices}
        onToggleWos={setShowWos}
        onToggleSrs={setShowSrs}
        onToggleHydrantFlow={setShowHydrantFlow}
        onToggleServices={setShowServices}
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
        activePreset={activePreset}
        onSelectPreset={applyPreset}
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
              className={`relative z-10 flex min-h-[24rem] flex-1 w-full items-center justify-center bg-slate-950 px-4 pb-10 pt-20 sm:px-6 ${
                selected || selectedHouse || scadaOpen ? "md:pr-[26rem]" : ""
              }`}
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
                <h2 className="mt-2 text-base font-semibold tracking-tight text-slate-100">
                  Interactive WebGL map could not start
                </h2>
                <p className="mt-1.5 text-sm text-slate-300">{mapInitError}</p>
                <p className="mt-2 text-xs text-slate-400">
                  This commonly happens on remote desktop sessions or workstations with browser
                  WebGL disabled. Asset records, work orders, service requests, and reports remain
                  fully accessible.
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-dashed border-slate-800 pt-4">
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      setMapInitError(null);
                      setMapRetryNonce((n) => n + 1);
                    }}
                  >
                    Retry map
                  </Button>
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
            <div ref={containerRef} className="flex-1 w-full min-h-0" data-testid="map-container" />
          )}
        </ErrorBoundary>
        {/* Responsive top overlay bar - stacks Layers/Home above Search on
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
                className="field-target flex items-center gap-2 rounded border border-slate-800 bg-slate-950/90 px-3 py-1.5 backdrop-blur transition-colors hover:border-signal/40 hover:text-signal"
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
            <div
              role="group"
              aria-label="Map focus presets"
              className="hidden items-center gap-0.5 rounded border border-slate-800 bg-slate-950/90 p-0.5 backdrop-blur xl:flex"
            >
              {MAP_PRESETS.map((p) => {
                const isActive = activePreset === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    title={p.description}
                    aria-pressed={isActive}
                    onClick={() => applyPreset(p.id)}
                    className={`rounded px-2 py-1 font-mono text-[10px] uppercase tracking-[0.16em] transition-colors ${
                      isActive
                        ? "bg-signal/20 text-signal"
                        : "text-slate-400 hover:bg-slate-800/70 hover:text-slate-100"
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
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
                className={`field-target flex items-center gap-2 rounded border px-3 py-1.5 backdrop-blur transition-colors ${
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
            <button
              type="button"
              aria-pressed={scadaOpen}
              onClick={() =>
                setScadaOpen((prev) => {
                  const next = !prev;
                  if (next) {
                    setSelected(null);
                    setSelectedHouse(null);
                  }
                  return next;
                })
              }
              className={`field-target flex items-center gap-2 rounded border px-3 py-1.5 backdrop-blur transition-colors ${
                scadaOpen
                  ? "border-signal/60 bg-signal/20 text-signal"
                  : "border-slate-800 bg-slate-950/90 text-slate-300 hover:border-signal/40 hover:text-signal"
              }`}
            >
              <span className="section-label-strong">SCADA</span>
            </button>
          </div>
          <div className="pointer-events-auto w-full md:max-w-md md:flex-1">
            <MapSearchBar onPick={flyToHit} className="w-full" />
          </div>
        </div>
        {!mapInitError && !routeSelectMode && currentZoom < 15 && (
          <div
            aria-live="polite"
            className="pointer-events-none absolute bottom-10 left-3 z-10 rounded border border-slate-800 bg-slate-950/85 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-slate-300 backdrop-blur"
          >
            z{currentZoom.toFixed(1)} ·{" "}
            {currentZoom < 13.5
              ? "Zoom in for hydrants, valves & manholes"
              : "Zoom in for meters & service lines"}
          </div>
        )}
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
        {locationPin && !isolationTrace && !sewerTrace && !routeSelectMode && (
          <div
            role="status"
            aria-label="Selected address readout"
            className="absolute bottom-4 left-1/2 z-20 flex w-[calc(100%-1.5rem)] max-w-2xl -translate-x-1/2 flex-wrap items-center justify-between gap-2 rounded-md border border-signal/40 bg-slate-950/95 px-3 py-2 text-xs text-slate-100 backdrop-blur"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-slate-100">{locationPin.label}</p>
              <p className="truncate font-mono text-[11px] uppercase tracking-wider text-slate-400">
                {locationPin.subtitle ||
                  `${locationPin.lat.toFixed(5)}, ${locationPin.lng.toFixed(5)}`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {canCreateWo && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="field-target"
                  onClick={() => {
                    setNewWoTitle(`Service call: ${locationPin.label}`);
                    setNewWoCoords([locationPin.lng, locationPin.lat]);
                  }}
                >
                  Create WO
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                className="field-target"
                onClick={() => setNewSrCoords([locationPin.lng, locationPin.lat])}
              >
                Create SR
              </Button>
              {canEditAssets && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="field-target"
                  onClick={() => setAddCoords([locationPin.lng, locationPin.lat])}
                >
                  Add Asset
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="field-target"
                onClick={() => setLocationPin(null)}
              >
                Clear
              </Button>
            </div>
          </div>
        )}
        {isolationTrace && !routeSelectMode && (
          <div
            role="region"
            aria-label="Active valve isolation banner"
            className="absolute bottom-4 left-1/2 z-20 flex w-[calc(100%-1.5rem)] max-w-2xl -translate-x-1/2 flex-wrap items-center gap-2 rounded-md border border-rose-500/50 bg-slate-950/95 px-3 py-2 text-xs text-slate-100 backdrop-blur"
          >
            <div className="min-w-0 flex-1">
              <p className="font-mono font-medium text-rose-300">
                Isolation zone · {isolationTrace.target.asset_uid}
              </p>
              <p className="text-[11px] text-slate-300">
                {isolationTrace.impact?.estimated_people_affected !== undefined
                  ? `~${isolationTrace.impact.estimated_people_affected} people (${isolationTrace.impact.buildings_affected} bldgs) · `
                  : ""}
                {isolationTrace.summary.valves_to_close} valve
                {isolationTrace.summary.valves_to_close === 1 ? "" : "s"} ·{" "}
                {isolationTrace.summary.affected_hydrants} hydrant
                {isolationTrace.summary.affected_hydrants === 1 ? "" : "s"} ·{" "}
                {isolationTrace.summary.affected_mains} main
                {isolationTrace.summary.affected_mains === 1 ? "" : "s"}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {dispatchedIsolationWo ? (
                <Link
                  to={`/${encSlug}/work-orders/${encodeURIComponent(dispatchedIsolationWo)}`}
                  className={`${selected && !selectedHouse ? "btn-secondary" : "btn-primary"} btn-sm font-mono`}
                >
                  Open {dispatchedIsolationWo}
                </Link>
              ) : (
                canCreateWo &&
                isolationTrace.isolation_valves.length > 0 && (
                  <Button
                    size="sm"
                    variant={selected && !selectedHouse ? "secondary" : "primary"}
                    disabled={isolationDispatching}
                    onClick={() => void handleDispatchIsolation(isolationTrace)}
                  >
                    {isolationDispatching ? "Dispatching…" : "Dispatch Isolation WO"}
                  </Button>
                )
              )}
              <a
                href={doorHangerPdfUrl(isolationTrace.target.asset_uid, {
                  spatial_fallback: isolationTrace.mode === "spatial_fallback",
                  radius_m: isolationTrace.radius_m ?? isolationRadiusM,
                  bypass_valve_ids: bypassValveIds,
                })}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-secondary btn-sm"
              >
                Door-Hanger PDF
              </a>
              <Button size="sm" variant="ghost" onClick={clearIsolation}>
                Clear
              </Button>
            </div>
          </div>
        )}
        {sewerTrace && !isolationTrace && !routeSelectMode && (
          <div
            role="region"
            aria-label="Active sewer clearing banner"
            className="absolute bottom-4 left-1/2 z-20 flex w-[calc(100%-1.5rem)] max-w-2xl -translate-x-1/2 flex-wrap items-center gap-2 rounded-md border border-emerald-500/50 bg-slate-950/95 px-3 py-2 text-xs text-slate-100 backdrop-blur"
          >
            <div className="min-w-0 flex-1">
              <p className="font-mono font-medium text-emerald-300">
                Sewer clearing · {sewerTrace.target.asset_uid}
              </p>
              <p className="font-mono text-[11px] text-slate-300">
                SETUP: {sewerTrace.setup_manhole?.asset_uid ?? "—"} · CHECK:{" "}
                {sewerTrace.check_manhole?.asset_uid ?? "—"} ·{" "}
                {sewerTrace.summary.surcharge_risk_buildings} risk homes
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {dispatchedSewerWo ? (
                <Link
                  to={`/${encSlug}/work-orders/${encodeURIComponent(dispatchedSewerWo)}`}
                  className={`${selected && !selectedHouse ? "btn-secondary" : "btn-primary"} btn-sm font-mono`}
                >
                  Open {dispatchedSewerWo}
                </Link>
              ) : (
                canCreateWo && (
                  <Button
                    size="sm"
                    variant={selected && !selectedHouse ? "secondary" : "primary"}
                    disabled={sewerDispatching}
                    onClick={() => void handleDispatchSewerVac(sewerTrace)}
                  >
                    {sewerDispatching ? "Dispatching…" : "Dispatch Vac Truck"}
                  </Button>
                )
              )}
              <Button size="sm" variant="ghost" onClick={clearSewerTrace}>
                Clear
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
        {scadaOpen && !selected && !selectedHouse && (
          <div className="pointer-events-auto absolute bottom-4 right-3 top-20 z-20 w-[calc(100%-1.5rem)] max-w-md overflow-y-auto">
            <ScadaContextPanel
              tenantSlug={slug}
              readOnly={!canEditAssets}
              onClose={() => setScadaOpen(false)}
            />
          </div>
        )}
        {selected && !selectedHouse && (
          <OroImpactActionsProvider value={oroImpactActions}>
            <AssetSidePanel
              feature={selected}
              onClose={() => setSelected(null)}
              isolationTrace={isolationTrace}
              isolationLoading={isolationLoading}
              isolationError={isolationError}
              isolationRadiusM={isolationRadiusM}
              isolationDispatching={isolationDispatching}
              dispatchedIsolationWo={dispatchedIsolationWo}
              sewerTrace={sewerTrace}
              sewerLoading={sewerLoading}
              sewerError={sewerError}
              sewerDispatching={sewerDispatching}
              dispatchedSewerWo={dispatchedSewerWo}
              canCreateWo={canCreateWo}
              canEditAssets={canEditAssets}
              onRunIsolation={(uid, r) => void runIsolationForAsset(uid, r)}
              onClearIsolation={clearIsolation}
              onFocusIsolationAsset={focusOroAsset}
              onDispatchIsolation={(trace) => void handleDispatchIsolation(trace)}
              onRunSewerTrace={(uid) => void runSewerTraceForAsset(uid)}
              onClearSewerTrace={clearSewerTrace}
              onFocusSewerAsset={focusOroAsset}
              onDispatchSewerVac={(trace) => void handleDispatchSewerVac(trace)}
              onAssetMutated={refreshAssetTiles}
            />
          </OroImpactActionsProvider>
        )}
        {selectedHouse && (
          <HouseServicePanel
            addressId={selectedHouse.addressId}
            fallbackAddress={selectedHouse.fullAddress}
            canEditTieNotes={canEditAssets}
            canCreateWo={canCreateWo}
            onClose={() => setSelectedHouse(null)}
            onSelectAssetUid={(uid) => void focusAssetByUid(uid)}
            onRunIsolation={(uid) => {
              void focusAssetByUid(uid).then(() => runIsolationForAsset(uid, isolationRadiusM));
            }}
            onRunSewerTrace={(uid) => {
              void focusAssetByUid(uid).then(() => runSewerTraceForAsset(uid));
            }}
            onCreateWorkOrder={(coords, addrLabel) => {
              setNewWoTitle(`Service call: ${addrLabel}`);
              setNewWoCoords(coords);
            }}
            onLateralUpdated={refreshServicesTiles}
          />
        )}
        {contextMenu && (
          <MapContextMenu
            pixelX={contextMenu.pixel[0]}
            pixelY={contextMenu.pixel[1]}
            coords={contextMenu.coords}
            targetAsset={contextMenu.targetAsset}
            canEditAssets={canEditAssets}
            onIsolateAsset={(uid) => {
              void focusAssetByUid(uid).then(() => runIsolationForAsset(uid, isolationRadiusM));
            }}
            onSewerTraceAsset={(uid) => {
              void focusAssetByUid(uid).then(() => runSewerTraceForAsset(uid));
            }}
            onBagHydrant={(uid, isOos) => void handleContextBagHydrant(uid, isOos)}
            onLogResidual={(uid) => setResidualAssetUid(uid)}
            onAddAsset={(c) => setAddCoords(c)}
            onCreateWorkOrder={(c) => {
              setNewWoTitle(null);
              setNewWoCoords(c);
            }}
            onCreateServiceRequest={(c) => setNewSrCoords(c)}
            onCopyCoords={(c) => {
              const formatted = `${c[1].toFixed(6)}, ${c[0].toFixed(6)}`;
              if (navigator.clipboard?.writeText) {
                void navigator.clipboard.writeText(formatted);
              }
              showToast({ tone: "info", message: `Copied coordinates (${formatted}).` });
            }}
            onClose={() => setContextMenu(null)}
          />
        )}
        {residualAssetUid && (
          <QuickResidualModal
            open
            assetUid={residualAssetUid}
            onClose={() => setResidualAssetUid(null)}
          />
        )}
        {newWoCoords && (
          <CreateWorkOrderDialog
            initialLocation={newWoCoords}
            defaults={newWoTitle ? { title: newWoTitle } : undefined}
            onClose={() => {
              setNewWoCoords(null);
              setNewWoTitle(null);
            }}
          />
        )}
        {newSrCoords && (
          <IntakeDialog defaultCoords={newSrCoords} onClose={() => setNewSrCoords(null)} />
        )}
        {isolationLocateWo && (
          <LocateRequestModal
            wo={isolationLocateWo}
            open={locateModalOpen}
            onClose={() => setLocateModalOpen(false)}
            readOnly={!canEditAssets || !dispatchedIsolationWoDetail}
          />
        )}
        {addCoords && (
          <AddAssetDialog
            coords={addCoords}
            onClose={() => setAddCoords(null)}
            onCreated={() => {
              setAddCoords(null);
              refreshAssetTiles();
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
