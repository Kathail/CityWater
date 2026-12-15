import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearToasts } from "../../lib/toast";
import { PlannerWorkspacePage } from "./PlannerWorkspacePage";

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter initialEntries={["/timmins/planner"]}>
      <QueryClientProvider client={qc}>
        <PlannerWorkspacePage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

const SAMPLE_COMPLIANCE = {
  summary: {
    total_assets: 120,
    overdue_count: 9,
    due_quarter_count: 18,
    compliant_count: 93,
    compliance_pct: 77.5,
  },
  by_framework: [
    {
      framework: "MECP",
      total_assets: 60,
      overdue_count: 5,
      due_quarter_count: 8,
      compliant_count: 47,
      compliance_pct: 78.3,
    },
    {
      framework: "O. Reg. 170/03",
      total_assets: 40,
      overdue_count: 3,
      due_quarter_count: 6,
      compliant_count: 31,
      compliance_pct: 77.5,
    },
    {
      framework: "O. Reg. 588/17",
      total_assets: 20,
      overdue_count: 1,
      due_quarter_count: 4,
      compliant_count: 15,
      compliance_pct: 75.0,
    },
  ],
  items: [
    {
      asset_uid: "WMAIN-0042",
      class_code: "WAT_MAIN",
      framework: "MECP",
      rule_id: 11,
      rule_name: "Dead-end watermain semi-annual flush",
      interval_days: 180,
      last_completed_at: "2025-10-01T12:00:00Z",
      next_due_at: "2026-03-30T12:00:00Z",
      status: "overdue",
      days_overdue: 34,
      days_until_due: null,
      location_label: "Birch St N dead-end",
    },
    {
      asset_uid: "HYD-0105",
      class_code: "WAT_HYD",
      framework: "AWWA",
      rule_id: 12,
      rule_name: "Annual hydrant inspection & flow check",
      interval_days: 365,
      last_completed_at: "2025-06-15T12:00:00Z",
      next_due_at: "2026-06-15T12:00:00Z",
      status: "due_quarter",
      days_overdue: 0,
      days_until_due: 42,
      location_label: "Algonquin Blvd E",
    },
  ],
  total: 2,
};

const SAMPLE_PM_RULE = {
  id: 11,
  name: "Dead-end watermain semi-annual flush",
  class_code: "WAT_MAIN",
  work_kind: "flushing",
  condition_json: { dead_end: true },
  interval_days: 180,
  regulatory_framework: "MECP",
  estimated_hours: 1.5,
  priority_order: 5,
  is_active: true,
  notes: "MECP Procedure F-6-1 dead-end flushing.",
  created_at: "2026-01-10T10:00:00Z",
  updated_at: "2026-01-10T10:00:00Z",
};

const SAMPLE_CLUSTER_PREVIEW = {
  clusters: [
    {
      cluster_id: "cluster-1",
      name: "North Timmins Hydrants #1",
      class_code: "WAT_HYD",
      stop_count: 3,
      estimated_hours: 4.5,
      radius_m: 420,
      centroid: [-81.331, 48.477] as [number, number],
      stops: [
        {
          asset_uid: "HYD-0101",
          class_code: "WAT_HYD",
          lng: -81.333,
          lat: 48.478,
          status: "overdue",
          days_overdue: 21,
        },
        {
          asset_uid: "HYD-0102",
          class_code: "WAT_HYD",
          lng: -81.331,
          lat: 48.477,
          status: "overdue",
          days_overdue: 18,
        },
        {
          asset_uid: "HYD-0103",
          class_code: "WAT_HYD",
          lng: -81.329,
          lat: 48.476,
          status: "overdue",
          days_overdue: 12,
        },
      ],
    },
    {
      cluster_id: "cluster-2",
      name: "South Porcupine Hydrants #2",
      class_code: "WAT_HYD",
      stop_count: 2,
      estimated_hours: 3.0,
      radius_m: 310,
      centroid: [-81.205, 48.487] as [number, number],
      stops: [
        {
          asset_uid: "HYD-0201",
          class_code: "WAT_HYD",
          lng: -81.206,
          lat: 48.488,
          status: "overdue",
          days_overdue: 14,
        },
        {
          asset_uid: "HYD-0202",
          class_code: "WAT_HYD",
          lng: -81.204,
          lat: 48.486,
          status: "overdue",
          days_overdue: 9,
        },
      ],
    },
  ],
  total_stops: 5,
  unclustered_count: 0,
};

const SAMPLE_BACKLOG_ITEMS = [
  {
    id: 71,
    asset_uid: "VLV-0019",
    class_code: "WAT_VLV",
    title: "Seized 200mm isolation valve stem",
    description: "Valve could not be turned during winter isolation drill.",
    source_type: "seized_valve",
    severity: "critical",
    status: "open",
    estimated_hours: 4,
    detected_at: "2026-01-15T14:00:00Z",
    aging_days: 96,
    deferred_until: null,
    deferral_reason: null,
    converted_wo_number: null,
    created_at: "2026-01-15T14:00:00Z",
    updated_at: "2026-01-15T14:00:00Z",
  },
  {
    id: 72,
    asset_uid: "SMH-0088",
    class_code: "SAN_MH",
    title: "PACP Grade 4 circumferential crack",
    description: "Infiltration noted at benching joint.",
    source_type: "pacp_defect",
    severity: "high",
    status: "open",
    estimated_hours: 6,
    detected_at: "2026-03-10T10:00:00Z",
    aging_days: 45,
    deferred_until: null,
    deferral_reason: null,
    converted_wo_number: null,
    created_at: "2026-03-10T10:00:00Z",
    updated_at: "2026-03-10T10:00:00Z",
  },
];

const SAMPLE_FORECAST = {
  summary: {
    total_demand_hours: 2150,
    total_capacity_hours: 2080,
    avg_utilization_pct: 103.4,
    overloaded_weeks: 2,
    weekly_capacity_hours: 160,
  },
  weeks: Array.from({ length: 13 }, (_, idx) => {
    const isOver = idx === 1 || idx === 4;
    const total = isOver ? 210 : idx === 2 ? 145 : 120;
    return {
      week_start: `2026-05-${String(4 + idx).padStart(2, "0")}`,
      week_label: `W${idx + 1}`,
      pm_hours: isOver ? 130 : 70,
      scheduled_hours: isOver ? 50 : 35,
      backlog_hours: isOver ? 30 : 15,
      total_hours: total,
      capacity_hours: 160,
      utilization_pct: (total / 160) * 100,
      overloaded: isOver,
      wo_count: isOver ? 18 : 10,
    };
  }),
  deferred_aging: {
    bucket_0_30: { count: 4, estimated_hours: 14.5 },
    bucket_31_90: { count: 7, estimated_hours: 32.0 },
    bucket_90_plus: { count: 3, estimated_hours: 22.5 },
    total_deferred: 14,
    total_deferred_hours: 69.0,
  },
};

const SAMPLE_PROGRAM = {
  id: 31,
  name: "5-Year Sanitary PACP CCTV Cycle",
  program_type: "pacp_cctv",
  class_code: "SAN_MAIN",
  regulatory_framework: "O. Reg. 588/17",
  cycle_years: 5,
  start_year: 2025,
  end_year: 2029,
  annual_budget: 240000,
  total_target_assets: 400,
  inspected_in_cycle: 160,
  status: "active",
  notes: "Prioritize downtown clay trunk mains first.",
  created_at: "2025-01-05T09:00:00Z",
  updated_at: "2026-04-01T09:00:00Z",
};

function createFetchMock(roleCode: "admin" | "supervisor" | "tech" | "readonly" = "supervisor") {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = typeof url === "string" ? url : (url as Request).url;
    const method = (init?.method ?? "GET").toUpperCase();

    if (u.startsWith("/api/v1/auth/me")) {
      return new Response(
        JSON.stringify({
          user: { id: 1, roles: [{ code: roleCode, name: roleCode }] },
          tenant: { slug: "timmins", name: "City of Timmins" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (u.startsWith("/api/v1/planner/compliance") && method === "GET") {
      return new Response(JSON.stringify(SAMPLE_COMPLIANCE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (u.startsWith("/api/v1/planner/pm-rules") && method === "GET") {
      return new Response(JSON.stringify({ items: [SAMPLE_PM_RULE], total: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (u === "/api/v1/planner/pm-rules" && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      return new Response(JSON.stringify({ ...SAMPLE_PM_RULE, id: 12, ...body }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (u === "/api/v1/planner/pm-rules/11" && method === "PATCH") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      return new Response(JSON.stringify({ ...SAMPLE_PM_RULE, ...body }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (u === "/api/v1/planner/pm-rules/11" && method === "DELETE") {
      return new Response(null, { status: 204 });
    }

    if (u === "/api/v1/planner/cluster-preview" && method === "POST") {
      return new Response(JSON.stringify(SAMPLE_CLUSTER_PREVIEW), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (u === "/api/v1/planner/cluster-commit" && method === "POST") {
      return new Response(
        JSON.stringify({
          created_count: 1,
          work_orders: [
            {
              wo_number: "WO-2026-0910",
              title: "Spring Flush — North Timmins Hydrants #1",
              stop_count: 3,
              cluster_id: "cluster-1",
            },
          ],
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    }

    if (u.startsWith("/api/v1/planner/backlog") && method === "GET") {
      return new Response(JSON.stringify({ items: SAMPLE_BACKLOG_ITEMS, total: 2 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (u === "/api/v1/planner/backlog/sync-defects" && method === "POST") {
      return new Response(JSON.stringify({ synced_count: 3, created_count: 2, updated_count: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (u === "/api/v1/planner/backlog/71" && method === "PATCH") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      return new Response(JSON.stringify({ ...SAMPLE_BACKLOG_ITEMS[0], ...body }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (u === "/api/v1/planner/backlog/72/convert-wo" && method === "POST") {
      return new Response(
        JSON.stringify({
          backlog_item_id: 72,
          wo_number: "WO-2026-0955",
          title: "PACP Grade 4 circumferential crack",
          status: "open",
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    }

    if (u.startsWith("/api/v1/planner/forecast") && method === "GET") {
      return new Response(JSON.stringify(SAMPLE_FORECAST), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (u.startsWith("/api/v1/planner/programs") && method === "GET") {
      return new Response(JSON.stringify({ items: [SAMPLE_PROGRAM], total: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (u === "/api/v1/planner/programs" && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      return new Response(JSON.stringify({ ...SAMPLE_PROGRAM, id: 32, ...body }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (u === "/api/v1/planner/programs/31" && method === "DELETE") {
      return new Response(null, { status: 204 });
    }

    return new Response("not found", { status: 404 });
  });
}

describe("PlannerWorkspacePage", () => {
  let fetchMock: ReturnType<typeof createFetchMock>;

  beforeEach(() => {
    clearToasts();
    fetchMock = createFetchMock("supervisor");
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders Compliance KPIs, framework breakdown, and asset compliance table with filters", async () => {
    const user = userEvent.setup();
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("77.5%")).toBeInTheDocument();
    });
    expect(screen.getByText("93 / 120 regulated assets on schedule")).toBeInTheDocument();
    expect(screen.getByText("WMAIN-0042")).toBeInTheDocument();
    expect(screen.getByText("HYD-0105")).toBeInTheDocument();
    expect(screen.getByText("34d overdue")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /o\. reg\. 170\/03/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /o\. reg\. 588\/17/i })).toBeInTheDocument();

    // Filter by status
    await user.selectOptions(screen.getByLabelText(/compliance status/i), "overdue");
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u]) =>
        String(u).includes("/api/v1/planner/compliance?status=overdue"),
      );
      expect(call).toBeDefined();
    });
  });

  it("manages conditional JSONB PM rules (create, pause, delete)", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("tab", { name: /pm rules/i }));
    await waitFor(() => {
      expect(screen.getByText("Dead-end watermain semi-annual flush")).toBeInTheDocument();
    });
    expect(screen.getByText("dead_end = true")).toBeInTheDocument();
    expect(screen.getByText("180d")).toBeInTheDocument();

    // Create new conditional PM rule
    await user.click(screen.getByRole("button", { name: /\+ new pm rule/i }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/rule name/i), "Transmission valve exercise");
    await user.selectOptions(within(dialog).getByLabelText(/asset class/i), "WAT_VLV");
    await user.selectOptions(within(dialog).getByLabelText(/regulatory framework/i), "AWWA");
    const intervalInput = within(dialog).getByLabelText(/interval \(days\)/i);
    await user.clear(intervalInput);
    await user.type(intervalInput, "365");

    const keyInput = within(dialog).getByLabelText(/condition 1 attribute key/i);
    await user.clear(keyInput);
    await user.type(keyInput, "diameter_mm");
    await user.selectOptions(within(dialog).getByLabelText(/condition 1 operator/i), ">=");
    const valInput = within(dialog).getByLabelText(/condition 1 value/i);
    await user.clear(valInput);
    await user.type(valInput, "300");

    await user.click(within(dialog).getByRole("button", { name: /create rule/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    const postCall = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/v1/planner/pm-rules" && init?.method === "POST",
    );
    expect(postCall).toBeDefined();
    expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
      name: "Transmission valve exercise",
      class_code: "WAT_VLV",
      regulatory_framework: "AWWA",
      interval_days: 365,
      condition_json: { diameter_mm: { ">=": 300 } },
    });

    // Toggle active status via Pause
    await user.click(screen.getByRole("button", { name: /^pause$/i }));
    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u) === "/api/v1/planner/pm-rules/11" && init?.method === "PATCH",
      );
      expect(patchCall).toBeDefined();
      expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({ is_active: false });
    });

    // Delete via ConfirmDialog
    await user.click(screen.getByRole("button", { name: /^delete$/i }));
    const confirm = screen.getByRole("alertdialog");
    await user.click(within(confirm).getByRole("button", { name: /delete rule/i }));
    await waitFor(() => {
      const delCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u) === "/api/v1/planner/pm-rules/11" && init?.method === "DELETE",
      );
      expect(delCall).toBeDefined();
    });
  });

  it("previews spatial route clusters in SVG and commits selected multi-stop routes", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("tab", { name: /route clusters/i }));
    await user.click(screen.getByRole("button", { name: /preview clusters/i }));

    await waitFor(() => {
      expect(screen.getByText("North Timmins Hydrants #1")).toBeInTheDocument();
    });
    expect(screen.getByText("South Porcupine Hydrants #2")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: /spatial preview of 2 clustered routes/i }),
    ).toBeInTheDocument();

    // Deselect cluster 2, set title prefix, and commit cluster 1
    await user.click(screen.getByLabelText(/select south porcupine hydrants #2/i));
    await user.type(screen.getByLabelText(/route title prefix/i), "Spring Flush");
    await user.click(screen.getByRole("button", { name: /commit selected routes/i }));

    await waitFor(() => {
      expect(screen.getByText("WO-2026-0910")).toBeInTheDocument();
    });

    const commitCall = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/v1/planner/cluster-commit" && init?.method === "POST",
    );
    expect(commitCall).toBeDefined();
    expect(JSON.parse(String(commitCall?.[1]?.body))).toMatchObject({
      class_code: "WAT_HYD",
      title_prefix: "Spring Flush",
      clusters: [
        {
          cluster_id: "cluster-1",
          name: "North Timmins Hydrants #1",
          asset_uids: ["HYD-0101", "HYD-0102", "HYD-0103"],
        },
      ],
    });
  });

  it("syncs field defects, defers an aging defect via modal, and converts to WO in 1 click", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("tab", { name: /defect backlog/i }));
    await waitFor(() => {
      expect(screen.getByText("Seized 200mm isolation valve stem")).toBeInTheDocument();
    });
    expect(screen.getByText("96d")).toBeInTheDocument();
    expect(screen.getByText("45d")).toBeInTheDocument();

    // 1-click Sync Field Defects
    await user.click(screen.getByRole("button", { name: /sync field defects/i }));
    await waitFor(() => {
      expect(
        screen.getByText(/synced 3 field defect\(s\) \(2 new, 1 updated\)/i),
      ).toBeInTheDocument();
    });

    // Defer first item via Modal
    const deferButtons = screen.getAllByRole("button", { name: /^defer$/i });
    await user.click(deferButtons[0]);
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/defer until date/i), "2026-06-30");
    await user.type(
      within(dialog).getByLabelText(/deferral reason/i),
      "Waiting for frost thaw and paving crew.",
    );
    await user.click(within(dialog).getByRole("button", { name: /confirm deferral/i }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    const deferCall = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/v1/planner/backlog/71" && init?.method === "PATCH",
    );
    expect(deferCall).toBeDefined();
    expect(JSON.parse(String(deferCall?.[1]?.body))).toEqual({
      status: "deferred",
      deferred_until: "2026-06-30",
      deferral_reason: "Waiting for frost thaw and paving crew.",
    });

    // 1-click Convert to WO on second item
    const convertButtons = screen.getAllByRole("button", { name: /convert to wo/i });
    await user.click(convertButtons[1]);
    await waitFor(() => {
      expect(screen.getByText(/converted defect to work order WO-2026-0955/i)).toBeInTheDocument();
    });
  });

  it("displays 90-day crew workload forecast with overloaded weeks and deferred-PM aging buckets", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("tab", { name: /90-day forecast/i }));
    await waitFor(() => {
      expect(screen.getByText("2 / 13")).toBeInTheDocument();
    });

    // Deferred-PM aging bucket cards (0–30d, 31–90d, 90d+)
    expect(screen.getByText("0–30d")).toBeInTheDocument();
    expect(screen.getByText("31–90d")).toBeInTheDocument();
    expect(screen.getByText("90d+")).toBeInTheDocument();
    expect(screen.getByText("14.5 est. hrs deferred")).toBeInTheDocument();
    expect(screen.getByText("32.0 est. hrs deferred")).toBeInTheDocument();
    expect(screen.getByText("22.5 est. hrs deferred")).toBeInTheDocument();

    // 13-week bar chart & overloaded pills
    expect(
      screen.getByRole("img", {
        name: /13-week crew workload bar chart showing 2 overloaded week/i,
      }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Overloaded")).toHaveLength(2);
  });

  it("lists Multi-Year Programs with live progress bars and creates a new cycle program", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("tab", { name: /multi-year programs/i }));
    await waitFor(() => {
      expect(screen.getByText("5-Year Sanitary PACP CCTV Cycle")).toBeInTheDocument();
    });
    expect(screen.getByText("160 / 400 (40%)")).toBeInTheDocument();
    const bar = screen.getByRole("progressbar", { name: /5-year sanitary pacp cctv cycle/i });
    expect(bar).toHaveAttribute("aria-valuenow", "40");

    // Create a Manhole Condition cycle program
    await user.click(screen.getByRole("button", { name: /\+ new program/i }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/program name/i), "Manhole Condition 2026-2030");
    await user.selectOptions(within(dialog).getByLabelText(/program type/i), "manhole_condition");
    await user.selectOptions(within(dialog).getByLabelText(/asset class/i), "SAN_MH");
    const targetInput = within(dialog).getByLabelText(/target assets/i);
    await user.clear(targetInput);
    await user.type(targetInput, "300");
    await user.click(within(dialog).getByRole("button", { name: /create program/i }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    const postCall = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/v1/planner/programs" && init?.method === "POST",
    );
    expect(postCall).toBeDefined();
    expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
      name: "Manhole Condition 2026-2030",
      program_type: "manhole_condition",
      class_code: "SAN_MH",
      total_target_assets: 300,
    });
  });

  it("hides all mutating and commit controls for readonly users across tabs", async () => {
    vi.stubGlobal("fetch", createFetchMock("readonly"));
    const user = userEvent.setup();
    renderPage();

    await waitFor(() => {
      expect(screen.getByText(/read-only view/i)).toBeInTheDocument();
    });

    // PM Rules: no create/edit/delete
    await user.click(screen.getByRole("tab", { name: /pm rules/i }));
    await waitFor(() => {
      expect(screen.getByText("Dead-end watermain semi-annual flush")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /\+ new pm rule/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^delete$/i })).not.toBeInTheDocument();

    // Route Clusters: can preview, cannot commit
    await user.click(screen.getByRole("tab", { name: /route clusters/i }));
    await user.click(screen.getByRole("button", { name: /preview clusters/i }));
    await waitFor(() => {
      expect(screen.getByText("North Timmins Hydrants #1")).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("button", { name: /commit selected routes/i }),
    ).not.toBeInTheDocument();

    // Defect Backlog: no sync/defer/convert
    await user.click(screen.getByRole("tab", { name: /defect backlog/i }));
    await waitFor(() => {
      expect(screen.getByText("Seized 200mm isolation valve stem")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /sync field defects/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^defer$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /convert to wo/i })).not.toBeInTheDocument();

    // Multi-Year Programs: no create/edit/delete
    await user.click(screen.getByRole("tab", { name: /multi-year programs/i }));
    await waitFor(() => {
      expect(screen.getByText("5-Year Sanitary PACP CCTV Cycle")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /\+ new program/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^edit$/i })).not.toBeInTheDocument();
  });

  it("also enforces read-only gating for field tech users", async () => {
    vi.stubGlobal("fetch", createFetchMock("tech"));
    const user = userEvent.setup();
    renderPage();

    await waitFor(() => {
      expect(screen.getByText(/read-only view/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole("tab", { name: /defect backlog/i }));
    await waitFor(() => {
      expect(screen.getByText("Seized 200mm isolation valve stem")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /sync field defects/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /convert to wo/i })).not.toBeInTheDocument();
  });
});
