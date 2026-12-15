import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _resetDBForTests, getDB } from "./db";
import {
  MAX_ATTEMPTS,
  clearMutations,
  drainQueue,
  enqueueMutation,
  listMutations,
  queueCounts,
  retryMutation,
  subscribeQueue,
} from "./queue";
import { setActiveSessionOwner } from "./sessionOwner";

const DEFAULT_OWNER = { tenantSlug: "acme", userId: 1 };

beforeEach(async () => {
  document.cookie = "XSRF-TOKEN=test-csrf-token";
  setActiveSessionOwner(DEFAULT_OWNER);
  // Wipe any state from a previous test before resetting the singleton.
  await clearMutations().catch(() => {});
  _resetDBForTests();
  // Each test gets a fresh fake-IDB context.
  // fake-indexeddb's `auto` import resets DB connections per test file but
  // not per test; the singleton reset above ensures `getDB` re-opens.
});

afterEach(() => {
  document.cookie = "XSRF-TOKEN=; max-age=0";
  setActiveSessionOwner(null);
  vi.unstubAllGlobals();
});

describe("offline mutation queue", () => {
  it("fails closed: refuses enqueueMutation and hides records when no active session owner is set", async () => {
    setActiveSessionOwner(null);
    await expect(
      enqueueMutation({
        method: "POST",
        url: "/api/v1/work-orders",
        body: JSON.stringify({ title: "Unscoped" }),
        contentType: "application/json",
      }),
    ).rejects.toThrow(/active authenticated session/i);

    // Even if a legacy unscoped row exists in IDB without tenantSlug/userId,
    // belongsToActiveOwner must NEVER expose or replay it.
    const db = await getDB();
    await db.add("mutations", {
      method: "POST",
      url: "/api/v1/work-orders",
      body: "{}",
      contentType: "application/json",
      enqueuedAt: Date.now(),
      attempts: 0,
      status: "queued",
    });

    expect(await listMutations()).toHaveLength(0);
    setActiveSessionOwner(DEFAULT_OWNER);
    expect(await listMutations()).toHaveLength(0);

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await drainQueue();
    expect(result.replayed).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enqueueMutation persists records with status='queued' stamped with active owner", async () => {
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: JSON.stringify({ title: "Fix it" }),
      contentType: "application/json",
    });
    const all = await listMutations();
    expect(all).toHaveLength(1);
    expect(all[0].method).toBe("POST");
    expect(all[0].status).toBe("queued");
    expect(all[0].tenantSlug).toBe("acme");
    expect(all[0].userId).toBe(1);
    expect(all[0].body).toContain("Fix it");
  });

  it("queueCounts reports queued / conflict / failed buckets", async () => {
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: "{}",
      contentType: "application/json",
    });
    await enqueueMutation({
      method: "PATCH",
      url: "/api/v1/work-orders/WO-1",
      body: "{}",
      contentType: "application/json",
    });
    const counts = await queueCounts();
    expect(counts.queued).toBe(2);
    expect(counts.conflict).toBe(0);
  });

  it("drainQueue replays queued mutations and removes successes", async () => {
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: JSON.stringify({ title: "Hello" }),
      contentType: "application/json",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 201 })),
    );

    const result = await drainQueue();
    expect(result.replayed).toBe(1);
    expect(result.remaining).toBe(0);
    expect(await listMutations()).toHaveLength(0);
  });

  it("drainQueue refreshes CSRF via /api/v1/auth/me when XSRF-TOKEN cookie is missing", async () => {
    document.cookie = "XSRF-TOKEN=; max-age=0";
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: JSON.stringify({ title: "Needs CSRF" }),
      contentType: "application/json",
    });

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/v1/auth/me") {
        document.cookie = "XSRF-TOKEN=refreshed-csrf";
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await drainQueue();
    expect(result.replayed).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/auth/me");
    expect(fetchMock.mock.calls[1][0]).toBe("/api/v1/work-orders");
    const replayHeaders = (fetchMock.mock.calls[1][1] as RequestInit).headers as Record<
      string,
      string
    >;
    expect(replayHeaders["X-CSRFToken"]).toBe("refreshed-csrf");
  });

  it("drainQueue halts immediately on 401, reverts item to queued (not conflict), and dispatches unauthorized", async () => {
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: JSON.stringify({ title: "First" }),
      contentType: "application/json",
    });
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/comments",
      body: JSON.stringify({ body: "Second" }),
      contentType: "application/json",
    });

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);

    const unauthListener = vi.fn();
    window.addEventListener("citywater:unauthorized", unauthListener);
    try {
      const result = await drainQueue();
      expect(result.replayed).toBe(0);
      expect(result.conflict).toBe(0);
      expect(result.remaining).toBe(2);
      // Must NOT burn through the second item after hitting 401.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(unauthListener).toHaveBeenCalledTimes(1);

      const remaining = await listMutations();
      expect(remaining).toHaveLength(2);
      expect(remaining.every((m) => m.status === "queued")).toBe(true);
    } finally {
      window.removeEventListener("citywater:unauthorized", unauthListener);
    }
  });

  it("drainQueue marks non-401 4xx replies as conflict and extracts JSON error.message cleanly", async () => {
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: "{}",
      contentType: "application/json",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { code: "invalid_state", message: "Work order is completed" },
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const result = await drainQueue();
    expect(result.replayed).toBe(0);
    expect(result.conflict).toBe(1);
    const remaining = await listMutations();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].status).toBe("conflict");
    expect(remaining[0].errorStatus).toBe(409);
    expect(remaining[0].errorMessage).toBe("Work order is completed");
  });

  it("drainQueue keeps 5xx entries queued for the next attempt and avoids storing raw HTML", async () => {
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: "{}",
      contentType: "application/json",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("<html><body>503 Service Unavailable</body></html>", {
          status: 503,
          statusText: "Service Unavailable",
          headers: { "Content-Type": "text/html" },
        }),
      ),
    );

    await drainQueue();
    const remaining = await listMutations();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].status).toBe("queued");
    expect(remaining[0].attempts).toBe(1);
    expect(remaining[0].errorMessage).toBe("Service Unavailable");
  });

  it("subscribeQueue notifies on enqueue", async () => {
    const fn = vi.fn();
    const unsub = subscribeQueue(fn);
    // initial notify
    await new Promise((r) => setTimeout(r, 0));
    fn.mockClear();
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/x",
      body: "{}",
      contentType: "application/json",
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(fn).toHaveBeenCalled();
    expect(fn.mock.calls.at(-1)?.[0]).toEqual({
      queued: 1,
      conflict: 0,
      failed: 0,
    });
    unsub();
  });

  it("never replays mutations belonging to a different tenant or user", async () => {
    setActiveSessionOwner({ tenantSlug: "tenant-a", userId: 1 });
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: JSON.stringify({ title: "Tenant A only" }),
      contentType: "application/json",
    });

    // Switch to Tenant B on the same device
    setActiveSessionOwner({ tenantSlug: "tenant-b", userId: 2 });
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await drainQueue();
    expect(result.replayed).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("aborts mid-drain immediately if session owner logs out or switches", async () => {
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: JSON.stringify({ title: "First" }),
      contentType: "application/json",
    });
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/comments",
      body: JSON.stringify({ body: "Second" }),
      contentType: "application/json",
    });

    const fetchMock = vi.fn().mockImplementation(async () => {
      // Simulate user logging out while first mutation is in flight.
      setActiveSessionOwner(null);
      return new Response("{}", { status: 201 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await drainQueue();
    expect(result.replayed).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("serializes concurrent drainQueue calls via singleton lock", async () => {
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: "{}",
      contentType: "application/json",
    });
    const fetchMock = vi
      .fn()
      .mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve(new Response("{}", { status: 201 })), 20),
          ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const [r1, r2] = await Promise.all([drainQueue(), drainQueue()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r1.replayed).toBe(1);
    expect(r2.replayed).toBe(1);
  });

  it("transitions persistently failing 5xx mutations to failed after MAX_ATTEMPTS and supports retryMutation", async () => {
    const created = await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: "{}",
      contentType: "application/json",
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("oops", { status: 503 })));

    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await drainQueue();
    }
    const failedList = await listMutations();
    expect(failedList).toHaveLength(1);
    expect(failedList[0].status).toBe("failed");
    expect(failedList[0].attempts).toBe(MAX_ATTEMPTS);

    // Retry with a succeeding server
    const replayedListener = vi.fn();
    window.addEventListener("citywater:queue-replayed", replayedListener);
    try {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 201 })));
      const retried = await retryMutation(created.id!);
      expect(retried.replayed).toBe(1);
      expect(await listMutations()).toHaveLength(0);
      expect(replayedListener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("citywater:queue-replayed", replayedListener);
    }
  });

  it("recovers stale in_flight mutations left behind by a crashed tab", async () => {
    const db = await getDB();
    await db.add("mutations", {
      method: "POST",
      url: "/api/v1/work-orders",
      body: "{}",
      contentType: "application/json",
      tenantSlug: DEFAULT_OWNER.tenantSlug,
      userId: DEFAULT_OWNER.userId,
      enqueuedAt: Date.now() - 120_000,
      inFlightSince: Date.now() - 120_000,
      attempts: 0,
      status: "in_flight",
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 201 })));

    const result = await drainQueue();
    expect(result.replayed).toBe(1);
    expect(await listMutations()).toHaveLength(0);
  });
});
