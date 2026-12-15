import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DispatchBoardResponse } from "../../lib/dispatchApi";
import { DispatcherPage, type DispatcherPageProps } from "./DispatcherPage";

vi.mock("./DispatchMap", () => ({
  DispatchMap: ({
    crews,
    incomingQueue,
    activeWorkOrders,
  }: {
    crews: unknown[];
    incomingQueue: unknown[];
    activeWorkOrders: unknown[];
  }) => (
    <div data-testid="dispatch-map">
      Map: {crews.length} crews · {incomingQueue.length} queue · {activeWorkOrders.length} active
      WOs
    </div>
  ),
}));

const MOCK_BOARD: DispatchBoardResponse = {
  crews: [
    {
      id: 11,
      name: "Water Crew Alpha",
      lead_user_id: 2,
      lead_name: "Jordan Pike",
      is_active: true,
      dispatch_status: "available",
      equipment_kits: ["vac_truck", "valve_turner"],
      location: { type: "Point", coordinates: [-81.3305, 48.4758] },
      location_updated_at: "2026-12-15T17:15:00Z",
      active_work_order_id: null,
      active_wo_number: null,
      member_count: 3,
      clocked_in_count: 3,
      vehicles: ["TRK-14"],
    },
  ],
  incoming_queue: [
    {
      id: 201,
      sr_number: "SR-2026-0105",
      category: "no_water",
      domain: "water",
      status: "new",
      priority: "emergency",
      reported_at: "2026-12-15T17:10:00Z",
      caller_name: "Alex Tremblay",
      caller_phone: "705-555-0199",
      caller_email: null,
      reported_address: "220 Algonquin Blvd E",
      description: "Main break suspected near intersection",
      location: { type: "Point", coordinates: [-81.329, 48.477] },
      work_order_id: null,
      sla_target_minutes: 30,
      sla_due_at: "2026-12-15T17:40:00Z",
      sla_remaining_seconds: 900,
      sla_state: "at_risk",
      nearest_crew: {
        crew_id: 11,
        crew_name: "Water Crew Alpha",
        dispatch_status: "available",
        distance_m: 420,
        eta_minutes: 4,
        equipment_kits: ["vac_truck", "valve_turner"],
      },
    },
  ],
  active_work_orders: [
    {
      id: 301,
      wo_number: "WO-2026-0088",
      title: "Valve Chamber Repair",
      status: "in_progress",
      priority: "high",
      crew_id: 11,
      crew_name: "Water Crew Alpha",
      assigned_to: null,
      location: { type: "Point", coordinates: [-81.335, 48.474] },
    },
  ],
  handoff_logs: [
    {
      id: 401,
      entry_type: "on_call_escalation",
      shift_label: "Night Shift",
      severity: "warning",
      summary: "Monitor zone 2 pressure overnight after Cedar St tie-in.",
      created_by: 1,
      on_call_user_id: 2,
      sr_number: "SR-2026-0105",
      wo_number: null,
      acknowledged_at: null,
      acknowledged_by: null,
      created_at: "2026-12-15T16:55:00Z",
    },
  ],
  summary: {
    available_crews: 1,
    en_route_crews: 0,
    on_site_crews: 1,
    out_of_service_crews: 0,
    incoming_queue_count: 1,
    sla_at_risk_count: 1,
    sla_breached_count: 0,
    active_work_orders_count: 1,
    unacknowledged_handoffs_count: 1,
  },
};

class MockEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static instances: MockEventSource[] = [];

  url: string;
  readyState = MockEventSource.CONNECTING;
  onopen: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  private listeners = new Map<string, Set<EventListener>>();

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: EventListener) {
    const set = this.listeners.get(type) ?? new Set<EventListener>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: EventListener) {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string, data?: unknown) {
    const ev = new MessageEvent(type, {
      data: data !== undefined ? JSON.stringify(data) : "",
    });
    if (type === "open") {
      this.readyState = MockEventSource.OPEN;
      this.onopen?.(ev);
    }
    const set = this.listeners.get(type);
    if (set) {
      for (const listener of set) listener(ev);
    }
  }

  triggerError(closed = false) {
    this.readyState = closed ? MockEventSource.CLOSED : MockEventSource.CONNECTING;
    this.onerror?.(new Event("error"));
  }

  close() {
    this.readyState = MockEventSource.CLOSED;
  }
}

function renderDispatcher(props: DispatcherPageProps = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/timmins/dispatch"]}>
        <Routes>
          <Route path="/:slug/dispatch" element={<DispatcherPage {...props} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("DispatcherPage", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    MockEventSource.instances = [];
    vi.stubGlobal("EventSource", MockEventSource);
    fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/v1/auth/me") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              user: {
                id: 1,
                user_uid: "u1",
                email: "dispatch@timmins.ca",
                full_name: "Dana Dispatcher",
                phone: null,
                is_active: true,
                last_login_at: null,
                created_at: "",
                updated_at: "",
                roles: [{ code: "supervisor", name: "Supervisor" }],
              },
              tenant: {
                id: 1,
                name: "City of Timmins",
                slug: "timmins",
                settings: {},
                created_at: "",
                updated_at: "",
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url === "/api/v1/dispatch/board") {
        return Promise.resolve(
          new Response(JSON.stringify(MOCK_BOARD), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders summary strip, live map, and switches between Queue, Crews, and Shift Handoff tabs", async () => {
    const user = userEvent.setup();
    renderDispatcher();

    await waitFor(() => {
      expect(screen.getByTestId("dispatch-map")).toBeInTheDocument();
    });

    const summary = screen.getByRole("region", { name: "Dispatch board summary" });
    expect(within(summary).getByText("Available Crews")).toBeInTheDocument();
    expect(within(summary).getByText("En Route / On Site")).toBeInTheDocument();
    expect(within(summary).getByText("Incoming Queue")).toBeInTheDocument();
    expect(within(summary).getByText("SLA At Risk / Breached")).toBeInTheDocument();
    expect(within(summary).getByText("Unack Handoffs")).toBeInTheDocument();

    // Queue tab active by default
    expect(screen.getByText("SR-2026-0105")).toBeInTheDocument();

    // Switch to Crews tab
    await user.click(screen.getByRole("tab", { name: /Crews/i }));
    expect(screen.getByText("Water Crew Alpha")).toBeInTheDocument();

    // Switch to Shift Handoff tab
    await user.click(screen.getByRole("tab", { name: /Shift Handoff/i }));
    expect(
      screen.getByText("Monitor zone 2 pressure overnight after Cedar St tie-in."),
    ).toBeInTheDocument();
  });

  it("shows LIVE emerald status when SSE connects and invalidates board on SSE events", async () => {
    renderDispatcher();

    await waitFor(() => {
      expect(MockEventSource.instances.length).toBeGreaterThan(0);
    });

    const es = MockEventSource.instances[0];
    expect(es.url).toBe("/api/v1/events/stream");

    act(() => {
      es.emit("connected", { ok: true });
    });

    expect(screen.getByText("LIVE")).toBeInTheDocument();

    const boardCallsBefore = fetchMock.mock.calls.filter(
      ([u]) => String(u) === "/api/v1/dispatch/board",
    ).length;

    act(() => {
      es.emit("crew.status_updated", { crew_id: 11, dispatch_status: "en_route" });
    });

    await waitFor(() => {
      const boardCallsAfter = fetchMock.mock.calls.filter(
        ([u]) => String(u) === "/api/v1/dispatch/board",
      ).length;
      expect(boardCallsAfter).toBeGreaterThan(boardCallsBefore);
    });

    act(() => {
      es.triggerError(false);
    });
    expect(screen.getByText("RECONNECTING")).toBeInTheDocument();
  });

  it("supports custom slot renderers for Queue and Shift Handoff panels", async () => {
    const user = userEvent.setup();
    renderDispatcher({
      renderQueuePanel: (ctx) => (
        <div data-testid="custom-queue-slot">Custom Queue ({ctx.items.length})</div>
      ),
      renderHandoffPanel: (ctx) => (
        <div data-testid="custom-handoff-slot">Custom Handoff ({ctx.items.length})</div>
      ),
    });

    await waitFor(() => {
      expect(screen.getByTestId("custom-queue-slot")).toHaveTextContent("Custom Queue (1)");
    });

    await user.click(screen.getByRole("tab", { name: /Shift Handoff/i }));
    expect(screen.getByTestId("custom-handoff-slot")).toHaveTextContent("Custom Handoff (1)");
  });
});
