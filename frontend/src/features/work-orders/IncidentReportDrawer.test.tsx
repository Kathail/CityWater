import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkOrderDetail } from "./api";
import { IncidentReportDrawer } from "./IncidentReportDrawer";

const WATER_WO: WorkOrderDetail = {
  id: 101,
  wo_number: "WO-2026-0101",
  type: "reactive",
  category: "main_break",
  priority: "emergency",
  status: "completed",
  title: "150mm CI Watermain Break - Algonquin Blvd",
  description: "Full-circle clamp installed on 150mm CI main.",
  asset_uid: "WM-TIM-0142",
  location: { type: "Point", coordinates: [-81.3305, 48.4758] },
  template_id: null,
  scheduled_for: null,
  due_by: null,
  started_at: "2026-12-15T06:00:00Z",
  completed_at: "2026-12-15T11:30:00Z",
  reported_by: 1,
  assigned_to: 2,
  assigned_to_name: "Alex Operator",
  assignee_full_name: "Alex Operator",
  assignee_employee_number: "1001",
  crew_id: null,
  resolution: "Installed 150mm Robar full-circle repair clamp and flushed to 0.45 mg/L.",
  attrs: {},
  task_definition_code: null,
  task_data: { pipe_material: "CI", pipe_diameter_mm: 150 },
  tasks: [],
  time_logs: [],
  materials: [],
  materials_total: null,
  attachments: [
    {
      id: 1,
      kind: "photo",
      s3_key: "photos/before.jpg",
      content_type: "image/jpeg",
      original_filename: "break-before.jpg",
      size_bytes: 120000,
      taken_at: null,
    },
  ],
  assets: [],
  areas: [{ id: 1, code: "TC", name: "Timmins Central", kind: "maintenance", color: null }],
  created_at: "2026-12-15T06:00:00Z",
  updated_at: "2026-12-15T11:30:00Z",
};

const SEWER_WO: WorkOrderDetail = {
  ...WATER_WO,
  id: 202,
  wo_number: "WO-2026-0202",
  category: "cleaning",
  title: "Sewer Backup & Jetting - Pine St S",
  asset_uid: "SM-TIM-0088",
  areas: [
    { id: 2, code: "SEW-1", name: "South Porcupine Sewer", kind: "sewer_system", color: null },
  ],
};

describe("IncidentReportDrawer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("auto-populates watermain break fields, lets operator tap MECP chips, and finalizes for PDF export", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = typeof url === "string" ? url : (url as Request).url;
      if (
        u.startsWith("/api/v1/reports/watermain-breaks?") &&
        (!init?.method || init.method === "GET")
      ) {
        return new Response(JSON.stringify({ items: [], total: 0 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u === "/api/v1/reports/watermain-breaks" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            report_number: "WMB-2026-0007",
            status: "finalized",
            finalized_at: "2026-12-15T12:00:00Z",
            ...body,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <IncidentReportDrawer
            wo={WATER_WO}
            slug="timmins"
            open
            onClose={() => {}}
            readOnly={false}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("break-before.jpg")).toBeInTheDocument();

    // Tap MECP Cat 2 and Split / Blowout chips
    await user.click(screen.getByRole("button", { name: /MECP Cat 2/i }));
    await user.click(screen.getByRole("button", { name: /Split \/ Blowout/i }));
    await user.click(screen.getByRole("button", { name: /Finalize & Export PDF/i }));

    await waitFor(() => {
      expect(screen.getByText("WMB-2026-0007")).toBeInTheDocument();
    });

    const postCall = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/v1/reports/watermain-breaks" && init?.method === "POST",
    );
    expect(postCall).toBeDefined();
    expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
      wo_number: "WO-2026-0101",
      asset_uid: "WM-TIM-0142",
      mecp_category: "cat_2",
      break_type: "split",
      depressurization_occurred: true,
      finalize: true,
    });

    const pdfLink = screen.getByRole("link", { name: /Export finalized PDF for WMB-2026-0007/i });
    expect(pdfLink).toHaveAttribute("href", "/api/v1/reports/watermain-breaks/WMB-2026-0007.pdf");
  });

  it("supports sewer backup chips and 1-click Spawn CCTV Follow-up", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = typeof url === "string" ? url : (url as Request).url;
      if (
        u.startsWith("/api/v1/reports/sewer-backups?") &&
        (!init?.method || init.method === "GET")
      ) {
        return new Response(JSON.stringify({ items: [], total: 0 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u === "/api/v1/reports/sewer-backups" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            report_number: "SBK-2026-0012",
            status: "draft",
            ...body,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (
        u === "/api/v1/reports/sewer-backups/SBK-2026-0012/spawn-cctv" &&
        init?.method === "POST"
      ) {
        return new Response(JSON.stringify({ wo_number: "WO-2026-0305", status: "open" }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <IncidentReportDrawer
            wo={SEWER_WO}
            slug="timmins"
            open
            onClose={() => {}}
            readOnly={false}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: /Tree Roots/i }));
    await user.click(screen.getByRole("button", { name: /Spawn CCTV Follow-up/i }));

    await waitFor(() => {
      expect(screen.getByText("WO-2026-0305")).toBeInTheDocument();
    });
    expect(screen.getByRole("link", { name: /Open WO-2026-0305/i })).toHaveAttribute(
      "href",
      "/timmins/work-orders/WO-2026-0305",
    );
  });
});
