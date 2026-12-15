import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MaterialPreset } from "../../lib/fieldOpsApi";
import { FieldModeProvider } from "./FieldModeContext";
import { QuickCloseoutBar } from "./QuickCloseoutBar";

const PRESETS: MaterialPreset[] = [
  {
    id: 1,
    code: "CLAMP-6",
    description: '6" Repair Clamp',
    unit: "ea",
    default_qty: "1",
    unit_cost: "185.00",
    work_categories: ["main_break"],
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

describe("QuickCloseoutBar", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("submits selected truck-stock materials and synthesized notes to quick-complete", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ wo_number: "WO-2026-0099", status: "in_progress" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const onCompleted = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={client}>
        <FieldModeProvider tenantSlug="timmins" userId={3}>
          <QuickCloseoutBar
            woNumber="WO-2026-0099"
            woCategory="main_break"
            domain="water"
            assetUid="HYD-042"
            address="123 Pine St"
            checkedSteps={["Flushed main"]}
            materialPresets={PRESETS}
            userUid="u-op-3"
            onCompleted={onCompleted}
          />
        </FieldModeProvider>
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: /Add 6" Repair Clamp/i }));
    await user.click(screen.getByRole("button", { name: /\+ Service restored/i }));

    await user.click(screen.getByRole("button", { name: /Quick Complete HYD-042/i }));

    await waitFor(() => {
      expect(onCompleted).toHaveBeenCalledTimes(1);
    });

    const completeCall = fetchMock.mock.calls.find(
      ([u, init]) =>
        u === "/api/v1/work-orders/WO-2026-0099/assets/HYD-042/quick-complete" &&
        init?.method === "POST",
    );
    expect(completeCall).toBeDefined();
    const payload = JSON.parse(String(completeCall?.[1]?.body));
    expect(payload.preset_codes).toEqual(["CLAMP-6"]);
    expect(payload.preset_quantities).toEqual({ "CLAMP-6": "1" });
    expect(payload.notes).toContain("HYD-042");
    expect(payload.notes).toContain("Flushed main");
    expect(payload.notes).toContain("Service restored");
    expect(payload.notes).toContain("CLAMP-6");
  });
});
