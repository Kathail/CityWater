import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastHost } from "../../components/Toast";
import { clearToasts } from "../../lib/toast";
import { HouseServicePanel } from "./HouseServicePanel";

describe("HouseServicePanel", () => {
  beforeEach(() => {
    clearToasts();
  });

  afterEach(() => {
    clearToasts();
    vi.unstubAllGlobals();
  });

  it("loads house water/sewer laterals, supports 1-click isolate/sewer trace, and edits tie notes with Undo toast", async () => {
    const user = userEvent.setup();
    let currentTieNotes: string | null = "3.0m S of N lot line";
    const patchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : (input as Request).url;
        if (url === "/api/v1/gis/addresses/42/services") {
          return new Response(
            JSON.stringify({
              address: {
                id: 42,
                loc_guid: "guid-42",
                civic_num: "220",
                full_address: "220 Algonquin Blvd E",
                community: "Timmins",
                postal_code: "P4N 1B3",
                occupancy_type: "residential",
                unit_count: 2,
                estimated_occupants: 5,
                critical_facility_tag: "daycare",
                geometry: { type: "Point", coordinates: [-81.33, 48.475] },
              },
              laterals: [
                {
                  id: 901,
                  address_id: 42,
                  service_type: "water",
                  main_asset_id: 10,
                  main_asset_uid: "WAT-MAIN-010",
                  material: "copper",
                  diameter_mm: 19,
                  tie_notes: currentTieNotes,
                  status: "active",
                  geometry: {
                    type: "LineString",
                    coordinates: [
                      [-81.33, 48.475],
                      [-81.3301, 48.475],
                    ],
                  },
                  shutoff_geometry: { type: "Point", coordinates: [-81.33005, 48.475] },
                  created_at: "2026-01-01T00:00:00Z",
                  updated_at: "2026-01-01T00:00:00Z",
                },
                {
                  id: 902,
                  address_id: 42,
                  service_type: "sewer",
                  main_asset_id: 20,
                  main_asset_uid: "SAN-MAIN-020",
                  material: "pvc",
                  diameter_mm: 100,
                  tie_notes: "Cleanout left of steps",
                  status: "active",
                  geometry: {
                    type: "LineString",
                    coordinates: [
                      [-81.33, 48.475],
                      [-81.3301, 48.4751],
                    ],
                  },
                  shutoff_geometry: null,
                  created_at: "2026-01-01T00:00:00Z",
                  updated_at: "2026-01-01T00:00:00Z",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url === "/api/v1/gis/laterals/901" && init?.method === "PATCH") {
          const body = JSON.parse(String(init.body)) as { tie_notes: string | null };
          patchCalls.push({ url, body });
          currentTieNotes = body.tie_notes;
          return new Response(
            JSON.stringify({
              id: 901,
              address_id: 42,
              service_type: "water",
              main_asset_id: 10,
              main_asset_uid: "WAT-MAIN-010",
              material: "copper",
              diameter_mm: 19,
              tie_notes: currentTieNotes,
              status: "active",
              geometry: {
                type: "LineString",
                coordinates: [
                  [-81.33, 48.475],
                  [-81.3301, 48.475],
                ],
              },
              shutoff_geometry: null,
              created_at: "2026-01-01T00:00:00Z",
              updated_at: "2026-01-01T00:00:00Z",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    );

    const onRunIsolation = vi.fn();
    const onRunSewerTrace = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <HouseServicePanel
          addressId={42}
          canEditTieNotes
          canCreateWo
          onClose={vi.fn()}
          onRunIsolation={onRunIsolation}
          onRunSewerTrace={onRunSewerTrace}
        />
        <ToastHost />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("220 Algonquin Blvd E")).toBeInTheDocument();
    });

    expect(screen.getByText("daycare")).toBeInTheDocument();
    expect(screen.getByText("3.0m S of N lot line")).toBeInTheDocument();

    // Smart action strip buttons
    await user.click(screen.getByRole("button", { name: /^isolate$/i }));
    expect(onRunIsolation).toHaveBeenCalledWith("WAT-MAIN-010");

    await user.click(screen.getByRole("button", { name: /sewer trace/i }));
    expect(onRunSewerTrace).toHaveBeenCalledWith("SAN-MAIN-020");

    // Edit Curb Stop tie notes and verify Undo toast reverts it
    const editButtons = screen.getAllByRole("button", { name: /^edit$/i });
    await user.click(editButtons[0]);

    const textarea = screen.getByLabelText(/curb stop tie notes/i);
    await user.clear(textarea);
    await user.type(textarea, "4.5m E of hydro pole #8");
    await user.click(screen.getByRole("button", { name: /save tie notes/i }));

    await waitFor(() => {
      expect(screen.getByText(/saved curb stop tie notes/i)).toBeInTheDocument();
    });
    expect(patchCalls[0].body).toEqual({ tie_notes: "4.5m E of hydro pole #8" });

    // Click Undo on toast
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => {
      expect(patchCalls).toHaveLength(2);
    });
    expect(patchCalls[1].body).toEqual({ tie_notes: "3.0m S of N lot line" });
  });
});
