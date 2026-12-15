import { apiJson } from "./apiClient";

export interface SearchAssetHit {
  asset_uid: string;
  class_code: string;
  status: string;
  address_cached: string | null;
}

export interface SearchWorkOrderHit {
  wo_number: string;
  title: string;
  status: string;
  priority: string;
  category: string;
  asset_uid: string | null;
}

export interface SearchServiceRequestHit {
  sr_number: string;
  category: string;
  domain: string;
  status: string;
  priority: string;
  reported_address: string | null;
  caller_name: string | null;
  description: string | null;
}

export interface SearchInspectionHit {
  inspection_number: string;
  kind: string;
  status: string;
  overall_condition: number | null;
  performed_at: string;
  asset_uid: string | null;
}

export interface SearchLocationHit {
  id: number;
  kind: "address" | "street";
  label: string;
  community: string | null;
  postal_code: string | null;
  lat: number;
  lng: number;
}

export interface GlobalSearchResponse {
  query: string;
  assets: SearchAssetHit[];
  work_orders: SearchWorkOrderHit[];
  service_requests: SearchServiceRequestHit[];
  inspections: SearchInspectionHit[];
  locations?: SearchLocationHit[];
}

export function globalSearch(
  q: string,
  options?: { limit?: number; types?: string[] },
): Promise<GlobalSearchResponse> {
  const params = new URLSearchParams();
  params.set("q", q);
  if (options?.limit) params.set("limit", String(options.limit));
  if (options?.types?.length) params.set("types", options.types.join(","));
  return apiJson<GlobalSearchResponse>(`/api/v1/search?${params.toString()}`);
}
