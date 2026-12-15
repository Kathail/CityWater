import { getDB } from "./db";
import { getActiveSessionOwner } from "./sessionOwner";

const MAX_ENTRIES = 512;

function resolveTenantKey(url: string, tenantSlug?: string): { slug: string; key: string } | null {
  const slug = tenantSlug ?? getActiveSessionOwner()?.tenantSlug;
  if (!slug) return null;
  return { slug, key: `${slug}::${url}` };
}

export async function cacheAssetResponse(
  url: string,
  payload: unknown,
  tenantSlug?: string,
): Promise<void> {
  const resolved = resolveTenantKey(url, tenantSlug);
  if (!resolved) return;

  const db = await getDB();
  await db.put("assets_cache", {
    url: resolved.key,
    tenantSlug: resolved.slug,
    cachedAt: Date.now(),
    payload,
  });

  // Trim oldest entries past the cap.
  const total = await db.count("assets_cache");
  if (total > MAX_ENTRIES) {
    const all = await db.getAll("assets_cache");
    all.sort((a, b) => a.cachedAt - b.cachedAt);
    const toDelete = all.slice(0, all.length - MAX_ENTRIES);
    for (const e of toDelete) await db.delete("assets_cache", e.url);
  }
}

export async function readAssetResponse(url: string, tenantSlug?: string): Promise<unknown | null> {
  const resolved = resolveTenantKey(url, tenantSlug);
  if (!resolved) return null;

  const db = await getDB();
  const entry = await db.get("assets_cache", resolved.key);
  return entry ? entry.payload : null;
}

export async function clearAssetCache(): Promise<void> {
  const db = await getDB();
  await db.clear("assets_cache");
  await db.clear("meta");
}
