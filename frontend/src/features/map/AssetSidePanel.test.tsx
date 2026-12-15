import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OroIsolationTraceResponse, SewerTraceResponse } from "../../lib/oroApi";
import { AssetSidePanel } from "./AssetSidePanel";

const SAMPLE_TRACE: OroIsolationTraceResponse = {
  mode: "spatial_fallback",
  radius_m: 150,
  truncated: false,
  target: {
    id: 1,
    asset_uid: "WAT-MAIN-01",
    class_code: "WAT_MAIN",
    status: "active",
    address_cached: null,
    condition: 4,
    criticality: 4,
    diameter_mm: 200,
    geometry: {
      type: "LineString",
      coordinates: [
        [-79.4, 43.65],
        [-79.399, 43.65],
      ],
    },
  },
  isolation_valves: [
    {
      id: 10,
      asset_uid: "VLV-001",
      class_code: "WAT_VLV",
      status: "active",
      address_cached: "100 King St",
      condition: 3,
      criticality: 3,
      diameter_mm: 200,
      distance_m: 42.3,
      geometry: { type: "Point", coordinates: [-79.4005, 43.65] },
    },
    {
      id: 11,
      asset_uid: "VLV-002",
      class_code: "WAT_VLV",
      status: "active",
      address_cached: null,
      condition: 3,
      criticality: 3,
      diameter_mm: 200,
      distance_m: 88.9,
      geometry: { type: "Point", coordinates: [-79.3985, 43.65] },
    },
  ],
  affected_hydrants: [
    {
      id: 20,
      asset_uid: "HYD-009",
      class_code: "WAT_HYD",
      status: "active",
      address_cached: null,
      condition: 3,
      criticality: 2,
      diameter_mm: null,
      distance_m: 31.2,
      geometry: { type: "Point", coordinates: [-79.3995, 43.6502] },
    },
  ],
  affected_mains: [],
  other_affected: [],
  impact: {
    estimated_people_affected: 44,
    buildings_affected: 12,
    units_affected: 16,
    out_of_service_hydrants: 1,
    critical_facility_count: 0,
  },
  summary: {
    valves_to_close: 2,
    affected_hydrants: 1,
    affected_mains: 0,
    other_affected: 0,
  },
};

const SAMPLE_SEWER_TRACE: SewerTraceResponse = {
  mode: "topology",
  radius_m: null,
  target: {
    id: 50,
    asset_uid: "SAN-MH-12",
    class_code: "SAN_MH",
    status: "active",
    address_cached: "Pine St S",
    condition: 3,
    criticality: 3,
    diameter_mm: 1200,
  },
  setup_manhole: {
    id: 51,
    asset_uid: "SAN-MH-13",
    class_code: "SAN_MH",
    status: "active",
    address_cached: "Pine St S & 2nd Ave",
    condition: 3,
    criticality: 3,
    diameter_mm: 1200,
    tie_notes: "3.0m E of west curb",
  },
  check_manhole: null,
  downstream_manholes: [],
  upstream_manholes: [],
  upstream_mains: [],
  upstream_surcharge_risk_homes: [],
  pacp_defects: [],
  summary: {
    has_setup_manhole: true,
    has_check_manhole: false,
    upstream_mains_count: 0,
    surcharge_risk_buildings: 0,
    surcharge_risk_units: 0,
    surcharge_risk_occupants: 0,
    critical_facility_count: 0,
    pacp_defect_count: 0,
  },
};

function renderPanel(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/acme/map"]}>
        <Routes>
          <Route path="/:slug/map" element={ui} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("AssetSidePanel smart action strip & ORO/Sewer panels", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not found", { status: 404 })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows 'Find valves to isolate' for water assets and triggers trace", async () => {
    const user = userEvent.setup();
    const onRunIsolation = vi.fn();
    renderPanel(
      <AssetSidePanel
        feature={{
          kind: "asset",
          asset_uid: "WAT-MAIN-01",
          class_code: "WAT_MAIN",
          domain: "water",
          status: "active",
          condition: 4,
        }}
        onClose={vi.fn()}
        onRunIsolation={onRunIsolation}
      />,
    );

    const btn = screen.getByRole("button", { name: /find valves to isolate/i });
    await user.click(btn);
    expect(onRunIsolation).toHaveBeenCalledWith("WAT-MAIN-01", 150);
  });

  it("renders ORO impact card, lets operator focus a valve, adjust radius, and dispatch isolation WO", async () => {
    const user = userEvent.setup();
    const onRunIsolation = vi.fn();
    const onFocusIsolationAsset = vi.fn();
    const onDispatchIsolation = vi.fn();
    const onClearIsolation = vi.fn();

    renderPanel(
      <AssetSidePanel
        feature={{
          kind: "asset",
          asset_uid: "WAT-MAIN-01",
          class_code: "WAT_MAIN",
          domain: "water",
          status: "active",
          condition: 4,
        }}
        onClose={vi.fn()}
        isolationTrace={SAMPLE_TRACE}
        isolationRadiusM={150}
        canCreateWo
        onRunIsolation={onRunIsolation}
        onClearIsolation={onClearIsolation}
        onFocusIsolationAsset={onFocusIsolationAsset}
        onDispatchIsolation={onDispatchIsolation}
      />,
    );

    expect(screen.getByTestId("oro-hero-people")).toHaveTextContent("44");
    expect(screen.getByText(/valves to close \(2\)/i)).toBeInTheDocument();
    expect(screen.getByText("VLV-001")).toBeInTheDocument();
    expect(screen.getByText("HYD-009")).toBeInTheDocument();

    // Clicking a valve focuses it on the map
    await user.click(screen.getByRole("button", { name: /VLV-001/i }));
    expect(onFocusIsolationAsset).toHaveBeenCalledWith(SAMPLE_TRACE.isolation_valves[0]);

    // Switching radius re-runs trace with new radius
    await user.click(screen.getByRole("button", { name: "300m" }));
    expect(onRunIsolation).toHaveBeenCalledWith("WAT-MAIN-01", 300);

    // One-click Dispatch Isolation WO
    await user.click(screen.getByRole("button", { name: /dispatch isolation wo/i }));
    expect(onDispatchIsolation).toHaveBeenCalledWith(SAMPLE_TRACE);

    // Clear isolation
    await user.click(screen.getByRole("button", { name: /^clear$/i }));
    expect(onClearIsolation).toHaveBeenCalledTimes(1);
  });

  it("shows Sewer Trace and Tie Notes on sewer manholes instead of water isolation", async () => {
    const user = userEvent.setup();
    const onRunSewerTrace = vi.fn();
    renderPanel(
      <AssetSidePanel
        feature={{
          kind: "asset",
          asset_uid: "SAN-MH-12",
          class_code: "SAN_MH",
          domain: "sewer",
          status: "active",
          condition: 3,
          tie_notes: "2.4m W of east curb",
        }}
        sewerTrace={SAMPLE_SEWER_TRACE}
        canCreateWo
        onClose={vi.fn()}
        onRunIsolation={vi.fn()}
        onRunSewerTrace={onRunSewerTrace}
      />,
    );

    expect(screen.queryByRole("button", { name: /find valves to isolate/i })).toBeNull();
    expect(screen.getByText("2.4m W of east curb")).toBeInTheDocument();
    expect(screen.getByText("SETUP MH")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /sewer trace/i }));
    expect(onRunSewerTrace).toHaveBeenCalledWith("SAN-MH-12");
  });

  it("renders a visible high-contrast SVG close button with 44px touch target on sewer mains", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderPanel(
      <AssetSidePanel
        feature={{
          kind: "asset",
          asset_uid: "SMAIN-00077",
          class_code: "SEW_MAIN",
          domain: "sewer",
          status: "active",
          condition: 3,
        }}
        onClose={onClose}
        onRunSewerTrace={vi.fn()}
      />,
    );

    const closeBtn = screen.getByRole("button", { name: "Close" });
    expect(closeBtn).toHaveClass("min-h-11", "min-w-11", "text-slate-300");
    expect(closeBtn.querySelector("svg")).not.toBeNull();
    expect(closeBtn.textContent).not.toContain("✕");

    await user.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
