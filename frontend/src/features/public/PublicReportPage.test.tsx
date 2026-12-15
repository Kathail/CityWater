import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicReportPage } from "./PublicReportPage";

function renderPortal(path = "/acme/report") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/:slug/report" element={<PublicReportPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("PublicReportPage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("submits a resident report and tracks ticket status", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/v1/public/acme/info")) {
        return new Response(
          JSON.stringify({
            slug: "acme",
            name: "Acme Municipal Water",
            categories: [
              { code: "no_water", label: "No water / main break", domain: "water" },
              { code: "flooding", label: "Street flooding", domain: "storm" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/v1/public/acme/requests") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            sr_number: "SR-2026-0042",
            category: "no_water",
            domain: "water",
            status: "new",
            reported_at: "2026-12-15T10:00:00Z",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/v1/public/acme/requests/SR-2026-0042")) {
        return new Response(
          JSON.stringify({
            sr_number: "SR-2026-0042",
            category: "no_water",
            domain: "water",
            status: "dispatched",
            reported_at: "2026-12-15T10:00:00Z",
            updated_at: "2026-12-15T10:15:00Z",
            closed_at: null,
            closure_reason: null,
            work_order_status: "in_progress",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderPortal();

    await waitFor(() => {
      expect(screen.getByText("Acme Municipal Water")).toBeInTheDocument();
    });

    await userEvent.type(
      screen.getByLabelText(/Description/i),
      "Water main bubbling onto King St curb",
    );
    await userEvent.type(screen.getByLabelText(/Street address/i), "120 King St");
    await userEvent.click(screen.getByRole("button", { name: /Submit report/i }));

    await waitFor(() => {
      expect(screen.getByText("SR-2026-0042")).toBeInTheDocument();
    });

    await userEvent.click(screen.getByRole("button", { name: /Track this ticket/i }));
    await waitFor(() => {
      expect(screen.getByText(/^dispatched$/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/in progress/i)).toBeInTheDocument();
  });
});
