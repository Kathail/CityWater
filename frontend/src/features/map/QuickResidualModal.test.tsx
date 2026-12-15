import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastHost } from "../../components/Toast";
import { clearToasts } from "../../lib/toast";
import { QuickResidualModal } from "./QuickResidualModal";

describe("QuickResidualModal", () => {
  beforeEach(() => {
    clearToasts();
  });

  afterEach(() => {
    clearToasts();
    vi.unstubAllGlobals();
  });

  it("warns inline when free chlorine is below 0.05 mg/L and submits reading to /api/v1/assets/<uid>/residuals", async () => {
    const user = userEvent.setup();
    const postedPayloads: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : (input as Request).url;
        if (url.startsWith("/api/v1/water-quality/readings")) {
          return new Response(JSON.stringify({ items: [], page: 1, page_size: 3, total: 0 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url === "/api/v1/assets/WAT-HYD-007/residuals" && init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          postedPayloads.push(body);
          return new Response(
            JSON.stringify({
              id: 55,
              asset_id: 7,
              asset_uid: "WAT-HYD-007",
              asset_class_code: "WAT_HYD",
              asset_address: "100 Cedar St",
              work_order_id: null,
              wo_number: null,
              recorded_by: 1,
              recorded_by_name: "J. Operator",
              sampled_at: "2026-12-15T16:00:00Z",
              free_chlorine_mg_l: "0.03",
              total_chlorine_mg_l: null,
              turbidity_ntu: "0.45",
              temperature_c: null,
              flush_duration_min: null,
              low_residual_flag: true,
              oro_reviewed_at: null,
              oro_reviewed_by: null,
              oro_reviewed_by_name: null,
              oro_notes: null,
              notes: "Dead-end hydrant flush",
              created_at: "2026-12-15T16:00:00Z",
              updated_at: "2026-12-15T16:00:00Z",
            }),
            { status: 201, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    );

    const onLogged = vi.fn();
    const onClose = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <QuickResidualModal
          open
          assetUid="WAT-HYD-007"
          assetAddress="100 Cedar St"
          onClose={onClose}
          onLogged={onLogged}
        />
        <ToastHost />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // Validation when empty
    await user.click(screen.getByRole("button", { name: /save residual/i }));
    expect(screen.getByText(/enter at least one measurement/i)).toBeInTheDocument();

    // Enter low free chlorine (< 0.05 mg/L) -> inline O. Reg. 170/03 warning
    await user.type(screen.getByLabelText(/free chlorine/i), "0.03");
    expect(screen.getByText(/low residual warning/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/turbidity/i), "0.45");
    await user.type(screen.getByLabelText(/field notes/i), "Dead-end hydrant flush");

    await user.click(screen.getByRole("button", { name: /save residual/i }));

    await waitFor(() => {
      expect(onLogged).toHaveBeenCalledTimes(1);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(postedPayloads[0]).toMatchObject({
      free_chlorine_mg_l: 0.03,
      turbidity_ntu: 0.45,
      notes: "Dead-end hydrant flush",
    });
    expect(screen.getByText(/flagged for ORO review/i)).toBeInTheDocument();
  });
});
