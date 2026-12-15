import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "./CommandPalette";

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="location">{loc.pathname}</div>;
}

function renderPalette(props?: {
  open?: boolean;
  onClose?: () => void;
  isAdmin?: boolean;
  canPlan?: boolean;
  canViewReports?: boolean;
}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = props?.onClose ?? vi.fn();
  return {
    onClose,
    ...render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/acme/"]}>
          <Routes>
            <Route
              path="*"
              element={
                <>
                  <LocationEcho />
                  <CommandPalette
                    open={props?.open ?? true}
                    onClose={onClose}
                    encodedSlug="acme"
                    isAdmin={props?.isAdmin ?? true}
                    canPlan={props?.canPlan ?? true}
                    canViewReports={props?.canViewReports ?? true}
                  />
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

describe("CommandPalette", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        const u = typeof url === "string" ? url : (url as Request).url;
        if (u.startsWith("/api/v1/search")) {
          return new Response(
            JSON.stringify({
              query: "Maple",
              assets: [
                {
                  asset_uid: "HYD-101",
                  class_code: "WAT_HYD",
                  status: "active",
                  address_cached: "101 Maple Ave",
                },
              ],
              work_orders: [
                {
                  wo_number: "WO-2026-0042",
                  title: "Maple main break",
                  status: "in_progress",
                  priority: "emergency",
                  category: "main_break",
                  asset_uid: "HYD-101",
                },
              ],
              service_requests: [],
              inspections: [],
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

  it("shows quick navigation and hides admin routes for non-admins", () => {
    renderPalette({ isAdmin: false, canPlan: false, canViewReports: false });
    expect(screen.getByText("Dashboard")).toBeInTheDocument();
    expect(screen.queryByText(/Admin · Audit log/)).not.toBeInTheDocument();
    expect(screen.queryByText("Reports")).not.toBeInTheDocument();
  });

  it("queries /api/v1/search and navigates on selection", async () => {
    const user = userEvent.setup();
    const { onClose } = renderPalette();

    const input = screen.getByRole("combobox");
    await user.type(input, "Maple");

    await waitFor(() => {
      expect(screen.getByText("HYD-101")).toBeInTheDocument();
      expect(screen.getByText("WO-2026-0042")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("option", { name: /WO-2026-0042/i }));
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByTestId("location")).toHaveTextContent("/acme/work-orders/WO-2026-0042");
  });
});
