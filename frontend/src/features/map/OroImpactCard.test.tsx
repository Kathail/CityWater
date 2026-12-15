import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { doorHangerPdfUrl, type OroIsolationTraceResponse } from "../../lib/oroApi";
import { OroImpactActionsProvider, OroImpactCard } from "./OroImpactCard";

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
      turns_to_close: 12,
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
      turns_to_close: 10,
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
      bagged: false,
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
      lat: 48.4758,
      lng: -81.3305,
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
      lat: 48.4759,
      lng: -81.3301,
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
  it("renders hero numeral, turns_to_close, critical facility alert, blast-radius delta, addresses, and dispatch + PDF + locate actions", async () => {
    const user = userEvent.setup();
    const onDispatch = vi.fn();
    const onFocusAsset = vi.fn();
    const onOpenLocate = vi.fn();

    render(
      <MemoryRouter>
        <OroImpactCard
          trace={FULL_ORO_TRACE}
          radiusM={150}
          canCreateWo
          encodedSlug="timmins"
          onDispatchIsolation={onDispatch}
          onFocusAsset={onFocusAsset}
          onOpenLocate={onOpenLocate}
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

    // Turns to close, tie notes on valve to close & curb stop on address
    expect(screen.getByText("(12 turns)")).toBeInTheDocument();
    expect(screen.getByText("(10 turns)")).toBeInTheDocument();
    expect(screen.getByText(/3\.2m N of hydro pole #14/i)).toBeInTheDocument();
    expect(screen.getByText(/CS: 2\.1m E of front steps/i)).toBeInTheDocument();

    // Focus valve
    await user.click(screen.getByRole("button", { name: /WAT-VLV-101/i }));
    expect(onFocusAsset).toHaveBeenCalledWith(FULL_ORO_TRACE.isolation_valves[0]);

    // 1-click Dispatch Isolation WO
    await user.click(screen.getByRole("button", { name: /dispatch isolation wo/i }));
    expect(onDispatch).toHaveBeenCalledWith(FULL_ORO_TRACE);

    // Door-Hanger PDF link
    const pdfLink = screen.getByRole("link", { name: /door-hanger pdf/i });
    expect(pdfLink).toHaveAttribute(
      "href",
      expect.stringContaining("/api/v1/assets/WAT-MAIN-300/door-hanger.pdf"),
    );

    // Locate Packet action
    await user.click(screen.getByRole("button", { name: /locate packet/i }));
    expect(onOpenLocate).toHaveBeenCalledTimes(1);
  });

  it("supports 1-tap Seized? Bypass and Restore toggle and carries bypass_valve_ids into Door-Hanger PDF", async () => {
    const user = userEvent.setup();
    const onToggleBypassValve = vi.fn();

    render(
      <MemoryRouter>
        <OroImpactCard
          trace={FULL_ORO_TRACE}
          radiusM={150}
          bypassedValveIds={[12]}
          onToggleBypassValve={onToggleBypassValve}
        />
      </MemoryRouter>,
    );

    // Each operable valve exposes a Seized? Bypass button
    const bypassButtons = screen.getAllByRole("button", { name: /seized\? bypass/i });
    expect(bypassButtons).toHaveLength(2);
    await user.click(bypassButtons[0]);
    expect(onToggleBypassValve).toHaveBeenCalledWith(10);

    // Manually bypassed valve in skipped_valves exposes a Restore button
    const restoreBtn = screen.getByRole("button", { name: /restore/i });
    await user.click(restoreBtn);
    expect(onToggleBypassValve).toHaveBeenCalledWith(12);

    // Door-Hanger PDF link serializes bypass_valve_ids
    const pdfLink = screen.getByRole("link", { name: /door-hanger pdf/i });
    expect(pdfLink).toHaveAttribute("href", expect.stringContaining("bypass_valve_ids=12"));

    // Multi-id helper serialization check
    expect(
      doorHangerPdfUrl("WAT-MAIN-300", {
        spatial_fallback: false,
        radius_m: 150,
        bypass_valve_ids: [10, 12],
      }),
    ).toContain("bypass_valve_ids=10,12");
  });

  it("supports 1-tap Bag OOS hydrant button, quick strip Bag action, and Bagged OOS pill", async () => {
    const user = userEvent.setup();
    const onBagHydrant = vi.fn();

    const { rerender } = render(
      <MemoryRouter>
        <OroImpactCard trace={FULL_ORO_TRACE} radiusM={150} onBagHydrant={onBagHydrant} />
      </MemoryRouter>,
    );

    // Row-level Bag OOS button
    await user.click(screen.getByRole("button", { name: /^bag oos$/i }));
    expect(onBagHydrant).toHaveBeenCalledWith(FULL_ORO_TRACE.affected_hydrants[0]);

    // 1-tap strip quick Bag {HYD-UID} button
    await user.click(screen.getByRole("button", { name: /bag wat-hyd-044/i }));
    expect(onBagHydrant).toHaveBeenCalledTimes(2);

    // Once bagged via baggedHydrantUids, shows Bagged OOS pill and hides Bag buttons
    rerender(
      <MemoryRouter>
        <OroImpactCard
          trace={FULL_ORO_TRACE}
          radiusM={150}
          baggedHydrantUids={["WAT-HYD-044"]}
          onBagHydrant={onBagHydrant}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/bagged oos/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^bag oos$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /bag wat-hyd-044/i })).not.toBeInTheDocument();
  });

  it("renders Bag all OOS (N) when multiple unbagged hydrants are affected and reads actions from OroImpactActionsProvider", async () => {
    const user = userEvent.setup();
    const onBagHydrant = vi.fn();
    const onToggleBypassValve = vi.fn();

    const multiHydrantTrace: OroIsolationTraceResponse = {
      ...FULL_ORO_TRACE,
      affected_hydrants: [
        FULL_ORO_TRACE.affected_hydrants[0],
        {
          id: 21,
          asset_uid: "WAT-HYD-045",
          class_code: "WAT_HYD",
          status: "active",
          address_cached: "240 Algonquin Blvd E",
          condition: 3,
          criticality: 3,
          diameter_mm: null,
          bagged: false,
        },
      ],
    };

    render(
      <MemoryRouter>
        <OroImpactActionsProvider
          value={{
            bypassedValveIds: [12],
            onToggleBypassValve,
            onBagHydrant,
          }}
        >
          <OroImpactCard trace={multiHydrantTrace} radiusM={150} />
        </OroImpactActionsProvider>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("button", { name: /bag all oos \(2\)/i }));
    expect(onBagHydrant).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("link", { name: /door-hanger pdf/i })).toHaveAttribute(
      "href",
      expect.stringContaining("bypass_valve_ids=12"),
    );
  });
});
