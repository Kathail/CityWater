import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IsolationTraceModal, NetworkConnectivitySection } from "./NetworkConnectivitySection";

describe("NetworkConnectivitySection and IsolationTraceModal", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const u = typeof url === "string" ? url : (url as Request).url;
        if (u === "/api/v1/assets/MAIN-1/connections" && (!init?.method || init.method === "GET")) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 1,
                  direction: "outgoing",
                  link_type: "connected_to",
                  notes: null,
                  asset_uid: "VLV-10",
                  class_code: "WAT_VLV",
                  status: "active",
                  address_cached: "100 King St",
                  created_at: new Date().toISOString(),
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u === "/api/v1/assets/MAIN-1/connections" && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              id: 2,
              direction: "outgoing",
              link_type: "connected_to",
              notes: null,
              asset_uid: "HYD-5",
              class_code: "WAT_HYD",
              status: "active",
              address_cached: "102 King St",
              created_at: new Date().toISOString(),
            }),
            { status: 201, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u.startsWith("/api/v1/assets/MAIN-1/isolation")) {
          return new Response(
            JSON.stringify({
              mode: "topology",
              radius_m: null,
              target: {
                id: 1,
                asset_uid: "MAIN-1",
                class_code: "WAT_MAIN",
                status: "active",
                address_cached: "100 King St",
                condition: 3,
                criticality: 5,
                diameter_mm: 200,
              },
              isolation_valves: [
                {
                  id: 2,
                  asset_uid: "VLV-10",
                  class_code: "WAT_VLV",
                  status: "active",
                  address_cached: "100 King St",
                  condition: 4,
                  criticality: 4,
                  diameter_mm: 200,
                },
              ],
              affected_hydrants: [
                {
                  id: 3,
                  asset_uid: "HYD-5",
                  class_code: "WAT_HYD",
                  status: "active",
                  address_cached: "102 King St",
                  condition: 4,
                  criticality: 3,
                  diameter_mm: null,
                },
              ],
              affected_mains: [],
              other_affected: [],
              truncated: false,
              summary: {
                valves_to_close: 1,
                affected_hydrants: 1,
                affected_mains: 0,
                other_affected: 0,
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u === "/api/v1/wo-templates") {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists connections and links a new target asset", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <NetworkConnectivitySection assetUid="MAIN-1" encSlug="acme" canWrite canDelete />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("VLV-10")).toBeInTheDocument();
    });

    await user.type(screen.getByLabelText(/target asset uid/i), "HYD-5");
    await user.click(screen.getByRole("button", { name: /\+ connect/i }));
    await waitFor(() => {
      expect((screen.getByLabelText(/target asset uid/i) as HTMLInputElement).value).toBe("");
    });
  });

  it("displays valve isolation trace and opens prefilled emergency isolation WO dialog", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <IsolationTraceModal assetUid="MAIN-1" encSlug="acme" canWrite onClose={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Exact topology trace")).toBeInTheDocument();
    });
    expect(screen.getByText("VLV-10")).toBeInTheDocument();
    expect(screen.getByText("HYD-5")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /create emergency isolation wo/i }));
    await waitFor(() => {
      expect(screen.getByDisplayValue(/Emergency valve isolation — MAIN-1/)).toBeInTheDocument();
    });
  });
});
