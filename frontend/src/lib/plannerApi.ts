import { apiJson } from "./apiClient";

/**
 * Typed API client for the v2+ Maintenance Planner Workspace (`/api/v1/planner/*`).
 *
 * Covers all six planner domains:
 * 1. Regulatory compliance dashboard (`GET /api/v1/planner/compliance`)
 * 2. Conditional JSONB PM rules (`GET/POST/PATCH/DELETE /api/v1/planner/pm-rules`)
 * 3. Spatial route cluster preview & commit (`POST /api/v1/planner/cluster-preview`, `cluster-commit`)
 * 4. Closed-loop defect backlog (`GET/POST/PATCH /api/v1/planner/backlog`, `sync-defects`, `convert-wo`)
 * 5. 90-day crew workload forecast & deferred-PM aging (`GET /api/v1/planner/forecast`)
 * 6. Multi-year inspection programs (`GET/POST/PATCH/DELETE /api/v1/planner/programs`)
 */

// ---- Shared Domain Constants ----

export const PLANNER_ASSET_CLASSES: ReadonlyArray<{ code: string; label: string }> = [
  { code: "WAT_MAIN", label: "WAT_MAIN · Water Main" },
  { code: "WAT_VLV", label: "WAT_VLV · Isolation Valve" },
  { code: "WAT_HYD", label: "WAT_HYD · Fire Hydrant" },
  { code: "WAT_SVC", label: "WAT_SVC · Water Service" },
  { code: "WAT_PRV", label: "WAT_PRV · Pressure Reducing Valve" },
  { code: "WAT_PMP", label: "WAT_PMP · Booster / Pump" },
  { code: "SAN_MAIN", label: "SAN_MAIN · Sanitary Main" },
  { code: "SAN_MH", label: "SAN_MH · Sanitary Manhole" },
  { code: "SAN_LFT", label: "SAN_LFT · Lift Station" },
  { code: "STM_MAIN", label: "STM_MAIN · Storm Main" },
  { code: "STM_MH", label: "STM_MH · Storm Manhole" },
  { code: "STM_CB", label: "STM_CB · Catch Basin" },
];

export const REGULATORY_FRAMEWORKS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "MECP", label: "MECP" },
  { value: "AWWA", label: "AWWA" },
  { value: "O. Reg. 170/03", label: "O. Reg. 170/03" },
  { value: "O. Reg. 588/17", label: "O. Reg. 588/17" },
  { value: "CSA", label: "CSA" },
  { value: "Internal SOP", label: "Internal SOP" },
];

export const PM_WORK_KINDS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "flushing", label: "Flushing" },
  { value: "valve_exercise", label: "Valve Exercising" },
  { value: "inspection", label: "Inspection" },
  { value: "cctv", label: "PACP CCTV" },
  { value: "jetting", label: "Sewer Jetting" },
  { value: "flow_test", label: "Hydrant Flow Test" },
  { value: "pm", label: "Preventive Maintenance" },
];

export const CONDITION_OPERATORS = ["=", "!=", ">", ">=", "<", "<=", "in"] as const;
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

export interface PmConditionClause {
  field: string;
  op: ConditionOperator;
  value: string | number | boolean | Array<string | number>;
}

// ---- 1. Regulatory Compliance ----

export type ComplianceStatus = "overdue" | "due_quarter" | "compliant";

export interface ComplianceSummary {
  total_assets: number;
  overdue_count: number;
  due_quarter_count: number;
  compliant_count: number;
  compliance_pct: number;
}

export interface ComplianceFrameworkMetric {
  framework: string;
  total_assets: number;
  overdue_count: number;
  due_quarter_count: number;
  compliant_count: number;
  compliance_pct: number;
}

export interface ComplianceAssetItem {
  asset_uid: string;
  class_code: string;
  framework: string;
  rule_id: number | null;
  rule_name: string;
  interval_days: number;
  last_completed_at: string | null;
  next_due_at: string | null;
  status: ComplianceStatus;
  days_overdue: number;
  days_until_due: number | null;
  location_label: string | null;
}

export interface ComplianceResponse {
  summary: ComplianceSummary;
  by_framework: ComplianceFrameworkMetric[];
  items: ComplianceAssetItem[];
  total: number;
}

export interface ComplianceParams {
  framework?: string;
  class_code?: string;
  status?: ComplianceStatus | "all";
  q?: string;
}

export function getComplianceDashboard(params: ComplianceParams = {}): Promise<ComplianceResponse> {
  const search = new URLSearchParams();
  if (params.framework && params.framework !== "all") search.set("framework", params.framework);
  if (params.class_code && params.class_code !== "all") search.set("class_code", params.class_code);
  if (params.status && params.status !== "all") search.set("status", params.status);
  if (params.q && params.q.trim()) search.set("q", params.q.trim());
  const qs = search.toString();
  return apiJson<ComplianceResponse>(`/api/v1/planner/compliance${qs ? `?${qs}` : ""}`);
}

// ---- 2. Conditional JSONB PM Rules ----

export interface PmRuleRead {
  id: number;
  name: string;
  class_code: string;
  work_kind: string;
  condition_json: Record<string, unknown>;
  interval_days: number;
  regulatory_framework: string | null;
  estimated_hours: number;
  priority_order: number;
  is_active: boolean;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface PmRuleListResponse {
  items: PmRuleRead[];
  total: number;
}

export interface PmRuleListParams {
  class_code?: string;
  framework?: string;
  is_active?: boolean;
}

export interface PmRuleCreateInput {
  name: string;
  class_code: string;
  work_kind?: string;
  condition_json: Record<string, unknown>;
  interval_days: number;
  regulatory_framework?: string | null;
  estimated_hours?: number;
  priority_order?: number;
  is_active?: boolean;
  notes?: string | null;
}

export type PmRuleUpdateInput = Partial<PmRuleCreateInput>;

export function listPmRules(params: PmRuleListParams = {}): Promise<PmRuleListResponse> {
  const search = new URLSearchParams();
  if (params.class_code && params.class_code !== "all") search.set("class_code", params.class_code);
  if (params.framework && params.framework !== "all") search.set("framework", params.framework);
  if (params.is_active !== undefined) search.set("is_active", params.is_active ? "true" : "false");
  const qs = search.toString();
  return apiJson<PmRuleListResponse>(`/api/v1/planner/pm-rules${qs ? `?${qs}` : ""}`);
}

export function createPmRule(input: PmRuleCreateInput): Promise<PmRuleRead> {
  return apiJson<PmRuleRead>("/api/v1/planner/pm-rules", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updatePmRule(ruleId: number, input: PmRuleUpdateInput): Promise<PmRuleRead> {
  return apiJson<PmRuleRead>(`/api/v1/planner/pm-rules/${encodeURIComponent(String(ruleId))}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function deletePmRule(ruleId: number): Promise<void> {
  return apiJson<void>(`/api/v1/planner/pm-rules/${encodeURIComponent(String(ruleId))}`, {
    method: "DELETE",
  });
}

// ---- 3. Spatial Route Clustering ----

export type ClusterAssetStatusFilter = "overdue" | "due_quarter" | "active" | "all";

export interface ClusterStop {
  asset_uid: string;
  class_code: string;
  lng: number;
  lat: number;
  status: string;
  days_overdue?: number;
  label?: string | null;
}

export interface RouteClusterCandidate {
  cluster_id: string;
  name: string;
  class_code: string;
  stop_count: number;
  estimated_hours: number;
  radius_m: number;
  centroid: [number, number]; // [lng, lat]
  stops: ClusterStop[];
}

export interface ClusterGeoJsonFeature {
  type: "Feature";
  geometry: {
    type: "Point" | "LineString" | "Polygon";
    coordinates: [number, number] | Array<[number, number]> | Array<Array<[number, number]>>;
  };
  properties: {
    cluster_id: string;
    asset_uid?: string;
    stop_index?: number;
    [key: string]: unknown;
  };
}

export interface ClusterGeoJsonCollection {
  type: "FeatureCollection";
  features: ClusterGeoJsonFeature[];
}

export interface ClusterPreviewInput {
  class_code: string;
  status: ClusterAssetStatusFilter;
  max_stops: number;
  max_radius_m: number;
  framework?: string | null;
}

export interface ClusterPreviewResponse {
  clusters: RouteClusterCandidate[];
  total_stops: number;
  unclustered_count: number;
  geojson?: ClusterGeoJsonCollection | null;
}

export interface ClusterCommitSelection {
  cluster_id: string;
  name: string;
  asset_uids: string[];
  estimated_hours?: number;
}

export interface ClusterCommitInput {
  class_code: string;
  title_prefix?: string;
  priority?: "emergency" | "high" | "normal" | "low";
  scheduled_for?: string | null;
  clusters: ClusterCommitSelection[];
}

export interface CommittedRouteWorkOrder {
  wo_number: string;
  title: string;
  stop_count: number;
  cluster_id?: string;
}

export interface ClusterCommitResponse {
  created_count: number;
  work_orders: CommittedRouteWorkOrder[];
}

export function previewRouteClusters(input: ClusterPreviewInput): Promise<ClusterPreviewResponse> {
  return apiJson<ClusterPreviewResponse>("/api/v1/planner/cluster-preview", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function commitRouteClusters(input: ClusterCommitInput): Promise<ClusterCommitResponse> {
  return apiJson<ClusterCommitResponse>("/api/v1/planner/cluster-commit", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

// ---- 4. Closed-Loop Defect Backlog ----

export type BacklogSourceType =
  | "seized_valve"
  | "frozen_service"
  | "pacp_defect"
  | "deferred_pm"
  | "inspection_fail"
  | "manual";

export type BacklogSeverity = "critical" | "high" | "medium" | "low";
export type BacklogStatus = "open" | "deferred" | "converted" | "closed";

export interface BacklogItemRead {
  id: number;
  asset_uid: string | null;
  class_code: string | null;
  title: string;
  description: string | null;
  source_type: BacklogSourceType;
  severity: BacklogSeverity;
  status: BacklogStatus;
  estimated_hours: number | null;
  detected_at: string;
  aging_days: number;
  deferred_until: string | null;
  deferral_reason: string | null;
  converted_wo_number: string | null;
  created_at: string;
  updated_at: string;
}

export interface BacklogListResponse {
  items: BacklogItemRead[];
  total: number;
}

export interface BacklogListParams {
  status?: BacklogStatus | "all";
  source_type?: BacklogSourceType | "all";
  severity?: BacklogSeverity | "all";
  q?: string;
}

export interface BacklogCreateInput {
  asset_uid?: string | null;
  class_code?: string | null;
  title: string;
  description?: string | null;
  source_type: BacklogSourceType;
  severity: BacklogSeverity;
  estimated_hours?: number | null;
}

export interface BacklogUpdateInput {
  status?: BacklogStatus;
  severity?: BacklogSeverity;
  estimated_hours?: number | null;
  deferred_until?: string | null;
  deferral_reason?: string | null;
  description?: string | null;
}

export interface BacklogSyncResponse {
  synced_count: number;
  created_count: number;
  updated_count: number;
}

export interface BacklogConvertWoInput {
  priority?: "emergency" | "high" | "normal" | "low";
  scheduled_for?: string | null;
  title?: string;
}

export interface BacklogConvertWoResponse {
  backlog_item_id: number;
  wo_number: string;
  title: string;
  status: string;
}

export function listBacklog(params: BacklogListParams = {}): Promise<BacklogListResponse> {
  const search = new URLSearchParams();
  if (params.status && params.status !== "all") search.set("status", params.status);
  if (params.source_type && params.source_type !== "all") {
    search.set("source_type", params.source_type);
  }
  if (params.severity && params.severity !== "all") search.set("severity", params.severity);
  if (params.q && params.q.trim()) search.set("q", params.q.trim());
  const qs = search.toString();
  return apiJson<BacklogListResponse>(`/api/v1/planner/backlog${qs ? `?${qs}` : ""}`);
}

export function createBacklogItem(input: BacklogCreateInput): Promise<BacklogItemRead> {
  return apiJson<BacklogItemRead>("/api/v1/planner/backlog", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateBacklogItem(
  itemId: number,
  input: BacklogUpdateInput,
): Promise<BacklogItemRead> {
  return apiJson<BacklogItemRead>(`/api/v1/planner/backlog/${encodeURIComponent(String(itemId))}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function syncFieldDefects(): Promise<BacklogSyncResponse> {
  return apiJson<BacklogSyncResponse>("/api/v1/planner/backlog/sync-defects", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function convertBacklogToWorkOrder(
  itemId: number,
  input: BacklogConvertWoInput = {},
): Promise<BacklogConvertWoResponse> {
  return apiJson<BacklogConvertWoResponse>(
    `/api/v1/planner/backlog/${encodeURIComponent(String(itemId))}/convert-wo`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

// ---- 5. 90-Day Forecast & Deferred-PM Aging ----

export interface ForecastWeekBucket {
  week_start: string;
  week_label: string;
  pm_hours: number;
  scheduled_hours: number;
  backlog_hours: number;
  total_hours: number;
  capacity_hours: number;
  utilization_pct: number;
  overloaded: boolean;
  wo_count: number;
}

export interface DeferredAgingBucket {
  count: number;
  estimated_hours: number;
}

export interface DeferredPmAgingSummary {
  bucket_0_30: DeferredAgingBucket;
  bucket_31_90: DeferredAgingBucket;
  bucket_90_plus: DeferredAgingBucket;
  total_deferred: number;
  total_deferred_hours: number;
}

export interface ForecastSummary {
  total_demand_hours: number;
  total_capacity_hours: number;
  avg_utilization_pct: number;
  overloaded_weeks: number;
  weekly_capacity_hours: number;
}

export interface ForecastResponse {
  summary: ForecastSummary;
  weeks: ForecastWeekBucket[];
  deferred_aging: DeferredPmAgingSummary;
}

export interface ForecastParams {
  weeks?: number;
  weekly_capacity_hours?: number;
}

export function getWorkloadForecast(params: ForecastParams = {}): Promise<ForecastResponse> {
  const search = new URLSearchParams();
  if (params.weeks !== undefined) search.set("weeks", String(params.weeks));
  if (params.weekly_capacity_hours !== undefined && params.weekly_capacity_hours > 0) {
    search.set("weekly_capacity_hours", String(params.weekly_capacity_hours));
  }
  const qs = search.toString();
  return apiJson<ForecastResponse>(`/api/v1/planner/forecast${qs ? `?${qs}` : ""}`);
}

// ---- 6. Multi-Year Inspection Programs ----

export type ProgramType =
  | "pacp_cctv"
  | "manhole_condition"
  | "valve_exercising"
  | "hydrant_flushing"
  | "watermain_rehab"
  | "custom";

export type ProgramStatus = "active" | "planned" | "paused" | "completed";

export interface InspectionProgramRead {
  id: number;
  name: string;
  program_type: ProgramType;
  class_code: string;
  regulatory_framework: string | null;
  cycle_years: number;
  start_year: number;
  end_year: number;
  annual_budget: number | null;
  total_target_assets: number;
  inspected_in_cycle: number;
  status: ProgramStatus;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface InspectionProgramListResponse {
  items: InspectionProgramRead[];
  total: number;
}

export interface InspectionProgramListParams {
  program_type?: ProgramType | "all";
  status?: ProgramStatus | "all";
}

export interface InspectionProgramCreateInput {
  name: string;
  program_type: ProgramType;
  class_code: string;
  regulatory_framework?: string | null;
  cycle_years: number;
  start_year: number;
  end_year: number;
  annual_budget?: number | null;
  total_target_assets: number;
  inspected_in_cycle?: number;
  status?: ProgramStatus;
  notes?: string | null;
}

export type InspectionProgramUpdateInput = Partial<InspectionProgramCreateInput>;

export function listInspectionPrograms(
  params: InspectionProgramListParams = {},
): Promise<InspectionProgramListResponse> {
  const search = new URLSearchParams();
  if (params.program_type && params.program_type !== "all") {
    search.set("program_type", params.program_type);
  }
  if (params.status && params.status !== "all") search.set("status", params.status);
  const qs = search.toString();
  return apiJson<InspectionProgramListResponse>(`/api/v1/planner/programs${qs ? `?${qs}` : ""}`);
}

export function createInspectionProgram(
  input: InspectionProgramCreateInput,
): Promise<InspectionProgramRead> {
  return apiJson<InspectionProgramRead>("/api/v1/planner/programs", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateInspectionProgram(
  programId: number,
  input: InspectionProgramUpdateInput,
): Promise<InspectionProgramRead> {
  return apiJson<InspectionProgramRead>(
    `/api/v1/planner/programs/${encodeURIComponent(String(programId))}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
}

export function deleteInspectionProgram(programId: number): Promise<void> {
  return apiJson<void>(`/api/v1/planner/programs/${encodeURIComponent(String(programId))}`, {
    method: "DELETE",
  });
}

// ---- Display & Serialization Helpers ----

export const BACKLOG_SOURCE_LABELS: Record<BacklogSourceType, string> = {
  seized_valve: "Seized Valve",
  frozen_service: "Frozen Service",
  pacp_defect: "PACP Defect",
  deferred_pm: "Deferred PM",
  inspection_fail: "Inspection Fail",
  manual: "Manual",
};

export const PROGRAM_TYPE_LABELS: Record<ProgramType, string> = {
  pacp_cctv: "PACP CCTV",
  manhole_condition: "Manhole Condition",
  valve_exercising: "Valve Exercising",
  hydrant_flushing: "Hydrant Flushing",
  watermain_rehab: "Watermain Rehab",
  custom: "Custom Cycle",
};

/**
 * Convert structured condition builder clauses into a compact JSONB condition
 * dictionary compatible with backend attribute matching.
 *
 * Equality clauses (`=`) serialize directly as `{ field: value }`; comparison
 * operators serialize as `{ field: { op: value } }` so simple rules like
 * `dead_end = true` produce clean `{ "dead_end": true }` JSONB.
 */
export function buildConditionJson(clauses: PmConditionClause[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const clause of clauses) {
    const key = clause.field.trim();
    if (!key) continue;
    if (clause.op === "=") {
      out[key] = clause.value;
    } else {
      out[key] = { [clause.op]: clause.value };
    }
  }
  return out;
}

/** Parse a stored JSONB `condition_json` object back into editable clauses. */
export function parseConditionJson(
  cond: Record<string, unknown> | null | undefined,
): PmConditionClause[] {
  if (!cond || typeof cond !== "object") return [];
  const clauses: PmConditionClause[] = [];
  for (const [field, raw] of Object.entries(cond)) {
    if (
      raw !== null &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      Object.keys(raw as Record<string, unknown>).length === 1
    ) {
      const [opKey, opVal] = Object.entries(raw as Record<string, unknown>)[0];
      if ((CONDITION_OPERATORS as readonly string[]).includes(opKey)) {
        clauses.push({
          field,
          op: opKey as ConditionOperator,
          value: coerceConditionValue(opVal),
        });
        continue;
      }
    }
    clauses.push({
      field,
      op: "=",
      value: coerceConditionValue(raw),
    });
  }
  return clauses;
}

function coerceConditionValue(raw: unknown): string | number | boolean | Array<string | number> {
  if (typeof raw === "boolean" || typeof raw === "number" || typeof raw === "string") {
    return raw;
  }
  if (Array.isArray(raw)) {
    return raw.map((item) => (typeof item === "number" ? item : String(item)));
  }
  return String(raw ?? "");
}

/** Parse a user-typed condition value string into boolean, number, list, or string. */
export function parseConditionInputValue(
  raw: string,
  op: ConditionOperator,
): string | number | boolean | Array<string | number> {
  const trimmed = raw.trim();
  if (op === "in") {
    return trimmed
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const asNum = Number(part);
        return Number.isFinite(asNum) && part !== "" ? asNum : part;
      });
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed !== "" && !Number.isNaN(Number(trimmed))) {
    return Number(trimmed);
  }
  return trimmed;
}

/** Human-readable chip text for a JSONB condition entry (e.g. `dead_end = true`). */
export function formatConditionChips(cond: Record<string, unknown> | null | undefined): string[] {
  return parseConditionJson(cond).map((c) => {
    const valStr = Array.isArray(c.value) ? `[${c.value.join(", ")}]` : String(c.value);
    return `${c.field} ${c.op} ${valStr}`;
  });
}

export function formatCurrency(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return "—";
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "CAD",
    maximumFractionDigits: 0,
  }).format(amount);
}
