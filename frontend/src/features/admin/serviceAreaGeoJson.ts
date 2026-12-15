export type Position = [number, number];
export type Ring = Position[];
export type PolygonCoords = Ring[];
export type MultiPolygonCoords = PolygonCoords[];

export interface ParsedGeoJsonResult {
  geometry:
    | { type: "Polygon"; coordinates: PolygonCoords }
    | { type: "MultiPolygon"; coordinates: MultiPolygonCoords };
  suggestedCode?: string;
  suggestedName?: string;
}

function isValidPosition(pt: unknown): pt is Position {
  if (!Array.isArray(pt) || pt.length < 2) return false;
  const [lon, lat] = pt;
  return (
    typeof lon === "number" &&
    typeof lat === "number" &&
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    lon >= -180 &&
    lon <= 180 &&
    lat >= -90 &&
    lat <= 90
  );
}

function validatePolygonCoords(coords: unknown): PolygonCoords {
  if (!Array.isArray(coords) || coords.length === 0) {
    throw new Error("Polygon must have at least one coordinate ring.");
  }
  const rings: PolygonCoords = [];
  for (const ring of coords) {
    if (!Array.isArray(ring) || ring.length < 4) {
      throw new Error("Each polygon ring must have at least 4 coordinates (closed ring).");
    }
    const pts: Ring = [];
    for (const pt of ring) {
      if (!isValidPosition(pt)) {
        throw new Error("All coordinates must be valid WGS84 [longitude, latitude] numbers.");
      }
      pts.push([pt[0], pt[1]]);
    }
    rings.push(pts);
  }
  return rings;
}

export function extractPolygons(obj: unknown): MultiPolygonCoords {
  if (!obj || typeof obj !== "object") {
    throw new Error("GeoJSON must be an object.");
  }
  const rec = obj as Record<string, unknown>;
  const type = rec.type;
  if (type === "Polygon") {
    return [validatePolygonCoords(rec.coordinates)];
  }
  if (type === "MultiPolygon") {
    if (!Array.isArray(rec.coordinates) || rec.coordinates.length === 0) {
      throw new Error("MultiPolygon must contain at least one polygon.");
    }
    return rec.coordinates.map(validatePolygonCoords);
  }
  if (type === "Feature") {
    return extractPolygons(rec.geometry);
  }
  if (type === "FeatureCollection") {
    if (!Array.isArray(rec.features) || rec.features.length === 0) {
      throw new Error("FeatureCollection has no features.");
    }
    const polys: MultiPolygonCoords = [];
    for (const feat of rec.features) {
      polys.push(...extractPolygons(feat));
    }
    return polys;
  }
  throw new Error(
    `Unsupported GeoJSON type "${String(type ?? "unknown")}". Expected Polygon, MultiPolygon, Feature, or FeatureCollection.`,
  );
}

export function parseServiceAreaGeoJson(rawText: string): ParsedGeoJsonResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Invalid JSON syntax.");
  }
  const polys = extractPolygons(parsed);
  let suggestedCode: string | undefined;
  let suggestedName: string | undefined;
  if (parsed && typeof parsed === "object") {
    const rec = parsed as Record<string, unknown>;
    const firstFeature =
      rec.type === "Feature"
        ? rec
        : rec.type === "FeatureCollection" && Array.isArray(rec.features)
          ? (rec.features[0] as Record<string, unknown> | undefined)
          : undefined;
    const props = firstFeature?.properties;
    if (props && typeof props === "object") {
      const p = props as Record<string, unknown>;
      if (typeof p.code === "string" && p.code.trim()) suggestedCode = p.code.trim();
      if (typeof p.name === "string" && p.name.trim()) suggestedName = p.name.trim();
    }
  }
  const geometry =
    polys.length === 1
      ? ({ type: "Polygon", coordinates: polys[0] } as const)
      : ({ type: "MultiPolygon", coordinates: polys } as const);
  return { geometry, suggestedCode, suggestedName };
}

export function geometryStats(geom: Record<string, unknown> | null): {
  polygons: number;
  vertices: number;
} {
  if (!geom) return { polygons: 0, vertices: 0 };
  try {
    const polys = extractPolygons(geom);
    let vertices = 0;
    for (const poly of polys) {
      for (const ring of poly) {
        vertices += ring.length;
      }
    }
    return { polygons: polys.length, vertices };
  } catch {
    return { polygons: 0, vertices: 0 };
  }
}
