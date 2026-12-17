import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, OfflineQueuedError, apiFetch, apiJson, isQueueablePath } from "./apiClient";
import {
  _resetDBForTests,
  cacheAssetResponse,
  clearAssetCache,
  setActiveSessionOwner,
} from "./offline";
import { _resetNetworkStatusForTests } from "./offline/networkStatus";
import { clearMutations, listMutations } from "./offline/queue";

describe("apiClient", () => {
  beforeEach(async () => {
    document.cookie = "";
    setActiveSessionOwner(null);
    _resetNetworkStatusForTests(true);
    await clearMutations().catch(() => {});
    await clearAssetCache().catch(() => {});
    _resetDBForTests();
  });

  afterEach(() => {
    setActiveSessionOwner(null);
    vi.unstubAllGlobals();
  });

  it("includes credentials on every request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/api/v1/anything");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.credentials).toBe("include");
  });

  it("propagates the CSRF cookie as X-CSRFToken on mutating requests", async () => {
    document.cookie = "XSRF-TOKEN=test-token-abc";
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/api/v1/auth/logout", { method: "POST" });

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("X-CSRFToken")).toBe("test-token-abc");
  });

  it("does NOT send X-CSRFToken on GET", async () => {
    document.cookie = "XSRF-TOKEN=test-token-abc";
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/api/v1/anything", { method: "GET" });

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("X-CSRFToken")).toBeNull();
  });

  it("raises ApiError with code+message on non-2xx", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { code: "bad_credentials", message: "nope" } }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(apiJson("/api/v1/auth/login")).rejects.toMatchObject({
      status: 401,
      code: "bad_credentials",
      message: "nope",
    });
  });

  it("ApiError instances carry status + code", () => {
    const err = new ApiError(409, "slug_taken", "taken");
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(409);
    expect(err.code).toBe("slug_taken");
  });

  describe("offline behaviour", () => {
    it("queues a mutation and returns a 202 sentinel when offline", async () => {
      setActiveSessionOwner({ tenantSlug: "acme", userId: 1 });
      vi.stubGlobal("navigator", { onLine: false });
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("should not be called")));
      const resp = await apiFetch("/api/v1/work-orders", {
        method: "POST",
        body: JSON.stringify({ title: "Field-logged" }),
      });
      expect(resp.status).toBe(202);
      expect(resp.headers.get("X-CityWater-Queued")).toBe("1");
      const queued = await listMutations();
      expect(queued).toHaveLength(1);
      expect(queued[0].url).toBe("/api/v1/work-orders");
    });

    it("queues bodyless allowlisted DELETE mutations when offline", async () => {
      setActiveSessionOwner({ tenantSlug: "acme", userId: 1 });
      vi.stubGlobal("navigator", { onLine: false });
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("should not be called")));

      const resp = await apiFetch("/api/v1/links/42", { method: "DELETE" });
      expect(resp.status).toBe(202);
      expect(resp.headers.get("X-CityWater-Queued")).toBe("1");

      const queued = await listMutations();
      expect(queued).toHaveLength(1);
      expect(queued[0].method).toBe("DELETE");
      expect(queued[0].url).toBe("/api/v1/links/42");
      expect(queued[0].body).toBeNull();
    });

    it("enqueues allowlisted mutation on lie-fi TypeError when navigator.onLine is true", async () => {
      setActiveSessionOwner({ tenantSlug: "acme", userId: 1 });
      vi.stubGlobal("navigator", { onLine: true });
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

      const resp = await apiFetch("/api/v1/work-orders/WO-7", {
        method: "PATCH",
        body: JSON.stringify({ status: "in_progress" }),
      });
      expect(resp.status).toBe(202);
      expect(resp.headers.get("X-CityWater-Queued")).toBe("1");

      const queued = await listMutations();
      expect(queued).toHaveLength(1);
      expect(queued[0].url).toBe("/api/v1/work-orders/WO-7");
    });

    it("throws a clear ApiError for non-attachment offline FormData uploads instead of an opaque TypeError", async () => {
      setActiveSessionOwner({ tenantSlug: "acme", userId: 1 });
      vi.stubGlobal("navigator", { onLine: false });
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      const fd = new FormData();
      fd.append("file", new Blob(["hello"], { type: "text/csv" }), "assets.csv");

      await expect(
        apiFetch("/api/v1/assets/import", {
          method: "POST",
          body: fd,
        }),
      ).rejects.toMatchObject({
        status: 0,
        code: "offline_upload_unsupported",
        message: "File uploads require an internet connection. Try again when back online.",
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("falls back to tenant-scoped IDB cache for assets, work orders, and task definitions when fetch rejects", async () => {
      vi.stubGlobal("navigator", { onLine: true });
      setActiveSessionOwner({ tenantSlug: "acme", userId: 1 });

      const urls = [
        { url: "/api/v1/assets?bbox=-77,39,-76,40", payload: { items: [{ asset_uid: "HYD-1" }] } },
        { url: "/api/v1/assets/HYD-1", payload: { asset_uid: "HYD-1" } },
        { url: "/api/v1/work-orders/WO-10", payload: { wo_number: "WO-10" } },
        { url: "/api/v1/task-definitions", payload: { items: [{ code: "HYD_FLOW" }] } },
      ];
      for (const entry of urls) {
        await cacheAssetResponse(entry.url, entry.payload);
      }

      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

      for (const entry of urls) {
        const resp = await apiFetch(entry.url);
        expect(resp.status).toBe(200);
        expect(resp.headers.get("X-CityWater-Cache")).toBe("idb");
        expect(await resp.json()).toEqual(entry.payload);
      }

      // Switching tenants must NEVER serve Tenant A's cached data.
      setActiveSessionOwner({ tenantSlug: "beta", userId: 2 });
      await expect(apiFetch(urls[0].url)).rejects.toThrow("offline");
    });

    it("never queues credential or invitation endpoints while offline", async () => {
      setActiveSessionOwner({ tenantSlug: "acme", userId: 1 });
      vi.stubGlobal("navigator", { onLine: false });
      const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
      vi.stubGlobal("fetch", fetchMock);

      expect(isQueueablePath("/api/v1/auth/login")).toBe(false);
      expect(isQueueablePath("/api/v1/auth/register-tenant")).toBe(false);
      expect(isQueueablePath("/api/v1/invitations/accept")).toBe(false);
      expect(isQueueablePath("/api/v1/work-orders")).toBe(true);

      await expect(
        apiFetch("/api/v1/auth/login", {
          method: "POST",
          body: JSON.stringify({ password: "secret" }),
        }),
      ).rejects.toThrow("offline");
      await expect(
        apiFetch("/api/v1/invitations/accept", {
          method: "POST",
          body: JSON.stringify({ password: "secret" }),
        }),
      ).rejects.toThrow("offline");
      expect(await listMutations()).toHaveLength(0);
    });

    it("throws OfflineQueuedError from apiJson when a mutation is queued offline", async () => {
      setActiveSessionOwner({ tenantSlug: "acme", userId: 1 });
      vi.stubGlobal("navigator", { onLine: false });
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("should not be called")));

      await expect(
        apiJson("/api/v1/work-orders", {
          method: "POST",
          body: JSON.stringify({ title: "Field-logged" }),
        }),
      ).rejects.toBeInstanceOf(OfflineQueuedError);
    });

    it("handles non-JSON HTTP error bodies cleanly without SyntaxError", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response("<html>502 Bad Gateway</html>", {
            status: 502,
            statusText: "Bad Gateway",
            headers: { "Content-Type": "text/html" },
          }),
        ),
      );

      await expect(apiJson("/api/v1/work-orders")).rejects.toMatchObject({
        status: 502,
        code: "http_error",
        message: "Bad Gateway",
      });
    });

    it("dispatches citywater:unauthorized on 401 for non-login requests only", async () => {
      const handler = vi.fn();
      window.addEventListener("citywater:unauthorized", handler);
      try {
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 401 })));

        await apiFetch("/api/v1/auth/login", { method: "POST", body: "{}" });
        expect(handler).not.toHaveBeenCalled();

        await apiFetch("/api/v1/work-orders");
        expect(handler).toHaveBeenCalledTimes(1);
      } finally {
        window.removeEventListener("citywater:unauthorized", handler);
      }
    });

    it("does not enqueue when online", async () => {
      setActiveSessionOwner({ tenantSlug: "acme", userId: 1 });
      vi.stubGlobal("navigator", { onLine: true });
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 201 })));
      await apiFetch("/api/v1/work-orders", {
        method: "POST",
        body: JSON.stringify({ title: "Live save" }),
      });
      expect(await listMutations()).toHaveLength(0);
    });

    it("rethrows when fetch fails on a non-cacheable URL", async () => {
      setActiveSessionOwner({ tenantSlug: "acme", userId: 1 });
      vi.stubGlobal("navigator", { onLine: true });
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
      await expect(apiFetch("/api/v1/reports")).rejects.toThrow("offline");
    });

    it("rejects with AbortError on aborted GET even when IDB cache has an entry", async () => {
      setActiveSessionOwner({ tenantSlug: "acme", userId: 1 });
      vi.stubGlobal("navigator", { onLine: true });
      await cacheAssetResponse("/api/v1/assets", { items: [{ asset_uid: "HYD-1" }] });

      const controller = new AbortController();
      const abortErr = new DOMException("The operation was aborted.", "AbortError");
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abortErr));
      controller.abort();

      await expect(apiFetch("/api/v1/assets", { signal: controller.signal })).rejects.toMatchObject(
        {
          name: "AbortError",
        },
      );
    });

    it("allows field-operator mutation paths in isQueueablePath while blocking auth/invitations", () => {
      expect(isQueueablePath("/api/v1/gis/laterals/12")).toBe(true);
      expect(isQueueablePath("/api/v1/water-quality/readings")).toBe(true);
      expect(isQueueablePath("/api/v1/field/me/profile")).toBe(true);
      expect(isQueueablePath("/api/v1/auth/login")).toBe(false);
      expect(isQueueablePath("/api/v1/invitations/accept")).toBe(false);
    });

    it("isolates cached responses by (tenantSlug, userId)", async () => {
      vi.stubGlobal("navigator", { onLine: true });
      setActiveSessionOwner({ tenantSlug: "acme", userId: 1 });
      await cacheAssetResponse("/api/v1/assets", { items: [{ asset_uid: "HYD-1" }] });

      setActiveSessionOwner({ tenantSlug: "acme", userId: 2 });
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

      await expect(apiFetch("/api/v1/assets")).rejects.toThrow("offline");
    });
  });
});
