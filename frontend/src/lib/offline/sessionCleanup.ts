import { clearAssetCache } from "./assetCache";
import { clearMutations } from "./queue";
import {
  getActiveSessionOwner,
  setActiveSessionOwner,
  type SessionOwner,
} from "./sessionOwner";

export { getActiveSessionOwner, setActiveSessionOwner, type SessionOwner };

const API_CACHE_PREFIXES = ["citywater-", "flowops-"];

/**
 * Purge client-side tenant-scoped caches on logout or tenant switch so shared
 * field tablets never leak data or replay queued mutations across sessions.
 */
export async function clearSessionCaches(options?: { keepMutations?: boolean }): Promise<void> {
  setActiveSessionOwner(null);

  try {
    await clearAssetCache();
  } catch {
    // Ignore IndexedDB errors in restricted/private environments.
  }

  if (!options?.keepMutations) {
    try {
      await clearMutations();
    } catch {
      // Ignore IndexedDB errors in restricted/private environments.
    }
  }

  if (typeof window !== "undefined" && "caches" in window) {
    try {
      const names = await window.caches.keys();
      await Promise.all(
        names
          .filter((n) => API_CACHE_PREFIXES.some((p) => n.startsWith(p)))
          .map((n) => window.caches.delete(n)),
      );
    } catch {
      // Ignore CacheStorage errors.
    }
  }

  try {
    window.sessionStorage.removeItem("wo-list-referrer");
  } catch {
    // Ignore storage errors.
  }
}
