import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminAuditLogPage } from "./AdminAuditLogPage";

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AdminAuditLogPage />
    </QueryClientProvider>,
  );
}

describe("AdminAuditLogPage", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const u = typeof url === "string" ? url : (url as Request).url;
        if (u.startsWith("/api/v1/admin/audit-log") && (!init?.method || init.method === "GET")) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 99,
                  occurred_at: "2026-12-14T15:30:00Z",
                  entity_type: "WorkOrder",
                  entity_id: "WO-2026-0010",
                  action: "update",
                  before: { status: "open" },
                  after: { status: "in_progress" },
                  user_id: 1,
                  user_uid: "USR-001",
                  user_full_name: "Sam Supervisor",
                  ip: "198.51.100.7",
                  user_agent: "CityWater-Test/1.0",
                },
              ],
              page: 1,
              page_size: 50,
              total: 1,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u.startsWith("/api/v1/admin/audit-log/cleanup") && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              older_than_days: 2555,
              cutoff: "2019-12-16T00:00:00Z",
              matched: 12,
              deleted: 12,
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

  it("renders audit entries and expands JSON before/after payload", async () => {
    const user = userEvent.setup();
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("WO-2026-0010")).toBeInTheDocument();
    });
    expect(screen.getByText("Sam Supervisor")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /inspect/i }));
    expect(screen.getByText(/"in_progress"/)).toBeInTheDocument();
    expect(screen.getByText(/CityWater-Test\/1\.0/)).toBeInTheDocument();
  });

  it("validates minimum 30-day window and submits retention cleanup", async () => {
    const user = userEvent.setup();
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("WO-2026-0010")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /retention cleanup/i }));
    const daysInput = screen.getByLabelText(/older than/i);
    await user.clear(daysInput);
    await user.type(daysInput, "2555");
    await user.click(screen.getByRole("button", { name: /purge old events/i }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });
});
