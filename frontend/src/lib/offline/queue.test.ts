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

beforeEach(async () => {
  setActiveSessionOwner(null);
  // Wipe any state from a previous test before resetting the singleton.
  await clearMutations().catch(() => {});
  _resetDBForTests();
  // Each test gets a fresh fake-IDB context.
  // fake-indexeddb's `auto` import resets DB connections per test file but
  // not per test; the singleton reset above ensures `getDB` re-opens.
});

afterEach(() => {
  setActiveSessionOwner(null);
  vi.unstubAllGlobals();
});

describe("offline mutation queue", () => {
  it("enqueueMutation persists records with status='queued'", async () => {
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

  it("drainQueue marks 4xx replies as conflict and keeps the entry", async () => {
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: "{}",
      contentType: "application/json",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("conflict body", { status: 409 })),
    );

    const result = await drainQueue();
    expect(result.replayed).toBe(0);
    expect(result.conflict).toBe(1);
    const remaining = await listMutations();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].status).toBe("conflict");
    expect(remaining[0].errorStatus).toBe(409);
  });

  it("drainQueue keeps 5xx entries queued for the next attempt", async () => {
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: "{}",
      contentType: "application/json",
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("oops", { status: 503 })));

    await drainQueue();
    const remaining = await listMutations();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].status).toBe("queued");
    expect(remaining[0].attempts).toBe(1);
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

  it("serializes concurrent drainQueue calls via singleton lock", async () => {
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/work-orders",
      body: "{}",
      contentType: "application/json",
    });
    const fetchMock = vi.fn().mockImplementation(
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
