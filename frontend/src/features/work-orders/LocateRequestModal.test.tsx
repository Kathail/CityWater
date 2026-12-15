import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkOrderDetail } from "./api";
import { LocateRequestModal } from "./LocateRequestModal";

const BASE_WO: WorkOrderDetail = {
  id: 55,
  wo_number: "WO-2026-0055",
  type: "reactive",
  category: "main_break",
  priority: "emergency",
  status: "open",
  title: "Excavate broken watermain",
  description: "150mm main break near curb",
  asset_uid: "WM-TIM-0055",
  location: { type: "Point", coordinates: [-81.3305, 48.4758] },
  template_id: null,
  scheduled_for: null,
  due_by: null,
  started_at: null,
  completed_at: null,
  reported_by: 1,
  assigned_to: null,
  assigned_to_name: null,
  assignee_full_name: null,
  assignee_employee_number: null,
  crew_id: null,
  resolution: null,
  attrs: {},
  task_definition_code: null,
  task_data: {},
  tasks: [],
  time_logs: [],
  materials: [],
  materials_total: null,
  attachments: [],
  assets: [],
  areas: [{ id: 1, code: "TC", name: "Timmins Central", kind: "maintenance", color: null }],
  created_at: "2026-12-15T10:00:00Z",
  updated_at: "2026-12-15T10:00:00Z",
};

describe("LocateRequestModal", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("loads auto-filled Ontario One Call details, copies plain text, exposes PDF link, and links to 811 gate", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = typeof url === "string" ? url : (url as Request).url;
      if (u.includes("/locate-request?format=json")) {
        return new Response(
          JSON.stringify({
            wo_number: "WO-2026-0055",
            provider: "Ontario One Call",
            urgency: "EMERGENCY",
            address: "220 Algonquin Blvd E",
            cross_street: "Cedar St N",
            district: "Timmins Central",
            asset_uid: "WM-TIM-0055",
            coordinates: { lat: 48.4758, lon: -81.3305 },
            work_description: "Emergency watermain excavation",
            plain_text: "ONTARIO ONE CALL TICKET SUMMARY\n220 Algonquin Blvd E",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.endsWith("/locate-request") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            wo_number: "WO-2026-0055",
            status: "pending",
            ticket_number: "ON1C-2026-4411",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);

    render(
      <QueryClientProvider client={qc}>
        <LocateRequestModal wo={BASE_WO} open onClose={() => {}} readOnly={false} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("220 Algonquin Blvd E")).toBeInTheDocument();
    });
    expect(screen.getByText(/ONTARIO ONE CALL TICKET SUMMARY/)).toBeInTheDocument();

    // Download PDF anchor
    const pdfLink = screen.getByRole("link", {
      name: /Download locate request PDF for WO-2026-0055/i,
    });
    expect(pdfLink).toHaveAttribute(
      "href",
      "/api/v1/work-orders/WO-2026-0055/locate-request?format=pdf",
    );

    // Copy Plain Text
    await user.click(screen.getByRole("button", { name: /Copy Plain Text/i }));
    expect(writeText).toHaveBeenCalledWith("ONTARIO ONE CALL TICKET SUMMARY\n220 Algonquin Blvd E");
    expect(screen.getByRole("button", { name: /Copied!/i })).toBeInTheDocument();

    // Save & Link to 811 Clearance Gate
    await user.type(screen.getByLabelText(/Ticket #/i), "ON1C-2026-4411");
    await user.click(screen.getByRole("button", { name: /Save & Link to 811 Clearance Gate/i }));

    await waitFor(() => {
      expect(screen.getByText(/Linked to 811 Gate/i)).toBeInTheDocument();
    });
    const postCall = fetchMock.mock.calls.find(
      ([u, init]) => String(u).endsWith("/locate-request") && init?.method === "POST",
    );
    expect(postCall).toBeDefined();
    expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
      provider: "Ontario One Call",
      ticket_number: "ON1C-2026-4411",
    });
  });
});
