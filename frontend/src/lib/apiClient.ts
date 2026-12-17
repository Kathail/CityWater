import { cacheAssetResponse, readAssetResponse } from "./offline/assetCache";
import type { QueuedFormEntry } from "./offline/db";
import {
  getNetworkReachable,
  reportNetworkFailure,
  reportNetworkSuccess,
} from "./offline/networkStatus";
import { enqueueMutation } from "./offline/queue";
import { getActiveSessionOwner } from "./offline/sessionOwner";

function readCsrfTokenCookie(): string | undefined {
  const match = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : undefined;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// Offline tenant-scoped GET cache allowlist: JSON domain endpoints served from
// IndexedDB (strictly namespaced by active `tenantSlug`) when offline so field
// crews can read opened assets, work orders, and task procedures without signal.
const OFFLINE_READ_CACHE_PATTERNS = [
  /^\/api\/v1\/assets($|\?)/,
  /^\/api\/v1\/assets\/(?!export(?:$|\?))[^/?#]+(?:\/history)?($|\?)/,
  /^\/api\/v1\/work-orders($|\?|\/[^/?#]+(?:\/(?:resolved|comments))?($|\?))/,
  /^\/api\/v1\/task-definitions($|\?|\/[^/?#]+($|\?))/,
  /^\/api\/v1\/material-presets($|\?)/,
  /^\/api\/v1\/inspections($|\?|\/[^/?#]+($|\?))/,
];

const MAX_QUEUED_ATTACHMENT_BYTES = 25 * 1024 * 1024; // matches backend MAX_CONTENT_LENGTH

function isQueueableAttachmentPath(path: string): boolean {
  const pathname = path.split("?")[0];
  return /^\/api\/v1\/work-orders\/[^/?#]+\/attachments$/.test(pathname);
}

function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") {
    return blob.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read attachment bytes."));
    reader.readAsArrayBuffer(blob);
  });
}

async function serializeFormDataForQueue(fd: FormData): Promise<QueuedFormEntry[]> {
  const entries: QueuedFormEntry[] = [];
  let totalBytes = 0;
  const rawEntries: Array<[string, FormDataEntryValue]> = [];
  fd.forEach((value, name) => {
    rawEntries.push([name, value]);
  });
  for (const [name, value] of rawEntries) {
    if (value instanceof Blob) {
      totalBytes += value.size;
      if (totalBytes > MAX_QUEUED_ATTACHMENT_BYTES) {
        throw new ApiError(
          413,
          "attachment_too_large",
          "Attachment exceeds the 25 MB limit for offline queueing.",
        );
      }
      const buffer = await readBlobAsArrayBuffer(value);
      const filename = value instanceof File ? value.name : "attachment";
      entries.push({
        name,
        kind: "file",
        buffer,
        mimeType: value.type || "application/octet-stream",
        filename,
        size: value.size,
      });
    } else {
      entries.push({ name, kind: "text", value: String(value) });
    }
  }
  return entries;
}

// Explicit allowlist of domain write endpoints that may be persisted in the
// IndexedDB offline queue. Credential/auth/invitation endpoints are NEVER
// queued so plaintext passwords and invite tokens are never written to IDB.
const QUEUEABLE_PATH_PREFIXES = [
  "/api/v1/work-orders",
  "/api/v1/service-requests",
  "/api/v1/inspections",
  "/api/v1/assets",
  "/api/v1/comments",
  "/api/v1/links",
  "/api/v1/schedules",
  "/api/v1/daily-assignments",
  "/api/v1/water-quality",
  "/api/v1/gis/laterals",
  "/api/v1/field/me/profile",
  "/api/v1/dispatch/crews",
  "/api/v1/dispatch/handoffs",
];

export function isQueueablePath(path: string): boolean {
  const pathname = path.split("?")[0];
  if (
    pathname === "/api/v1/auth" ||
    pathname.startsWith("/api/v1/auth/") ||
    pathname === "/api/v1/invitations" ||
    pathname.startsWith("/api/v1/invitations/")
  ) {
    return false;
  }
  return QUEUEABLE_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Thrown by `apiJson` when a mutation was safely persisted to the offline
 * queue instead of sent to the network. Prevents callers from treating the
 * synthetic `202 { queued: true }` body as a typed server resource `T`.
 */
export class OfflineQueuedError extends Error {
  readonly queued = true as const;

  constructor(message = "Saved offline: will sync when you reconnect.") {
    super(message);
    this.name = "OfflineQueuedError";
  }
}

export function isOfflineQueuedError(err: unknown): err is OfflineQueuedError {
  return err instanceof OfflineQueuedError;
}

/**
 * Sentinel response returned by `apiFetch` when a mutation is enqueued
 * instead of sent. Status 202 mirrors the HTTP semantic: "accepted,
 * processing later". The `X-CityWater-Queued` header lets callers detect
 * the offline path so they can render an optimistic state.
 */
function queuedResponse(): Response {
  return new Response(
    JSON.stringify({
      queued: true,
      message: "Saved offline: will sync when you reconnect.",
    }),
    {
      status: 202,
      headers: {
        "Content-Type": "application/json",
        "X-CityWater-Queued": "1",
      },
    },
  );
}

function offlineUploadError(): ApiError {
  return new ApiError(
    0,
    "offline_upload_unsupported",
    "File uploads require an internet connection. Try again when back online.",
  );
}

function isOnline(): boolean {
  return (typeof navigator === "undefined" || navigator.onLine !== false) && getNetworkReachable();
}

function isCacheableOfflineGet(method: string, path: string): boolean {
  if (method !== "GET") return false;
  return OFFLINE_READ_CACHE_PATTERNS.some((re) => re.test(path));
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers ?? {});
  const isFormData = typeof FormData !== "undefined" && init.body instanceof FormData;
  if (init.body && !isFormData && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const method = (init.method ?? "GET").toUpperCase();
  if (MUTATING_METHODS.has(method)) {
    const csrf = readCsrfTokenCookie();
    if (csrf) headers.set("X-CSRFToken", csrf);
  }

  const isQueueableBody =
    init.body === undefined || init.body === null || typeof init.body === "string";
  const canQueueAttachmentOffline =
    method === "POST" &&
    isFormData &&
    isQueueableAttachmentPath(path) &&
    getActiveSessionOwner() !== null;
  const canQueueOffline =
    MUTATING_METHODS.has(method) &&
    !isFormData &&
    isQueueableBody &&
    isQueueablePath(path) &&
    getActiveSessionOwner() !== null;

  if (!isOnline() && isFormData) {
    if (canQueueAttachmentOffline) {
      const formEntries = await serializeFormDataForQueue(init.body as FormData);
      await enqueueMutation({
        method: "POST",
        url: path,
        body: null,
        contentType: null,
        formEntries,
      });
      return queuedResponse();
    }
    throw offlineUploadError();
  }

  // Offline + allowlisted domain mutation → enqueue and return a synthetic 202.
  // Credentialed endpoints (/api/v1/auth/*, /api/v1/invitations/*) and FormData
  // attachments are deliberately excluded so plaintext secrets never hit IDB.
  if (!isOnline() && canQueueOffline) {
    await enqueueMutation({
      method: method as "POST" | "PATCH" | "PUT" | "DELETE",
      url: path,
      body: typeof init.body === "string" ? init.body : null,
      contentType: typeof init.body === "string" ? headers.get("Content-Type") : null,
    });
    return queuedResponse();
  }

  try {
    const response = await fetch(path, { ...init, headers, credentials: "include" });
    reportNetworkSuccess();
    if (
      response.status === 401 &&
      !path.startsWith("/api/v1/auth/login") &&
      typeof window !== "undefined"
    ) {
      window.dispatchEvent(new CustomEvent("citywater:unauthorized"));
    }
    const owner = getActiveSessionOwner();
    if (response.ok && owner && isCacheableOfflineGet(method, path)) {
      // Fire-and-forget tenant-scoped cache write so we don't slow the happy path.
      response
        .clone()
        .json()
        .then((payload) => cacheAssetResponse(path, payload, owner.tenantSlug, owner.userId))
        .catch(() => {
          /* non-JSON response, ignore */
        });
    }
    return response;
  } catch (err) {
    if (
      (typeof DOMException !== "undefined" &&
        err instanceof DOMException &&
        err.name === "AbortError") ||
      (err instanceof Error && err.name === "AbortError")
    ) {
      throw err;
    }
    // Lie-fi / genuine network failure (fetch threw TypeError, not an intentional AbortError).
    if (err instanceof TypeError) {
      reportNetworkFailure();
      if (isFormData) {
        if (canQueueAttachmentOffline && getActiveSessionOwner() !== null) {
          const formEntries = await serializeFormDataForQueue(init.body as FormData);
          await enqueueMutation({
            method: "POST",
            url: path,
            body: null,
            contentType: null,
            formEntries,
          });
          return queuedResponse();
        }
        throw offlineUploadError();
      }
      if (canQueueOffline && getActiveSessionOwner() !== null) {
        await enqueueMutation({
          method: method as "POST" | "PATCH" | "PUT" | "DELETE",
          url: path,
          body: typeof init.body === "string" ? init.body : null,
          contentType: typeof init.body === "string" ? headers.get("Content-Type") : null,
        });
        return queuedResponse();
      }
    }

    // Network error on a cacheable read → serve from tenant-scoped IDB if we have it.
    const owner = getActiveSessionOwner();
    if (owner && isCacheableOfflineGet(method, path)) {
      const cached = await readAssetResponse(path, owner.tenantSlug, owner.userId);
      if (cached !== null) {
        return new Response(JSON.stringify(cached), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-CityWater-Cache": "idb",
          },
        });
      }
    }
    throw err;
  }
}

export async function apiJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(path, init);
  if (res.status === 202 && res.headers.get("X-CityWater-Queued") === "1") {
    throw new OfflineQueuedError();
  }
  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      if (!res.ok) {
        throw new ApiError(res.status, "http_error", res.statusText || `HTTP ${res.status}`);
      }
      throw new ApiError(res.status, "invalid_json", "Unexpected non-JSON response from server.");
    }
  }
  if (!res.ok) {
    const errBody = (body ?? {}) as { error?: { code?: string; message?: string } };
    throw new ApiError(
      res.status,
      errBody.error?.code ?? "error",
      errBody.error?.message ?? (res.statusText || `HTTP ${res.status}`),
    );
  }
  return body as T;
}
