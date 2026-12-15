import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { OroIsolationTraceResponse } from "../../lib/oroApi";
import { OroImpactCard } from "./OroImpactCard";

const FULL_ORO_TRACE: OroIsolationTraceResponse = {
  mode: "topology",
  radius_m: null,
  truncated: false,
  target: {
    id: 1,
    asset_uid: "WAT-MAIN-300",
    class_code: "WAT_MAIN",
    status: "active",
    address_cached: "Third Ave & Cedar St",
    condition: 4,
    criticality: 4,
    diameter_mm: 200,
  },
  isolation_valves: [
    {
      id: 10,
      asset_uid: "WAT-VLV-101",
      class_code: "WAT_VLV",
      status: "active",
      address_cached: "220 Algonquin Blvd E",
      condition: 3,
      criticality: 3,
      diameter_mm: 200,
      tie_notes: "3.2m N of hydro pole #14, 1.4m W of curb",
    },
    {
      id: 11,
      asset_uid: "WAT-VLV-102",
      class_code: "WAT_VLV",
      status: "active",
      address_cached: "180 Cedar St N",
      condition: 3,
      criticality: 3,
      diameter_mm: 200,
    },
  ],
  skipped_valves: [
    {
      id: 12,
      asset_uid: "WAT-VLV-099",
      class_code: "WAT_VLV",
      status: "seized",
      address_cached: "200 Algonquin Blvd E",
      condition: 5,
      criticality: 4,
      diameter_mm: 200,
      operable: false,
      inoperable_reason: "status:seized",
    },
  ],
  affected_hydrants: [
    {
      id: 20,
      asset_uid: "WAT-HYD-044",
      class_code: "WAT_HYD",
      status: "active",
      address_cached: "215 Algonquin Blvd E",
      condition: 3,
      criticality: 3,
      diameter_mm: null,
    },
  ],
  affected_mains: [
    {
      id: 1,
      asset_uid: "WAT-MAIN-300",
      class_code: "WAT_MAIN",
      status: "active",
      address_cached: "Algonquin Blvd E",
      condition: 4,
      criticality: 4,
      diameter_mm: 200,
    },
  ],
  other_affected: [],
  affected_addresses: [
    {
      address_id: 501,
      civic_number: "205",
      street_name: "Algonquin Blvd E",
      full_address: "205 Algonquin Blvd E",
      occupancy_type: "commercial",
      unit_count: 12,
      estimated_occupants: 85,
      is_critical_facility: true,
      critical_facility_type: "clinic",
      curb_stop_tie_notes: "2.1m E of front steps",
    },
    {
      address_id: 502,
      civic_number: "211",
      street_name: "Algonquin Blvd E",
      full_address: "211 Algonquin Blvd E",
      occupancy_type: "residential",
      unit_count: 2,
      estimated_occupants: 5,
      is_critical_facility: false,
      critical_facility_type: null,
    },
  ],
  critical_facilities: [
    {
      address_id: 501,
      civic_number: "205",
      street_name: "Algonquin Blvd E",
      full_address: "205 Algonquin Blvd E",
      occupancy_type: "commercial",
      unit_count: 12,
      estimated_occupants: 85,
      is_critical_facility: true,
      critical_facility_type: "clinic",
      alert: "Critical facility impacted (clinic): 205 Algonquin Blvd E (~85 occupants)",
    },
  ],
  impact: {
    estimated_people_affected: 90,
    buildings_affected: 2,
    units_affected: 14,
    out_of_service_hydrants: 1,
    critical_facility_count: 1,
    blast_radius_delta: {
      triggered: true,
      skipped_valve_count: 1,
      extra_valves_to_close: 1,
      extra_mains: 1,
      extra_hydrants: 1,
      extra_buildings: 1,
      extra_units: 12,
      extra_occupants: 85,
    },
  },
  summary: {
    valves_to_close: 2,
    skipped_valves: 1,
    affected_hydrants: 1,
    affected_mains: 1,
    other_affected: 0,
    buildings_affected: 2,
    units_affected: 14,
    estimated_people_affected: 90,
    critical_facilities: 1,
  },
};

describe("OroImpactCard", () => {
  it("renders single Instrument Serif hero numeral, critical facility alert, blast-radius delta, addresses, and dispatch + PDF actions", async () => {
    const user = userEvent.setup();
    const onDispatch = vi.fn();
    const onFocusAsset = vi.fn();

    render(
      <MemoryRouter>
        <OroImpactCard
          trace={FULL_ORO_TRACE}
          radiusM={150}
          canCreateWo
          encodedSlug="timmins"
          onDispatchIsolation={onDispatch}
          onFocusAsset={onFocusAsset}
        />
      </MemoryRouter>,
    );

    // Single Instrument Serif hero numeral
    const hero = screen.getByTestId("oro-hero-people");
    expect(hero).toHaveTextContent("90");
    expect(hero.className).toContain("font-display");

    // Critical facility alert
    expect(screen.getByText(/critical facility alert \(1\)/i)).toBeInTheDocument();
    expect(screen.getAllByText(/205 Algonquin Blvd E/).length).toBeGreaterThanOrEqual(1);

    // Blast radius delta for skipped seized valve
    expect(screen.getByText(/1 seized valve bypassed/i)).toBeInTheDocument();
    expect(screen.getByText(/\+85 people/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "WAT-VLV-099" })).toBeInTheDocument();

    // Tie notes on valve to close & curb stop on address
    expect(screen.getByText(/3\.2m N of hydro pole #14/i)).toBeInTheDocument();
    expect(screen.getByText(/CS: 2\.1m E of front steps/i)).toBeInTheDocument();

    // Focus valve
    await user.click(screen.getByRole("button", { name: /WAT-VLV-101/i }));
    expect(onFocusAsset).toHaveBeenCalledWith(FULL_ORO_TRACE.isolation_valves[0]);

    // 1-click Dispatch Isolation WO
    await user.click(screen.getByRole("button", { name: /dispatch isolation wo/i }));
    expect(onDispatch).toHaveBeenCalledWith(FULL_ORO_TRACE);

    // Printable Door-Hanger PDF link
    const pdfLink = screen.getByRole("link", { name: /printable door-hanger pdf/i });
    expect(pdfLink).toHaveAttribute(
      "href",
      expect.stringContaining("/api/v1/reports/door-hanger?asset_uid=WAT-MAIN-300&format=pdf"),
    );
  });
});
