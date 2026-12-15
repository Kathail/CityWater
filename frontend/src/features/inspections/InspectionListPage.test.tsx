import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InspectionListPage } from "./InspectionListPage";

describe("InspectionListPage", () => {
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
                email: "sup@acme.io",
                full_name: "Supervisor",
                roles: [{ code: "supervisor", name: "Supervisor" }],
              },
              tenant: { id: 1, slug: "acme", name: "Acme Water", settings: {} },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u.startsWith("/api/v1/inspections")) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  inspection_number: "INS-2026-0007",
                  kind: "hydrant_flow",
                  status: "approved",
                  asset_uid: "HYD-001",
                  work_order_number: "WO-2026-0001",
                  performed_at: "2026-12-10T14:00:00Z",
                  overall_condition: 4,
                  pass: true,
                },
              ],
              page: 1,
              page_size: 50,
              total: 1,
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

  it("renders inspection list with number, kind, and status", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/acme/inspections"]}>
          <Routes>
            <Route path="/:slug/inspections" element={<InspectionListPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("INS-2026-0007")).toBeInTheDocument();
    });
    expect(screen.getByText("HYD-001")).toBeInTheDocument();
    expect(screen.getByText("approved")).toBeInTheDocument();
  });
});
