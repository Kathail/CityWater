import { ApiError, apiFetch, apiJson } from "./apiClient";
import type { Attachment, WoCategory, WorkOrderDetail } from "../features/work-orders/api";

export const SHIFT_PROFILE_QUERY_KEY = ["field", "shift-profile"] as const;
export const MATERIAL_PRESETS_QUERY_KEY = ["field", "material-presets"] as const;

export type ShiftPattern = "day" | "afternoon" | "night" | "on_call";

export interface ShiftProfile {
  user_uid: string;
  full_name: string;
  employee_number: string | null;
  assigned_vehicle: string | null;
  home_crew_id: number | null;
  home_crew_name: string | null;
  default_labor_code: string | null;
  shift_pattern: ShiftPattern;
  spare_vehicle: string | null;
  spare_vehicle_date: string | null;
  active_vehicle: string | null;
  using_spare_vehicle: boolean;
}

export interface ShiftProfileUpdateInput {
  assigned_vehicle?: string | null;
  home_crew_id?: number | null;
  default_labor_code?: string | null;
  shift_pattern?: ShiftPattern | null;
  spare_vehicle?: string | null;
  spare_vehicle_date?: string | null;
}

export interface FieldServiceArea {
  id: number;
  code: string;
  name: string;
  kind: "maintenance" | "water_system" | "sewer_system" | "storm_system";
  color: string | null;
}

export interface FieldNearbyAsset {
  asset_uid: string;
  class_code: string;
  class_name: string | null;
  domain: "water" | "sewer" | "storm" | null;
  address_cached: string | null;
  status: string;
  distance_m: number | null;
  geometry: Record<string, unknown> | null;
}

export interface FieldDailyWorkOrder {
  wo_number: string;
  title: string;
  category: WoCategory;
  priority: "low" | "normal" | "high" | "emergency";
  status: string;
  scheduled_for: string | null;
  asset_uid: string | null;
  stops_total: number;
  stops_completed: number;
}

export interface FieldGpsContext {
  location: { lat: number; lng: number };
  service_areas: FieldServiceArea[];
  nearby_assets: FieldNearbyAsset[];
  shift_profile: ShiftProfile;
  active_vehicle: string | null;
  using_spare_vehicle: boolean;
  daily_work_orders: FieldDailyWorkOrder[];
}

export interface MaterialPreset {
  id: number;
  code: string;
  description: string;
  unit: string | null;
  default_qty: string;
  unit_cost: string | null;
  work_categories: string[];
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface MaterialPresetCreateInput {
  code: string;
  description: string;
  unit?: string | null;
  default_qty?: string | number;
  unit_cost?: string | number | null;
  work_categories?: string[];
  is_active?: boolean;
}

export interface MaterialPresetUpdateInput {
  code?: string;
  description?: string;
  unit?: string | null;
  default_qty?: string | number;
  unit_cost?: string | number | null;
  work_categories?: string[];
  is_active?: boolean;
}

export interface WoAssetQuickCompleteInput {
  notes?: string | null;
  task_data?: Record<string, unknown> | null;
  preset_codes?: string[];
  preset_quantities?: Record<string, string | number>;
}

export interface ShiftTimesheetParams {
  from?: string;
  to?: string;
  user_uid?: string;
  format?: "json" | "csv" | "pdf";
}

export interface ShiftTimesheetReport {
  title: string;
  subtitle: string;
  headers: string[];
  rows: (string | number | null)[][];
  generated_at: string;
  tenant: string;
}

export type PhotoStage = "before" | "after";

export interface StampedPhotoInput {
  woNumber: string;
  file: File;
  stage: PhotoStage;
  assetUid?: string | null;
  address?: string | null;
  coords?: { lat: number; lng: number } | null;
  capturedAt?: Date;
}

export interface StampedPhotoMetadata {
  stage: PhotoStage;
  assetUid: string | null;
  address: string | null;
  coords: { lat: number; lng: number } | null;
  capturedAt: string;
  filename: string;
}

export function getMyShiftProfile(): Promise<ShiftProfile> {
  return apiJson<ShiftProfile>("/api/v1/field/me/profile");
}

export function updateMyShiftProfile(input: ShiftProfileUpdateInput): Promise<ShiftProfile> {
  return apiJson<ShiftProfile>("/api/v1/field/me/profile", {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

/**
 * 1-tap spare-truck override backed by `PATCH /api/v1/field/me/profile`.
 * Pass `spareVehicle: null` to revert back to the operator's assigned vehicle.
 */
export function swapSpareVehicle(
  spareVehicle: string | null,
  spareDate?: string | null,
): Promise<ShiftProfile> {
  const payload: ShiftProfileUpdateInput =
    spareVehicle && spareVehicle.trim()
      ? {
          spare_vehicle: spareVehicle.trim(),
          ...(spareDate ? { spare_vehicle_date: spareDate } : {}),
        }
      : { spare_vehicle: null };
  return updateMyShiftProfile(payload);
}

export function getMyGpsContext(lat: number, lng: number): Promise<FieldGpsContext> {
  const qs = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
  });
  return apiJson<FieldGpsContext>(`/api/v1/field/me/context?${qs.toString()}`);
}

export async function listMaterialPresets(params?: {
  category?: string;
  include_inactive?: boolean;
}): Promise<MaterialPreset[]> {
  const qs = new URLSearchParams();
  if (params?.category) qs.set("category", params.category);
  if (params?.include_inactive) qs.set("include_inactive", "true");
  const query = qs.toString();
  const data = await apiJson<{ items: MaterialPreset[] }>(
    `/api/v1/material-presets${query ? `?${query}` : ""}`,
  );
  return data.items;
}

export function createMaterialPreset(input: MaterialPresetCreateInput): Promise<MaterialPreset> {
  return apiJson<MaterialPreset>("/api/v1/material-presets", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateMaterialPreset(
  presetId: number,
  input: MaterialPresetUpdateInput,
): Promise<MaterialPreset> {
  return apiJson<MaterialPreset>(`/api/v1/material-presets/${presetId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function deleteMaterialPreset(presetId: number): Promise<void> {
  return apiJson<void>(`/api/v1/material-presets/${presetId}`, {
    method: "DELETE",
  });
}

export function quickCompleteWoAsset(
  woNumber: string,
  assetUid: string,
  input: WoAssetQuickCompleteInput = {},
): Promise<WorkOrderDetail> {
  return apiJson<WorkOrderDetail>(
    `/api/v1/work-orders/${encodeURIComponent(woNumber)}/assets/${encodeURIComponent(assetUid)}/quick-complete`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export function buildShiftTimesheetUrl(
  format: "csv" | "pdf" | "json",
  params: Omit<ShiftTimesheetParams, "format"> = {},
): string {
  const qs = new URLSearchParams();
  qs.set("format", format);
  if (params.from) qs.set("from", params.from);
  if (params.to) qs.set("to", params.to);
  if (params.user_uid) qs.set("user_uid", params.user_uid);
  return `/api/v1/reports/shift-timesheet?${qs.toString()}`;
}

export function getShiftTimesheet(
  params: Omit<ShiftTimesheetParams, "format"> = {},
): Promise<ShiftTimesheetReport> {
  return apiJson<ShiftTimesheetReport>(buildShiftTimesheetUrl("json", params));
}

function sanitizeDownloadFilename(raw: string | null, fallback: string): string {
  if (!raw) return fallback;
  const match = raw.match(/filename="?([^";\r\n]+)"?/i);
  const candidate = (match?.[1] ?? "").trim();
  if (/^[A-Za-z0-9._-]{1,120}$/.test(candidate)) {
    return candidate;
  }
  return fallback;
}

/**
 * Downloads the authenticated operator's shift timesheet as CSV or PDF via
 * `GET /api/v1/reports/shift-timesheet` and triggers a browser file download.
 */
export async function downloadShiftTimesheet(
  format: "csv" | "pdf",
  params: Omit<ShiftTimesheetParams, "format"> = {},
): Promise<{ filename: string }> {
  const today = new Date().toISOString().slice(0, 10);
  const effectiveParams: Omit<ShiftTimesheetParams, "format"> = {
    from: params.from ?? today,
    to: params.to ?? today,
    ...(params.user_uid ? { user_uid: params.user_uid } : {}),
  };
  const url = buildShiftTimesheetUrl(format, effectiveParams);
  const res = await apiFetch(url, { method: "GET" });
  if (!res.ok) {
    let message = res.statusText || `HTTP ${res.status}`;
    try {
      const text = await res.text();
      const parsed = JSON.parse(text) as { error?: { message?: string } };
      if (parsed.error?.message) message = parsed.error.message;
    } catch {
      // Non-JSON error body - keep fallback message.
    }
    throw new ApiError(res.status, "timesheet_export_failed", message);
  }

  const blob = await res.blob();
  const fallbackName = `shift-timesheet-${effectiveParams.from ?? today}.${format}`;
  const filename = sanitizeDownloadFilename(res.headers.get("Content-Disposition"), fallbackName);

  if (typeof window !== "undefined" && typeof URL.createObjectURL === "function") {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.rel = "noopener noreferrer";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  return { filename };
}

function slugToken(value: string, maxLen: number): string {
  return value
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen);
}

function inferImageExtension(file: File): string {
  const nameExt = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (["jpg", "jpeg", "png", "webp", "heic", "heif"].includes(nameExt)) {
    return nameExt === "jpeg" ? "jpg" : nameExt;
  }
  if (file.type === "image/png") return "png";
  if (file.type === "image/webp") return "webp";
  return "jpg";
}

/**
 * Transcodes HEIC/HEIF photos or downscales oversized images to a JPEG
 * (<= maxDimension px on the longest side) before offline queuing or upload.
 * Falls back to the original file in non-DOM/JSDOM environments or on decode error.
 */
export async function normalizeFieldPhotoFile(file: File, maxDimension = 2048): Promise<File> {
  const isHeic = /heic|heif/i.test(file.type) || /\.(heic|heif)$/i.test(file.name);
  const isSupportedPassthrough =
    (file.type === "image/jpeg" || file.type === "image/png" || file.type === "image/webp") &&
    !isHeic &&
    file.size <= 1_500_000;

  if (
    isSupportedPassthrough ||
    typeof createImageBitmap !== "function" ||
    typeof document === "undefined"
  ) {
    return file;
  }

  try {
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height, 1));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        return file;
      }
      ctx.drawImage(bitmap, 0, 0, width, height);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((result) => resolve(result), "image/jpeg", 0.85),
      );
      if (!blob) {
        return file;
      }
      const baseName = file.name.replace(/\.[^.]+$/, "") || "field-photo";
      return new File([blob], `${baseName}.jpg`, {
        type: "image/jpeg",
        lastModified: file.lastModified,
      });
    } finally {
      bitmap.close?.();
    }
  } catch {
    return file;
  }
}

/**
 * Builds a clean, allowlist-safe filename containing the before/after tag,
 * asset UID, capture timestamp, GPS coordinates, and street address while
 * keeping the original image binary bytes intact for backend magic-byte checks.
 */
export function buildStampedPhotoFilename(input: {
  file: File;
  stage: PhotoStage;
  assetUid?: string | null;
  address?: string | null;
  coords?: { lat: number; lng: number } | null;
  capturedAt?: Date;
}): { filename: string; metadata: StampedPhotoMetadata } {
  const when = input.capturedAt ?? new Date();
  const isoStamp = when.toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const parts: string[] = [input.stage];
  if (input.assetUid) {
    const token = slugToken(input.assetUid, 28);
    if (token) parts.push(token);
  }
  parts.push(isoStamp);
  if (input.coords) {
    parts.push(`${input.coords.lat.toFixed(5)}_${input.coords.lng.toFixed(5)}`);
  }
  if (input.address) {
    const addr = slugToken(input.address, 36);
    if (addr) parts.push(addr);
  }
  const ext = inferImageExtension(input.file);
  const filename = `${parts.join("_")}.${ext}`;
  return {
    filename,
    metadata: {
      stage: input.stage,
      assetUid: input.assetUid ?? null,
      address: input.address ?? null,
      coords: input.coords ?? null,
      capturedAt: when.toISOString(),
      filename,
    },
  };
}

/**
 * Uploads a Before/After field photo directly to the existing WO attachment
 * endpoint (`/api/v1/work-orders/<wo>/attachments`), automatically leveraging
 * `apiClient`'s IndexedDB offline photo queue when offline.
 */
export async function uploadStampedFieldPhoto(
  input: StampedPhotoInput,
): Promise<{ attachment: Attachment; metadata: StampedPhotoMetadata }> {
  const { filename, metadata } = buildStampedPhotoFilename(input);
  const stampedFile = new File([input.file], filename, {
    type: input.file.type || "image/jpeg",
    lastModified: input.file.lastModified || Date.now(),
  });

  const fd = new FormData();
  fd.append("file", stampedFile);
  fd.append("kind", "photo");
  fd.append("photo_stage", input.stage);
  if (input.assetUid) fd.append("asset_uid", input.assetUid);
  if (input.address) fd.append("address", input.address);
  if (input.coords) {
    fd.append("lat", String(input.coords.lat));
    fd.append("lng", String(input.coords.lng));
  }

  const attachment = await apiJson<Attachment>(
    `/api/v1/work-orders/${encodeURIComponent(input.woNumber)}/attachments`,
    {
      method: "POST",
      body: fd,
    },
  );
  return { attachment, metadata };
}
