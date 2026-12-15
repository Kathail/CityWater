import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MapPage } from "./MapPage";

const mapCtorMock = vi.fn();

vi.mock("maplibre-gl", () => ({
  default: {
    Map: function MockMap(...args: unknown[]) {
      return mapCtorMock(...args);
    },
    NavigationControl: vi.fn(),
    GeolocateControl: vi.fn(),
    ScaleControl: vi.fn(),
  },
}));

describe("MapPage WebGL fallback", () => {
  beforeEach(() => {
    mapCtorMock.mockImplementation(() => {
      throw new Error("Failed to initialize WebGL");
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : (input as Request).url;
        if (url.includes("/api/v1/auth/me")) {
          return new Response(
            JSON.stringify({
              user: {
                id: 1,
                user_uid: "u1",
                email: "admin@demo.citywater.io",
                full_name: "Demo Admin",
                phone: null,
                is_active: true,
                last_login_at: null,
                created_at: "",
                updated_at: "",
                roles: [{ code: "admin", name: "Administrator" }],
              },
              tenant: {
                id: 1,
                name: "City of Timmins (Demo)",
                slug: "demo",
                settings: {},
                created_at: "",
                updated_at: "",
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/v1/tile-layers")) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.includes("/api/v1/map/overlays")) {
          return new Response(
            JSON.stringify({
              service_areas: { type: "FeatureCollection", features: [] },
              open_wos: { type: "FeatureCollection", features: [] },
              active_srs: { type: "FeatureCollection", features: [] },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
  });

  afterEach(() => {
    mapCtorMock.mockReset();
    vi.unstubAllGlobals();
  });

  it("displays a centered high-contrast Map unavailable card with Retry, Browse Assets, and Work Orders actions", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/demo/map"]}>
          <Routes>
            <Route path="/:slug/map" element={<MapPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toBeInTheDocument();
    expect(alert).toHaveClass("min-h-[24rem]", "z-10");
    expect(screen.getByText(/map unavailable/i)).toBeInTheDocument();
    expect(screen.getByText(/interactive webgl map could not start/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /browse assets/i })).toHaveAttribute(
      "href",
      "/demo/assets",
    );
    expect(screen.getByRole("link", { name: /work orders/i })).toHaveAttribute(
      "href",
      "/demo/work-orders",
    );

    const callsBefore = mapCtorMock.mock.calls.length;
    await user.click(screen.getByRole("button", { name: /retry map/i }));
    await waitFor(() => {
      expect(mapCtorMock.mock.calls.length).toBeGreaterThan(callsBefore);
    });
  });
});
