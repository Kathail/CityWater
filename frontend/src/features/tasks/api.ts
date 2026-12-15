import { apiJson } from "../../lib/apiClient";

export type Produces = "work_order" | "inspection" | "service_request";
export type TaskStatus = "draft" | "active" | "archived";

export interface FormFieldChoice {
  value: string;
  label: string;
}

export interface FormField {
  id: string;
  type:
    | "boolean"
    | "number"
    | "text"
    | "textarea"
    | "choice"
    | "multi_choice"
    | "asset_pick"
    | "datetime"
    | "duration"
    | "photo"
    | "signature";
  label: string;
  default?: unknown;
  show_if?: string;
  required_for_complete?: boolean;
  read_only?: boolean;
  help?: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  choices?: FormFieldChoice[];
  asset_class?: string;
  near_meters?: number;
  default_from?: string;
}

export interface ProcedureStep {
  n: number;
  title: string;
  detail?: string;
  auto_complete_when?: string;
  /** Optional template rendered into the comment composer when this step
   * is ticked. `{var}` placeholders are interpolated against task_data
   * (same engine as smart_comments). Empty/missing means no comment. */
  comment_when_checked?: string;
}

export interface Procedure {
  preconditions?: string[];
  ppe?: string[];
  tools_materials?: { item: string; qty: number }[];
  steps?: ProcedureStep[];
  post_actions?: string[];
  regulatory?: { jurisdiction: string; ref: string }[];
}

export interface TaskDefinitionBrief {
  id: number;
  code: string;
  version: number;
  status: TaskStatus;
  title: string;
  summary: string | null;
  produces: Produces;
  default_category: string | null;
  default_priority: string | null;
  default_domain: string | null;
  applies_to_classes: string[];
  created_at: string;
  updated_at: string;
}

export interface SmartComment {
  id: string;
  condition?: string;
  text: string;
  variables?: string[];
}

export interface TaskDefinitionRead extends TaskDefinitionBrief {
  triggers: Record<string, unknown>[];
  prefill: Record<string, unknown>;
  form: FormField[];
  canned_comments: string[];
  smart_comments: SmartComment[];
  procedure: Procedure;
  completion: Record<string, unknown>;
  spawns: Record<string, unknown>[];
  clocks: Record<string, unknown>[];
  lang: string;
}

export interface TaskListResponse {
  items: TaskDefinitionBrief[];
}

export interface ValidateResponse {
  is_valid: boolean;
  is_complete: boolean;
  field_errors: Record<string, string>;
  unmet_requirements: string[];
}

export function listTaskDefinitions(
  params: {
    status?: TaskStatus;
    domain?: string;
    cls?: string;
    q?: string;
  } = {},
): Promise<TaskListResponse> {
  const search = new URLSearchParams();
  if (params.status) search.set("status", params.status);
  if (params.domain) search.set("domain", params.domain);
  if (params.cls) search.set("class", params.cls);
  if (params.q) search.set("q", params.q);
  const qs = search.toString();
  return apiJson<TaskListResponse>(`/api/v1/task-definitions${qs ? `?${qs}` : ""}`);
}

export function getTaskDefinition(code: string, version?: number): Promise<TaskDefinitionRead> {
  const qs = version != null ? `?version=${encodeURIComponent(String(version))}` : "";
  return apiJson<TaskDefinitionRead>(`/api/v1/task-definitions/${encodeURIComponent(code)}${qs}`);
}

export interface TaskDefinitionCreateInput {
  code: string;
  title: string;
  summary?: string | null;
  produces: Produces;
  default_category?: string | null;
  default_priority?: string | null;
  default_domain?: "water" | "sewer" | "storm" | "any" | null;
  applies_to_classes?: string[];
  form?: FormField[];
  canned_comments?: string[];
  smart_comments?: SmartComment[];
  procedure?: Procedure;
}

export interface TaskDefinitionUpdateInput {
  title?: string;
  summary?: string | null;
  default_category?: string | null;
  default_priority?: string | null;
  default_domain?: "water" | "sewer" | "storm" | "any" | null;
  applies_to_classes?: string[];
  form?: FormField[];
  canned_comments?: string[];
  smart_comments?: SmartComment[];
  procedure?: Procedure;
}

export function createTaskDefinition(
  input: TaskDefinitionCreateInput,
): Promise<TaskDefinitionRead> {
  return apiJson<TaskDefinitionRead>("/api/v1/task-definitions", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateTaskDefinition(
  id: number,
  input: TaskDefinitionUpdateInput,
): Promise<TaskDefinitionRead> {
  return apiJson<TaskDefinitionRead>(`/api/v1/task-definitions/${id}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function forkTaskDefinition(code: string): Promise<TaskDefinitionRead> {
  return apiJson<TaskDefinitionRead>(
    `/api/v1/task-definitions/${encodeURIComponent(code)}/new-version`,
    { method: "POST" },
  );
}

export function activateTaskDefinition(id: number): Promise<TaskDefinitionRead> {
  return apiJson<TaskDefinitionRead>(`/api/v1/task-definitions/${id}/activate`, {
    method: "POST",
  });
}

export function deleteTaskDefinition(id: number): Promise<void> {
  return apiJson<void>(`/api/v1/task-definitions/${id}`, {
    method: "DELETE",
  });
}

export function validateTaskData(
  code: string,
  task_data: Record<string, unknown>,
  entity_ctx: Record<string, unknown> = {},
): Promise<ValidateResponse> {
  return apiJson<ValidateResponse>(
    `/api/v1/task-definitions/${encodeURIComponent(code)}/validate`,
    {
      method: "POST",
      body: JSON.stringify({ task_data, entity_ctx }),
    },
  );
}
