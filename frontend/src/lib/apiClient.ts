import { cacheAssetResponse, readAssetResponse } from "./offline/assetCache";
import { enqueueMutation } from "./offline/queue";
import { getActiveSessionOwner } from "./offline/sessionOwner";

function readCsrfTokenCookie(): string | undefined {
  const match = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : undefined;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// Asset list-style URLs we serve from IDB when the network fails (strictly
// namespaced by active tenantSlug so shared devices never cross-leak).
const ASSET_CACHE_PATTERNS = [/^\/api\/v1\/assets($|\?)/];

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

  constructor(message = "Saved offline — will sync when you reconnect.") {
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
      message: "Saved offline — will sync when you reconnect.",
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

function isOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

function isCacheableAssetGet(method: string, path: string): boolean {
  if (method !== "GET") return false;
  return ASSET_CACHE_PATTERNS.some((re) => re.test(path));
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

  // Offline + allowlisted domain mutation → enqueue and return a synthetic 202.
  // Credentialed endpoints (/api/v1/auth/*, /api/v1/invitations/*) and FormData
  // attachments are deliberately excluded so plaintext secrets never hit IDB.
  if (
    !isOnline() &&
    MUTATING_METHODS.has(method) &&
    !isFormData &&
    typeof init.body === "string" &&
    isQueueablePath(path)
  ) {
    await enqueueMutation({
      method: method as "POST" | "PATCH" | "PUT" | "DELETE",
      url: path,
      body: init.body,
      contentType: headers.get("Content-Type"),
    });
    return queuedResponse();
  }

  try {
    const response = await fetch(path, { ...init, headers, credentials: "include" });
    if (
      response.status === 401 &&
      !path.startsWith("/api/v1/auth/login") &&
      typeof window !== "undefined"
    ) {
      window.dispatchEvent(new CustomEvent("citywater:unauthorized"));
    }
    const tenantSlug = getActiveSessionOwner()?.tenantSlug;
    if (response.ok && tenantSlug && isCacheableAssetGet(method, path)) {
      // Fire-and-forget tenant-scoped cache write so we don't slow the happy path.
      response
        .clone()
        .json()
        .then((payload) => cacheAssetResponse(path, payload, tenantSlug))
        .catch(() => {
          /* non-JSON response, ignore */
        });
    }
    return response;
  } catch (err) {
    // Network error on a cacheable read → serve from tenant-scoped IDB if we have it.
    const tenantSlug = getActiveSessionOwner()?.tenantSlug;
    if (tenantSlug && isCacheableAssetGet(method, path)) {
      const cached = await readAssetResponse(path, tenantSlug);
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
