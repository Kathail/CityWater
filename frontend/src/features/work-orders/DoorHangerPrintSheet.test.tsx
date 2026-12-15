import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkOrderDetail } from "./api";
import { DoorHangerPrintSheet } from "./DoorHangerPrintSheet";

const ISOLATION_WO: WorkOrderDetail = {
  id: 90,
  wo_number: "WO-2026-0090",
  type: "reactive",
  category: "main_break",
  priority: "emergency",
  status: "in_progress",
  title: "Emergency Isolation — Cedar St N",
  description: null,
  asset_uid: "WM-TIM-0090",
  location: null,
  template_id: null,
  scheduled_for: null,
  due_by: null,
  started_at: "2026-12-15T08:00:00Z",
  completed_at: null,
  reported_by: 1,
  assigned_to: 2,
  assigned_to_name: "Alex",
  assignee_full_name: "Alex",
  assignee_employee_number: "1001",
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
  created_at: "2026-12-15T08:00:00Z",
  updated_at: "2026-12-15T08:00:00Z",
};

describe("DoorHangerPrintSheet", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders valves with tie notes, critical facilities alert, numbered address checklist, and print/PDF controls", async () => {
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            wo_number: "WO-2026-0090",
            asset_uid: "WM-TIM-0090",
            isolated_block: "Cedar St N (200–240 Block)",
            district: "Timmins Central",
            generated_at: "2026-12-15T08:15:00Z",
            estimated_people_affected: 84,
            buildings_affected: 2,
            units_affected: 18,
            out_of_service_hydrants: ["HYD-TIM-014", "HYD-TIM-015"],
            valves_closed: [
              {
                asset_uid: "VLV-TIM-001",
                address: "Cedar St N & Second Ave",
                diameter_mm: 150,
                turns: 18,
                tie_notes: "3.2m E of NE curb catch basin, 1.8m N of stop sign",
              },
            ],
            critical_facilities: [
              {
                name: "Timmins Dialysis Clinic",
                address: "212 Cedar St N",
                tag: "DIALYSIS",
              },
            ],
            addresses: [
              {
                address: "210 Cedar St N",
                unit_count: 2,
                occupancy_type: "Residential",
                curb_stop_tie_notes: "1.4m W of driveway edge",
              },
              {
                address: "212 Cedar St N",
                unit_count: 1,
                occupancy_type: "Medical",
                critical_facility: true,
                critical_tag: "DIALYSIS",
                curb_stop_tie_notes: "2.0m S of main entrance",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={qc}>
        <DoorHangerPrintSheet wo={ISOLATION_WO} open onClose={() => {}} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Cedar St N (200–240 Block)")).toBeInTheDocument();
    });

    // Valves with tie notes
    expect(screen.getByText("VLV-TIM-001")).toBeInTheDocument();
    expect(
      screen.getByText("3.2m E of NE curb catch basin, 1.8m N of stop sign"),
    ).toBeInTheDocument();

    // Critical facility alert
    expect(screen.getByText("Timmins Dialysis Clinic")).toBeInTheDocument();
    expect(screen.getByText(/HYD-TIM-014, HYD-TIM-015/)).toBeInTheDocument();

    // Numbered civic address checklist + interactive toggle
    const checkbox = screen.getByLabelText("Door hanger delivered to 210 Cedar St N");
    await user.click(checkbox);
    expect(checkbox).toBeChecked();
    expect(screen.getByText(/Delivered: 1 \/ 2/)).toBeInTheDocument();

    // Server PDF & Print actions
    expect(
      screen.getByRole("link", { name: /Download server door-hanger PDF for WO-2026-0090/i }),
    ).toHaveAttribute("href", "/api/v1/work-orders/WO-2026-0090/door-hanger.pdf");
    expect(
      screen.getByRole("link", { name: /Download asset door-hanger PDF for WM-TIM-0090/i }),
    ).toHaveAttribute("href", "/api/v1/assets/WM-TIM-0090/door-hanger.pdf");

    await user.click(screen.getByRole("button", { name: /Print Truck Sheet/i }));
    expect(printSpy).toHaveBeenCalledTimes(1);
    printSpy.mockRestore();
  });
});
