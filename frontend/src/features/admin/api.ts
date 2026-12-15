import { apiJson } from "../../lib/apiClient";

export interface InvitationRead {
  id: number;
  email: string;
  full_name: string | null;
  role_codes: string[];
  token_prefix: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  invited_by: number | null;
  created_at: string;
}

export interface InvitationCreateInput {
  email: string;
  full_name?: string;
  role_codes?: string[];
  expires_in_days?: number;
}

export interface InvitationCreateResponse {
  invitation: InvitationRead;
  token: string;
  accept_url: string;
}

export interface InvitationListResponse {
  items: InvitationRead[];
}

export interface UserRead {
  id: number;
  user_uid: string;
  email: string;
  full_name: string;
  phone: string | null;
  employee_number: string | null;
  title: string | null;
  default_area_id: number | null;
  notify_on_assignment: boolean;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
  roles: { code: string; name: string }[];
}

export interface UserSelfUpdateInput {
  full_name?: string;
  phone?: string | null;
  title?: string | null;
  default_area_id?: number | null;
  notify_on_assignment?: boolean;
}

export function getMe(): Promise<UserRead> {
  return apiJson<UserRead>("/api/v1/users/me");
}

export function updateMe(input: UserSelfUpdateInput): Promise<UserRead> {
  return apiJson<UserRead>("/api/v1/users/me", {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export interface UserListResponse {
  items: UserRead[];
  page: number;
  page_size: number;
  total: number;
}

export interface AssetClassRead {
  code: string;
  domain: string;
  name: string;
  geometry_type: string;
  attribute_schema: Record<string, unknown>;
  default_criticality: number | null;
  icon: string | null;
  color: string | null;
  is_active: boolean;
  is_customized?: boolean;
}

export interface TenantRead {
  id: number;
  name: string;
  slug: string;
  settings: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

// ---- Invitations ----

export function listInvitations(): Promise<InvitationListResponse> {
  return apiJson<InvitationListResponse>("/api/v1/invitations");
}

export function createInvitation(input: InvitationCreateInput): Promise<InvitationCreateResponse> {
  return apiJson<InvitationCreateResponse>("/api/v1/invitations", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function revokeInvitation(id: number): Promise<InvitationRead> {
  return apiJson<InvitationRead>(`/api/v1/invitations/${id}`, {
    method: "DELETE",
  });
}

export function acceptInvitation(input: {
  token: string;
  full_name: string;
  password: string;
}): Promise<{ ok: boolean; tenant_slug: string | null; email: string }> {
  return apiJson("/api/v1/invitations/accept", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

// ---- Users ----

export function listUsers(): Promise<UserListResponse> {
  return apiJson<UserListResponse>("/api/v1/users?page_size=200");
}

/** Look up a single user by their tenant-unique employee number. The
 * dispatch + WO-detail "assign by number" flows use this to resolve a
 * typed-in code (e.g. "1437") to a user.id without exposing every
 * profile to a non-admin role. */
export function lookupUserByEmployeeNumber(employeeNumber: string): Promise<UserListResponse> {
  return apiJson<UserListResponse>(
    `/api/v1/users?employee_number=${encodeURIComponent(employeeNumber)}`,
  );
}

export interface UserCreateInput {
  email: string;
  full_name: string;
  password: string;
  phone?: string | null;
  employee_number?: string | null;
  title?: string | null;
  role_codes?: string[];
}

export interface UserAdminUpdateInput {
  full_name?: string;
  phone?: string | null;
  employee_number?: string | null;
  title?: string | null;
  default_area_id?: number | null;
  notify_on_assignment?: boolean;
  is_active?: boolean;
}

export function createUser(input: UserCreateInput): Promise<UserRead> {
  return apiJson<UserRead>("/api/v1/users", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateUser(user_uid: string, input: UserAdminUpdateInput): Promise<UserRead> {
  return apiJson<UserRead>(`/api/v1/users/${encodeURIComponent(user_uid)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function changePassword(input: { current: string; new: string }): Promise<void> {
  return apiJson<void>("/api/v1/auth/password/change", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateUserRoles(user_uid: string, role_codes: string[]): Promise<UserRead> {
  return apiJson<UserRead>(`/api/v1/users/${encodeURIComponent(user_uid)}/roles`, {
    method: "POST",
    body: JSON.stringify({ role_codes }),
  });
}

export function deactivateUser(user_uid: string): Promise<UserRead> {
  return apiJson<UserRead>(`/api/v1/users/${encodeURIComponent(user_uid)}`, {
    method: "PATCH",
    body: JSON.stringify({ is_active: false }),
  });
}

export function reactivateUser(user_uid: string): Promise<UserRead> {
  return apiJson<UserRead>(`/api/v1/users/${encodeURIComponent(user_uid)}`, {
    method: "PATCH",
    body: JSON.stringify({ is_active: true }),
  });
}

// ---- Tenant ----

export function getTenant(): Promise<TenantRead> {
  return apiJson<TenantRead>("/api/v1/tenant");
}

export function updateTenant(input: {
  name?: string;
  settings?: Record<string, unknown>;
}): Promise<TenantRead> {
  return apiJson<TenantRead>("/api/v1/tenant", {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

// ---- Asset class schema ----

export function listAssetClasses(): Promise<AssetClassRead[]> {
  return apiJson<AssetClassRead[]>("/api/v1/asset-classes");
}

export function updateAssetClass(
  code: string,
  patch: Partial<{
    name: string;
    attribute_schema: Record<string, unknown>;
    default_criticality: number | null;
    icon: string | null;
    color: string | null;
    is_active: boolean;
  }>,
): Promise<AssetClassRead> {
  return apiJson<AssetClassRead>(`/api/v1/asset-classes/${encodeURIComponent(code)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function resetAssetClassOverride(code: string): Promise<AssetClassRead> {
  return apiJson<AssetClassRead>(`/api/v1/asset-classes/${encodeURIComponent(code)}/override`, {
    method: "DELETE",
  });
}

// ---- Audit log ----

export interface AuditLogEntry {
  id: number;
  occurred_at: string;
  entity_type: string;
  entity_id: string;
  action: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  user_id: number | null;
  user_uid: string | null;
  user_full_name: string | null;
  ip: string | null;
  user_agent: string | null;
}

export interface AuditLogListResponse {
  items: AuditLogEntry[];
  page: number;
  page_size: number;
  total: number;
}

export interface AuditLogFilters {
  page?: number;
  page_size?: number;
  entity_type?: string;
  action?: string;
  user_uid?: string;
  since?: string;
  until?: string;
  q?: string;
}

export function listAuditLog(filters: AuditLogFilters = {}): Promise<AuditLogListResponse> {
  const params = new URLSearchParams();
  if (filters.page) params.set("page", String(filters.page));
  if (filters.page_size) params.set("page_size", String(filters.page_size));
  if (filters.entity_type) params.set("entity_type", filters.entity_type);
  if (filters.action) params.set("action", filters.action);
  if (filters.user_uid) params.set("user_uid", filters.user_uid);
  if (filters.since) params.set("since", filters.since);
  if (filters.until) params.set("until", filters.until);
  if (filters.q) params.set("q", filters.q);
  const qs = params.toString();
  return apiJson<AuditLogListResponse>(`/api/v1/admin/audit-log${qs ? `?${qs}` : ""}`);
}

export interface AuditCleanupResponse {
  older_than_days: number;
  cutoff: string;
  matched: number;
  deleted: number;
}

export function cleanupAuditLog(olderThanDays: number): Promise<AuditCleanupResponse> {
  return apiJson<AuditCleanupResponse>(
    `/api/v1/admin/audit-log/cleanup?older_than_days=${encodeURIComponent(String(olderThanDays))}`,
    { method: "POST" },
  );
}

// ---- Crews ----

export interface CrewMemberRead {
  id: number;
  user_uid: string;
  full_name: string;
  email: string;
  employee_number: string | null;
  is_active: boolean;
}

export interface CrewRead {
  id: number;
  name: string;
  lead_user_id: number | null;
  lead_user_name: string | null;
  is_active: boolean;
  members: CrewMemberRead[];
}

export interface CrewCreateInput {
  name: string;
  lead_user_id?: number | null;
  member_user_ids?: number[];
}

export interface CrewUpdateInput {
  name?: string;
  lead_user_id?: number | null;
  is_active?: boolean;
}

export function listAdminCrews(includeInactive = true): Promise<CrewRead[]> {
  return apiJson<CrewRead[]>(
    `/api/v1/crews?include_inactive=${includeInactive ? "true" : "false"}`,
  );
}

export function createCrew(input: CrewCreateInput): Promise<CrewRead> {
  return apiJson<CrewRead>("/api/v1/crews", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateCrew(crewId: number, input: CrewUpdateInput): Promise<CrewRead> {
  return apiJson<CrewRead>(`/api/v1/crews/${crewId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function replaceCrewMembers(crewId: number, userIds: number[]): Promise<CrewRead> {
  return apiJson<CrewRead>(`/api/v1/crews/${crewId}/members`, {
    method: "PUT",
    body: JSON.stringify({ user_ids: userIds }),
  });
}

// ---- Work Order Templates ----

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

export type WoPriority = "low" | "normal" | "high" | "emergency";

export interface WoTemplateTaskItem {
  title: string;
  description?: string | null;
  sequence?: number;
}

export interface WoTemplateRead {
  id: number;
  name: string;
  category: WoCategory;
  default_priority: WoPriority;
  applies_to_classes: string[];
  task_template: WoTemplateTaskItem[];
  instructions: string | null;
}

export interface WoTemplateInput {
  name: string;
  category: WoCategory;
  default_priority: WoPriority;
  applies_to_classes: string[];
  task_template: WoTemplateTaskItem[];
  instructions: string | null;
}

export function listWoTemplates(): Promise<WoTemplateRead[]> {
  return apiJson<WoTemplateRead[]>("/api/v1/wo-templates");
}

export function createWoTemplate(input: WoTemplateInput): Promise<WoTemplateRead> {
  return apiJson<WoTemplateRead>("/api/v1/wo-templates", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateWoTemplate(
  templateId: number,
  input: Partial<WoTemplateInput>,
): Promise<WoTemplateRead> {
  return apiJson<WoTemplateRead>(`/api/v1/wo-templates/${templateId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function deleteWoTemplate(templateId: number): Promise<void> {
  return apiJson<void>(`/api/v1/wo-templates/${templateId}`, {
    method: "DELETE",
  });
}

// ---- Service Areas ----

export type ServiceAreaKind = "maintenance" | "water_system" | "sewer_system" | "storm_system";

export interface ServiceAreaRead {
  id: number;
  code: string;
  name: string;
  kind: ServiceAreaKind;
  color: string | null;
  parent_id: number | null;
  geometry: Record<string, unknown> | null;
  attrs?: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
}

export interface ServiceAreaListResponse {
  items: ServiceAreaRead[];
}

export interface ServiceAreaCreateInput {
  code: string;
  name: string;
  kind: ServiceAreaKind;
  color?: string | null;
  parent_id?: number | null;
  geometry: Record<string, unknown>;
  attrs?: Record<string, unknown>;
}

export interface ServiceAreaUpdateInput {
  code?: string;
  name?: string;
  kind?: ServiceAreaKind;
  color?: string | null;
  parent_id?: number | null;
  geometry?: Record<string, unknown>;
  attrs?: Record<string, unknown>;
}

export function listAdminServiceAreas(includeGeom = true): Promise<ServiceAreaListResponse> {
  return apiJson<ServiceAreaListResponse>(
    `/api/v1/service-areas?include_geom=${includeGeom ? "true" : "false"}`,
  );
}

export function createServiceArea(input: ServiceAreaCreateInput): Promise<ServiceAreaRead> {
  return apiJson<ServiceAreaRead>("/api/v1/service-areas", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateServiceArea(
  areaId: number,
  input: ServiceAreaUpdateInput,
): Promise<ServiceAreaRead> {
  return apiJson<ServiceAreaRead>(`/api/v1/service-areas/${areaId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function deleteServiceArea(areaId: number): Promise<void> {
  return apiJson<void>(`/api/v1/service-areas/${areaId}`, {
    method: "DELETE",
  });
}
