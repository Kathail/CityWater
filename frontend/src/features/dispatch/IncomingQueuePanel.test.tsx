import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DispatchCrewSummary, IncomingQueueItem } from "./dispatchPanelTypes";
import { IncomingQueuePanel } from "./IncomingQueuePanel";

const BASE_NOW = new Date("2026-12-15T18:00:00Z").getTime();

function makeItem(overrides: Partial<IncomingQueueItem> = {}): IncomingQueueItem {
  return {
    sr_number: "SR-2026-0001",
    category: "no_water",
    domain: "water",
    priority: "normal",
    status: "new",
    reported_at: "2026-12-15T17:00:00Z",
    sla_target_minutes: 480,
    sla_due_at: new Date(BASE_NOW + 240 * 60_000).toISOString(),
    sla_remaining_minutes: 240,
    sla_state: "ok",
    caller_name: "Alex Rivera",
    caller_phone: "+1-705-555-0199",
    caller_email: "alex@example.com",
    reported_address: "100 Algonquin Blvd E",
    description: "Complete water outage reported at storefront.",
    location: { lat: 48.4758, lng: -81.3305 },
    nearest_crews: [
      {
        crew_id: 11,
        crew_name: "Water Crew A",
        status: "available",
        distance_km: 1.4,
      },
      {
        crew_id: 12,
        crew_name: "Water Crew B",
        status: "en_route",
        distance_km: 3.2,
      },
    ],
    ...overrides,
  };
}

const SAMPLE_CREWS: DispatchCrewSummary[] = [
  { id: 11, name: "Water Crew A", status: "available" },
  { id: 12, name: "Water Crew B", status: "en_route" },
  { id: 13, name: "Sewer Crew C", status: "available" },
];

afterEach(() => {
  vi.useRealTimers();
});

describe("IncomingQueuePanel", () => {
  it("sorts incoming requests by priority (emergency > high > normal > low) then oldest first", () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_NOW);

    const items: IncomingQueueItem[] = [
      makeItem({
        sr_number: "SR-LOW-1",
        priority: "low",
        reported_at: "2026-12-15T14:00:00Z",
        sla_target_minutes: 1440,
        sla_due_at: new Date(BASE_NOW + 1200 * 60_000).toISOString(),
      }),
      makeItem({
        sr_number: "SR-EMERG-NEW",
        priority: "emergency",
        reported_at: "2026-12-15T17:50:00Z",
        sla_target_minutes: 30,
        sla_due_at: new Date(BASE_NOW + 20 * 60_000).toISOString(),
      }),
      makeItem({
        sr_number: "SR-EMERG-OLD",
        priority: "emergency",
        reported_at: "2026-12-15T17:18:00Z",
        sla_target_minutes: 30,
        sla_due_at: new Date(BASE_NOW - 12 * 60_000).toISOString(),
        sla_state: "breached",
      }),
      makeItem({
        sr_number: "SR-HIGH-1",
        priority: "high",
        reported_at: "2026-12-15T16:15:00Z",
        sla_target_minutes: 120,
        sla_due_at: new Date(BASE_NOW + 15 * 60_000).toISOString(),
        sla_state: "at_risk",
      }),
    ];

    render(<IncomingQueuePanel items={items} onAssignNearest={vi.fn()} onNotifyCaller={vi.fn()} />);

    const rows = screen.getAllByRole("listitem");
    expect(rows.map((li) => li.getAttribute("data-sr-number"))).toEqual([
      "SR-EMERG-OLD",
      "SR-EMERG-NEW",
      "SR-HIGH-1",
      "SR-LOW-1",
    ]);

    expect(within(rows[0]).getByText("12m OVERDUE")).toBeInTheDocument();
    expect(within(rows[0]).getByText("SLA 30m")).toBeInTheDocument();
    expect(within(rows[1]).getByText("20m left")).toBeInTheDocument();
    expect(within(rows[2]).getByText("SLA 2h")).toBeInTheDocument();
    expect(within(rows[3]).getByText("SLA 24h")).toBeInTheDocument();
  });

  it("filters by Emergency and SLA At Risk / Breached chips", async () => {
    const user = userEvent.setup();
    const now = Date.now();
    const items: IncomingQueueItem[] = [
      makeItem({
        sr_number: "SR-EMERG-1",
        priority: "emergency",
        sla_target_minutes: 30,
        sla_due_at: new Date(now + 18 * 60_000).toISOString(),
      }),
      makeItem({
        sr_number: "SR-RISK-1",
        priority: "high",
        sla_target_minutes: 120,
        sla_due_at: new Date(now + 10 * 60_000).toISOString(),
      }),
      makeItem({
        sr_number: "SR-OK-1",
        priority: "normal",
        sla_target_minutes: 480,
        sla_due_at: new Date(now + 300 * 60_000).toISOString(),
      }),
    ];

    render(<IncomingQueuePanel items={items} onAssignNearest={vi.fn()} onNotifyCaller={vi.fn()} />);

    expect(screen.getAllByRole("listitem")).toHaveLength(3);

    await user.click(screen.getByRole("button", { name: /Emergency/i }));
    expect(screen.getAllByRole("listitem").map((li) => li.getAttribute("data-sr-number"))).toEqual([
      "SR-EMERG-1",
    ]);

    await user.click(screen.getByRole("button", { name: /SLA At Risk \/ Breached/i }));
    expect(screen.getAllByRole("listitem").map((li) => li.getAttribute("data-sr-number"))).toEqual([
      "SR-RISK-1",
    ]);

    await user.click(screen.getByRole("button", { name: /^All/i }));
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("ticks live SLA countdown every 30s and renders nearest crew distance badges", () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_NOW);

    const item = makeItem({
      sr_number: "SR-TICK-1",
      priority: "emergency",
      sla_target_minutes: 30,
      sla_due_at: new Date(BASE_NOW + 18 * 60_000).toISOString(),
    });

    render(
      <IncomingQueuePanel items={[item]} onAssignNearest={vi.fn()} onNotifyCaller={vi.fn()} />,
    );

    expect(screen.getByText("18m left")).toBeInTheDocument();
    expect(screen.getByText("1.4 km · Water Crew A · available")).toBeInTheDocument();
    expect(screen.getByText("3.2 km · Water Crew B · en route")).toBeInTheDocument();

    // Advance 60 seconds (two 30s refresh ticks) -> countdown moves from 18m left to 17m left
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText("17m left")).toBeInTheDocument();
  });

  it("supports 1-click Assign Nearest, crew override, Notify Caller, and Focus on Map", async () => {
    const user = userEvent.setup();
    const onAssignNearest = vi.fn();
    const onNotifyCaller = vi.fn();
    const onFocusOnMap = vi.fn();
    const item = makeItem({ sr_number: "SR-ACT-1" });

    render(
      <IncomingQueuePanel
        items={[item]}
        crews={SAMPLE_CREWS}
        onAssignNearest={onAssignNearest}
        onNotifyCaller={onNotifyCaller}
        onFocusOnMap={onFocusOnMap}
      />,
    );

    // 1-click Assign Nearest without override
    await user.click(screen.getByRole("button", { name: "Assign Nearest" }));
    expect(onAssignNearest).toHaveBeenCalledWith("SR-ACT-1");

    // Pick override crew from selector and assign
    const select = screen.getByLabelText("Crew override for SR-ACT-1");
    await user.selectOptions(select, "13");
    await user.click(screen.getByRole("button", { name: "Assign Crew" }));
    expect(onAssignNearest).toHaveBeenLastCalledWith("SR-ACT-1", 13);

    // Secondary actions
    await user.click(screen.getByRole("button", { name: "Notify Caller" }));
    expect(onNotifyCaller).toHaveBeenCalledWith(item);

    await user.click(screen.getByRole("button", { name: "Focus on Map" }));
    expect(onFocusOnMap).toHaveBeenCalledWith(item);
  });

  it("hides mutating controls when readOnly is true while preserving Focus on Map", () => {
    const item = makeItem({ sr_number: "SR-RO-1" });

    render(
      <IncomingQueuePanel
        items={[item]}
        crews={SAMPLE_CREWS}
        readOnly={true}
        onAssignNearest={vi.fn()}
        onNotifyCaller={vi.fn()}
        onFocusOnMap={vi.fn()}
      />,
    );

    expect(screen.getByText("Read-only")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Assign Nearest/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Notify Caller/i })).toBeNull();
    expect(screen.queryByLabelText("Crew override for SR-RO-1")).toBeNull();
    expect(screen.getByRole("button", { name: "Focus on Map" })).toBeInTheDocument();
  });
});
