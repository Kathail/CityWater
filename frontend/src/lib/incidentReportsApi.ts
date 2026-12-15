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
  save_snapshot?: boolean;
  finalize?: boolean;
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
  const { wo_number: _wo, asset_uid: _au, finalize: _fin, ...allowedPatch } = patch;
  void _wo;
  void _au;
  void _fin;
  return apiJson<IncidentReport>(
    `/api/v1/reports/watermain-breaks/${encodeURIComponent(reportNumber)}`,
    {
      method: "PATCH",
      body: JSON.stringify(allowedPatch),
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
  const { wo_number: _wo, asset_uid: _au, finalize: _fin, ...allowedPatch } = patch;
  void _wo;
  void _au;
  void _fin;
  return apiJson<IncidentReport>(
    `/api/v1/reports/sewer-backups/${encodeURIComponent(reportNumber)}`,
    {
      method: "PATCH",
      body: JSON.stringify(allowedPatch),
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

export async function spawnSewerBackupCctv(
  reportNumber: string,
  input?: { notes?: string },
): Promise<SpawnCctvResponse> {
  const raw = await apiJson<Record<string, unknown>>(
    `/api/v1/reports/sewer-backups/${encodeURIComponent(reportNumber)}/spawn-cctv`,
    {
      method: "POST",
      body: JSON.stringify(input ?? {}),
    },
  );
  const woObj =
    raw.work_order && typeof raw.work_order === "object"
      ? (raw.work_order as Record<string, unknown>)
      : null;
  return {
    ...(raw as SpawnCctvResponse),
    wo_number:
      (raw.wo_number as string | undefined) ??
      (raw.cctv_followup_wo_number as string | undefined) ??
      (woObj?.wo_number as string | undefined),
  };
}

/* -------------------------------------------------------------------------- */
/* Locate Request Packet                                                      */
/* -------------------------------------------------------------------------- */

function normalizeLocatePacket(raw: Record<string, unknown>): LocateRequestPacket {
  const snap =
    raw.report_snapshot && typeof raw.report_snapshot === "object"
      ? (raw.report_snapshot as Record<string, unknown>)
      : raw;
  const crossList = Array.isArray(snap.cross_streets)
    ? (snap.cross_streets as unknown[]).map((x) => String(x)).filter(Boolean)
    : [];
  const rawGps =
    snap.coordinates ??
    (snap.gps && typeof snap.gps === "object" ? (snap.gps as Record<string, unknown>) : null);
  let coords: { lat: number; lon: number } | [number, number] | null = null;
  if (Array.isArray(rawGps) && rawGps.length >= 2) {
    coords = [Number(rawGps[0]), Number(rawGps[1])];
  } else if (rawGps && typeof rawGps === "object") {
    const gObj = rawGps as Record<string, unknown>;
    const lat = Number(gObj.lat ?? gObj.latitude);
    const lon = Number(gObj.lon ?? gObj.lng ?? gObj.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      coords = { lat, lon };
    }
  }
  return {
    ...(snap as unknown as LocateRequestPacket),
    wo_number: String(snap.wo_number ?? raw.wo_number ?? ""),
    address: (snap.address ?? snap.street_address ?? null) as string | null,
    cross_street: (snap.cross_street ?? (crossList.length > 0 ? crossList.join(" & ") : null)) as
      | string
      | null,
    urgency: (snap.urgency ?? snap.locate_priority ?? null) as string | null,
    work_description: (snap.work_description ?? snap.dig_type ?? null) as string | null,
    excavation_depth_m: (snap.excavation_depth_m ?? snap.estimated_depth_m ?? null) as
      | number
      | string
      | null,
    coordinates: coords,
  };
}

export async function getLocateRequestPacket(woNumber: string): Promise<LocateRequestPacket> {
  const raw = await apiJson<Record<string, unknown>>(
    `/api/v1/work-orders/${encodeURIComponent(woNumber)}/locate-request?format=json`,
  );
  return normalizeLocatePacket(raw);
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

export async function saveLocateRequestPacket(
  woNumber: string,
  input?: {
    provider?: string | null;
    ticket_number?: string | null;
    excavation_depth_m?: number | null;
    estimated_depth_m?: number | null;
    notes?: string | null;
  },
): Promise<LocateRequestPacket> {
  const payload: Record<string, unknown> = {};
  if (input?.provider !== undefined) payload.provider = input.provider;
  if (input?.ticket_number !== undefined) payload.ticket_number = input.ticket_number;
  const depth = input?.estimated_depth_m ?? input?.excavation_depth_m;
  if (depth !== undefined && depth !== null) payload.estimated_depth_m = depth;
  if (input?.notes !== undefined) payload.notes = input.notes;
  const raw = await apiJson<Record<string, unknown>>(
    `/api/v1/work-orders/${encodeURIComponent(woNumber)}/locate-request`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return normalizeLocatePacket(raw);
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

function normalizeDoorHangerPacket(raw: Record<string, unknown>): DoorHangerPacket {
  const snap =
    raw.report_snapshot && typeof raw.report_snapshot === "object"
      ? (raw.report_snapshot as Record<string, unknown>)
      : raw;
  const iso =
    snap.isolation && typeof snap.isolation === "object"
      ? (snap.isolation as Record<string, unknown>)
      : snap;
  const impact =
    iso.impact && typeof iso.impact === "object" ? (iso.impact as Record<string, unknown>) : iso;

  const rawAddresses = (
    Array.isArray(snap.addresses)
      ? snap.addresses
      : Array.isArray(iso.affected_addresses)
        ? iso.affected_addresses
        : Array.isArray(impact.affected_addresses)
          ? impact.affected_addresses
          : []
  ) as Array<Record<string, unknown> | string>;

  const addresses: DoorHangerAddressRow[] = rawAddresses.map((row) =>
    typeof row === "string"
      ? { address: row }
      : {
          address: String(row.address ?? row.full_address ?? ""),
          unit_count: typeof row.unit_count === "number" ? row.unit_count : null,
          estimated_occupants:
            typeof row.estimated_occupants === "number" ? row.estimated_occupants : null,
          occupancy_type: (row.occupancy_type as string | null) ?? null,
          critical_facility: Boolean(row.critical_facility ?? row.critical_facility_tag),
          critical_tag: (row.critical_tag ?? row.critical_facility_tag ?? null) as string | null,
          lateral_uid: (row.lateral_uid as string | null) ?? null,
          curb_stop_tie_notes: (row.curb_stop_tie_notes ?? row.tie_notes ?? null) as string | null,
        },
  );

  const rawValves = (
    Array.isArray(snap.valves_closed)
      ? snap.valves_closed
      : Array.isArray(iso.valves_to_close)
        ? iso.valves_to_close
        : Array.isArray(iso.isolation_valves)
          ? iso.isolation_valves
          : []
  ) as Array<Record<string, unknown> | string>;

  const valves_closed: DoorHangerValve[] = rawValves.map((v) =>
    typeof v === "string"
      ? { asset_uid: v }
      : {
          asset_uid: String(v.asset_uid ?? ""),
          street: (v.street ?? null) as string | null,
          address: (v.address ?? v.address_cached ?? null) as string | null,
          tie_notes: (v.tie_notes ?? null) as string | null,
          turns: (v.turns as number | string | null) ?? null,
          diameter_mm: (v.diameter_mm as number | string | null) ?? null,
          status: (v.status as string | null) ?? null,
        },
  );

  const rawCritical = (
    Array.isArray(snap.critical_facilities)
      ? snap.critical_facilities
      : Array.isArray(impact.critical_facilities)
        ? impact.critical_facilities
        : []
  ) as Array<Record<string, unknown> | string>;

  const critical_facilities: DoorHangerCriticalFacility[] = rawCritical.map((c) =>
    typeof c === "string"
      ? { address: c }
      : {
          address: String(c.address ?? c.full_address ?? ""),
          name: (c.name as string | null) ?? null,
          tag: (c.tag ?? c.critical_facility_tag ?? null) as string | null,
          occupancy_type: (c.occupancy_type as string | null) ?? null,
          units: typeof c.units === "number" ? c.units : null,
        },
  );

  const rawHydrants = (
    Array.isArray(snap.out_of_service_hydrants)
      ? snap.out_of_service_hydrants
      : Array.isArray(iso.affected_hydrants)
        ? iso.affected_hydrants
        : []
  ) as Array<Record<string, unknown> | string>;

  const out_of_service_hydrants = rawHydrants
    .map((h) => (typeof h === "string" ? h : String(h.asset_uid ?? "")))
    .filter(Boolean);

  return {
    wo_number: (snap.wo_number ?? raw.wo_number ?? null) as string | null,
    asset_uid: (snap.asset_uid ?? raw.asset_uid ?? null) as string | null,
    title: (snap.title ?? null) as string | null,
    isolated_block: (snap.isolated_block ?? snap.address ?? null) as string | null,
    district: (snap.district ?? null) as string | null,
    generated_at: (snap.generated_at ?? raw.created_at ?? new Date().toISOString()) as string,
    estimated_people_affected:
      typeof impact.estimated_people_affected === "number"
        ? impact.estimated_people_affected
        : null,
    buildings_affected:
      typeof impact.buildings_affected === "number" ? impact.buildings_affected : addresses.length,
    units_affected: typeof impact.units_affected === "number" ? impact.units_affected : null,
    out_of_service_hydrants,
    valves_closed,
    critical_facilities,
    addresses,
  };
}

export async function createDoorHangerPacket(
  input: DoorHangerPacketRequest,
): Promise<DoorHangerPacket> {
  const payload = {
    save_snapshot: false,
    ...input,
  };
  const raw = await apiJson<Record<string, unknown>>("/api/v1/reports/door-hanger-packet", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normalizeDoorHangerPacket(raw);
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
