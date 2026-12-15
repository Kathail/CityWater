import { apiJson } from "./apiClient";

/**
 * Typed API client for Phase 8:
 *  - Read-Only SCADA / AMI Telemetry Context (zero plant control)
 *  - 2-Step Bacti Sample Checklist (O. Reg. 170/03 Category 2 watermain breaks)
 */

export type ScadaPointCategory =
  | "zone_pressure"
  | "reservoir_level"
  | "tank_level"
  | "booster_pump"
  | "lift_station_wet_well"
  | "wet_well"
  | (string & Record<never, never>);

export type ScadaPointStatus =
  | "normal"
  | "warning"
  | "alarm"
  | "offline"
  | (string & Record<never, never>);

export type ScadaAlarmSeverity =
  | "warning"
  | "alarm"
  | "critical"
  | "emergency"
  | (string & Record<never, never>);

export type ScadaAlarmStatus =
  | "active"
  | "acknowledged"
  | "cleared"
  | "resolved"
  | (string & Record<never, never>);

export interface ScadaTelemetryPoint {
  id: number;
  point_code: string;
  name: string;
  category: ScadaPointCategory;
  value: number | string | null;
  unit: string | null;
  status: ScadaPointStatus;
  quality?: string | null;
  low_threshold?: number | string | null;
  high_threshold?: number | string | null;
  asset_uid?: string | null;
  service_area_id?: number | null;
  service_area_name?: string | null;
  distance_m?: number | null;
  recorded_at: string | null;
  updated_at?: string | null;
}

export interface ScadaAlarm {
  id: number;
  alarm_key?: string | null;
  point_id?: number | null;
  point_code?: string | null;
  point_name?: string | null;
  category?: ScadaPointCategory | null;
  severity: ScadaAlarmSeverity;
  status: ScadaAlarmStatus;
  message: string;
  occurrence_count: number;
  first_seen_at?: string | null;
  last_seen_at?: string | null;
  triggered_at?: string | null;
  acknowledged_at?: string | null;
  acknowledged_by?: number | null;
  acknowledged_by_name?: string | null;
  asset_uid?: string | null;
  wo_number?: string | null;
  sr_number?: string | null;
}

export interface ScadaContextSummary {
  total_points: number;
  active_alarms: number;
  warning_points: number;
  alarm_points: number;
}

export interface ScadaContextResponse {
  points: ScadaTelemetryPoint[];
  alarms: ScadaAlarm[];
  summary: ScadaContextSummary;
}

export interface ScadaContextQuery {
  asset_uid?: string;
  service_area_id?: number;
  lat?: number;
  lng?: number;
  radius_m?: number;
}

export interface ScadaWebhookSecretRequest {
  auto_intake?: boolean;
  rotate?: boolean;
}

export interface ScadaWebhookSecretResponse {
  webhook_secret: string;
  auto_intake: boolean;
}

export type BactiChecklistStatus =
  | "awaiting_1st_sample"
  | "awaiting_2nd_clear_sample"
  | "failed_resample_required"
  | "cleared";

export type BactiSampleResult = "pending" | "clear" | "positive";

export interface BactiChecklist {
  id: number;
  status: BactiChecklistStatus;
  wo_number: string | null;
  work_order_id?: number | null;
  report_number?: string | null;
  asset_uid: string | null;
  asset_address?: string | null;
  break_category?: string | null;
  break_repaired_at: string | null;
  sample_1_due_at?: string | null;
  sample_1_collected_at: string | null;
  sample_1_result: BactiSampleResult | null;
  sample_1_lab_ref: string | null;
  sample_2_due_at?: string | null;
  sample_2_collected_at: string | null;
  sample_2_result: BactiSampleResult | null;
  sample_2_lab_ref: string | null;
  ready_for_oro_clear?: boolean;
  oro_cleared_at?: string | null;
  oro_cleared_by?: number | null;
  oro_cleared_by_name?: string | null;
  oro_notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface BactiChecklistSummary {
  awaiting_1st_sample: number;
  awaiting_2nd_clear_sample: number;
  failed_resample_required: number;
  cleared: number;
  active_total: number;
}

export interface BactiChecklistListResponse {
  items: BactiChecklist[];
  summary: BactiChecklistSummary;
}

export interface BactiChecklistQuery {
  status?: BactiChecklistStatus;
  wo_number?: string;
  asset_uid?: string;
}

export interface BactiChecklistCreateRequest {
  wo_number?: string;
  report_number?: string;
  asset_uid?: string;
  break_repaired_at?: string;
}

export interface BactiChecklistUpdateRequest {
  sample_1_result?: BactiSampleResult | null;
  sample_1_collected_at?: string | null;
  sample_1_lab_ref?: string | null;
  sample_2_result?: BactiSampleResult | null;
  sample_2_collected_at?: string | null;
  sample_2_lab_ref?: string | null;
}

export interface BactiOroClearRequest {
  oro_notes?: string;
}

export function scadaContextQueryKey(query: ScadaContextQuery = {}) {
  return [
    "scada-context",
    query.asset_uid ?? null,
    query.service_area_id ?? null,
    query.lat ?? null,
    query.lng ?? null,
    query.radius_m ?? null,
  ] as const;
}

export function bactiChecklistsQueryKey(query: BactiChecklistQuery = {}) {
  return [
    "water-quality-bacti",
    query.status ?? null,
    query.wo_number ?? null,
    query.asset_uid ?? null,
  ] as const;
}

export function getScadaContext(query: ScadaContextQuery = {}): Promise<ScadaContextResponse> {
  const params = new URLSearchParams();
  if (query.asset_uid) params.set("asset_uid", query.asset_uid);
  if (query.service_area_id !== undefined) {
    params.set("service_area_id", String(query.service_area_id));
  }
  if (query.lat !== undefined) params.set("lat", String(query.lat));
  if (query.lng !== undefined) params.set("lng", String(query.lng));
  if (query.radius_m !== undefined) params.set("radius_m", String(query.radius_m));
  const qs = params.toString();
  return apiJson<ScadaContextResponse>(`/api/v1/scada/context${qs ? `?${qs}` : ""}`);
}

export function acknowledgeScadaAlarm(alarmId: number): Promise<ScadaAlarm> {
  return apiJson<ScadaAlarm>(`/api/v1/scada/alarms/${encodeURIComponent(String(alarmId))}/ack`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function rotateScadaWebhookSecret(
  body: ScadaWebhookSecretRequest = {},
): Promise<ScadaWebhookSecretResponse> {
  return apiJson<ScadaWebhookSecretResponse>("/api/v1/scada/webhook-secret", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function listBactiChecklists(
  query: BactiChecklistQuery = {},
): Promise<BactiChecklistListResponse> {
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (query.wo_number) params.set("wo_number", query.wo_number);
  if (query.asset_uid) params.set("asset_uid", query.asset_uid);
  const qs = params.toString();
  return apiJson<BactiChecklistListResponse>(`/api/v1/water-quality/bacti${qs ? `?${qs}` : ""}`);
}

export function createBactiChecklist(
  body: BactiChecklistCreateRequest = {},
): Promise<BactiChecklist> {
  return apiJson<BactiChecklist>("/api/v1/water-quality/bacti", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function updateBactiChecklist(
  checklistId: number,
  body: BactiChecklistUpdateRequest,
): Promise<BactiChecklist> {
  return apiJson<BactiChecklist>(
    `/api/v1/water-quality/bacti/${encodeURIComponent(String(checklistId))}`,
    {
      method: "PATCH",
      body: JSON.stringify(body),
    },
  );
}

export function oroClearBactiChecklist(
  checklistId: number,
  body: BactiOroClearRequest = {},
): Promise<BactiChecklist> {
  return apiJson<BactiChecklist>(
    `/api/v1/water-quality/bacti/${encodeURIComponent(String(checklistId))}/oro-clear`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}
