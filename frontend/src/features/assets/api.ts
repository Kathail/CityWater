import { apiJson } from "../../lib/apiClient";

export interface AssetClassOut {
  code: string;
  domain: string;
  name: string;
  geometry_type: "Point" | "LineString" | "Polygon";
  attribute_schema: Record<string, unknown>;
  default_criticality: number | null;
  icon: string | null;
  color: string | null;
  is_active: boolean;
}

export type GeoJsonGeometry =
  | { type: "Point"; coordinates: [number, number] }
  | { type: "LineString"; coordinates: [number, number][] }
  | { type: "Polygon"; coordinates: [number, number][][] };

export interface AssetOut {
  asset_uid: string;
  class_code: string;
  domain: string;
  geometry: GeoJsonGeometry;
  install_date: string | null;
  decommission_date: string | null;
  material: string | null;
  diameter_mm: number | null;
  length_m: string | null;
  depth_m: string | null;
  manufacturer: string | null;
  model: string | null;
  serial_number: string | null;
  warranty_until: string | null;
  condition: number | null;
  criticality: number | null;
  status: "active" | "abandoned" | "removed" | "proposed";
  attrs: Record<string, unknown>;
  notes: string | null;
  tie_notes?: string | null;
  created_at: string;
  updated_at: string;
  /** Containing service areas - only populated on the detail (GET single)
   * endpoint, not on the list. Computed from PostGIS spatial intersect. */
  areas?: Array<{
    id: number;
    code: string;
    name: string;
    kind: "maintenance" | "water_system" | "sewer_system" | "storm_system";
    color: string | null;
  }>;
}

export interface AssetListResponse {
  items: AssetOut[];
  page: number;
  page_size: number;
  total: number;
}

export interface AssetCreateInput {
  class_code: string;
  asset_uid?: string;
  geometry: GeoJsonGeometry;
  material?: string | null;
  diameter_mm?: number | null;
  length_m?: number | string | null;
  depth_m?: number | string | null;
  manufacturer?: string | null;
  model?: string | null;
  serial_number?: string | null;
  install_date?: string | null;
  decommission_date?: string | null;
  warranty_until?: string | null;
  condition?: number | null;
  criticality?: number | null;
  status?: "active" | "abandoned" | "removed" | "proposed";
  attrs?: Record<string, unknown>;
  notes?: string | null;
  tie_notes?: string | null;
}

export type AssetUpdateInput = Partial<AssetCreateInput> & {
  geometry?: GeoJsonGeometry;
};

export interface AssetListParams {
  class?: string;
  domain?: "water" | "sewer" | "storm";
  status?: "active" | "abandoned" | "removed" | "proposed";
  bbox?: string;
  q?: string;
  page?: number;
  page_size?: number;
}

export interface AssetHistoryItem {
  occurred_at: string;
  action: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  user_uid: string | null;
  user_full_name: string | null;
}

export interface AssetHistoryResponse {
  items: AssetHistoryItem[];
  page: number;
  page_size: number;
  total: number;
}

export function listAssetClasses(): Promise<AssetClassOut[]> {
  return apiJson<AssetClassOut[]>("/api/v1/asset-classes");
}

export function listAssets(params: AssetListParams = {}): Promise<AssetListResponse> {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") {
      search.set(k, String(v));
    }
  }
  const qs = search.toString();
  return apiJson<AssetListResponse>(`/api/v1/assets${qs ? `?${qs}` : ""}`);
}

export function getAsset(asset_uid: string): Promise<AssetOut> {
  return apiJson<AssetOut>(`/api/v1/assets/${encodeURIComponent(asset_uid)}`);
}

export function createAsset(input: AssetCreateInput): Promise<AssetOut> {
  return apiJson<AssetOut>("/api/v1/assets", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateAsset(asset_uid: string, input: AssetUpdateInput): Promise<AssetOut> {
  return apiJson<AssetOut>(`/api/v1/assets/${encodeURIComponent(asset_uid)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function deleteAsset(asset_uid: string): Promise<void> {
  return apiJson<void>(`/api/v1/assets/${encodeURIComponent(asset_uid)}`, {
    method: "DELETE",
  });
}

export function getAssetHistory(asset_uid: string): Promise<AssetHistoryResponse> {
  return apiJson<AssetHistoryResponse>(`/api/v1/assets/${encodeURIComponent(asset_uid)}/history`);
}

export interface ImportError {
  row: number;
  code: string;
  message: string;
  raw?: Record<string, unknown>;
}

export interface ImportResult {
  summary: {
    created: number;
    updated: number;
    skipped: number;
    failed: number;
  };
  errors: ImportError[];
}

export interface ImportInput {
  file: File;
  on_conflict?: "skip" | "update";
  dry_run?: boolean;
  default_class_code?: string;
  layer?: string;
}

export function importAssets(input: ImportInput): Promise<ImportResult> {
  const fd = new FormData();
  fd.append("file", input.file);
  if (input.on_conflict) fd.append("on_conflict", input.on_conflict);
  if (input.dry_run) fd.append("dry_run", "true");
  if (input.default_class_code) fd.append("default_class_code", input.default_class_code);
  if (input.layer) fd.append("layer", input.layer);
  return apiJson<ImportResult>("/api/v1/assets/import", {
    method: "POST",
    body: fd,
  });
}

export function exportAssetsUrl(
  format: "csv" | "geojson",
  filters: Record<string, string | undefined> = {},
): string {
  const params = new URLSearchParams({ format });
  for (const [k, v] of Object.entries(filters)) {
    if (v !== undefined && v !== null && v !== "") params.set(k, v);
  }
  return `/api/v1/assets/export?${params.toString()}`;
}

export type AssetLinkType = "connected_to" | "feeds" | "isolates" | "drains_to";

export interface AssetConnectionRead {
  id: number;
  direction: "outgoing" | "incoming";
  link_type: AssetLinkType;
  notes: string | null;
  asset_uid: string;
  class_code: string;
  status: string;
  address_cached: string | null;
  created_at: string;
}

export interface AssetConnectionsResponse {
  items: AssetConnectionRead[];
}

export interface IsolationAssetSummary {
  id: number;
  asset_uid: string;
  class_code: string;
  status: string;
  address_cached: string | null;
  condition: number | null;
  criticality: number | null;
  diameter_mm: number | null;
  distance_m?: number;
  geometry?: { type: string; coordinates: unknown } | null;
}

export interface IsolationTraceResponse {
  mode: "topology" | "spatial_fallback";
  radius_m: number | null;
  target: IsolationAssetSummary;
  isolation_valves: IsolationAssetSummary[];
  affected_hydrants: IsolationAssetSummary[];
  affected_mains: IsolationAssetSummary[];
  other_affected: IsolationAssetSummary[];
  truncated: boolean;
  summary: {
    valves_to_close: number;
    affected_hydrants: number;
    affected_mains: number;
    other_affected: number;
  };
}

export function listAssetConnections(asset_uid: string): Promise<AssetConnectionsResponse> {
  return apiJson<AssetConnectionsResponse>(
    `/api/v1/assets/${encodeURIComponent(asset_uid)}/connections`,
  );
}

export function createAssetConnection(
  asset_uid: string,
  input: { target_asset_uid: string; link_type: AssetLinkType; notes?: string },
): Promise<AssetConnectionRead> {
  return apiJson<AssetConnectionRead>(
    `/api/v1/assets/${encodeURIComponent(asset_uid)}/connections`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export function deleteAssetConnection(asset_uid: string, link_id: number): Promise<void> {
  return apiJson<void>(`/api/v1/assets/${encodeURIComponent(asset_uid)}/connections/${link_id}`, {
    method: "DELETE",
  });
}

export function getIsolationTrace(
  asset_uid: string,
  options?: { spatial_fallback?: boolean; radius_m?: number },
): Promise<IsolationTraceResponse> {
  const params = new URLSearchParams();
  if (options?.spatial_fallback === false) params.set("spatial_fallback", "false");
  if (options?.radius_m) params.set("radius_m", String(options.radius_m));
  const qs = params.toString();
  return apiJson<IsolationTraceResponse>(
    `/api/v1/assets/${encodeURIComponent(asset_uid)}/isolation${qs ? `?${qs}` : ""}`,
  );
}
