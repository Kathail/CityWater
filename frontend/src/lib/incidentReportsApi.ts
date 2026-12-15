import { apiFetch, apiJson, ApiError } from "./apiClient";

export type IncidentReportKind = "watermain_break" | "sewer_backup";
export type IncidentReportStatus = "draft" | "finalized";

export interface IncidentReportPhoto {
  id?: number;
  filename?: string;
  original_filename?: string;
  caption?: string | null;
  taken_at?: string | null;
}

export interface IncidentReport {
  id?: number;
  report_number: string;
  report_type?: IncidentReportKind | string;
  status: IncidentReportStatus | string;
  wo_number?: string | null;
  asset_uid?: string | null;
  address?: string | null;
  district?: string | null;
  title?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  finalized_at?: string | null;
  finalized_by?: number | null;
  finalized_by_name?: string | null;
  // Watermain break fields
  mecp_category?: string | null;
  break_type?: string | null;
  depressurization_occurred?: boolean | null;
  boil_water_advisory?: boolean | null;
  excavation_depth_m?: number | string | null;
  pipe_material?: string | null;
  pipe_diameter_mm?: number | string | null;
  repair_method?: string | null;
  chlorine_residual_mg_l?: number | string | null;
  disinfection_method?: string | null;
  // Sewer backup fields
  responsibility?: string | null;
  blockage_cause?: string | null;
  jetting_passes?: number | null;
  vac_loads?: number | null;
  basement_flooding_reported?: boolean | null;
  cleanout_accessible?: boolean | null;
  setup_manhole_uid?: string | null;
  check_manhole_uid?: string | null;
  upstream_risk_count?: number | null;
  // Common fields
  notes?: string | null;
  photos?: IncidentReportPhoto[];
  report_snapshot?: Record<string, unknown> | null;
}

export interface IncidentReportListResponse {
  items: IncidentReport[];
  total: number;
}

export interface WatermainBreakReportInput {
  wo_number?: string | null;
  asset_uid?: string | null;
  mecp_category?: string | null;
  break_type?: string | null;
  depressurization_occurred?: boolean | null;
  boil_water_advisory?: boolean | null;
  excavation_depth_m?: number | null;
  pipe_material?: string | null;
  pipe_diameter_mm?: number | null;
  repair_method?: string | null;
  chlorine_residual_mg_l?: number | null;
  disinfection_method?: string | null;
  notes?: string | null;
  finalize?: boolean;
}

export interface SewerBackupReportInput {
  wo_number?: string | null;
  asset_uid?: string | null;
  responsibility?: string | null;
  blockage_cause?: string | null;
  jetting_passes?: number | null;
  vac_loads?: number | null;
  basement_flooding_reported?: boolean | null;
  cleanout_accessible?: boolean | null;
  notes?: string | null;
  finalize?: boolean;
}

export interface SpawnCctvResponse {
  wo_number?: string;
  inspection_number?: string;
  id?: number;
  title?: string;
  status?: string;
}

export interface LocateRequestPacket {
  wo_number: string;
  provider?: string | null;
  ticket_number?: string | null;
  status?: string | null;
  urgency?: string | null;
  address?: string | null;
  street_name?: string | null;
  cross_street?: string | null;
  municipality?: string | null;
  district?: string | null;
  asset_uid?: string | null;
  coordinates?: { lat: number; lon: number } | [number, number] | null;
  excavation_type?: string | null;
  excavation_depth_m?: number | string | null;
  work_description?: string | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_email?: string | null;
  plain_text?: string | null;
  generated_at?: string | null;
  locate?: Record<string, unknown> | null;
}

export interface DoorHangerValve {
  asset_uid: string;
  street?: string | null;
  address?: string | null;
  tie_notes?: string | null;
  turns?: number | string | null;
  diameter_mm?: number | string | null;
  status?: string | null;
}

export interface DoorHangerCriticalFacility {
  address: string;
  name?: string | null;
  tag?: string | null;
  occupancy_type?: string | null;
  units?: number | null;
}

export interface DoorHangerAddressRow {
  address: string;
  unit_count?: number | null;
  estimated_occupants?: number | null;
  occupancy_type?: string | null;
  critical_facility?: boolean;
  critical_tag?: string | null;
  lateral_uid?: string | null;
  curb_stop_tie_notes?: string | null;
}

export interface DoorHangerPacket {
  wo_number?: string | null;
  asset_uid?: string | null;
  title?: string | null;
  isolated_block?: string | null;
  district?: string | null;
  generated_at?: string | null;
  estimated_people_affected?: number | null;
  buildings_affected?: number | null;
  units_affected?: number | null;
  out_of_service_hydrants?: string[];
  valves_closed: DoorHangerValve[];
  critical_facilities: DoorHangerCriticalFacility[];
  addresses: DoorHangerAddressRow[];
}

export interface DoorHangerPacketRequest {
  wo_number?: string | null;
  asset_uid?: string | null;
}

/* -------------------------------------------------------------------------- */
/* Watermain Break Reports                                                    */
/* -------------------------------------------------------------------------- */

export function listWatermainBreakReports(params?: {
  wo_number?: string;
  asset_uid?: string;
  status?: string;
}): Promise<IncidentReportListResponse> {
  const search = new URLSearchParams({ format: "json" });
  if (params?.wo_number) search.set("wo_number", params.wo_number);
  if (params?.asset_uid) search.set("asset_uid", params.asset_uid);
  if (params?.status) search.set("status", params.status);
  return apiJson<IncidentReportListResponse>(
    `/api/v1/reports/watermain-breaks?${search.toString()}`,
  );
}

export function createWatermainBreakReport(
  input: WatermainBreakReportInput,
): Promise<IncidentReport> {
  return apiJson<IncidentReport>("/api/v1/reports/watermain-breaks", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function getWatermainBreakReport(reportNumber: string): Promise<IncidentReport> {
  return apiJson<IncidentReport>(
    `/api/v1/reports/watermain-breaks/${encodeURIComponent(reportNumber)}`,
  );
}

export function updateWatermainBreakReport(
  reportNumber: string,
  patch: Partial<WatermainBreakReportInput>,
): Promise<IncidentReport> {
  return apiJson<IncidentReport>(
    `/api/v1/reports/watermain-breaks/${encodeURIComponent(reportNumber)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
  );
}

export function finalizeWatermainBreakReport(reportNumber: string): Promise<IncidentReport> {
  return apiJson<IncidentReport>(
    `/api/v1/reports/watermain-breaks/${encodeURIComponent(reportNumber)}/finalize`,
    { method: "POST", body: JSON.stringify({}) },
  );
}

export function watermainBreakReportPdfUrl(reportNumber: string): string {
  return `/api/v1/reports/watermain-breaks/${encodeURIComponent(reportNumber)}.pdf`;
}

export function watermainBreakListDownloadUrl(format: "csv" | "pdf"): string {
  return `/api/v1/reports/watermain-breaks?format=${encodeURIComponent(format)}`;
}

/* -------------------------------------------------------------------------- */
/* Sewer Backup Reports                                                       */
/* -------------------------------------------------------------------------- */

export function listSewerBackupReports(params?: {
  wo_number?: string;
  asset_uid?: string;
  status?: string;
}): Promise<IncidentReportListResponse> {
  const search = new URLSearchParams({ format: "json" });
  if (params?.wo_number) search.set("wo_number", params.wo_number);
  if (params?.asset_uid) search.set("asset_uid", params.asset_uid);
  if (params?.status) search.set("status", params.status);
  return apiJson<IncidentReportListResponse>(`/api/v1/reports/sewer-backups?${search.toString()}`);
}

export function createSewerBackupReport(input: SewerBackupReportInput): Promise<IncidentReport> {
  return apiJson<IncidentReport>("/api/v1/reports/sewer-backups", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function getSewerBackupReport(reportNumber: string): Promise<IncidentReport> {
  return apiJson<IncidentReport>(
    `/api/v1/reports/sewer-backups/${encodeURIComponent(reportNumber)}`,
  );
}

export function updateSewerBackupReport(
  reportNumber: string,
  patch: Partial<SewerBackupReportInput>,
): Promise<IncidentReport> {
  return apiJson<IncidentReport>(
    `/api/v1/reports/sewer-backups/${encodeURIComponent(reportNumber)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
  );
}

export function finalizeSewerBackupReport(reportNumber: string): Promise<IncidentReport> {
  return apiJson<IncidentReport>(
    `/api/v1/reports/sewer-backups/${encodeURIComponent(reportNumber)}/finalize`,
    { method: "POST", body: JSON.stringify({}) },
  );
}

export function sewerBackupReportPdfUrl(reportNumber: string): string {
  return `/api/v1/reports/sewer-backups/${encodeURIComponent(reportNumber)}.pdf`;
}

export function sewerBackupListDownloadUrl(format: "csv" | "pdf"): string {
  return `/api/v1/reports/sewer-backups?format=${encodeURIComponent(format)}`;
}

export function spawnSewerBackupCctv(
  reportNumber: string,
  input?: { notes?: string },
): Promise<SpawnCctvResponse> {
  return apiJson<SpawnCctvResponse>(
    `/api/v1/reports/sewer-backups/${encodeURIComponent(reportNumber)}/spawn-cctv`,
    {
      method: "POST",
      body: JSON.stringify(input ?? {}),
    },
  );
}

/* -------------------------------------------------------------------------- */
/* Locate Request Packet                                                      */
/* -------------------------------------------------------------------------- */

export function getLocateRequestPacket(woNumber: string): Promise<LocateRequestPacket> {
  return apiJson<LocateRequestPacket>(
    `/api/v1/work-orders/${encodeURIComponent(woNumber)}/locate-request?format=json`,
  );
}

export async function getLocateRequestPlainText(woNumber: string): Promise<string> {
  const res = await apiFetch(
    `/api/v1/work-orders/${encodeURIComponent(woNumber)}/locate-request?format=text`,
  );
  const text = await res.text();
  if (!res.ok) {
    throw new ApiError(res.status, "http_error", text || res.statusText || `HTTP ${res.status}`);
  }
  return text;
}

export function locateRequestPdfUrl(woNumber: string): string {
  return `/api/v1/work-orders/${encodeURIComponent(woNumber)}/locate-request?format=pdf`;
}

export function saveLocateRequestPacket(
  woNumber: string,
  input?: {
    provider?: string | null;
    ticket_number?: string | null;
    excavation_depth_m?: number | null;
    notes?: string | null;
  },
): Promise<LocateRequestPacket> {
  return apiJson<LocateRequestPacket>(
    `/api/v1/work-orders/${encodeURIComponent(woNumber)}/locate-request`,
    {
      method: "POST",
      body: JSON.stringify(input ?? {}),
    },
  );
}

/* -------------------------------------------------------------------------- */
/* Door-Hanger Packet                                                         */
/* -------------------------------------------------------------------------- */

export function woDoorHangerPdfUrl(woNumber: string): string {
  return `/api/v1/work-orders/${encodeURIComponent(woNumber)}/door-hanger.pdf`;
}

export function assetDoorHangerPdfUrl(assetUid: string): string {
  return `/api/v1/assets/${encodeURIComponent(assetUid)}/door-hanger.pdf`;
}

export function createDoorHangerPacket(input: DoorHangerPacketRequest): Promise<DoorHangerPacket> {
  return apiJson<DoorHangerPacket>("/api/v1/reports/door-hanger-packet", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** Build a click-to-replay-on-map URL for an incident report or asset. */
export function buildMapReplayUrl(
  slug: string,
  assetUid: string,
  mode: "isolate" | "sewer_trace" | "focus",
): string {
  const encSlug = encodeURIComponent(slug);
  const encAsset = encodeURIComponent(assetUid);
  return `/${encSlug}/map?${mode}=${encAsset}`;
}

/** Infer default incident report kind from a work order's category, areas, and text. */
export function inferIncidentKind(wo: {
  category: string;
  title: string;
  description?: string | null;
  areas: Array<{ kind: string }>;
}): IncidentReportKind {
  if (wo.category === "main_break") return "watermain_break";
  if (wo.category === "cleaning") return "sewer_backup";
  if (wo.areas.some((a) => a.kind === "sewer_system")) return "sewer_backup";
  const text = `${wo.title} ${wo.description ?? ""}`.toLowerCase();
  if (/\b(sewer|backup|surcharge|lateral|manhole|jetting|blockage)\b/.test(text)) {
    return "sewer_backup";
  }
  return "watermain_break";
}
