import { type MutationStatus, type QueuedMutation, getDB } from "./db";
import { getActiveSessionOwner, type SessionOwner } from "./sessionOwner";

const MAX_QUEUE = 200;
export const MAX_ATTEMPTS = 5;
const STALE_IN_FLIGHT_MS = 60_000;
const DRAIN_LOCK_NAME = "citywater-queue-drain";

export type QueueListener = (counts: { queued: number; conflict: number; failed: number }) => void;

export interface DrainResult {
  replayed: number;
  conflict: number;
  remaining: number;
}

const listeners = new Set<QueueListener>();
let activeDrain: Promise<DrainResult> | null = null;

function belongsToActiveOwner(m: QueuedMutation, owner: SessionOwner | null): boolean {
  if (!owner) return false;
  return m.tenantSlug === owner.tenantSlug && m.userId === owner.userId;
}

function sameOwner(a: SessionOwner | null, b: SessionOwner): boolean {
  return a !== null && a.tenantSlug === b.tenantSlug && a.userId === b.userId;
}

function readCsrfCookie(): string | undefined {
  if (typeof document === "undefined") return undefined;
  const match = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : undefined;
}

async function extractErrorMessage(resp: Response): Promise<string> {
  const fallback = resp.statusText || `HTTP ${resp.status}`;
  let text = "";
  try {
    text = (await resp.text()).trim();
  } catch {
    return fallback;
  }
  if (!text) return fallback;
  try {
    const parsed = JSON.parse(text) as {
      error?: { message?: unknown };
      message?: unknown;
    };
    if (typeof parsed?.error?.message === "string" && parsed.error.message.trim()) {
      return parsed.error.message.trim().slice(0, 500);
    }
    if (typeof parsed?.message === "string" && parsed.message.trim()) {
      return parsed.message.trim().slice(0, 500);
    }
    return fallback;
  } catch {
    // Avoid storing raw HTML proxy error pages (e.g. 502 Bad Gateway) into IDB.
    if (/^<!doctype\s|^<html[\s>]|^<\?xml/i.test(text) || /<\/[a-z]+>/i.test(text)) {
      return fallback;
    }
    return text.slice(0, 500);
  }
}

export function subscribeQueue(fn: QueueListener): () => void {
  listeners.add(fn);
  void notify();
  return () => {
    listeners.delete(fn);
  };
}

async function notify(): Promise<void> {
  if (listeners.size === 0) return;
  const counts = await queueCounts();
  for (const fn of listeners) fn(counts);
}

export async function queueCounts(): Promise<{
  queued: number;
  conflict: number;
  failed: number;
}> {
  const all = await listMutations();
  let queued = 0;
  let conflict = 0;
  let failed = 0;
  for (const m of all) {
    if (m.status === "queued") queued += 1;
    else if (m.status === "conflict") conflict += 1;
    else if (m.status === "failed") failed += 1;
  }
  return { queued, conflict, failed };
}

export async function enqueueMutation(
  m: Omit<QueuedMutation, "id" | "enqueuedAt" | "attempts" | "status">,
): Promise<QueuedMutation> {
  const owner = getActiveSessionOwner();
  if (!owner) {
    throw new Error("Cannot enqueue offline mutation without an active authenticated session.");
  }

  const db = await getDB();

  // Bound the queue per active owner so a long offline session doesn't fill
  // IDB and never evicts another owner's records.
  const tx = db.transaction("mutations", "readwrite");
  const allRecords = await tx.store.getAll();
  const ownerRecords = allRecords.filter((entry) => belongsToActiveOwner(entry, owner));
  const excess = ownerRecords.length - (MAX_QUEUE - 1);
  if (excess > 0) {
    const ownerQueued = ownerRecords
      .filter((entry) => entry.status === "queued" && entry.id !== undefined)
      .sort((a, b) => a.enqueuedAt - b.enqueuedAt);
    const toDelete: QueuedMutation[] = ownerQueued.slice(0, excess);
    if (toDelete.length < excess) {
      const remainingExcess = excess - toDelete.length;
      const ownerFallback = ownerRecords
        .filter(
          (entry) =>
            (entry.status === "conflict" || entry.status === "failed") && entry.id !== undefined,
        )
        .sort((a, b) => a.enqueuedAt - b.enqueuedAt);
      toDelete.push(...ownerFallback.slice(0, remainingExcess));
    }
    for (const entry of toDelete) {
      if (entry.id !== undefined) await tx.store.delete(entry.id);
    }
  }
  await tx.done;

  const record: QueuedMutation = {
    ...m,
    tenantSlug: owner.tenantSlug,
    userId: owner.userId,
    enqueuedAt: Date.now(),
    attempts: 0,
    status: "queued",
  };
  const id = await db.add("mutations", record);
  await notify();
  return { ...record, id: id as number };
}

export async function listMutations(): Promise<QueuedMutation[]> {
  const owner = getActiveSessionOwner();
  if (!owner) return [];
  const db = await getDB();
  const all = await db.getAll("mutations");
  return all.filter((m) => belongsToActiveOwner(m, owner));
}

export async function discardMutation(id: number): Promise<void> {
  const owner = getActiveSessionOwner();
  if (!owner) return;
  const db = await getDB();
  const current = await db.get("mutations", id);
  if (!current || !belongsToActiveOwner(current, owner)) return;
  await db.delete("mutations", id);
  await notify();
}

export async function clearMutations(): Promise<void> {
  const db = await getDB();
  await db.clear("mutations");
  await notify();
}

/**
 * Reset a `conflict` or `failed` mutation back to `queued` and immediately
 * trigger a queue drain.
 */
export async function retryMutation(id: number): Promise<DrainResult> {
  const owner = getActiveSessionOwner();
  if (!owner) {
    return { replayed: 0, conflict: 0, remaining: 0 };
  }
  const db = await getDB();
  const current = await db.get("mutations", id);
  if (!current || !belongsToActiveOwner(current, owner)) {
    return drainQueue();
  }
  await updateRecord(id, {
    status: "queued",
    attempts: 0,
    errorMessage: undefined,
    errorStatus: undefined,
    inFlightSince: undefined,
  });
  await notify();
  return drainQueue();
}

/**
 * Replay every queued mutation belonging to the active session against the
 * network. Uses the Web Locks API across tabs (with a singleton promise lock
 * fallback when `navigator.locks` is unavailable) to prevent concurrent
 * duplicate replays. Stale `in_flight` records (>60s old) are recovered back
 * to `queued` so tab crashes never orphan offline writes permanently.
 */
export function drainQueue(): Promise<DrainResult> {
  if (!activeDrain) {
    const run = async (): Promise<DrainResult> => {
      const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
      if (locks && typeof locks.request === "function") {
        return locks.request(DRAIN_LOCK_NAME, { ifAvailable: true }, async (lock) => {
          if (!lock) {
            const remaining = (await listMutations()).length;
            return { replayed: 0, conflict: 0, remaining };
          }
          return runDrain();
        });
      }
      return runDrain();
    };
    activeDrain = run().finally(() => {
      activeDrain = null;
    });
  }
  return activeDrain;
}

async function recoverStaleInFlight(owner: SessionOwner): Promise<void> {
  const db = await getDB();
  const inFlight = await db.getAllFromIndex("mutations", "byStatus", "in_flight");
  const now = Date.now();
  for (const m of inFlight) {
    if (m.id === undefined) continue;
    if (!belongsToActiveOwner(m, owner)) continue;
    const startedAt = m.inFlightSince ?? m.enqueuedAt;
    if (m.inFlightSince === undefined || now - startedAt > STALE_IN_FLIGHT_MS) {
      await updateRecord(m.id, { status: "queued", inFlightSince: undefined });
    }
  }
}

async function runDrain(): Promise<DrainResult> {
  const initialOwner = getActiveSessionOwner();
  if (!initialOwner) {
    return { replayed: 0, conflict: 0, remaining: 0 };
  }

  await recoverStaleInFlight(initialOwner);

  const db = await getDB();
  const allQueued = await db.getAllFromIndex("mutations", "byStatus", "queued");
  const ownerQueued = allQueued.filter(
    (m) => m.id !== undefined && belongsToActiveOwner(m, initialOwner),
  );
  if (ownerQueued.length === 0) {
    const remaining = (await listMutations()).length;
    await notify();
    return { replayed: 0, conflict: 0, remaining };
  }

  // If the CSRF cookie is missing before replay (e.g. cold start after cookie
  // rotation), hit /api/v1/auth/me once to refresh it.
  if (!readCsrfCookie()) {
    try {
      const meResp = await fetch("/api/v1/auth/me", { credentials: "include" });
      if (meResp.status === 401) {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("citywater:unauthorized"));
        }
        const remaining = (await listMutations()).length;
        await notify();
        return { replayed: 0, conflict: 0, remaining };
      }
    } catch {
      // Transient network error - continue and let per-item error handling
      // record attempts or wait for the next online event.
    }
  }

  let replayed = 0;
  let conflict = 0;
  let csrfRefreshed = false;

  for (const m of ownerQueued) {
    if (m.id === undefined) continue;
    // Re-check active session owner on every iteration so logout or tenant
    // switch mid-drain aborts immediately.
    if (!sameOwner(getActiveSessionOwner(), initialOwner)) {
      break;
    }

    await updateRecord(m.id, { status: "in_flight", inFlightSince: Date.now() });
    try {
      const headers: Record<string, string> = {};
      let body: BodyInit | undefined;
      if (m.formEntries && m.formEntries.length > 0) {
        const fd = new FormData();
        for (const entry of m.formEntries) {
          if (entry.kind === "file") {
            const blob = new Blob([entry.buffer], { type: entry.mimeType });
            fd.append(entry.name, blob, entry.filename);
          } else {
            fd.append(entry.name, entry.value);
          }
        }
        body = fd;
      } else {
        if (m.contentType) headers["Content-Type"] = m.contentType;
        body = m.body ?? undefined;
      }
      // Read the CSRF cookie afresh in case the session rotated.
      const csrf = readCsrfCookie();
      if (csrf) headers["X-CSRFToken"] = csrf;
      let resp = await fetch(m.url, {
        method: m.method,
        headers,
        body,
        credentials: "include",
      });
      let prefetchedErrorMessage: string | null = null;
      if (resp.status === 400 && !csrfRefreshed) {
        const errText = await extractErrorMessage(resp);
        if (/csrf/i.test(errText)) {
          csrfRefreshed = true;
          await fetch("/api/v1/auth/me", { credentials: "include" }).catch(() => null);
          const refreshedCsrf = readCsrfCookie();
          if (refreshedCsrf) headers["X-CSRFToken"] = refreshedCsrf;
          resp = await fetch(m.url, {
            method: m.method,
            headers,
            body,
            credentials: "include",
          });
        } else {
          prefetchedErrorMessage = errText;
        }
      }
      if (resp.ok) {
        await db.delete("mutations", m.id);
        replayed += 1;
      } else if (resp.status === 401) {
        // Session expired - revert back to `queued` (not `conflict`) so shift
        // work is preserved across re-login, notify the app, and halt draining.
        await updateRecord(m.id, {
          status: "queued",
          inFlightSince: undefined,
        });
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("citywater:unauthorized"));
        }
        break;
      } else if (resp.status === 408 || resp.status === 429) {
        const errorMessage = await extractErrorMessage(resp);
        const nextAttempts = m.attempts + 1;
        const nextStatus: MutationStatus = nextAttempts >= MAX_ATTEMPTS ? "failed" : "queued";
        await updateRecord(m.id, {
          status: nextStatus,
          inFlightSince: undefined,
          errorStatus: resp.status,
          errorMessage,
          attempts: nextAttempts,
        });
        if (resp.status === 429) {
          break;
        }
      } else if (resp.status >= 400 && resp.status < 500) {
        const errorMessage = prefetchedErrorMessage ?? (await extractErrorMessage(resp));
        await updateRecord(m.id, {
          status: "conflict",
          inFlightSince: undefined,
          errorStatus: resp.status,
          errorMessage,
          attempts: m.attempts + 1,
        });
        conflict += 1;
      } else {
        // 5xx - retry up to MAX_ATTEMPTS, then mark failed.
        const errorMessage = await extractErrorMessage(resp);
        const nextAttempts = m.attempts + 1;
        const nextStatus: MutationStatus = nextAttempts >= MAX_ATTEMPTS ? "failed" : "queued";
        await updateRecord(m.id, {
          status: nextStatus,
          inFlightSince: undefined,
          errorStatus: resp.status,
          errorMessage,
          attempts: nextAttempts,
        });
      }
    } catch (err) {
      const nextAttempts = m.attempts + 1;
      const nextStatus: MutationStatus = nextAttempts >= MAX_ATTEMPTS ? "failed" : "queued";
      await updateRecord(m.id, {
        status: nextStatus,
        inFlightSince: undefined,
        errorMessage: err instanceof Error ? err.message : String(err),
        attempts: nextAttempts,
      });
    }
  }

  const remaining = (await listMutations()).length;
  await notify();
  if (replayed > 0 && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("citywater:queue-replayed", { detail: { replayed } }));
  }
  return { replayed, conflict, remaining };
}

async function updateRecord(id: number, patch: Partial<QueuedMutation>): Promise<void> {
  const db = await getDB();
  const tx = db.transaction("mutations", "readwrite");
  const current = await tx.store.get(id);
  if (current) {
    await tx.store.put({ ...current, ...patch });
  }
  await tx.done;
}
