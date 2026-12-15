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

type RawRecord = Record<string, unknown>;

function normalizeScadaPoint(raw: RawRecord): ScadaTelemetryPoint {
  return {
    id: Number(raw.id),
    point_code: String(raw.point_code ?? raw.point_key ?? ""),
    name: String(raw.name ?? raw.label ?? ""),
    category: String(raw.category ?? raw.point_type ?? "zone_pressure") as ScadaPointCategory,
    value: (raw.value as number | string | null) ?? null,
    unit: (raw.unit as string | null) ?? null,
    status: String(raw.status ?? "normal") as ScadaPointStatus,
    quality: (raw.quality as string | null) ?? null,
    low_threshold: (raw.low_threshold as number | string | null) ?? null,
    high_threshold: (raw.high_threshold as number | string | null) ?? null,
    asset_uid: (raw.asset_uid as string | null) ?? null,
    service_area_id: (raw.service_area_id as number | null) ?? null,
    service_area_name: (raw.service_area_name as string | null) ?? null,
    distance_m: typeof raw.distance_m === "number" ? raw.distance_m : null,
    recorded_at: (raw.recorded_at ?? raw.observed_at ?? null) as string | null,
    updated_at: (raw.updated_at as string | null) ?? null,
  };
}

function normalizeScadaAlarm(raw: RawRecord): ScadaAlarm {
  return {
    id: Number(raw.id),
    alarm_key: (raw.alarm_key ?? raw.dedup_key ?? null) as string | null,
    point_id: (raw.point_id as number | null) ?? null,
    point_code: (raw.point_code ?? raw.point_key ?? null) as string | null,
    point_name: (raw.point_name ?? raw.point_label ?? null) as string | null,
    category: (raw.category ?? raw.point_type ?? null) as ScadaPointCategory | null,
    severity: String(raw.severity ?? "warning") as ScadaAlarmSeverity,
    status: String(raw.status ?? "active") as ScadaAlarmStatus,
    message: String(raw.message ?? ""),
    occurrence_count: Number(raw.occurrence_count ?? raw.occurrences ?? 1),
    first_seen_at: (raw.first_seen_at as string | null) ?? null,
    last_seen_at: (raw.last_seen_at as string | null) ?? null,
    triggered_at: (raw.triggered_at ?? raw.first_seen_at ?? null) as string | null,
    acknowledged_at: (raw.acknowledged_at as string | null) ?? null,
    acknowledged_by: (raw.acknowledged_by as number | null) ?? null,
    acknowledged_by_name: (raw.acknowledged_by_name as string | null) ?? null,
    asset_uid: (raw.asset_uid as string | null) ?? null,
    wo_number: (raw.wo_number as string | null) ?? null,
    sr_number: (raw.sr_number as string | null) ?? null,
  };
}

function normalizeBactiChecklist(raw: RawRecord): BactiChecklist {
  return {
    id: Number(raw.id),
    status: String(raw.status ?? "awaiting_1st_sample") as BactiChecklistStatus,
    wo_number: (raw.wo_number as string | null) ?? null,
    work_order_id: (raw.work_order_id as number | null) ?? null,
    report_number: (raw.report_number as string | null) ?? null,
    asset_uid: (raw.asset_uid as string | null) ?? null,
    asset_address: (raw.asset_address as string | null) ?? null,
    break_category: (raw.break_category ?? raw.category ?? null) as string | null,
    break_repaired_at: (raw.break_repaired_at as string | null) ?? null,
    sample_1_due_at: (raw.sample_1_due_at as string | null) ?? null,
    sample_1_collected_at: (raw.sample_1_collected_at as string | null) ?? null,
    sample_1_result: (raw.sample_1_result as BactiSampleResult | null) ?? null,
    sample_1_lab_ref: (raw.sample_1_lab_ref as string | null) ?? null,
    sample_2_due_at: (raw.sample_2_due_at as string | null) ?? null,
    sample_2_collected_at: (raw.sample_2_collected_at as string | null) ?? null,
    sample_2_result: (raw.sample_2_result as BactiSampleResult | null) ?? null,
    sample_2_lab_ref: (raw.sample_2_lab_ref as string | null) ?? null,
    ready_for_oro_clear:
      typeof raw.ready_for_oro_clear === "boolean" ? raw.ready_for_oro_clear : undefined,
    oro_cleared_at: (raw.oro_cleared_at as string | null) ?? null,
    oro_cleared_by: (raw.oro_cleared_by as number | null) ?? null,
    oro_cleared_by_name: (raw.oro_cleared_by_name as string | null) ?? null,
    oro_notes: (raw.oro_notes as string | null) ?? null,
    created_at: (raw.created_at as string | undefined) ?? undefined,
    updated_at: (raw.updated_at as string | undefined) ?? undefined,
  };
}

export async function getScadaContext(
  query: ScadaContextQuery = {},
): Promise<ScadaContextResponse> {
  const params = new URLSearchParams();
  if (query.asset_uid) params.set("asset_uid", query.asset_uid);
  if (query.service_area_id !== undefined) {
    params.set("service_area_id", String(query.service_area_id));
  }
  if (query.lat !== undefined) params.set("lat", String(query.lat));
  if (query.lng !== undefined) params.set("lng", String(query.lng));
  if (query.radius_m !== undefined) params.set("radius_m", String(query.radius_m));
  const qs = params.toString();
  const raw = await apiJson<RawRecord>(`/api/v1/scada/context${qs ? `?${qs}` : ""}`);
  const points = Array.isArray(raw.points)
    ? (raw.points as RawRecord[]).map(normalizeScadaPoint)
    : [];
  const alarms = Array.isArray(raw.alarms)
    ? (raw.alarms as RawRecord[]).map(normalizeScadaAlarm)
    : [];
  const rawSummary = (raw.summary ?? {}) as RawRecord;
  return {
    points,
    alarms,
    summary: {
      total_points: Number(rawSummary.total_points ?? points.length),
      active_alarms: Number(
        rawSummary.active_alarms ?? alarms.filter((a) => a.status === "active").length,
      ),
      warning_points: Number(
        rawSummary.warning_points ?? points.filter((p) => p.status === "warning").length,
      ),
      alarm_points: Number(
        rawSummary.alarm_points ?? points.filter((p) => p.status === "alarm").length,
      ),
    },
  };
}

export async function acknowledgeScadaAlarm(alarmId: number): Promise<ScadaAlarm> {
  const raw = await apiJson<RawRecord>(
    `/api/v1/scada/alarms/${encodeURIComponent(String(alarmId))}/ack`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
  return normalizeScadaAlarm(raw);
}

export async function rotateScadaWebhookSecret(
  body: ScadaWebhookSecretRequest = {},
): Promise<ScadaWebhookSecretResponse> {
  const payload: RawRecord = {};
  if (body.auto_intake !== undefined) {
    payload.scada_auto_intake = body.auto_intake;
  }
  const raw = await apiJson<RawRecord>("/api/v1/scada/webhook-secret", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return {
    webhook_secret: String(raw.webhook_secret ?? raw.secret ?? ""),
    auto_intake: Boolean(raw.auto_intake ?? raw.scada_auto_intake ?? false),
  };
}

export async function listBactiChecklists(
  query: BactiChecklistQuery = {},
): Promise<BactiChecklistListResponse> {
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (query.wo_number) params.set("wo_number", query.wo_number);
  if (query.asset_uid) params.set("asset_uid", query.asset_uid);
  const qs = params.toString();
  const raw = await apiJson<RawRecord>(`/api/v1/water-quality/bacti${qs ? `?${qs}` : ""}`);
  const items = Array.isArray(raw.items)
    ? (raw.items as RawRecord[]).map(normalizeBactiChecklist)
    : [];
  const rawSummary = (raw.summary ?? {}) as RawRecord;
  return {
    items,
    summary: {
      awaiting_1st_sample: Number(rawSummary.awaiting_1st_sample ?? 0),
      awaiting_2nd_clear_sample: Number(rawSummary.awaiting_2nd_clear_sample ?? 0),
      failed_resample_required: Number(rawSummary.failed_resample_required ?? 0),
      cleared: Number(rawSummary.cleared ?? 0),
      active_total: Number(rawSummary.active_total ?? 0),
    },
  };
}

export async function createBactiChecklist(
  body: BactiChecklistCreateRequest = {},
): Promise<BactiChecklist> {
  const raw = await apiJson<RawRecord>("/api/v1/water-quality/bacti", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return normalizeBactiChecklist(raw);
}

export async function updateBactiChecklist(
  checklistId: number,
  body: BactiChecklistUpdateRequest,
): Promise<BactiChecklist> {
  const raw = await apiJson<RawRecord>(
    `/api/v1/water-quality/bacti/${encodeURIComponent(String(checklistId))}`,
    {
      method: "PATCH",
      body: JSON.stringify(body),
    },
  );
  return normalizeBactiChecklist(raw);
}

export async function oroClearBactiChecklist(
  checklistId: number,
  body: BactiOroClearRequest = {},
): Promise<BactiChecklist> {
  const raw = await apiJson<RawRecord>(
    `/api/v1/water-quality/bacti/${encodeURIComponent(String(checklistId))}/oro-clear`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
  return normalizeBactiChecklist(raw);
}
