import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BulkWorkOrderDialog } from "./BulkWorkOrderDialog";

describe("BulkWorkOrderDialog", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const u = typeof url === "string" ? url : (url as Request).url;
        if (u.startsWith("/api/v1/users")) {
          return new Response(
            JSON.stringify({
              items: [{ id: 5, full_name: "Casey Tech", employee_number: "105", is_active: true }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u === "/api/v1/crews") {
          return new Response(JSON.stringify([{ id: 3, name: "Water A" }]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (u === "/api/v1/work-orders/bulk" && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              updated: 2,
              failed: 0,
              results: [
                { wo_number: "WO-1", ok: true, status: "assigned", error: null },
                { wo_number: "WO-2", ok: true, status: "assigned", error: null },
              ],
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

  it("validates non-empty selection and submits bulk update payload", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <BulkWorkOrderDialog woNumbers={["WO-1", "WO-2"]} onClose={vi.fn()} onDone={onDone} />
      </QueryClientProvider>,
    );

    // Submitting with no fields selected shows validation alert.
    await user.click(screen.getByRole("button", { name: /apply to 2/i }));
    expect(screen.getByText(/select at least one field/i)).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByRole("option", { name: /Casey Tech/ })).toBeInTheDocument();
    });

    await user.selectOptions(screen.getByLabelText(/^assignee$/i), "5");
    await user.selectOptions(screen.getByLabelText(/^priority$/i), "high");
    await user.click(screen.getByRole("button", { name: /apply to 2/i }));

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
  });
});
