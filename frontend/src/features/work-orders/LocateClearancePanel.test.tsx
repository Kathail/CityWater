import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type WorkOrderDetail } from "./api";
import { LocateClearancePanel } from "./LocateClearancePanel";

const BASE_WO: WorkOrderDetail = {
  id: 10,
  wo_number: "WO-2026-0010",
  type: "reactive",
  category: "main_break",
  priority: "high",
  status: "assigned",
  title: "Excavate main break",
  description: null,
  asset_uid: null,
  location: null,
  template_id: null,
  scheduled_for: null,
  due_by: null,
  started_at: null,
  completed_at: null,
  reported_by: null,
  assigned_to: null,
  assigned_to_name: null,
  assignee_full_name: null,
  assignee_employee_number: null,
  crew_id: null,
  resolution: null,
  attrs: {
    locate: {
      required: true,
      provider: "Ontario One Call",
      ticket_number: "ON1C-2026-999",
      status: "pending",
      expires_at: null,
      notes: null,
    },
  },
  task_definition_code: null,
  task_data: {},
  tasks: [],
  time_logs: [],
  materials: [],
  materials_total: null,
  attachments: [],
  assets: [],
  areas: [],
  created_at: "2026-12-15T10:00:00Z",
  updated_at: "2026-12-15T10:00:00Z",
};

describe("LocateClearancePanel", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows pending dig-blocked banner and submits locate clearance update", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ...BASE_WO,
          attrs: {
            locate: {
              required: true,
              provider: "Ontario One Call",
              ticket_number: "ON1C-2026-999",
              status: "cleared",
              expires_at: "2027-01-15T23:59:59Z",
              notes: "All clear",
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <LocateClearancePanel wo={BASE_WO} readOnly={false} />
      </QueryClientProvider>,
    );

    expect(screen.getByText(/Pending — dig blocked/i)).toBeInTheDocument();
    expect(screen.getByText(/Excavation gating active/i)).toBeInTheDocument();
    expect(screen.getByText("ON1C-2026-999")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Update locate/i }));
    await userEvent.selectOptions(screen.getByLabelText(/Clearance status/i), "cleared");
    await userEvent.click(screen.getByRole("button", { name: /Save locate status/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/api/v1/work-orders/WO-2026-0010/locate");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body)).status).toBe("cleared");
  });
});
