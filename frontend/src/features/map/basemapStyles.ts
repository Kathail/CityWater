import type maplibregl from "maplibre-gl";
import type { BasemapId } from "./basemap";

export const OSM_TILES = ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"];

const SATELLITE_TILE_URL = (import.meta as { env: { VITE_SATELLITE_TILE_URL?: string } }).env
  .VITE_SATELLITE_TILE_URL;

export interface DarkOsmStyleOptions {
  saturation?: number;
  contrast?: number;
  brightnessMin?: number;
  brightnessMax?: number;
  tintColor?: string;
}

export function createDarkOsmStyle({
  saturation = -0.9,
  contrast = -0.22,
  brightnessMin = 0.1,
  brightnessMax = 0.42,
  tintColor = "rgba(2, 6, 23, 0.35)",
}: DarkOsmStyleOptions = {}): maplibregl.StyleSpecification {
  return {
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
          "raster-saturation": saturation,
          "raster-contrast": contrast,
          "raster-brightness-min": brightnessMin,
          "raster-brightness-max": brightnessMax,
        },
      },
      {
        id: "tint",
        type: "background",
        paint: { "background-color": tintColor },
      },
    ],
  };
}

export const OSM_STYLE: maplibregl.StyleSpecification = {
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
};

export const BLANK_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {},
  layers: [
    {
      id: "background",
      type: "background",
      paint: { "background-color": "#0f172a" },
    },
  ],
};

export function createSatelliteStyle(tileUrl = SATELLITE_TILE_URL): maplibregl.StyleSpecification {
  if (!tileUrl) {
    return BLANK_STYLE;
  }
  return {
    version: 8,
    sources: {
      sat: { type: "raster", tiles: [tileUrl], tileSize: 256 },
    },
    layers: [{ id: "sat", type: "raster", source: "sat" }],
  };
}

export const BASEMAP_STYLES: Record<BasemapId, maplibregl.StyleSpecification> = {
  dark: createDarkOsmStyle(),
  osm: OSM_STYLE,
  blank: BLANK_STYLE,
  satellite: createSatelliteStyle(),
};

export const DISPATCH_BASEMAP_STYLES: Record<
  Extract<BasemapId, "dark" | "osm" | "blank">,
  maplibregl.StyleSpecification
> = {
  dark: createDarkOsmStyle({
    saturation: -0.9,
    contrast: -0.25,
    brightnessMin: 0.1,
    brightnessMax: 0.4,
    tintColor: "rgba(2, 6, 23, 0.4)",
  }),
  osm: OSM_STYLE,
  blank: BLANK_STYLE,
};

export const DASHBOARD_DARK_STYLE: maplibregl.StyleSpecification = createDarkOsmStyle({
  saturation: -0.88,
  contrast: -0.18,
  brightnessMin: 0.14,
  brightnessMax: 0.48,
  tintColor: "rgba(2, 6, 23, 0.32)",
});
