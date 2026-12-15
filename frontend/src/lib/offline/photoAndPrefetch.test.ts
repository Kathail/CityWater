import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../apiClient";
import { _resetDBForTests } from "./db";
import { clearAssetCache, readAssetResponse } from "./assetCache";
import { clearMutations, drainQueue, listMutations } from "./queue";
import { getRoutePrefetchedAt, prefetchWorkOrderRoute } from "./routePrefetch";
import { setActiveSessionOwner } from "./sessionOwner";

describe("offline photo Blob queueing and route prefetch", () => {
  beforeEach(async () => {
    _resetDBForTests();
    setActiveSessionOwner({ tenantSlug: "acme", userId: 7 });
    await clearMutations();
    await clearAssetCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setActiveSessionOwner(null);
  });

  it("queues work order photo FormData blobs when offline and replays FormData on drain", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

    const fd = new FormData();
    const file = new File([new Uint8Array([137, 80, 78, 71])], "hydrant.jpg", {
      type: "image/jpeg",
    });
    fd.append("file", file);
    fd.append("kind", "photo");

    const resp = await apiFetch("/api/v1/work-orders/WO-2026-0001/attachments", {
      method: "POST",
      body: fd,
    });
    expect(resp.status).toBe(202);
    expect(resp.headers.get("X-CityWater-Queued")).toBe("1");

    const queued = await listMutations();
    expect(queued).toHaveLength(1);
    expect(queued[0].formEntries).toHaveLength(2);
    const fileEntry = queued[0].formEntries?.[0];
    expect(fileEntry?.kind).toBe("file");
    if (fileEntry?.kind === "file") {
      expect(fileEntry.filename).toBe("hydrant.jpg");
    }

    // Reconnect and drain
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    document.cookie = "XSRF-TOKEN=test-csrf";
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.body).toBeInstanceOf(FormData);
      const sentFd = init?.body as FormData;
      expect(sentFd.get("kind")).toBe("photo");
      const sentFile = sentFd.get("file");
      expect(sentFile).toBeInstanceOf(Blob);
      return new Response(JSON.stringify({ id: 1 }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await drainQueue();
    expect(result.replayed).toBe(1);
    expect(result.remaining).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("prefetches WO detail, resolved, comments, and route assets into tenant-scoped cache", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        const u = typeof url === "string" ? url : (url as Request).url;
        return new Response(JSON.stringify({ ok: true, url: u }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const progressUpdates: number[] = [];
    const res = await prefetchWorkOrderRoute("WO-100", ["HYD-1", "HYD-2", "HYD-1"], (p) => {
      progressUpdates.push(p.completed);
    });

    expect(res.total).toBe(5); // wo + resolved + comments + 2 unique assets
    expect(res.failed).toBe(0);
    expect(progressUpdates[progressUpdates.length - 1]).toBe(5);

    const ts = await getRoutePrefetchedAt("WO-100");
    expect(ts).toBeGreaterThan(0);

    // Wait briefly for fire-and-forget cache writes in apiFetch
    await new Promise((r) => setTimeout(r, 20));
    expect(await readAssetResponse("/api/v1/work-orders/WO-100/resolved", "acme")).toEqual({
      ok: true,
      url: "/api/v1/work-orders/WO-100/resolved",
    });
    expect(await readAssetResponse("/api/v1/assets/HYD-2", "acme")).toEqual({
      ok: true,
      url: "/api/v1/assets/HYD-2",
    });
  });
});
