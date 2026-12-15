import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MapPreview } from "./MapPreview";

const mapCtorMock = vi.fn();

vi.mock("maplibre-gl", () => ({
  default: {
    Map: function MockMap(...args: unknown[]) {
      return mapCtorMock(...args);
    },
  },
}));

function makeFakeMap() {
  return {
    touchZoomRotate: { disable: vi.fn() },
    on: vi.fn(),
    off: vi.fn(),
    once: vi.fn(),
    remove: vi.fn(),
    resize: vi.fn(),
    isStyleLoaded: vi.fn(() => false),
    getSource: vi.fn(),
    getLayer: vi.fn(),
    getCanvas: vi.fn(() => ({ style: {} })),
  };
}

function makeOverlaysPayload(areaCount: number) {
  return {
    service_areas: {
      type: "FeatureCollection",
      features: Array.from({ length: areaCount }, (_, i) => ({
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [-81.35, 48.47],
              [-81.34, 48.47],
              [-81.34, 48.48],
              [-81.35, 48.48],
              [-81.35, 48.47],
            ],
          ],
        },
        properties: {
          id: i + 1,
          code: `ZONE-${i + 1}`,
          name: `Zone ${i + 1}`,
          area_kind: "maintenance",
          color: "#67e8f9",
        },
      })),
    },
    open_wos: { type: "FeatureCollection", features: [] },
    active_srs: { type: "FeatureCollection", features: [] },
  };
}

function renderPreview() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <MapPreview slug="demo" tab="supervisor" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("MapPreview", () => {
  afterEach(() => {
    mapCtorMock.mockReset();
    vi.unstubAllGlobals();
  });

  it("renders multi-zone caption cleanly with an SVG legend swatch and no ellipsis placeholder", async () => {
    mapCtorMock.mockImplementation(() => makeFakeMap());
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(makeOverlaysPayload(24)), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    renderPreview();

    const zoneText = await screen.findByText("24 service zones");
    expect(zoneText).toBeInTheDocument();
    const badge = zoneText.parentElement;
    expect(badge?.textContent).toBe("24 service zones");
    expect(badge?.querySelector("svg")).not.toBeNull();
  });

  it("renders a visible centered Map unavailable fallback card with navigation links when WebGL init fails", async () => {
    mapCtorMock.mockImplementation(() => {
      throw new Error("Failed to initialize WebGL");
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(makeOverlaysPayload(24)), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    renderPreview();

    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeInTheDocument();
    });
    expect(screen.getByText(/map unavailable/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^retry$/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /browse assets/i })).toHaveAttribute(
      "href",
      "/demo/assets",
    );
    expect(screen.getByRole("link", { name: /work orders/i })).toHaveAttribute(
      "href",
      "/demo/work-orders",
    );
  });
});
