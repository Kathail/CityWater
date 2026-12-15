import { apiJson } from "../../lib/apiClient";

export type SrCategory =
  | "low_pressure"
  | "no_water"
  | "sewer_backup"
  | "flooding"
  | "odour"
  | "damaged_asset"
  | "discoloured_water"
  | "water_quality"
  | "other";

export type SrDomain = "water" | "sewer" | "storm";
export type SrStatus = "new" | "triaged" | "dispatched" | "closed" | "duplicate";
export type SrPriority = "low" | "normal" | "high" | "emergency";
export type SrClosureReason = "resolved" | "duplicate" | "no_action" | "false_alarm" | "deferred";

export interface ServiceRequestRead {
  id: number;
  sr_number: string;
  category: SrCategory;
  domain: SrDomain;
  status: SrStatus;
  priority: SrPriority;
  reported_at: string;
  caller_name: string | null;
  caller_phone: string | null;
  caller_email: string | null;
  reported_address: string | null;
  asset_id: number | null;
  asset_uid: string | null;
  location: { type: "Point"; coordinates: [number, number] } | null;
  description: string | null;
  intake_user_id: number | null;
  work_order_id: number | null;
  work_order_number: string | null;
  closed_at: string | null;
  closure_notes: string | null;
  closure_reason: SrClosureReason | null;
  duplicate_of_sr_number: string | null;
  attrs: Record<string, unknown>;
  task_definition_code: string | null;
  task_data: Record<string, unknown>;
  areas: Array<{
    id: number;
    code: string;
    name: string;
    kind: "maintenance" | "water_system" | "sewer_system" | "storm_system";
    color: string | null;
  }>;
  created_at: string;
  updated_at: string;
}

export interface DuplicateCandidate {
  sr_number: string;
  reported_at: string;
  distance_m: number;
  status: SrStatus;
  category: SrCategory;
  description: string | null;
}

export interface ServiceRequestListItem {
  sr_number: string;
  category: SrCategory;
  domain: SrDomain;
  status: SrStatus;
  priority: SrPriority;
  reported_at: string;
  caller_name: string | null;
  reported_address: string | null;
  work_order_number: string | null;
  created_at: string;
}

export interface ServiceRequestListResponse {
  items: ServiceRequestListItem[];
  page: number;
  page_size: number;
  total: number;
}

export interface ServiceRequestListParams {
  status?: SrStatus;
  /** Comma-separated multi-status filter — e.g. "new,triaged". */
  status_in?: string;
  priority?: SrPriority;
  category?: SrCategory;
  domain?: SrDomain;
  asset_uid?: string;
  since?: string;
  q?: string;
  page?: number;
  page_size?: number;
}

export interface ServiceRequestCreateInput {
  category: SrCategory;
  domain: SrDomain;
  priority?: SrPriority;
  caller_name?: string;
  caller_phone?: string;
  caller_email?: string;
  reported_address?: string;
  location?: { type: "Point"; coordinates: [number, number] };
  description?: string;
  reported_at?: string;
}

export interface ServiceRequestCreateResponse {
  service_request: ServiceRequestRead;
  duplicates: DuplicateCandidate[];
}

export interface ServiceRequestUpdateInput {
  category?: SrCategory;
  domain?: SrDomain;
  priority?: SrPriority;
  status?: Exclude<SrStatus, "dispatched">;
  caller_name?: string | null;
  caller_phone?: string | null;
  caller_email?: string | null;
  reported_address?: string | null;
  location?: { type: "Point"; coordinates: [number, number] } | null;
  description?: string | null;
  closure_notes?: string | null;
  closure_reason?: SrClosureReason | null;
  duplicate_of_sr_number?: string | null;
  task_data?: Record<string, unknown>;
}

export interface DispatchInput {
  work_order: {
    title: string;
    description?: string;
    category?:
      | "main_break"
      | "flushing"
      | "valve_exercise"
      | "cleaning"
      | "inspection"
      | "investigation"
      | "repair"
      | "install"
      | "other";
    priority?: SrPriority;
    asset_uid?: string;
    assigned_to?: number;
    crew_id?: number;
    scheduled_for?: string;
    due_by?: string;
  };
}

export function listServiceRequests(
  params: ServiceRequestListParams = {},
): Promise<ServiceRequestListResponse> {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") search.set(k, String(v));
  }
  const qs = search.toString();
  return apiJson<ServiceRequestListResponse>(`/api/v1/service-requests${qs ? `?${qs}` : ""}`);
}

export function getServiceRequest(sr_number: string): Promise<ServiceRequestRead> {
  return apiJson<ServiceRequestRead>(`/api/v1/service-requests/${encodeURIComponent(sr_number)}`);
}

export function createServiceRequest(
  input: ServiceRequestCreateInput,
): Promise<ServiceRequestCreateResponse> {
  return apiJson<ServiceRequestCreateResponse>("/api/v1/service-requests", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateServiceRequest(
  sr_number: string,
  patch: ServiceRequestUpdateInput,
): Promise<ServiceRequestRead> {
  return apiJson<ServiceRequestRead>(`/api/v1/service-requests/${encodeURIComponent(sr_number)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function dispatchServiceRequest(
  sr_number: string,
  input: DispatchInput,
): Promise<ServiceRequestRead> {
  return apiJson<ServiceRequestRead>(
    `/api/v1/service-requests/${encodeURIComponent(sr_number)}/dispatch`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export interface BulkDispatchDefaults {
  category?:
    | "main_break"
    | "flushing"
    | "valve_exercise"
    | "cleaning"
    | "inspection"
    | "investigation"
    | "repair"
    | "install"
    | "other";
  priority?: SrPriority | null;
  crew_id?: number | null;
  assigned_to?: number | null;
  scheduled_for?: string | null;
  due_by?: string | null;
}

export interface BulkDispatchResultRow {
  sr_number: string;
  wo_number: string | null;
  assigned_to: number | null;
  skipped: boolean;
  reason: string | null;
}

export interface BulkDispatchResponse {
  dispatched: BulkDispatchResultRow[];
  skipped: BulkDispatchResultRow[];
}

export function bulkDispatchServiceRequests(input: {
  sr_numbers: string[];
  defaults: BulkDispatchDefaults;
}): Promise<BulkDispatchResponse> {
  return apiJson<BulkDispatchResponse>("/api/v1/service-requests/bulk-dispatch", {
    method: "POST",
    body: JSON.stringify(input),
  });
}
