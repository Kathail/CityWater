import { apiFetch } from "../apiClient";
import { getDB } from "./db";
import { getActiveSessionOwner } from "./sessionOwner";

export interface RoutePrefetchProgress {
  completed: number;
  total: number;
  failed: number;
}

export interface RoutePrefetchResult {
  cachedAt: number;
  completed: number;
  total: number;
  failed: number;
}

const PREFETCH_CONCURRENCY = 4;

function metaKey(woNumber: string): string | null {
  const slug = getActiveSessionOwner()?.tenantSlug;
  if (!slug) return null;
  return `route_prefetch::${slug}::${woNumber}`;
}

export async function getRoutePrefetchedAt(woNumber: string): Promise<number | null> {
  const key = metaKey(woNumber);
  if (!key) return null;
  try {
    const db = await getDB();
    const val = await db.get("meta", key);
    return typeof val === "number" ? val : null;
  } catch {
    return null;
  }
}

/**
 * Download a work order, its resolved task schema, comments, and every linked
 * route asset into the tenant-scoped IndexedDB cache so field crews can work
 * the entire route in zero-signal areas.
 */
export async function prefetchWorkOrderRoute(
  woNumber: string,
  assetUids: string[],
  onProgress?: (progress: RoutePrefetchProgress) => void,
): Promise<RoutePrefetchResult> {
  const encWo = encodeURIComponent(woNumber);
  const uniqueUids = Array.from(new Set(assetUids.filter(Boolean)));
  const urls = [
    `/api/v1/work-orders/${encWo}`,
    `/api/v1/work-orders/${encWo}/resolved`,
    `/api/v1/work-orders/${encWo}/comments`,
    ...uniqueUids.map((uid) => `/api/v1/assets/${encodeURIComponent(uid)}`),
  ];

  const total = urls.length;
  let completed = 0;
  let failed = 0;

  onProgress?.({ completed, total, failed });

  let cursor = 0;
  async function worker() {
    while (cursor < urls.length) {
      const idx = cursor;
      cursor += 1;
      const url = urls[idx];
      try {
        const resp = await apiFetch(url, { method: "GET" });
        if (!resp.ok) {
          failed += 1;
        }
      } catch {
        failed += 1;
      } finally {
        completed += 1;
        onProgress?.({ completed, total, failed });
      }
    }
  }

  const workers = Array.from({ length: Math.min(PREFETCH_CONCURRENCY, urls.length) }, () =>
    worker(),
  );
  await Promise.all(workers);

  const cachedAt = Date.now();
  const key = metaKey(woNumber);
  if (key && failed < total) {
    try {
      const db = await getDB();
      await db.put("meta", cachedAt, key);
    } catch {
      // Ignore IDB meta write failures in restricted environments.
    }
  }

  return { cachedAt, completed, total, failed };
}
