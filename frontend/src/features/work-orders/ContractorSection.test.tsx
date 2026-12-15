import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkOrderWithContracting } from "../../lib/contractorsApi";
import { ContractorSection } from "./ContractorSection";

const CLOSED_BREAK_WO: WorkOrderWithContracting = {
  id: 77,
  wo_number: "WO-2026-0077",
  type: "reactive",
  category: "main_break",
  priority: "emergency",
  status: "completed",
  title: "Algonquin Blvd Watermain Break",
  description: "Repaired with full-circle clamp",
  asset_uid: "WM-TIM-0077",
  location: null,
  template_id: null,
  scheduled_for: null,
  due_by: null,
  started_at: "2026-12-15T06:00:00Z",
  completed_at: "2026-12-15T12:00:00Z",
  reported_by: 1,
  assigned_to: 2,
  assigned_to_name: "Alex",
  assignee_full_name: "Alex",
  assignee_employee_number: "1001",
  crew_id: null,
  contractor_id: null,
  contractor_name: null,
  po_number: null,
  quoted_cost: null,
  invoiced_cost: null,
  contractor_signed_off_at: null,
  contractor_signed_off_by: null,
  resolution: "Fixed",
  attrs: {},
  task_definition_code: null,
  task_data: {},
  tasks: [],
  time_logs: [],
  materials: [],
  materials_total: null,
  attachments: [],
  assets: [],
  areas: [],
  created_at: "2026-12-15T06:00:00Z",
  updated_at: "2026-12-15T12:00:00Z",
};

const ACTIVE_CONTRACTORS = {
  items: [
    {
      id: 15,
      name: "Northern Paving Ltd.",
      trade: "paving",
      contact_name: "Sam",
      phone: "705-555-0140",
      email: "dispatch@paving.ca",
      active_po_number: "PO-2026-9901",
      contract_ref: "RFP-2026",
      notes: null,
      is_active: true,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
  ],
  total: 1,
};

describe("ContractorSection", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("toggles to Contractor mode, auto-fills PO, saves contracting details, and signs off", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = typeof url === "string" ? url : (url as Request).url;
      if (u.startsWith("/api/v1/contractors")) {
        return new Response(JSON.stringify(ACTIVE_CONTRACTORS), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u === "/api/v1/work-orders/WO-2026-0077" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            ...CLOSED_BREAK_WO,
            status: "open",
            contractor_id: body.contractor_id,
            contractor_name: "Northern Paving Ltd.",
            po_number: body.po_number,
            quoted_cost: body.quoted_cost,
            invoiced_cost: body.invoiced_cost,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u === "/api/v1/work-orders/WO-2026-0077/sign-off-contractor" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            ...CLOSED_BREAK_WO,
            status: "open",
            contractor_id: 15,
            contractor_name: "Northern Paving Ltd.",
            po_number: "PO-2026-9901",
            invoiced_cost: "4250.00",
            contractor_signed_off_at: "2026-12-15T15:00:00Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ContractorSection
            wo={{ ...CLOSED_BREAK_WO, status: "open" }}
            slug="timmins"
            canManage
            canSpawnRestoration
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: /^Contractor$/i }));
    await waitFor(() => {
      expect(screen.getByRole("option", { name: /Northern Paving Ltd\./i })).toBeInTheDocument();
    });

    await user.selectOptions(screen.getByLabelText(/^Contractor$/i), "15");
    expect(screen.getByLabelText(/PO number/i)).toHaveValue("PO-2026-9901");

    await user.type(screen.getByLabelText(/Quoted cost/i), "4100");
    await user.click(screen.getByRole("button", { name: /Save contractor details/i }));

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u) === "/api/v1/work-orders/WO-2026-0077" && init?.method === "PATCH",
      );
      expect(patchCall).toBeDefined();
      expect(JSON.parse(String(patchCall?.[1]?.body))).toMatchObject({
        contractor_id: 15,
        po_number: "PO-2026-9901",
        quoted_cost: "4100",
      });
    });

    // Rerender with persisted contractor to verify PDF link & sign-off
    rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ContractorSection
            wo={{
              ...CLOSED_BREAK_WO,
              status: "open",
              contractor_id: 15,
              contractor_name: "Northern Paving Ltd.",
              po_number: "PO-2026-9901",
              quoted_cost: "4100.00",
            }}
            slug="timmins"
            canManage
            canSpawnRestoration
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(
      screen.getByRole("link", { name: /Download contractor work packet PDF for WO-2026-0077/i }),
    ).toHaveAttribute("href", "/api/v1/work-orders/WO-2026-0077/contractor-packet.pdf");

    await user.click(screen.getByRole("button", { name: /Sign Off Contractor Work/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Confirm sign-off/i }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("spawns a spring restoration WO from a closed watermain break", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = typeof url === "string" ? url : (url as Request).url;
      if (u.startsWith("/api/v1/contractors")) {
        return new Response(JSON.stringify(ACTIVE_CONTRACTORS), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u === "/api/v1/work-orders/WO-2026-0077/spawn-restoration" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            ...CLOSED_BREAK_WO,
            id: 88,
            wo_number: "WO-2026-0088",
            status: "open",
            title: `Restoration (${body.surface_type}) — Algonquin Blvd`,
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
          <ContractorSection
            wo={CLOSED_BREAK_WO}
            slug="timmins"
            canManage={false}
            canSpawnRestoration
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const spawnButtons = screen.getAllByRole("button", { name: /Spawn Restoration WO/i });
    await user.click(spawnButtons[0]);

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Concrete Curb/i }));
    await user.type(screen.getByLabelText(/Excavation cut size/i), "3m x 4m");
    await user.click(screen.getByRole("button", { name: /Create Restoration WO/i }));

    await waitFor(() => {
      expect(screen.getByRole("link", { name: /Open WO-2026-0088/i })).toHaveAttribute(
        "href",
        "/timmins/work-orders/WO-2026-0088",
      );
    });
  });
});
