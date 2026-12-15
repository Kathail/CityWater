import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminServiceAreasPage } from "./AdminServiceAreasPage";
import { parseServiceAreaGeoJson } from "./serviceAreaGeoJson";

const SAMPLE_POLYGON = {
  type: "Polygon",
  coordinates: [
    [
      [-79.45, 43.62],
      [-79.35, 43.62],
      [-79.35, 43.68],
      [-79.45, 43.68],
      [-79.45, 43.62],
    ],
  ],
};

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AdminServiceAreasPage />
    </QueryClientProvider>,
  );
}

describe("parseServiceAreaGeoJson", () => {
  it("unwraps Polygon, Feature, and FeatureCollection", () => {
    const direct = parseServiceAreaGeoJson(JSON.stringify(SAMPLE_POLYGON));
    expect(direct.geometry.type).toBe("Polygon");

    const feat = parseServiceAreaGeoJson(
      JSON.stringify({
        type: "Feature",
        properties: { code: "NORTH", name: "North District" },
        geometry: SAMPLE_POLYGON,
      }),
    );
    expect(feat.suggestedCode).toBe("NORTH");
    expect(feat.suggestedName).toBe("North District");

    const fc = parseServiceAreaGeoJson(
      JSON.stringify({
        type: "FeatureCollection",
        features: [
          { type: "Feature", properties: {}, geometry: SAMPLE_POLYGON },
          { type: "Feature", properties: {}, geometry: SAMPLE_POLYGON },
        ],
      }),
    );
    expect(fc.geometry.type).toBe("MultiPolygon");
  });

  it("rejects non-polygon or out-of-range coordinates", () => {
    expect(() =>
      parseServiceAreaGeoJson(JSON.stringify({ type: "Point", coordinates: [-79.4, 43.6] })),
    ).toThrow(/Unsupported GeoJSON type/);

    expect(() =>
      parseServiceAreaGeoJson(
        JSON.stringify({
          type: "Polygon",
          coordinates: [
            [
              [-200, 43],
              [-79, 43],
              [-79, 44],
              [-200, 43],
            ],
          ],
        }),
      ),
    ).toThrow(/WGS84/);
  });
});

describe("AdminServiceAreasPage", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const u = typeof url === "string" ? url : (url as Request).url;
        if (u.startsWith("/api/v1/service-areas") && (!init?.method || init.method === "GET")) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 1,
                  code: "NORTH_MAINT",
                  name: "North Maintenance District",
                  kind: "maintenance",
                  color: "#fbbf24",
                  parent_id: null,
                  geometry: SAMPLE_POLYGON,
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u === "/api/v1/service-areas" && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              id: 2,
              code: "SOUTH_WAT",
              name: "South Water Zone",
              kind: "maintenance",
              color: null,
              parent_id: null,
              geometry: SAMPLE_POLYGON,
            }),
            { status: 201, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders existing service areas and creates one using the rectangle helper", async () => {
    const user = userEvent.setup();
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("North Maintenance District")).toBeInTheDocument();
    });
    expect(screen.getByText("NORTH_MAINT")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /\+ add service area/i }));
    await user.type(screen.getByLabelText(/^code$/i), "SOUTH_WAT");
    await user.type(screen.getByLabelText(/^name$/i), "South Water Zone");
    await user.click(screen.getByRole("button", { name: /generate rectangle/i }));
    await user.click(screen.getByRole("button", { name: /^apply$/i }));
    await user.click(screen.getByRole("button", { name: /^create area$/i }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });
});
