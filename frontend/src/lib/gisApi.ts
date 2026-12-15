import { apiJson } from "./apiClient";

export const TIMMINS_CENTER: [number, number] = [-81.3305, 48.4758];
export const TIMMINS_ZOOM = 13;

export interface GisAutocompleteHit {
  id: number;
  kind: "address" | "street";
  label: string;
  community: string | null;
  postal_code: string | null;
  lat: number;
  lng: number;
}

export interface GisReverseHit {
  id: number;
  kind: "address" | "street";
  loc_guid: string | null;
  full_address: string;
  street_name: string | null;
  community: string | null;
  postal_code: string | null;
  dist_m: number;
  lat: number;
  lng: number;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export async function gisAutocomplete(q: string, limit = 8): Promise<GisAutocompleteHit[]> {
  const trimmed = q.trim();
  if (trimmed.length < 2) return [];
  const params = new URLSearchParams({ q: trimmed, limit: String(limit) });
  const data = await apiJson<{ items: GisAutocompleteHit[] }>(
    `/api/v1/gis/autocomplete?${params.toString()}`,
  );
  return data.items ?? [];
}

export async function gisReverse(lat: number, lng: number): Promise<GisReverseHit | null> {
  const params = new URLSearchParams({ lat: String(lat), lng: String(lng) });
  const data = await apiJson<{ match: GisReverseHit | null }>(
    `/api/v1/gis/reverse?${params.toString()}`,
  );
  return data.match ?? null;
}

export async function publicGisAutocomplete(
  slug: string,
  q: string,
  limit = 8,
): Promise<GisAutocompleteHit[]> {
  const trimmed = q.trim();
  if (trimmed.length < 2 || !slug) return [];
  const params = new URLSearchParams({ q: trimmed, limit: String(limit) });
  const resp = await fetch(
    `/api/v1/public/${encodeURIComponent(slug)}/gis/autocomplete?${params.toString()}`,
  );
  if (!resp.ok) return [];
  const data = (await resp.json()) as { items?: GisAutocompleteHit[] };
  return data.items ?? [];
}

export interface GisServiceLateral {
  id: number;
  address_id: number;
  service_type: "water" | "sewer";
  main_asset_id: number | null;
  main_asset_uid: string | null;
  material: string | null;
  diameter_mm: number | null;
  tie_notes: string | null;
  status: string;
  geometry: GeoJSON.LineString;
  shutoff_geometry: GeoJSON.Point | null;
  created_at: string;
  updated_at: string;
}

export interface GisAddressServicesResponse {
  address: {
    id: number;
    loc_guid: string;
    civic_num: string | null;
    full_address: string;
    community: string | null;
    postal_code: string | null;
    occupancy_type: string;
    unit_count: number;
    estimated_occupants: number;
    critical_facility_tag: string | null;
    geometry: GeoJSON.Point;
  };
  laterals: GisServiceLateral[];
}

export interface GisServiceLateralPatch {
  tie_notes?: string | null;
  material?: string | null;
  diameter_mm?: number | null;
}

export async function getAddressServices(addressId: number): Promise<GisAddressServicesResponse> {
  return apiJson<GisAddressServicesResponse>(
    `/api/v1/gis/addresses/${encodeURIComponent(String(addressId))}/services`,
  );
}

export async function updateServiceLateral(
  lateralId: number,
  patch: GisServiceLateralPatch,
): Promise<GisServiceLateral> {
  return apiJson<GisServiceLateral>(
    `/api/v1/gis/laterals/${encodeURIComponent(String(lateralId))}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
  );
}

export async function publicGisReverse(
  slug: string,
  lat: number,
  lng: number,
): Promise<GisReverseHit | null> {
  if (!slug) return null;
  const params = new URLSearchParams({ lat: String(lat), lng: String(lng) });
  const resp = await fetch(
    `/api/v1/public/${encodeURIComponent(slug)}/gis/reverse?${params.toString()}`,
  );
  if (!resp.ok) return null;
  const data = (await resp.json()) as { match?: GisReverseHit | null };
  return data.match ?? null;
}
