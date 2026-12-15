import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssetDetailPage } from "./AssetDetailPage";

describe("AssetDetailPage", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        const u = typeof url === "string" ? url : (url as Request).url;
        if (u === "/api/v1/auth/me") {
          return new Response(
            JSON.stringify({
              user: {
                id: 1,
                user_uid: "USR-1",
                email: "admin@acme.io",
                full_name: "Admin",
                roles: [{ code: "admin", name: "Administrator" }],
              },
              tenant: {
                id: 1,
                slug: "acme",
                name: "Acme Water",
                settings: { units: "imperial" },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u === "/api/v1/assets/WAT-001") {
          return new Response(
            JSON.stringify({
              id: 10,
              asset_uid: "WAT-001",
              class_code: "WAT_MAIN",
              status: "active",
              material: "Ductile Iron",
              diameter_mm: 203,
              length_m: "100.0",
              depth_m: "2.0",
              manufacturer: "Mueller",
              model: "CL52",
              install_date: "2015-06-01",
              condition: 4,
              criticality: 5,
              notes: "Primary transmission feeder",
              address_cached: "400 Main St",
              geom: { type: "Point", coordinates: [-76.5, 39.3] },
              attrs: { pressure_zone: "High" },
              areas: [],
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u === "/api/v1/asset-classes") {
          return new Response(
            JSON.stringify([
              {
                code: "WAT_MAIN",
                domain: "water",
                name: "Water main",
                geometry_type: "LineString",
                attribute_schema: {
                  properties: {
                    pressure_zone: { type: "string", title: "Pressure zone" },
                  },
                },
                default_criticality: 4,
                icon: null,
                color: null,
                is_active: true,
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (
          u.startsWith("/api/v1/assets/WAT-001/history") ||
          u.startsWith("/api/v1/assets/WAT-001/connections")
        ) {
          return new Response(JSON.stringify({ items: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (
          u.startsWith("/api/v1/work-orders") ||
          u.startsWith("/api/v1/inspections") ||
          u.startsWith("/api/v1/service-requests")
        ) {
          return new Response(JSON.stringify({ items: [], page: 1, page_size: 5, total: 0 }), {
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

  it("renders asset details with imperial unit conversions and dynamic attributes", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [{ path: "/:slug/assets/:uid", element: <AssetDetailPage /> }],
      { initialEntries: ["/acme/assets/WAT-001"] },
    );
    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("WAT-001")).toBeInTheDocument();
    });
    expect(screen.getByText(/8 in \(203 mm\)/)).toBeInTheDocument();
    expect(screen.getByText("328.1 ft")).toBeInTheDocument();
    expect(screen.getByText("6.56 ft")).toBeInTheDocument();
    expect(screen.getByDisplayValue("High")).toBeInTheDocument();
  });
});
