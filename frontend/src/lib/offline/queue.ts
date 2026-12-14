import { type MutationStatus, type QueuedMutation, getDB } from "./db";
import { getActiveSessionOwner, type SessionOwner } from "./sessionOwner";

const MAX_QUEUE = 200;
export const MAX_ATTEMPTS = 5;
const STALE_IN_FLIGHT_MS = 60_000;

export type QueueListener = (counts: { queued: number; conflict: number; failed: number }) => void;

export interface DrainResult {
  replayed: number;
  conflict: number;
  remaining: number;
}

const listeners = new Set<QueueListener>();
let activeDrain: Promise<DrainResult> | null = null;

function belongsToActiveOwner(m: QueuedMutation, owner: SessionOwner | null): boolean {
  if (m.tenantSlug === undefined && m.userId === undefined) return true;
  if (!owner) return false;
  return m.tenantSlug === owner.tenantSlug && m.userId === owner.userId;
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
  const db = await getDB();

  // Bound the queue. Drop the oldest queued entries past MAX_QUEUE so
  // a long offline session doesn't fill IDB.
  const total = await db.count("mutations");
  const excess = total - (MAX_QUEUE - 1);
  if (excess > 0) {
    const tx = db.transaction("mutations", "readwrite");
    const all = await tx.store.index("byStatus").getAll("queued");
    const toDelete = all.slice(0, excess);
    for (const entry of toDelete) {
      if (entry.id !== undefined) await tx.store.delete(entry.id);
    }
    await tx.done;
  }

  const owner = getActiveSessionOwner();
  const record: QueuedMutation = {
    ...m,
    tenantSlug: m.tenantSlug ?? owner?.tenantSlug,
    userId: m.userId ?? owner?.userId,
    enqueuedAt: Date.now(),
    attempts: 0,
    status: "queued",
  };
  const id = await db.add("mutations", record);
  await notify();
  return { ...record, id: id as number };
}

export async function listMutations(): Promise<QueuedMutation[]> {
  const db = await getDB();
  const owner = getActiveSessionOwner();
  const all = await db.getAll("mutations");
  return all.filter((m) => belongsToActiveOwner(m, owner));
}

export async function discardMutation(id: number): Promise<void> {
  const db = await getDB();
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
 * network. Uses a singleton promise lock to prevent concurrent duplicate
 * replays. Stale `in_flight` records (>60s old) are recovered back to
 * `queued` so tab crashes never orphan offline writes permanently.
 */
export function drainQueue(): Promise<DrainResult> {
  if (!activeDrain) {
    activeDrain = runDrain().finally(() => {
      activeDrain = null;
    });
  }
  return activeDrain;
}

async function recoverStaleInFlight(): Promise<void> {
  const db = await getDB();
  const inFlight = await db.getAllFromIndex("mutations", "byStatus", "in_flight");
  const now = Date.now();
  for (const m of inFlight) {
    if (m.id === undefined) continue;
    const startedAt = m.inFlightSince ?? m.enqueuedAt;
    if (m.inFlightSince === undefined || now - startedAt > STALE_IN_FLIGHT_MS) {
      await updateRecord(m.id, { status: "queued", inFlightSince: undefined });
    }
  }
}

async function runDrain(): Promise<DrainResult> {
  await recoverStaleInFlight();

  const db = await getDB();
  const owner = getActiveSessionOwner();
  const queued = await db.getAllFromIndex("mutations", "byStatus", "queued");
  let replayed = 0;
  let conflict = 0;

  for (const m of queued) {
    if (m.id === undefined) continue;
    // Never replay mutations enqueued by a different tenant or user.
    if (!belongsToActiveOwner(m, owner)) continue;

    await updateRecord(m.id, { status: "in_flight", inFlightSince: Date.now() });
    try {
      const headers: Record<string, string> = {};
      if (m.contentType) headers["Content-Type"] = m.contentType;
      // Read the CSRF cookie afresh in case the session rotated.
      const csrf = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/);
      if (csrf) headers["X-CSRFToken"] = decodeURIComponent(csrf[1]);
      const resp = await fetch(m.url, {
        method: m.method,
        headers,
        body: m.body ?? undefined,
        credentials: "include",
      });
      if (resp.ok) {
        await db.delete("mutations", m.id);
        replayed += 1;
      } else if (resp.status >= 400 && resp.status < 500) {
        // 4xx — server rejected; surface to user. 401/403 also count as
        // conflict so the field user sees the failure rather than silently
        // retrying forever.
        const text = await resp.text();
        await updateRecord(m.id, {
          status: "conflict",
          inFlightSince: undefined,
          errorStatus: resp.status,
          errorMessage: text.slice(0, 500),
          attempts: m.attempts + 1,
        });
        conflict += 1;
      } else {
        // 5xx — retry up to MAX_ATTEMPTS, then mark failed.
        const nextAttempts = m.attempts + 1;
        const nextStatus: MutationStatus = nextAttempts >= MAX_ATTEMPTS ? "failed" : "queued";
        await updateRecord(m.id, {
          status: nextStatus,
          inFlightSince: undefined,
          errorStatus: resp.status,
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
