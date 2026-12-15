import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { SewerTraceResponse } from "../../lib/oroApi";
import { SewerTracePanel } from "./SewerTracePanel";

const SAMPLE_SEWER_TRACE: SewerTraceResponse = {
  mode: "topology",
  radius_m: null,
  target: {
    id: 100,
    asset_uid: "SAN-MAIN-404",
    class_code: "SAN_MAIN",
    status: "active",
    address_cached: "Pine St S",
    condition: 4,
    criticality: 4,
    diameter_mm: 250,
  },
  setup_manhole: {
    id: 101,
    asset_uid: "SAN-MH-012",
    class_code: "SAN_MH",
    status: "active",
    address_cached: "Pine St S & 2nd Ave",
    condition: 3,
    criticality: 3,
    diameter_mm: 1200,
    tie_notes: "Centerline Pine St, 4.1m S of stop bar",
  },
  check_manhole: {
    id: 102,
    asset_uid: "SAN-MH-011",
    class_code: "SAN_MH",
    status: "active",
    address_cached: "Pine St S & 3rd Ave",
    condition: 3,
    criticality: 3,
    diameter_mm: 1200,
    tie_notes: "1.8m E of west curb, under snow bank",
  },
  downstream_manholes: [],
  upstream_manholes: [],
  upstream_mains: [],
  upstream_surcharge_risk_homes: [
    {
      address_id: 701,
      civic_number: "114",
      street_name: "Pine St S",
      full_address: "114 Pine St S",
      occupancy_type: "residential",
      unit_count: 1,
      estimated_occupants: 3,
      is_critical_facility: false,
      critical_facility_type: null,
      cleanout_tie_notes: "Cleanout 1.5m S of front porch",
    },
  ],
  pacp_defects: [
    {
      inspection_number: "INS-2026-0088",
      asset_id: 100,
      asset_uid: "SAN-MAIN-404",
      inspected_at: "2026-05-10T14:00:00Z",
      status: "approved",
      overall_condition: 4,
      structural_rating: 4,
      om_rating: 3,
      defect_count: 1,
      defects: [
        {
          code: "RMJ",
          distance_m: 18.4,
          severity: 4,
          clock_from: 10,
          clock_to: 2,
          remarks: "Heavy root intrusion at joint",
        },
      ],
      notes: null,
    },
  ],
  summary: {
    has_setup_manhole: true,
    has_check_manhole: true,
    upstream_mains_count: 1,
    surcharge_risk_buildings: 1,
    surcharge_risk_units: 1,
    surcharge_risk_occupants: 3,
    critical_facility_count: 0,
    pacp_defect_count: 1,
  },
};

describe("SewerTracePanel", () => {
  it("displays SETUP MH and CHECK MH with tie notes, upstream risk homes, PACP defects, and 1-click Vac Truck Dispatch", async () => {
    const user = userEvent.setup();
    const onFocusAsset = vi.fn();
    const onDispatchVac = vi.fn();

    render(
      <MemoryRouter>
        <SewerTracePanel
          trace={SAMPLE_SEWER_TRACE}
          canCreateWo
          encodedSlug="timmins"
          onFocusAsset={onFocusAsset}
          onDispatchVacTruck={onDispatchVac}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("SETUP MH")).toBeInTheDocument();
    expect(screen.getByText("CHECK MH")).toBeInTheDocument();
    expect(screen.getByText("Centerline Pine St, 4.1m S of stop bar")).toBeInTheDocument();
    expect(screen.getByText("1.8m E of west curb, under snow bank")).toBeInTheDocument();
    expect(screen.getByText("114 Pine St S")).toBeInTheDocument();
    expect(screen.getByText(/CO: Cleanout 1\.5m S of front porch/i)).toBeInTheDocument();
    expect(screen.getByText(/RMJ @ 18\.4m/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "SAN-MH-012" }));
    expect(onFocusAsset).toHaveBeenCalledWith(SAMPLE_SEWER_TRACE.setup_manhole);

    await user.click(screen.getByRole("button", { name: /dispatch vac truck/i }));
    expect(onDispatchVac).toHaveBeenCalledWith(SAMPLE_SEWER_TRACE);
  });
});
