import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateWorkOrderDialog } from "./CreateWorkOrderDialog";

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="location">{loc.pathname}</div>;
}

describe("CreateWorkOrderDialog", () => {
  let addAssetsCalledWith: unknown = null;

  beforeEach(() => {
    addAssetsCalledWith = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const u = typeof url === "string" ? url : (url as Request).url;
        if (u === "/api/v1/wo-templates") {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (u === "/api/v1/work-orders" && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              id: 42,
              wo_number: "WO-2026-0099",
              title: "North hydrant route",
              type: "planned",
              category: "flushing",
              priority: "normal",
              status: "draft",
              assets: [],
            }),
            { status: 201, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u === "/api/v1/work-orders/WO-2026-0099/assets" && init?.method === "POST") {
          addAssetsCalledWith = JSON.parse(String(init.body));
          return new Response(
            JSON.stringify({
              id: 42,
              wo_number: "WO-2026-0099",
              title: "North hydrant route",
              type: "planned",
              category: "flushing",
              priority: "normal",
              status: "draft",
              assets: [],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("creates a route work order and attaches remaining spatial stops", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/acme/map"]}>
          <Routes>
            <Route
              path="/:slug/*"
              element={
                <>
                  <LocationEcho />
                  <CreateWorkOrderDialog
                    routeAssetUids={["HYD-1", "HYD-2", "HYD-3"]}
                    onClose={vi.fn()}
                  />
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText(/New route work order \(3 stops\)/i)).toBeInTheDocument();
    expect(screen.getByText(/HYD-1, HYD-2, HYD-3/)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/title/i), "North hydrant route");
    await user.click(screen.getByRole("button", { name: /^create$/i }));

    await waitFor(() => {
      expect(screen.getByTestId("location")).toHaveTextContent("/acme/work-orders/WO-2026-0099");
    });
    expect(addAssetsCalledWith).toEqual({
      asset_uids: ["HYD-2", "HYD-3"],
      role: "affected",
    });
  });
});
