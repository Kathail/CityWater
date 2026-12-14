export type BasemapId = "dark" | "osm" | "blank" | "satellite";

const SATELLITE_TILE_URL = (import.meta as { env?: { VITE_SATELLITE_TILE_URL?: string } }).env
  ?.VITE_SATELLITE_TILE_URL;

export const HAS_SATELLITE_BASEMAP = Boolean(SATELLITE_TILE_URL && SATELLITE_TILE_URL.trim());

export const BASEMAP_OPTIONS: { id: BasemapId; label: string }[] = [
  { id: "dark", label: "Dark" },
  { id: "osm", label: "Light" },
  ...(HAS_SATELLITE_BASEMAP ? [{ id: "satellite" as const, label: "Satellite" }] : []),
  { id: "blank", label: "Blank" },
];

/** Default basemap for new visitors. Dark fits the operations-console
 * theme; the bright OSM still ships as "Light" for operators who want
 * street labels. Persisted in localStorage via usePersistedState, so
 * a returning user keeps whatever they last picked. */
export const DEFAULT_BASEMAP: BasemapId = "dark";
