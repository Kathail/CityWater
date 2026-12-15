import "fake-indexeddb/auto";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _resetDBForTests, clearAssetCache, setActiveSessionOwner } from "../../lib/offline";
import type { WorkOrderDetail } from "./api";
import { RouteSection } from "./RouteSection";

function makeWo(): WorkOrderDetail {
  return {
    id: 1,
    wo_number: "WO-2026-0050",
    type: "planned",
    category: "flushing",
    priority: "normal",
    status: "in_progress",
    title: "Spring flushing route",
    asset_uid: "HYD-001",
    assigned_to: 1,
    crew_id: null,
    due_by: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    assignee_full_name: "Sam",
    assignee_employee_number: "101",
    description: null,
    location: null,
    template_id: null,
    scheduled_for: null,
    started_at: null,
    completed_at: null,
    reported_by: 1,
    resolution: null,
    attrs: {},
    task_definition_code: null,
    task_data: {},
    tasks: [],
    areas: [],
    time_logs: [],
    materials: [],
    attachments: [],
    materials_total: null,
    assets: [
      {
        asset_uid: "HYD-001",
        class_code: "WAT_HYD",
        address_cached: "10 Main St",
        role: "primary",
        sequence: 1,
        completed_at: null,
        completion_notes: null,
        notes: null,
        task_data: {},
      },
      {
        asset_uid: "HYD-002",
        class_code: "WAT_HYD",
        address_cached: "20 Main St",
        role: "affected",
        sequence: 2,
        completed_at: new Date().toISOString(),
        completion_notes: "Flushed 10 min",
        notes: null,
        task_data: {},
      },
    ],
  };
}

describe("RouteSection", () => {
  beforeEach(async () => {
    _resetDBForTests();
    setActiveSessionOwner({ tenantSlug: "acme", userId: 1 });
    await clearAssetCache();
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
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setActiveSessionOwner(null);
  });

  it("renders open stops, toggles completed visibility, and downloads route for offline", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <RouteSection wo={makeWo()} slug="acme" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText("Assets (1/2)")).toBeInTheDocument();
    expect(screen.getByText("HYD-001")).toBeInTheDocument();
    expect(screen.queryByText("HYD-002")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /show 1 completed/i }));
    expect(screen.getByText("HYD-002")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /download route for offline/i }));
    await waitFor(() => {
      expect(screen.getByText(/offline ready/i)).toBeInTheDocument();
    });
  });
});
