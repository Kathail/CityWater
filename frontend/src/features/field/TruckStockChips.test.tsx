import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MaterialPreset } from "../../lib/fieldOpsApi";
import { TruckStockChips } from "./TruckStockChips";

const PRESETS: MaterialPreset[] = [
  {
    id: 1,
    code: "MH-COVER",
    description: "Manhole Cover 24in",
    unit: "ea",
    default_qty: "1",
    unit_cost: "245.00",
    work_categories: ["cleaning", "repair"],
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: 2,
    code: "CLAMP-6",
    description: '6" Repair Clamp',
    unit: "ea",
    default_qty: "1",
    unit_cost: "185.00",
    work_categories: ["main_break", "repair"],
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: 3,
    code: "CURB-BOX",
    description: "Curb Box Top Section",
    unit: "ea",
    default_qty: "1",
    unit_cost: "68.00",
    work_categories: ["repair"],
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

function ControlledWrapper({
  domain,
  category,
}: {
  domain?: "water" | "sewer" | "storm";
  category?: "main_break" | "repair";
}) {
  const [selected, setSelected] = useState<Record<string, number>>({});
  return (
    <TruckStockChips
      domain={domain}
      category={category}
      selected={selected}
      onChange={(next) => setSelected(next)}
    />
  );
}

describe("TruckStockChips", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("loads presets from /api/v1/material-presets and supports 1-tap increment and decrement", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ items: PRESETS }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={client}>
        <ControlledWrapper domain="water" category="main_break" />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('6" Repair Clamp')).toBeInTheDocument();
    });

    const clampChip = screen.getByRole("button", { name: /Add 6" Repair Clamp/i });
    await user.click(clampChip);
    expect(screen.getByText("×1 ea")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Add 6" Repair Clamp/i }));
    expect(screen.getByText("×2 ea")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Remove one 6" Repair Clamp/i }));
    expect(screen.getByText("×1 ea")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByText("×1 ea")).not.toBeInTheDocument();
  });
});
