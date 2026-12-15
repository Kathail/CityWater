import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReportsPage } from "./ReportsPage";

function renderPage(initialEntry = "/acme/reports") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/:slug/reports" element={<ReportsPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const FAKE_CATALOG = [
  {
    slug: "break-history",
    title: "Main break history",
    description: "Reactive WOs categorized as main break.",
    filters: [{ name: "from", type: "date" }],
  },
  {
    slug: "wo-summary",
    title: "Work order summary",
    description: "Counts by status and category.",
    filters: [],
  },
  {
    slug: "maintenance-summary",
    title: "Maintenance & operations spend summary",
    description: "Internal vs. contracted spend by district and system.",
    filters: [{ name: "from", type: "date" }],
  },
  {
    slug: "shift-timesheet",
    title: "Operator shift timesheet",
    description: "Per-shift operator hours, vehicles, and CBA premiums.",
    filters: [{ name: "from", type: "date" }],
  },
];

describe("ReportsPage", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        const u = typeof url === "string" ? url : (url as Request).url;
        if (u === "/api/v1/reports") {
          return new Response(JSON.stringify(FAKE_CATALOG), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (u.startsWith("/api/v1/reports/watermain-breaks")) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  report_number: "WMB-2026-0011",
                  status: "finalized",
                  wo_number: "WO-2026-0111",
                  asset_uid: "WM-TIM-0142",
                  address: "220 Algonquin Blvd E",
                  mecp_category: "cat2",
                  break_type: "circumferential",
                  repair_method: "full_circle_clamp",
                  finalized_at: "2026-12-15T12:00:00Z",
                },
              ],
              total: 1,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u.startsWith("/api/v1/reports/sewer-backups")) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  report_number: "SBK-2026-0005",
                  status: "finalized",
                  wo_number: "WO-2026-0205",
                  asset_uid: "SM-TIM-0088",
                  address: "114 Pine St S",
                  responsibility: "municipal_main",
                  blockage_cause: "tree_roots",
                  jetting_passes: 3,
                  finalized_at: "2026-12-14T16:30:00Z",
                },
              ],
              total: 1,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u.startsWith("/api/v1/reports/maintenance-summary")) {
          return new Response(
            JSON.stringify({
              title: "Maintenance & operations spend summary",
              subtitle: "All dates",
              headers: [
                "District",
                "System / Domain",
                "Internal WOs",
                "Contracted WOs",
                "Internal Hours",
                "Internal Material Cost",
                "Contracted Quoted Cost",
                "Contracted Invoiced Cost",
                "Total Spend",
              ],
              rows: [["Timmins Central", "water", 12, 3, 96.5, 4200, 18500, 17900, 22100]],
              generated_at: "2026-12-15T12:00:00Z",
              tenant: "City of Timmins",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u.startsWith("/api/v1/reports/shift-timesheet")) {
          return new Response(
            JSON.stringify({
              title: "Operator shift timesheet",
              subtitle: "All dates",
              headers: [
                "Shift date",
                "Operator",
                "Employee #",
                "Vehicle",
                "Vehicle hrs",
                "Worked hrs",
                "Regular hrs",
                "OT 1.5x hrs",
                "OT 2.0x hrs",
                "Call-in top-up",
                "Payable equiv hrs",
                "Premiums",
                "Premium $",
                "Work orders",
              ],
              rows: [
                [
                  "2026-12-15",
                  "Alex Operator",
                  "1001",
                  "TRK-412",
                  10,
                  10,
                  8,
                  2,
                  0,
                  0,
                  11,
                  "sewer_premium_per_hr: 2h",
                  "3.50",
                  "WO-2026-0111",
                ],
              ],
              generated_at: "2026-12-15T12:00:00Z",
              tenant: "City of Timmins",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders the catalog with cards linking into each report", async () => {
    renderPage();
    expect(screen.getByText("Reports")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("Main break history")).toBeInTheDocument();
    });
    expect(screen.getByText("Work order summary")).toBeInTheDocument();
    const runLinks = screen.getAllByText("Run report");
    expect(runLinks[0]).toHaveAttribute("href", expect.stringMatching(/\/acme\/reports\//));
  });

  it("renders Watermain Breaks and Sewer Backups tabs with click-to-replay-on-map links", async () => {
    const user = userEvent.setup();
    renderPage();

    // Watermain Breaks tab
    await user.click(screen.getByRole("tab", { name: /Watermain Breaks/i }));
    await waitFor(() => {
      expect(screen.getByText("WMB-2026-0011")).toBeInTheDocument();
    });
    const breakReplay = screen.getByRole("link", { name: /Replay WMB-2026-0011 on map/i });
    expect(breakReplay).toHaveAttribute("href", "/acme/map?isolate=WM-TIM-0142");
    expect(screen.getByRole("link", { name: /Download PDF for WMB-2026-0011/i })).toHaveAttribute(
      "href",
      "/api/v1/reports/watermain-breaks/WMB-2026-0011.pdf",
    );

    // Sewer Backups tab
    await user.click(screen.getByRole("tab", { name: /Sewer Backups/i }));
    await waitFor(() => {
      expect(screen.getByText("SBK-2026-0005")).toBeInTheDocument();
    });
    const sewerReplay = screen.getByRole("link", { name: /Replay SBK-2026-0005 on map/i });
    expect(sewerReplay).toHaveAttribute("href", "/acme/map?sewer_trace=SM-TIM-0088");
  });

  it("renders Maintenance Rollup and Shift Timesheet tabs with data tables", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("tab", { name: /Maintenance Rollup/i }));
    await waitFor(() => {
      expect(screen.getByText("Timmins Central")).toBeInTheDocument();
    });
    expect(screen.getByText("$22,100.00")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Shift Timesheet/i }));
    await waitFor(() => {
      expect(screen.getByText("Alex Operator")).toBeInTheDocument();
    });
    expect(screen.getByText("TRK-412")).toBeInTheDocument();
  });
});
