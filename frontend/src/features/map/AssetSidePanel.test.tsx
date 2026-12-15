import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { IsolationTraceResponse } from "../assets/api";
import { AssetSidePanel } from "./AssetSidePanel";

const SAMPLE_TRACE: IsolationTraceResponse = {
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
  summary: {
    valves_to_close: 2,
    affected_hydrants: 1,
    affected_mains: 0,
    other_affected: 0,
  },
};

function renderPanel(ui: React.ReactElement) {
  return render(
    <MemoryRouter initialEntries={["/acme/map"]}>
      <Routes>
        <Route path="/:slug/map" element={ui} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("AssetSidePanel valve isolation", () => {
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

  it("renders traced valves, lets operator focus a valve, adjust radius, and create emergency WO", async () => {
    const user = userEvent.setup();
    const onRunIsolation = vi.fn();
    const onFocusIsolationAsset = vi.fn();
    const onCreateIsolationWo = vi.fn();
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
        onCreateIsolationWo={onCreateIsolationWo}
      />,
    );

    expect(screen.getByText(/valves to close \(2\)/i)).toBeInTheDocument();
    expect(screen.getByText("VLV-001")).toBeInTheDocument();
    expect(screen.getByText("HYD-009")).toBeInTheDocument();

    // Clicking a valve focuses it on the map
    await user.click(screen.getByRole("button", { name: /VLV-001/i }));
    expect(onFocusIsolationAsset).toHaveBeenCalledWith(SAMPLE_TRACE.isolation_valves[0]);

    // Switching radius re-runs trace with new radius
    await user.click(screen.getByRole("button", { name: "300m" }));
    expect(onRunIsolation).toHaveBeenCalledWith("WAT-MAIN-01", 300);

    // One-click emergency shutoff WO
    await user.click(screen.getByRole("button", { name: /create emergency shutoff wo/i }));
    expect(onCreateIsolationWo).toHaveBeenCalledWith(SAMPLE_TRACE);

    // Clear isolation
    await user.click(screen.getByRole("button", { name: /^clear$/i }));
    expect(onClearIsolation).toHaveBeenCalledTimes(1);
  });

  it("does not show water valve isolation controls on sewer assets", () => {
    renderPanel(
      <AssetSidePanel
        feature={{
          kind: "asset",
          asset_uid: "SAN-MH-12",
          class_code: "SAN_MH",
          domain: "sewer",
          status: "active",
          condition: 3,
        }}
        onClose={vi.fn()}
        onRunIsolation={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: /find valves to isolate/i })).toBeNull();
  });
});
