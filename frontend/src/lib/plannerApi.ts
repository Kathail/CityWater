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

type RawRecord = Record<string, unknown>;

const BACKEND_FRAMEWORKS = new Set([
  "MECP",
  "AWWA",
  "O. Reg. 170/03",
  "O. Reg. 588/17",
  "internal",
]);

function toBackendFramework(fw: string | null | undefined): string | null | undefined {
  if (fw === undefined) return undefined;
  if (fw === null || fw === "" || fw === "all") return null;
  if (BACKEND_FRAMEWORKS.has(fw)) return fw;
  return "internal";
}

function toBackendWorkCategory(kind: string | undefined): string | undefined {
  if (!kind) return undefined;
  switch (kind) {
    case "main_break":
    case "flushing":
    case "valve_exercise":
    case "cleaning":
    case "inspection":
    case "investigation":
    case "repair":
    case "install":
    case "other":
      return kind;
    case "cctv":
    case "flow_test":
      return "inspection";
    case "jetting":
      return "cleaning";
    case "pm":
      return "flushing";
    default:
      return "other";
  }
}

function toBackendBacklogStatus(status: BacklogStatus | "all" | undefined): string | undefined {
  if (!status || status === "all") return undefined;
  if (status === "converted") return "scheduled";
  if (status === "closed") return "resolved";
  return status;
}

function fromBackendBacklogStatus(raw: unknown): BacklogStatus {
  const s = String(raw ?? "open");
  if (s === "scheduled") return "converted";
  if (s === "resolved") return "closed";
  if (s === "open" || s === "deferred" || s === "converted" || s === "closed") return s;
  return "open";
}

function toBackendBacklogSource(src: BacklogSourceType | "all" | undefined): string | undefined {
  if (!src || src === "all") return undefined;
  if (src === "inspection_fail") return "pacp_defect";
  return src;
}

function toBackendProgramType(pt: ProgramType | "all" | undefined): string | undefined {
  if (!pt || pt === "all") return undefined;
  switch (pt) {
    case "pacp_cctv":
    case "manhole_condition":
    case "custom":
      return pt;
    case "valve_exercising":
      return "valve_exercise";
    case "hydrant_flushing":
      return "hydrant_flow";
    case "watermain_rehab":
      return "custom";
    default:
      return "custom";
  }
}

function fromBackendProgramType(raw: unknown): ProgramType {
  const s = String(raw ?? "custom");
  if (s === "valve_exercise") return "valve_exercising";
  if (s === "hydrant_flow") return "hydrant_flushing";
  if (
    s === "pacp_cctv" ||
    s === "manhole_condition" ||
    s === "valve_exercising" ||
    s === "hydrant_flushing" ||
    s === "watermain_rehab" ||
    s === "custom"
  ) {
    return s;
  }
  return "custom";
}

function toBackendProgramStatus(status: ProgramStatus | "all" | undefined): string | undefined {
  if (!status || status === "all") return undefined;
  if (status === "paused") return "planned";
  return status;
}

function normalizeComplianceStatus(raw: unknown): ComplianceStatus {
  const s = String(raw ?? "compliant");
  if (s === "due_this_quarter" || s === "due_quarter") return "due_quarter";
  if (s === "overdue") return "overdue";
  return "compliant";
}

function normalizePmRule(raw: RawRecord): PmRuleRead {
  return {
    id: Number(raw.id),
    name: String(raw.name ?? ""),
    class_code: String(raw.class_code ?? ""),
    work_kind: String(raw.work_kind ?? raw.work_category ?? "flushing"),
    condition_json: (raw.condition_json ?? raw.attr_match ?? {}) as Record<string, unknown>,
    interval_days: Number(raw.interval_days ?? 365),
    regulatory_framework: (raw.regulatory_framework as string | null) ?? null,
    estimated_hours: Number(raw.estimated_hours ?? 1),
    priority_order: Number(raw.priority_order ?? 0),
    is_active: Boolean(raw.is_active ?? true),
    notes: (raw.notes as string | null) ?? null,
    created_at: String(raw.created_at ?? ""),
    updated_at: String(raw.updated_at ?? ""),
  };
}

function normalizeBacklogItem(raw: RawRecord): BacklogItemRead {
  return {
    id: Number(raw.id),
    asset_uid: (raw.asset_uid as string | null) ?? null,
    class_code: (raw.class_code as string | null) ?? null,
    title: String(raw.title ?? ""),
    description: (raw.description as string | null) ?? null,
    source_type: String(raw.source_type ?? "manual") as BacklogSourceType,
    severity: String(raw.severity ?? "medium") as BacklogSeverity,
    status: fromBackendBacklogStatus(raw.status),
    estimated_hours:
      raw.estimated_hours !== null && raw.estimated_hours !== undefined
        ? Number(raw.estimated_hours)
        : null,
    detected_at: String(raw.detected_at ?? raw.created_at ?? ""),
    aging_days: Number(raw.aging_days ?? raw.age_days ?? 0),
    deferred_until: (raw.deferred_until as string | null) ?? null,
    deferral_reason: (raw.deferral_reason as string | null) ?? null,
    converted_wo_number: (raw.converted_wo_number ?? raw.work_order_number ?? null) as
      | string
      | null,
    created_at: String(raw.created_at ?? ""),
    updated_at: String(raw.updated_at ?? ""),
  };
}

function normalizeInspectionProgram(raw: RawRecord): InspectionProgramRead {
  const targetCodes = Array.isArray(raw.target_class_codes)
    ? (raw.target_class_codes as string[])
    : [];
  return {
    id: Number(raw.id),
    name: String(raw.name ?? ""),
    program_type: fromBackendProgramType(raw.program_type),
    class_code: String(raw.class_code ?? targetCodes[0] ?? "SAN_MAIN"),
    regulatory_framework: (raw.regulatory_framework as string | null) ?? null,
    cycle_years: Number(raw.cycle_years ?? 5),
    start_year: Number(raw.start_year ?? new Date().getFullYear()),
    end_year: Number(raw.end_year ?? new Date().getFullYear() + 5),
    annual_budget:
      raw.annual_budget !== null && raw.annual_budget !== undefined
        ? Number(raw.annual_budget)
        : null,
    total_target_assets: Number(raw.total_target_assets ?? 0),
    inspected_in_cycle: Number(raw.inspected_in_cycle ?? 0),
    status: String(raw.status ?? "active") as ProgramStatus,
    notes: (raw.notes as string | null) ?? null,
    created_at: String(raw.created_at ?? ""),
    updated_at: String(raw.updated_at ?? ""),
  };
}

export async function getComplianceDashboard(
  params: ComplianceParams = {},
): Promise<ComplianceResponse> {
  const search = new URLSearchParams();
  if (params.framework && params.framework !== "all") {
    const fw = toBackendFramework(params.framework);
    if (fw) search.set("regulatory_framework", fw);
  }
  if (params.class_code && params.class_code !== "all") search.set("class_code", params.class_code);
  if (params.status && params.status !== "all") {
    search.set("status", params.status === "due_quarter" ? "due_this_quarter" : params.status);
  }
  const qs = search.toString();
  const raw = await apiJson<RawRecord>(`/api/v1/planner/compliance${qs ? `?${qs}` : ""}`);
  const rawSummary = (raw.summary ?? raw) as RawRecord;
  const summary: ComplianceSummary = {
    total_assets: Number(rawSummary.total_assets ?? 0),
    overdue_count: Number(rawSummary.overdue_count ?? rawSummary.overdue ?? 0),
    due_quarter_count: Number(rawSummary.due_quarter_count ?? rawSummary.due_this_quarter ?? 0),
    compliant_count: Number(rawSummary.compliant_count ?? rawSummary.compliant ?? 0),
    compliance_pct: Number(rawSummary.compliance_pct ?? 100),
  };
  const by_framework: ComplianceFrameworkMetric[] = Array.isArray(raw.by_framework)
    ? (raw.by_framework as RawRecord[]).map((fw) => ({
        framework: String(fw.framework ?? fw.regulatory_framework ?? "internal"),
        total_assets: Number(fw.total_assets ?? 0),
        overdue_count: Number(fw.overdue_count ?? fw.overdue ?? 0),
        due_quarter_count: Number(fw.due_quarter_count ?? fw.due_this_quarter ?? 0),
        compliant_count: Number(fw.compliant_count ?? fw.compliant ?? 0),
        compliance_pct: Number(fw.compliance_pct ?? 100),
      }))
    : [];
  let items: ComplianceAssetItem[] = Array.isArray(raw.items)
    ? (raw.items as RawRecord[]).map((item) => {
        const daysUntil = typeof item.days_until_due === "number" ? item.days_until_due : null;
        const daysOverdue =
          typeof item.days_overdue === "number"
            ? item.days_overdue
            : daysUntil !== null && daysUntil < 0
              ? Math.abs(daysUntil)
              : 0;
        return {
          asset_uid: String(item.asset_uid ?? ""),
          class_code: String(item.class_code ?? ""),
          framework: String(item.framework ?? item.regulatory_framework ?? "internal"),
          rule_id: (item.rule_id as number | null) ?? null,
          rule_name: String(item.rule_name ?? ""),
          interval_days: Number(item.interval_days ?? 365),
          last_completed_at: (item.last_completed_at ?? item.last_service_at ?? null) as
            | string
            | null,
          next_due_at: (item.next_due_at as string | null) ?? null,
          status: normalizeComplianceStatus(item.status),
          days_overdue: daysOverdue,
          days_until_due: daysUntil,
          location_label: (item.location_label ?? item.address ?? null) as string | null,
        };
      })
    : [];
  if (params.q && params.q.trim()) {
    const q = params.q.trim().toLowerCase();
    items = items.filter(
      (it) =>
        it.asset_uid.toLowerCase().includes(q) ||
        it.rule_name.toLowerCase().includes(q) ||
        (it.location_label ?? "").toLowerCase().includes(q),
    );
  }
  return {
    summary,
    by_framework,
    items,
    total: Number(raw.total ?? raw.items_total ?? items.length),
  };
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

export async function listPmRules(params: PmRuleListParams = {}): Promise<PmRuleListResponse> {
  const search = new URLSearchParams();
  if (params.class_code && params.class_code !== "all") search.set("class_code", params.class_code);
  if (params.framework && params.framework !== "all") {
    const fw = toBackendFramework(params.framework);
    if (fw) search.set("regulatory_framework", fw);
  }
  if (params.is_active !== undefined) search.set("is_active", params.is_active ? "true" : "false");
  const qs = search.toString();
  const raw = await apiJson<RawRecord>(`/api/v1/planner/pm-rules${qs ? `?${qs}` : ""}`);
  const items = Array.isArray(raw.items) ? (raw.items as RawRecord[]).map(normalizePmRule) : [];
  return { items, total: Number(raw.total ?? items.length) };
}

export async function createPmRule(input: PmRuleCreateInput): Promise<PmRuleRead> {
  const body: RawRecord = {
    name: input.name,
    class_code: input.class_code,
    attr_match: input.condition_json,
    interval_days: input.interval_days,
    regulatory_framework: toBackendFramework(input.regulatory_framework) ?? null,
    work_category: toBackendWorkCategory(input.work_kind) ?? "flushing",
    estimated_hours: input.estimated_hours ?? 1,
    is_active: input.is_active ?? true,
    notes: input.notes ?? null,
  };
  const raw = await apiJson<RawRecord>("/api/v1/planner/pm-rules", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return normalizePmRule(raw);
}

export async function updatePmRule(ruleId: number, input: PmRuleUpdateInput): Promise<PmRuleRead> {
  const body: RawRecord = {};
  if (input.name !== undefined) body.name = input.name;
  if (input.class_code !== undefined) body.class_code = input.class_code;
  if (input.condition_json !== undefined) body.attr_match = input.condition_json;
  if (input.interval_days !== undefined) body.interval_days = input.interval_days;
  if (input.regulatory_framework !== undefined) {
    body.regulatory_framework = toBackendFramework(input.regulatory_framework);
  }
  if (input.work_kind !== undefined) body.work_category = toBackendWorkCategory(input.work_kind);
  if (input.estimated_hours !== undefined) body.estimated_hours = input.estimated_hours;
  if (input.is_active !== undefined) body.is_active = input.is_active;
  if (input.notes !== undefined) body.notes = input.notes;
  const raw = await apiJson<RawRecord>(
    `/api/v1/planner/pm-rules/${encodeURIComponent(String(ruleId))}`,
    {
      method: "PATCH",
      body: JSON.stringify(body),
    },
  );
  return normalizePmRule(raw);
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

export async function previewRouteClusters(
  input: ClusterPreviewInput,
): Promise<ClusterPreviewResponse> {
  const statusFilter =
    input.status === "due_quarter"
      ? "due_this_quarter"
      : input.status === "active"
        ? "all"
        : input.status;
  const body: RawRecord = {
    class_code: input.class_code && input.class_code !== "all" ? input.class_code : null,
    regulatory_framework: toBackendFramework(input.framework) ?? null,
    status_filter: statusFilter,
    max_stops_per_route: input.max_stops,
    max_radius_m: input.max_radius_m,
  };
  const raw = await apiJson<RawRecord>("/api/v1/planner/cluster-preview", {
    method: "POST",
    body: JSON.stringify(body),
  });
  const clusters: RouteClusterCandidate[] = Array.isArray(raw.clusters)
    ? (raw.clusters as RawRecord[]).map((c, idx) => {
        const rawCentroid = c.centroid as
          | [number, number]
          | { lon: number; lat: number }
          | undefined;
        const centroid: [number, number] = Array.isArray(rawCentroid)
          ? [Number(rawCentroid[0]), Number(rawCentroid[1])]
          : rawCentroid && typeof rawCentroid === "object"
            ? [Number(rawCentroid.lon), Number(rawCentroid.lat)]
            : [0, 0];
        const stops: ClusterStop[] = Array.isArray(c.stops)
          ? (c.stops as RawRecord[]).map((s) => {
              const daysUntil = typeof s.days_until_due === "number" ? s.days_until_due : undefined;
              return {
                asset_uid: String(s.asset_uid ?? ""),
                class_code: String(s.class_code ?? c.dominant_class_code ?? ""),
                lng: Number(s.lng ?? s.lon ?? 0),
                lat: Number(s.lat ?? 0),
                status: String(s.status ?? "overdue"),
                days_overdue:
                  typeof s.days_overdue === "number"
                    ? s.days_overdue
                    : daysUntil !== undefined && daysUntil < 0
                      ? Math.abs(daysUntil)
                      : undefined,
                label: (s.label ?? s.address ?? null) as string | null,
              };
            })
          : [];
        return {
          cluster_id: String(c.cluster_id ?? `cluster-${c.cluster_index ?? idx + 1}`),
          name: String(c.name ?? c.suggested_title ?? `Cluster ${idx + 1}`),
          class_code: String(c.class_code ?? c.dominant_class_code ?? input.class_code),
          stop_count: Number(c.stop_count ?? stops.length),
          estimated_hours: Number(c.estimated_hours ?? 0),
          radius_m: Number(c.radius_m ?? 0),
          centroid,
          stops,
        };
      })
    : [];
  const totalStops = Number(
    raw.total_stops ?? raw.total_assets ?? clusters.reduce((acc, c) => acc + c.stop_count, 0),
  );
  return {
    clusters,
    total_stops: totalStops,
    unclustered_count: Number(raw.unclustered_count ?? 0),
    geojson: (raw.geojson as ClusterGeoJsonCollection | null) ?? null,
  };
}

export async function commitRouteClusters(
  input: ClusterCommitInput,
): Promise<ClusterCommitResponse> {
  const body: RawRecord = {
    scheduled_for: input.scheduled_for ?? null,
    clusters: input.clusters.map((c) => ({
      title: input.title_prefix ? `${input.title_prefix} — ${c.name}` : c.name,
      asset_uids: c.asset_uids,
      priority: input.priority ?? "normal",
      estimated_hours: c.estimated_hours,
    })),
  };
  const raw = await apiJson<RawRecord>("/api/v1/planner/cluster-commit", {
    method: "POST",
    body: JSON.stringify(body),
  });
  const workOrders: CommittedRouteWorkOrder[] = Array.isArray(raw.work_orders)
    ? (raw.work_orders as RawRecord[]).map((w) => ({
        wo_number: String(w.wo_number ?? ""),
        title: String(w.title ?? ""),
        stop_count: Number(w.stop_count ?? 0),
        cluster_id: typeof w.cluster_id === "string" ? w.cluster_id : undefined,
      }))
    : [];
  return {
    created_count: Number(raw.created_count ?? workOrders.length),
    work_orders: workOrders,
  };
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

export async function listBacklog(params: BacklogListParams = {}): Promise<BacklogListResponse> {
  const search = new URLSearchParams();
  const mappedStatus = toBackendBacklogStatus(params.status);
  if (mappedStatus) search.set("status", mappedStatus);
  const mappedSource = toBackendBacklogSource(params.source_type);
  if (mappedSource) search.set("source_type", mappedSource);
  if (params.severity && params.severity !== "all") search.set("severity", params.severity);
  const qs = search.toString();
  const raw = await apiJson<RawRecord>(`/api/v1/planner/backlog${qs ? `?${qs}` : ""}`);
  let items = Array.isArray(raw.items) ? (raw.items as RawRecord[]).map(normalizeBacklogItem) : [];
  if (params.q && params.q.trim()) {
    const q = params.q.trim().toLowerCase();
    items = items.filter(
      (i) =>
        i.title.toLowerCase().includes(q) ||
        (i.asset_uid ?? "").toLowerCase().includes(q) ||
        (i.description ?? "").toLowerCase().includes(q),
    );
  }
  return { items, total: Number(raw.total ?? items.length) };
}

export async function createBacklogItem(input: BacklogCreateInput): Promise<BacklogItemRead> {
  const body: RawRecord = {
    title: input.title,
    source_type: toBackendBacklogSource(input.source_type) ?? "manual",
    severity: input.severity,
    description: input.description ?? null,
    asset_uid: input.asset_uid || null,
  };
  if (input.estimated_hours !== null && input.estimated_hours !== undefined) {
    body.estimated_hours = input.estimated_hours;
  }
  const raw = await apiJson<RawRecord>("/api/v1/planner/backlog", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return normalizeBacklogItem(raw);
}

export async function updateBacklogItem(
  itemId: number,
  input: BacklogUpdateInput,
): Promise<BacklogItemRead> {
  const body: RawRecord = {};
  if (input.status !== undefined) body.status = toBackendBacklogStatus(input.status);
  if (input.severity !== undefined) body.severity = input.severity;
  if (input.estimated_hours !== undefined && input.estimated_hours !== null) {
    body.estimated_hours = input.estimated_hours;
  }
  if (input.deferred_until !== undefined) body.deferred_until = input.deferred_until;
  if (input.deferral_reason !== undefined) body.deferral_reason = input.deferral_reason;
  if (input.description !== undefined) body.description = input.description;
  const raw = await apiJson<RawRecord>(
    `/api/v1/planner/backlog/${encodeURIComponent(String(itemId))}`,
    {
      method: "PATCH",
      body: JSON.stringify(body),
    },
  );
  return normalizeBacklogItem(raw);
}

export async function syncFieldDefects(): Promise<BacklogSyncResponse> {
  const raw = await apiJson<RawRecord>("/api/v1/planner/backlog/sync-defects", {
    method: "POST",
    body: JSON.stringify({}),
  });
  return {
    synced_count: Number(raw.synced_count ?? raw.total_scanned ?? 0),
    created_count: Number(raw.created_count ?? raw.created ?? 0),
    updated_count: Number(raw.updated_count ?? raw.existing ?? 0),
  };
}

export async function convertBacklogToWorkOrder(
  itemId: number,
  input: BacklogConvertWoInput = {},
): Promise<BacklogConvertWoResponse> {
  const body: RawRecord = {};
  if (input.priority !== undefined) body.priority = input.priority;
  if (input.scheduled_for !== undefined) body.scheduled_for = input.scheduled_for;
  if (input.title !== undefined) body.title = input.title;
  const raw = await apiJson<RawRecord>(
    `/api/v1/planner/backlog/${encodeURIComponent(String(itemId))}/convert-wo`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
  const wo = (raw.work_order ?? raw) as RawRecord;
  const bi = (raw.backlog_item ?? {}) as RawRecord;
  return {
    backlog_item_id: Number(raw.backlog_item_id ?? bi.id ?? itemId),
    wo_number: String(raw.wo_number ?? wo.wo_number ?? ""),
    title: String(raw.title ?? wo.title ?? ""),
    status: String(raw.status ?? wo.status ?? "open"),
  };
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

function normalizeAgingBucket(raw: unknown): DeferredAgingBucket {
  if (typeof raw === "number") {
    return { count: raw, estimated_hours: 0 };
  }
  if (raw && typeof raw === "object") {
    const obj = raw as RawRecord;
    return {
      count: Number(obj.count ?? 0),
      estimated_hours: Number(obj.estimated_hours ?? 0),
    };
  }
  return { count: 0, estimated_hours: 0 };
}

export async function getWorkloadForecast(params: ForecastParams = {}): Promise<ForecastResponse> {
  const search = new URLSearchParams();
  if (params.weeks !== undefined) search.set("weeks", String(params.weeks));
  if (params.weekly_capacity_hours !== undefined && params.weekly_capacity_hours > 0) {
    search.set("weekly_capacity_hours", String(params.weekly_capacity_hours));
  }
  const qs = search.toString();
  const raw = await apiJson<RawRecord>(`/api/v1/planner/forecast${qs ? `?${qs}` : ""}`);
  const overrideCap =
    params.weekly_capacity_hours !== undefined && params.weekly_capacity_hours > 0
      ? params.weekly_capacity_hours
      : null;

  const weeks: ForecastWeekBucket[] = Array.isArray(raw.weeks)
    ? (raw.weeks as RawRecord[]).map((w) => {
        const pmHours = Number(w.pm_hours ?? w.pm_projected_hours ?? 0);
        const schedHours = Number(w.scheduled_hours ?? 0);
        const backlogHours = Number(w.backlog_hours ?? 0);
        const totalHours = Number(
          w.total_hours ?? w.total_demand_hours ?? pmHours + schedHours + backlogHours,
        );
        const cap = overrideCap ?? Number(w.capacity_hours ?? raw.weekly_capacity_hours ?? 140);
        const utilPct =
          overrideCap !== null
            ? cap > 0
              ? Math.round((totalHours / cap) * 1000) / 10
              : 0
            : Number(
                w.utilization_pct ?? (cap > 0 ? Math.round((totalHours / cap) * 1000) / 10 : 0),
              );
        const overloaded =
          overrideCap !== null ? totalHours > cap : Boolean(w.overloaded ?? totalHours > cap);
        const weekStart = String(w.week_start ?? "");
        return {
          week_start: weekStart,
          week_label: String(w.week_label ?? weekStart),
          pm_hours: pmHours,
          scheduled_hours: schedHours,
          backlog_hours: backlogHours,
          total_hours: totalHours,
          capacity_hours: cap,
          utilization_pct: utilPct,
          overloaded,
          wo_count: Number(w.wo_count ?? 0),
        };
      })
    : [];

  const totalDemand = weeks.reduce((acc, w) => acc + w.total_hours, 0);
  const totalCap = weeks.reduce((acc, w) => acc + w.capacity_hours, 0);
  const overloadedCount = weeks.filter((w) => w.overloaded).length;
  const rawSummary = (raw.summary ?? null) as RawRecord | null;
  const summary: ForecastSummary = {
    total_demand_hours: Number(rawSummary?.total_demand_hours ?? Math.round(totalDemand * 10) / 10),
    total_capacity_hours:
      overrideCap !== null
        ? Math.round(totalCap * 10) / 10
        : Number(rawSummary?.total_capacity_hours ?? Math.round(totalCap * 10) / 10),
    avg_utilization_pct:
      overrideCap !== null
        ? totalCap > 0
          ? Math.round((totalDemand / totalCap) * 1000) / 10
          : 0
        : Number(
            rawSummary?.avg_utilization_pct ??
              (totalCap > 0 ? Math.round((totalDemand / totalCap) * 1000) / 10 : 0),
          ),
    overloaded_weeks:
      overrideCap !== null
        ? overloadedCount
        : Number(rawSummary?.overloaded_weeks ?? raw.overloaded_weeks ?? overloadedCount),
    weekly_capacity_hours:
      overrideCap ??
      Number(
        rawSummary?.weekly_capacity_hours ??
          raw.weekly_capacity_hours ??
          weeks[0]?.capacity_hours ??
          140,
      ),
  };

  const rawAging = (raw.deferred_aging ?? {}) as RawRecord;
  const b0 = normalizeAgingBucket(rawAging.bucket_0_30);
  const b31 = normalizeAgingBucket(rawAging.bucket_31_90);
  const b90 = normalizeAgingBucket(rawAging.bucket_90_plus);
  const deferred_aging: DeferredPmAgingSummary = {
    bucket_0_30: b0,
    bucket_31_90: b31,
    bucket_90_plus: b90,
    total_deferred: Number(rawAging.total_deferred ?? b0.count + b31.count + b90.count),
    total_deferred_hours: Number(
      rawAging.total_deferred_hours ??
        b0.estimated_hours + b31.estimated_hours + b90.estimated_hours,
    ),
  };

  return { summary, weeks, deferred_aging };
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

export async function listInspectionPrograms(
  params: InspectionProgramListParams = {},
): Promise<InspectionProgramListResponse> {
  const search = new URLSearchParams();
  const pt = toBackendProgramType(params.program_type);
  if (pt) search.set("program_type", pt);
  const st = toBackendProgramStatus(params.status);
  if (st) search.set("status", st);
  const qs = search.toString();
  const raw = await apiJson<RawRecord>(`/api/v1/planner/programs${qs ? `?${qs}` : ""}`);
  const items = Array.isArray(raw.items)
    ? (raw.items as RawRecord[]).map(normalizeInspectionProgram)
    : [];
  return { items, total: Number(raw.total ?? items.length) };
}

export async function createInspectionProgram(
  input: InspectionProgramCreateInput,
): Promise<InspectionProgramRead> {
  const body: RawRecord = {
    name: input.name,
    program_type: toBackendProgramType(input.program_type) ?? "custom",
    start_year: input.start_year,
    end_year: input.end_year,
    cycle_years: input.cycle_years,
    target_class_codes: input.class_code ? [input.class_code] : undefined,
    annual_budget: input.annual_budget ?? null,
    status: toBackendProgramStatus(input.status) ?? "active",
    notes: input.notes ?? null,
  };
  const raw = await apiJson<RawRecord>("/api/v1/planner/programs", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return normalizeInspectionProgram(raw);
}

export async function updateInspectionProgram(
  programId: number,
  input: InspectionProgramUpdateInput,
): Promise<InspectionProgramRead> {
  const body: RawRecord = {};
  if (input.name !== undefined) body.name = input.name;
  if (input.program_type !== undefined) {
    body.program_type = toBackendProgramType(input.program_type);
  }
  if (input.start_year !== undefined) body.start_year = input.start_year;
  if (input.end_year !== undefined) body.end_year = input.end_year;
  if (input.cycle_years !== undefined) body.cycle_years = input.cycle_years;
  if (input.class_code !== undefined) body.target_class_codes = [input.class_code];
  if (input.annual_budget !== undefined) body.annual_budget = input.annual_budget;
  if (input.status !== undefined) body.status = toBackendProgramStatus(input.status);
  if (input.notes !== undefined) body.notes = input.notes;
  const raw = await apiJson<RawRecord>(
    `/api/v1/planner/programs/${encodeURIComponent(String(programId))}`,
    {
      method: "PATCH",
      body: JSON.stringify(body),
    },
  );
  return normalizeInspectionProgram(raw);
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
