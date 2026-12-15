import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetDBForTests,
  clearMutations,
  drainQueue,
  enqueueMutation,
  getDB,
  setActiveSessionOwner,
} from "../lib/offline";
import { ConflictDrawer } from "./ConflictDrawer";

describe("ConflictDrawer", () => {
  beforeEach(async () => {
    document.cookie = "XSRF-TOKEN=test-csrf";
    setActiveSessionOwner({ tenantSlug: "acme", userId: 1 });
    await clearMutations().catch(() => {});
    _resetDBForTests();
  });

  afterEach(() => {
    setActiveSessionOwner(null);
    vi.unstubAllGlobals();
  });

  it("renders network error messages even when errorStatus is undefined, with payload preview", async () => {
    const db = await getDB();
    await db.add("mutations", {
      method: "PATCH",
      url: "/api/v1/work-orders/WO-42",
      body: JSON.stringify({ status: "in_progress" }),
      contentType: "application/json",
      tenantSlug: "acme",
      userId: 1,
      enqueuedAt: Date.now(),
      attempts: 5,
      status: "failed",
      errorMessage: "Failed to fetch",
    });

    render(<ConflictDrawer onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText(/Update work order WO-42/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Network error: Failed to fetch/i)).toBeInTheDocument();
    expect(screen.getByText("Payload preview")).toBeInTheDocument();

    await userEvent.click(screen.getByText("Payload preview"));
    expect(screen.getByText(/"in_progress"/)).toBeInTheDocument();
  });

  it("live-updates when the queue changes while the drawer is open", async () => {
    render(<ConflictDrawer onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText(/Nothing pending/i)).toBeInTheDocument();
    });

    // Enqueue a mutation while the drawer is open.
    await enqueueMutation({
      method: "POST",
      url: "/api/v1/comments",
      body: JSON.stringify({ body: "Valve exercised" }),
      contentType: "application/json",
    });

    await waitFor(() => {
      expect(screen.getByText(/Create comment/i)).toBeInTheDocument();
      expect(screen.getByText("queued")).toBeInTheDocument();
    });

    // Drain with a 409 conflict and verify the drawer updates live to show the conflict message.
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ error: { code: "conflict", message: "Work order is locked" } }),
            { status: 409, headers: { "Content-Type": "application/json" } },
          ),
        ),
    );
    await drainQueue();

    await waitFor(() => {
      expect(screen.getByText("conflict")).toBeInTheDocument();
      expect(screen.getByText(/Server returned 409: Work order is locked/i)).toBeInTheDocument();
    });
  });
});
