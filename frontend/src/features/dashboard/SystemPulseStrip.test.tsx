import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { DashboardAreaRow, DashboardResponse } from "./api";
import { SystemPulseStrip } from "./SystemPulseStrip";

function makeDashboard(byArea: DashboardAreaRow[]): DashboardResponse {
  return {
    wo_kpis: {
      open: 12,
      in_progress: 4,
      overdue: 2,
      stale_open: 1,
      completed_this_week: 7,
      stops_completed_this_week: 19,
      hours_this_week: 32.5,
      completion_rate_30d: 0.88,
      avg_close_hours_30d: 14.2,
    },
    sr_kpis: {
      new: 5,
      triaged: 3,
      dispatched: 2,
      closed_this_week: 6,
      avg_resolution_hours_30d: 18.0,
    },
    today_queue: [],
    recent_activity: [],
    wo_by_category_30d: [
      { category: "water_break", count: 8 },
      { category: "sewer_backup", count: 5 },
    ],
    sr_by_priority_30d: [],
    throughput_14d: Array.from({ length: 14 }, (_, idx) => ({
      date: `2026-12-${String(idx + 1).padStart(2, "0")}`,
      completed: idx % 3,
    })),
    by_area: byArea,
  };
}

describe("SystemPulseStrip service areas", () => {
  it("groups compound Timmins community zones into one row per community with active/all toggle", async () => {
    const user = userEvent.setup();
    const areas: DashboardAreaRow[] = [
      {
        id: 1,
        code: "TIM-DIST",
        name: "Timmins - District",
        kind: "maintenance",
        color: null,
        active_wos: 8,
        overdue_wos: 2,
        active_srs: 3,
      },
      {
        id: 2,
        code: "TIM-WAT",
        name: "Timmins - Water Distribution",
        kind: "water_system",
        color: null,
        active_wos: 5,
        overdue_wos: 2,
        active_srs: 2,
      },
      {
        id: 3,
        code: "TIM-SAN",
        name: "Timmins - Sanitary Collection",
        kind: "sewer_system",
        color: null,
        active_wos: 3,
        overdue_wos: 0,
        active_srs: 1,
      },
      {
        id: 4,
        code: "TIM-STM",
        name: "Timmins - Storm Drainage",
        kind: "storm_system",
        color: null,
        active_wos: 0,
        overdue_wos: 0,
        active_srs: 0,
      },
      {
        id: 5,
        code: "CON-DIST",
        name: "Connaught - District",
        kind: "maintenance",
        color: null,
        active_wos: 0,
        overdue_wos: 0,
        active_srs: 0,
      },
      {
        id: 6,
        code: "CON-WAT",
        name: "Connaught - Water Distribution",
        kind: "water_system",
        color: null,
        active_wos: 0,
        overdue_wos: 0,
        active_srs: 0,
      },
    ];

    render(
      <MemoryRouter>
        <SystemPulseStrip data={makeDashboard(areas)} slug="demo" tab="supervisor" />
      </MemoryRouter>,
    );

    // Active community shown once (collapsed from 4 domain zones), quiet Connaught hidden until toggled
    expect(screen.getByRole("link", { name: "Timmins" })).toHaveAttribute(
      "href",
      "/demo/map?area=TIM-DIST",
    );
    expect(screen.getByText("2 overdue")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /Timmins Water: 7 active, 2 overdue/i }),
    ).toHaveAttribute("href", "/demo/map?area=TIM-WAT");
    expect(screen.queryByRole("link", { name: "Connaught" })).not.toBeInTheDocument();

    // Toggling "All 2" reveals quiet communities
    await user.click(screen.getByRole("button", { name: "All 2" }));
    expect(screen.getByRole("link", { name: "Connaught" })).toBeInTheDocument();
  });

  it("groups live Timmins 'Community Water/Sewer/Storm System' zones without repeating identical overlap counts", async () => {
    const user = userEvent.setup();
    const areas: DashboardAreaRow[] = [
      {
        id: 10,
        code: "TIM-CEN",
        name: "Timmins Central",
        kind: "maintenance",
        color: null,
        active_wos: 89,
        overdue_wos: 0,
        active_srs: 0,
      },
      {
        id: 11,
        code: "TIM-CEN-WAT",
        name: "Timmins Central Water System",
        kind: "water_system",
        color: null,
        active_wos: 89,
        overdue_wos: 0,
        active_srs: 0,
      },
      {
        id: 12,
        code: "TIM-CEN-SAN",
        name: "Timmins Central Sewer System",
        kind: "sewer_system",
        color: null,
        active_wos: 89,
        overdue_wos: 0,
        active_srs: 0,
      },
      {
        id: 13,
        code: "TIM-CEN-STM",
        name: "Timmins Central Storm System",
        kind: "storm_system",
        color: null,
        active_wos: 89,
        overdue_wos: 0,
        active_srs: 0,
      },
      {
        id: 14,
        code: "CON",
        name: "Connaught",
        kind: "maintenance",
        color: null,
        active_wos: 0,
        overdue_wos: 0,
        active_srs: 0,
      },
      {
        id: 15,
        code: "CON-WAT",
        name: "Connaught Water System",
        kind: "water_system",
        color: null,
        active_wos: 0,
        overdue_wos: 0,
        active_srs: 0,
      },
    ];

    render(
      <MemoryRouter>
        <SystemPulseStrip data={makeDashboard(areas)} slug="demo" tab="supervisor" />
      </MemoryRouter>,
    );

    expect(screen.getByRole("link", { name: "Timmins Central" })).toHaveAttribute(
      "href",
      "/demo/map?area=TIM-CEN",
    );
    // Count 89 appears once instead of 4x across overlapping domain polygons
    expect(screen.getAllByText("89")).toHaveLength(1);
    expect(screen.queryByRole("link", { name: "Connaught" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "All 2" }));
    expect(screen.getByRole("link", { name: "Connaught" })).toBeInTheDocument();
  });

  it("caps non-compound service areas to top 6 with an expand toggle", async () => {
    const user = userEvent.setup();
    const areas: DashboardAreaRow[] = Array.from({ length: 8 }, (_, idx) => ({
      id: idx + 1,
      code: `ZONE-${idx + 1}`,
      name: `Sector ${idx + 1}`,
      kind: "water_system",
      color: null,
      active_wos: 8 - idx,
      overdue_wos: idx === 0 ? 1 : 0,
      active_srs: 0,
    }));

    render(
      <MemoryRouter>
        <SystemPulseStrip data={makeDashboard(areas)} slug="demo" tab="supervisor" />
      </MemoryRouter>,
    );

    expect(screen.getByText("Sector 1")).toBeInTheDocument();
    expect(screen.queryByText("Sector 8")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "All 8" }));
    expect(screen.getByText("Sector 8")).toBeInTheDocument();
  });
});
