import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cacheAssetResponse, clearAssetCache, readAssetResponse } from "./assetCache";
import { _resetDBForTests } from "./db";
import { clearMutations, enqueueMutation, listMutations } from "./queue";
import { clearSessionCaches, getActiveSessionOwner, setActiveSessionOwner } from "./sessionCleanup";

describe("clearSessionCaches", () => {
  beforeEach(async () => {
    setActiveSessionOwner(null);
    await clearMutations().catch(() => {});
    await clearAssetCache().catch(() => {});
    _resetDBForTests();
  });

  afterEach(() => {
    setActiveSessionOwner(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("preserves Workbox precache buckets while deleting legacy runtime/API caches and IDB stores", async () => {
    const owner = { tenantSlug: "acme", userId: 7 };
    setActiveSessionOwner(owner);

    await cacheAssetResponse("/api/v1/assets", { items: [{ asset_uid: "HYD-1" }] });
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: JSON.stringify({ title: "Shift work" }),
      contentType: "application/json",
    });
    window.sessionStorage.setItem("wo-list-referrer", "/acme/work-orders");

    const cacheKeys = [
      "citywater-precache-v2-https://app.citywater.io/",
      "workbox-precache-v2-https://app.citywater.io/",
      "citywater-api-v1",
      "flowops-api-v1",
      "other-app-cache",
    ];
    const deleteMock = vi.fn().mockResolvedValue(true);
    const cachesMock = {
      keys: vi.fn().mockResolvedValue(cacheKeys),
      delete: deleteMock,
    };
    Object.defineProperty(window, "caches", {
      value: cachesMock,
      configurable: true,
    });

    await clearSessionCaches();

    expect(getActiveSessionOwner()).toBeNull();
    expect(window.sessionStorage.getItem("wo-list-referrer")).toBeNull();

    // Precaches and unrelated caches MUST be preserved.
    expect(deleteMock).toHaveBeenCalledTimes(2);
    expect(deleteMock).toHaveBeenCalledWith("citywater-api-v1");
    expect(deleteMock).toHaveBeenCalledWith("flowops-api-v1");
    expect(deleteMock).not.toHaveBeenCalledWith("citywater-precache-v2-https://app.citywater.io/");
    expect(deleteMock).not.toHaveBeenCalledWith("workbox-precache-v2-https://app.citywater.io/");
    expect(deleteMock).not.toHaveBeenCalledWith("other-app-cache");

    // Re-establishing the owner confirms IDB asset cache & mutations were wiped.
    setActiveSessionOwner(owner);
    expect(await readAssetResponse("/api/v1/assets")).toBeNull();
    expect(await listMutations()).toHaveLength(0);
  });

  it("preserves queued mutations when keepMutations is true (e.g. on 401 expiry)", async () => {
    const owner = { tenantSlug: "acme", userId: 7 };
    setActiveSessionOwner(owner);

    await cacheAssetResponse("/api/v1/assets", { items: [{ asset_uid: "HYD-1" }] });
    await enqueueMutation({
      method: "PATCH",
      url: "/api/v1/work-orders/WO-42",
      body: JSON.stringify({ status: "in_progress" }),
      contentType: "application/json",
    });

    await clearSessionCaches({ keepMutations: true });

    expect(getActiveSessionOwner()).toBeNull();
    // Different user cannot see or replay the preserved mutation.
    setActiveSessionOwner({ tenantSlug: "acme", userId: 99 });
    expect(await listMutations()).toHaveLength(0);

    // Same user re-authenticating recovers their queued mutation, while asset cache was cleared.
    setActiveSessionOwner(owner);
    expect(await readAssetResponse("/api/v1/assets")).toBeNull();
    const mutations = await listMutations();
    expect(mutations).toHaveLength(1);
    expect(mutations[0].url).toBe("/api/v1/work-orders/WO-42");
  });
});
