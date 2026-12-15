import { apiJson } from "./apiClient";

export interface OroAssetSummary {
  id: number;
  asset_uid: string;
  class_code: string;
  status: string;
  address_cached: string | null;
  condition: number | null;
  criticality: number | null;
  diameter_mm: number | null;
  turns_to_close?: number | null;
  bagged?: boolean;
  tie_notes?: string | null;
  operable?: boolean;
  inoperable_reason?: string | null;
  distance_m?: number;
  geometry?: { type: string; coordinates: unknown } | null;
}

export interface BlastRadiusDelta {
  triggered: boolean;
  skipped_valve_count: number;
  extra_valves_to_close: number;
  extra_mains: number;
  extra_hydrants: number;
  extra_buildings: number;
  extra_units: number;
  extra_occupants: number;
}

export interface OroAffectedAddress {
  address_id: number;
  civic_number: string | null;
  street_name: string | null;
  full_address: string;
  occupancy_type: string;
  unit_count: number;
  estimated_occupants: number;
  is_critical_facility: boolean;
  critical_facility_type: string | null;
  lateral_id?: number | null;
  curb_stop_tie_notes?: string | null;
  cleanout_tie_notes?: string | null;
  main_asset_id?: number | null;
  lat?: number | null;
  lng?: number | null;
  lateral_geometry?: { type: string; coordinates: unknown } | null;
}

export interface OroCriticalFacilityAlert extends OroAffectedAddress {
  alert?: string;
}

export interface OroIsolationImpact {
  estimated_people_affected: number;
  buildings_affected: number;
  units_affected: number;
  out_of_service_hydrants: number;
  critical_facility_count: number;
  blast_radius_delta?: BlastRadiusDelta;
}

export interface OroIsolationTraceResponse {
  mode: "topology" | "spatial_fallback";
  radius_m: number | null;
  target: OroAssetSummary;
  isolation_valves: OroAssetSummary[];
  skipped_valves?: OroAssetSummary[];
  affected_hydrants: OroAssetSummary[];
  affected_mains: OroAssetSummary[];
  other_affected: OroAssetSummary[];
  affected_addresses?: OroAffectedAddress[];
  critical_facilities?: OroCriticalFacilityAlert[];
  impact?: OroIsolationImpact;
  truncated: boolean;
  summary: {
    valves_to_close: number;
    skipped_valves?: number;
    affected_hydrants: number;
    affected_mains: number;
    other_affected: number;
    buildings_affected?: number;
    units_affected?: number;
    estimated_people_affected?: number;
    critical_facilities?: number;
  };
}

export type OroPriority = "low" | "normal" | "high" | "emergency";

export interface DispatchedWorkOrderStop {
  asset_id: number;
  asset_uid: string;
  class_code: string;
  role: string;
  sequence: number;
  notes: string | null;
  tie_notes: string | null;
}

export interface DispatchedWorkOrderSummary {
  id: number;
  wo_number: string;
  type: string;
  category: string;
  priority: string;
  status: string;
  title: string;
  description: string | null;
  asset_uid: string;
  reported_by: number | null;
  assigned_to: number | null;
  crew_id: number | null;
  attrs?: Record<string, unknown>;
  assets?: DispatchedWorkOrderStop[];
  created_at: string;
  updated_at: string;
}

export interface IsolationDispatchRequest {
  title?: string;
  description?: string;
  assigned_to?: number;
  crew_id?: number;
  priority?: OroPriority;
  spatial_fallback?: boolean;
  radius_m?: number;
  bypass_valve_ids?: number[];
}

export interface IsolationDispatchResponse {
  work_order: DispatchedWorkOrderSummary;
  trace: OroIsolationTraceResponse;
}

export interface PacpDefectItem {
  code: string | null;
  distance_m: number | null;
  severity: string | number | null;
  clock_from: string | number | null;
  clock_to: string | number | null;
  remarks: string | null;
}

export interface PacpInspectionSummary {
  inspection_number: string;
  asset_id: number | null;
  asset_uid: string | null;
  inspected_at: string;
  status: string;
  overall_condition: number | null;
  structural_rating: number | null;
  om_rating: number | null;
  ratings?: Record<string, unknown>;
  defect_count: number;
  defects: PacpDefectItem[];
  notes: string | null;
}

export interface SewerTraceResponse {
  mode: "topology" | "spatial_fallback";
  radius_m?: number | null;
  target: OroAssetSummary;
  setup_manhole?: OroAssetSummary | null;
  check_manhole?: OroAssetSummary | null;
  downstream_manholes: OroAssetSummary[];
  upstream_manholes: OroAssetSummary[];
  upstream_mains: OroAssetSummary[];
  upstream_surcharge_risk_homes: OroAffectedAddress[];
  pacp_defects: PacpInspectionSummary[];
  truncated?: boolean;
  summary: {
    has_setup_manhole: boolean;
    has_check_manhole: boolean;
    upstream_mains_count: number;
    surcharge_risk_buildings: number;
    surcharge_risk_units: number;
    surcharge_risk_occupants: number;
    critical_facility_count: number;
    pacp_defect_count: number;
  };
}

export interface SewerTraceDispatchRequest {
  title?: string;
  description?: string;
  assigned_to?: number;
  crew_id?: number;
  priority?: OroPriority;
  spatial_fallback?: boolean;
  radius_m?: number;
}

export interface SewerTraceDispatchResponse {
  work_order: DispatchedWorkOrderSummary;
  trace: SewerTraceResponse;
}

export interface HydrantBagRequest {
  reason?: string;
  fire_dept_notified?: boolean;
  fire_dept_notified_at?: string;
  fire_dept_contact?: string;
  fire_dept_reference?: string;
  notes?: string;
}

export interface HydrantUnbagRequest {
  fire_dept_notified?: boolean;
  fire_dept_return_notified_at?: string;
  fire_dept_contact?: string;
  fire_dept_reference?: string;
  notes?: string;
}

export interface HydrantBagStatus {
  bagged: boolean;
  bagged_at?: string | null;
  bagged_by_user_id?: number | null;
  previous_status?: string | null;
  reason?: string | null;
  fire_dept_notified?: boolean;
  fire_dept_notified_at?: string | null;
  fire_dept_contact?: string | null;
  fire_dept_reference?: string | null;
  notes?: string | null;
  returned_to_service_at?: string | null;
  returned_by_user_id?: number | null;
  fire_dept_return_notified_at?: string | null;
}

export interface HydrantBagResponse {
  asset_uid: string;
  class_code: string;
  status: string;
  bagged: boolean;
  bag_status: HydrantBagStatus | null;
  attrs: Record<string, unknown>;
  tie_notes: string | null;
  updated_at: string;
}

export interface WaterQualityReadingCreate {
  free_chlorine_mg_l?: number | null;
  total_chlorine_mg_l?: number | null;
  turbidity_ntu?: number | null;
  temperature_c?: number | null;
  flush_duration_min?: number | null;
  notes?: string | null;
  sampled_at?: string;
  wo_number?: string;
}

export interface WaterQualityReadingOut {
  id: number;
  asset_id: number;
  asset_uid: string | null;
  asset_class_code: string | null;
  asset_address: string | null;
  work_order_id: number | null;
  wo_number: string | null;
  recorded_by: number | null;
  recorded_by_name: string | null;
  sampled_at: string;
  free_chlorine_mg_l: string | null;
  total_chlorine_mg_l: string | null;
  turbidity_ntu: string | null;
  temperature_c: string | null;
  flush_duration_min: number | null;
  low_residual_flag: boolean;
  oro_reviewed_at: string | null;
  oro_reviewed_by: number | null;
  oro_reviewed_by_name: string | null;
  oro_notes: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface WaterQualityReadingsResponse {
  items: WaterQualityReadingOut[];
  page: number;
  page_size: number;
  total: number;
}

export const OREG_170_MIN_FREE_CHLORINE_MG_L = 0.05;

function appendBypassValveIds(qs: string, bypassValveIds?: number[]): string {
  const clean = (bypassValveIds ?? []).filter((id) => Number.isInteger(id) && id > 0);
  if (clean.length === 0) return qs;
  const suffix = `bypass_valve_ids=${clean.join(",")}`;
  return qs ? `${qs}&${suffix}` : suffix;
}

export function getOroIsolationTrace(
  assetUid: string,
  options?: { spatial_fallback?: boolean; radius_m?: number; bypass_valve_ids?: number[] },
): Promise<OroIsolationTraceResponse> {
  const params = new URLSearchParams();
  params.set("spatial_fallback", options?.spatial_fallback === false ? "false" : "true");
  params.set("radius_m", String(options?.radius_m ?? 150));
  const qs = appendBypassValveIds(params.toString(), options?.bypass_valve_ids);
  return apiJson<OroIsolationTraceResponse>(
    `/api/v1/assets/${encodeURIComponent(assetUid)}/isolation?${qs}`,
  );
}

export const fetchIsolationTrace = getOroIsolationTrace;

export function dispatchIsolationWorkOrder(
  assetUid: string,
  body: IsolationDispatchRequest = {},
): Promise<IsolationDispatchResponse> {
  return apiJson<IsolationDispatchResponse>(
    `/api/v1/assets/${encodeURIComponent(assetUid)}/isolation/dispatch`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function doorHangerPdfUrl(
  assetUid: string,
  options?: { spatial_fallback?: boolean; radius_m?: number; bypass_valve_ids?: number[] },
): string {
  const params = new URLSearchParams();
  params.set("spatial_fallback", options?.spatial_fallback === false ? "false" : "true");
  if (options?.radius_m) params.set("radius_m", String(options.radius_m));
  const qs = appendBypassValveIds(params.toString(), options?.bypass_valve_ids);
  return `/api/v1/assets/${encodeURIComponent(assetUid)}/door-hanger.pdf?${qs}`;
}

export function getSewerClearingTrace(
  assetUid: string,
  options?: { spatial_fallback?: boolean; radius_m?: number },
): Promise<SewerTraceResponse> {
  const params = new URLSearchParams();
  params.set("spatial_fallback", options?.spatial_fallback === false ? "false" : "true");
  params.set("radius_m", String(options?.radius_m ?? 150));
  return apiJson<SewerTraceResponse>(
    `/api/v1/assets/${encodeURIComponent(assetUid)}/sewer-trace?${params.toString()}`,
  );
}

export function dispatchSewerClearingWorkOrder(
  assetUid: string,
  body: SewerTraceDispatchRequest = {},
): Promise<SewerTraceDispatchResponse> {
  return apiJson<SewerTraceDispatchResponse>(
    `/api/v1/assets/${encodeURIComponent(assetUid)}/sewer-trace/dispatch`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function bagHydrant(
  assetUid: string,
  body: HydrantBagRequest = {},
): Promise<HydrantBagResponse> {
  return apiJson<HydrantBagResponse>(`/api/v1/assets/${encodeURIComponent(assetUid)}/bag`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function unbagHydrant(
  assetUid: string,
  body: HydrantUnbagRequest = {},
): Promise<HydrantBagResponse> {
  return apiJson<HydrantBagResponse>(`/api/v1/assets/${encodeURIComponent(assetUid)}/unbag`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function logAssetResidual(
  assetUid: string,
  body: WaterQualityReadingCreate,
): Promise<WaterQualityReadingOut> {
  return apiJson<WaterQualityReadingOut>(
    `/api/v1/assets/${encodeURIComponent(assetUid)}/residuals`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function listWaterQualityReadings(options?: {
  asset_uid?: string;
  low_residual_only?: boolean;
  unreviewed_only?: boolean;
  page?: number;
  page_size?: number;
}): Promise<WaterQualityReadingsResponse> {
  const params = new URLSearchParams();
  if (options?.asset_uid) params.set("asset_uid", options.asset_uid);
  if (options?.low_residual_only) params.set("low_residual_only", "true");
  if (options?.unreviewed_only) params.set("unreviewed_only", "true");
  if (options?.page) params.set("page", String(options.page));
  if (options?.page_size) params.set("page_size", String(options.page_size));
  const qs = params.toString();
  return apiJson<WaterQualityReadingsResponse>(
    `/api/v1/water-quality/readings${qs ? `?${qs}` : ""}`,
  );
}
