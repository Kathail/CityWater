import { apiJson } from "../../lib/apiClient";

export type WoStatus =
  | "draft"
  | "open"
  | "assigned"
  | "in_progress"
  | "on_hold"
  | "completed"
  | "cancelled";

export type WoPriority = "low" | "normal" | "high" | "emergency";

export type WoType = "planned" | "reactive";

export type WoCategory =
  | "main_break"
  | "flushing"
  | "valve_exercise"
  | "cleaning"
  | "inspection"
  | "investigation"
  | "repair"
  | "install"
  | "other";

export interface WorkOrderListItem {
  wo_number: string;
  type: WoType;
  category: WoCategory;
  priority: WoPriority;
  status: WoStatus;
  title: string;
  asset_uid: string | null;
  assigned_to: number | null;
  assigned_to_name?: string | null;
  crew_id: number | null;
  due_by: string | null;
  created_at: string;
}

export interface WorkOrderDetailExtras {
  /** Display name + employee number for the current assignee. Server-
   * resolved so the detail page doesn't fan out a /users round-trip on
   * every page load. Both null when unassigned. */
  assignee_full_name: string | null;
  assignee_employee_number: string | null;
}

export interface WorkOrderListResponse {
  items: WorkOrderListItem[];
  page: number;
  page_size: number;
  total: number;
}

export interface Task {
  id: number;
  sequence: number;
  title: string;
  description: string | null;
  is_complete: boolean;
  completed_at: string | null;
}

export interface TimeLog {
  id: number;
  user_id: number;
  started_at: string;
  ended_at: string;
  hours_decimal: string;
  notes: string | null;
}

export interface Material {
  id: number;
  material_code: string | null;
  description: string;
  quantity: string;
  unit: string | null;
  unit_cost: string | null;
}

export interface Attachment {
  id: number;
  kind: "photo" | "doc" | "sketch";
  s3_key: string;
  content_type: string;
  original_filename: string;
  size_bytes: number;
  taken_at: string | null;
  geo?: { type: "Point"; coordinates: [number, number] } | null;
  location?: { type: "Point"; coordinates: [number, number] } | null;
}

export interface AttachmentDownloadResponse {
  url: string;
  filename: string;
  content_type: string;
}

export type WoAssetRole = "primary" | "affected" | "isolated_by" | "witness";

export interface WoAsset {
  asset_uid: string;
  class_code: string;
  address_cached: string | null;
  role: WoAssetRole;
  sequence: number | null;
  completed_at: string | null;
  completion_notes: string | null;
  notes: string | null;
  /** Per-stop observations keyed by the WO's task definition `form` field
   * ids. The UI renders these against the task's smart_comments to
   * produce a ready-to-post comment. */
  task_data: Record<string, unknown>;
}

export interface WorkOrderDetail extends WorkOrderListItem, WorkOrderDetailExtras {
  id: number;
  description: string | null;
  location: Record<string, unknown> | null;
  template_id: number | null;
  scheduled_for: string | null;
  started_at: string | null;
  completed_at: string | null;
  reported_by: number | null;
  resolution: string | null;
  attrs: Record<string, unknown>;
  task_definition_code: string | null;
  task_data: Record<string, unknown>;
  updated_at: string;
  tasks: Task[];
  assets: WoAsset[];
  areas: Array<{
    id: number;
    code: string;
    name: string;
    kind: "maintenance" | "water_system" | "sewer_system" | "storm_system";
    color: string | null;
  }>;
  time_logs: TimeLog[];
  materials: Material[];
  attachments: Attachment[];
  materials_total: string | null;
}

export interface WorkOrderListParams {
  status?: WoStatus;
  /** Comma-separated multi-status filter — e.g. "open,assigned,in_progress,on_hold". */
  status_in?: string;
  /** "1" → only WOs whose due_by has passed and are still in an active status. */
  overdue?: "1";
  category?: WoCategory;
  stale?: "1";
  completed_on?: string;
  assigned_to?: string;
  crew_id?: number;
  asset_uid?: string;
  q?: string;
  page?: number;
  page_size?: number;
}

export interface WorkOrderCreateInput {
  title: string;
  type?: WoType;
  category?: WoCategory;
  priority?: WoPriority;
  description?: string;
  asset_uid?: string;
  location?: { type: "Point"; coordinates: [number, number] } | null;
  from_template_id?: number;
  due_by?: string;
  scheduled_for?: string;
  assigned_to?: number;
  crew_id?: number;
}

export interface WorkOrderTemplate {
  id: number;
  name: string;
  category: WoCategory;
  default_priority: WoPriority;
  applies_to_classes: string[];
  task_template: { title?: string; description?: string; sequence?: number }[];
  instructions: string | null;
}

export function listWorkOrders(params: WorkOrderListParams = {}): Promise<WorkOrderListResponse> {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") search.set(k, String(v));
  }
  const qs = search.toString();
  return apiJson<WorkOrderListResponse>(`/api/v1/work-orders${qs ? `?${qs}` : ""}`);
}

export function getWorkOrder(wo_number: string): Promise<WorkOrderDetail> {
  return apiJson<WorkOrderDetail>(`/api/v1/work-orders/${encodeURIComponent(wo_number)}`);
}

export function createWorkOrder(input: WorkOrderCreateInput): Promise<WorkOrderDetail> {
  return apiJson<WorkOrderDetail>("/api/v1/work-orders", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateWorkOrder(
  wo_number: string,
  input: Partial<
    Omit<WorkOrderCreateInput, "assigned_to" | "due_by" | "scheduled_for" | "description">
  > & {
    description?: string | null;
    due_by?: string | null;
    scheduled_for?: string | null;
    resolution?: string | null;
    task_data?: Record<string, unknown>;
    /** Null clears an existing assignment; intersection here so the
     * widened type wins over the non-nullable create input. */
    assigned_to?: number | null;
  },
): Promise<WorkOrderDetail> {
  return apiJson<WorkOrderDetail>(`/api/v1/work-orders/${encodeURIComponent(wo_number)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export interface WorkOrderLocateInfo {
  required: boolean;
  ticket_number: string | null;
  provider: string | null;
  status: "pending" | "cleared" | "expired";
  requested_at?: string | null;
  cleared_at?: string | null;
  expires_at?: string | null;
  notes?: string | null;
}

export function transitionWorkOrder(
  wo_number: string,
  to: WoStatus,
  note?: string,
  opts?: { emergency_locate_override?: boolean; override_reason?: string },
): Promise<WorkOrderDetail> {
  return apiJson<WorkOrderDetail>(
    `/api/v1/work-orders/${encodeURIComponent(wo_number)}/transition`,
    {
      method: "POST",
      body: JSON.stringify({
        to,
        note,
        ...(opts?.emergency_locate_override
          ? {
              emergency_locate_override: true,
              override_reason: opts.override_reason ?? "",
            }
          : {}),
      }),
    },
  );
}

export function updateWorkOrderLocate(
  wo_number: string,
  input: {
    required: boolean;
    ticket_number?: string | null;
    provider?: string | null;
    status: "pending" | "cleared" | "expired";
    expires_at?: string | null;
    notes?: string | null;
  },
): Promise<WorkOrderDetail> {
  return apiJson<WorkOrderDetail>(`/api/v1/work-orders/${encodeURIComponent(wo_number)}/locate`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function addWoAssets(
  wo_number: string,
  asset_uids: string[],
  role: WoAssetRole = "affected",
): Promise<WorkOrderDetail> {
  return apiJson<WorkOrderDetail>(`/api/v1/work-orders/${encodeURIComponent(wo_number)}/assets`, {
    method: "POST",
    body: JSON.stringify({ asset_uids, role }),
  });
}

export function removeWoAsset(wo_number: string, asset_uid: string): Promise<WorkOrderDetail> {
  return apiJson<WorkOrderDetail>(
    `/api/v1/work-orders/${encodeURIComponent(wo_number)}/assets/${encodeURIComponent(asset_uid)}`,
    { method: "DELETE" },
  );
}

export function updateWoAsset(
  wo_number: string,
  asset_uid: string,
  patch: {
    role?: WoAssetRole;
    sequence?: number;
    completed_at?: string | null;
    completion_notes?: string | null;
    notes?: string | null;
    mark_complete?: boolean;
    task_data?: Record<string, unknown>;
  },
): Promise<WorkOrderDetail> {
  return apiJson<WorkOrderDetail>(
    `/api/v1/work-orders/${encodeURIComponent(wo_number)}/assets/${encodeURIComponent(asset_uid)}`,
    { method: "PATCH", body: JSON.stringify(patch) },
  );
}

export function addTask(wo_number: string, title: string): Promise<Task> {
  return apiJson<Task>(`/api/v1/work-orders/${encodeURIComponent(wo_number)}/tasks`, {
    method: "POST",
    body: JSON.stringify({ title }),
  });
}

export function updateTask(
  wo_number: string,
  task_id: number,
  patch: Partial<Task>,
): Promise<Task> {
  return apiJson<Task>(`/api/v1/work-orders/${encodeURIComponent(wo_number)}/tasks/${task_id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function logTime(
  wo_number: string,
  input: { started_at: string; ended_at: string; notes?: string },
): Promise<TimeLog> {
  return apiJson<TimeLog>(`/api/v1/work-orders/${encodeURIComponent(wo_number)}/time`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function logMaterial(
  wo_number: string,
  input: {
    description: string;
    quantity: string;
    unit?: string;
    unit_cost?: string;
    material_code?: string;
  },
): Promise<Material> {
  return apiJson<Material>(`/api/v1/work-orders/${encodeURIComponent(wo_number)}/materials`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function uploadAttachment(
  wo_number: string,
  file: File,
  kind: "photo" | "doc" | "sketch" = "doc",
): Promise<Attachment> {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("kind", kind);
  return apiJson<Attachment>(`/api/v1/work-orders/${encodeURIComponent(wo_number)}/attachments`, {
    method: "POST",
    body: fd,
  });
}

export function getAttachmentDownloadUrl(
  wo_number: string,
  attId: number,
): Promise<AttachmentDownloadResponse> {
  return apiJson<AttachmentDownloadResponse>(
    `/api/v1/work-orders/${encodeURIComponent(wo_number)}/attachments/${attId}/download`,
  );
}

export function deleteAttachment(wo_number: string, attId: number): Promise<void> {
  return apiJson<void>(
    `/api/v1/work-orders/${encodeURIComponent(wo_number)}/attachments/${attId}`,
    { method: "DELETE" },
  );
}

export function listTemplates(): Promise<WorkOrderTemplate[]> {
  return apiJson<WorkOrderTemplate[]>("/api/v1/wo-templates");
}

export interface WorkOrderBulkActionInput {
  wo_numbers: string[];
  assigned_to?: number | null;
  crew_id?: number | null;
  priority?: WoPriority;
  transition_to?: WoStatus;
  note?: string;
}

export interface WorkOrderBulkResultRow {
  wo_number: string;
  ok: boolean;
  status: WoStatus | null;
  error: string | null;
}

export interface WorkOrderBulkResponse {
  updated: number;
  failed: number;
  results: WorkOrderBulkResultRow[];
}

export function bulkUpdateWorkOrders(
  input: WorkOrderBulkActionInput,
): Promise<WorkOrderBulkResponse> {
  return apiJson<WorkOrderBulkResponse>("/api/v1/work-orders/bulk", {
    method: "POST",
    body: JSON.stringify(input),
  });
}
