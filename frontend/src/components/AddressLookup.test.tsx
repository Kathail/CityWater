import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GisAutocompleteHit } from "../lib/gisApi";
import { AddressLookup } from "./AddressLookup";

function Harness({ onSelect }: { onSelect: (hit: GisAutocompleteHit) => void }) {
  const [value, setValue] = useState("");
  return (
    <AddressLookup
      label="Street address"
      value={value}
      onChange={setValue}
      onSelect={onSelect}
      publicSlug="demo"
    />
  );
}

describe("AddressLookup", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("autocompletes civic addresses and calls onSelect with coordinates", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          items: [
            {
              id: 101,
              kind: "address",
              label: "220 Algonquin Blvd E",
              community: "Timmins",
              postal_code: "P4N 1B3",
              lat: 48.4776,
              lng: -81.3302,
            },
          ],
        }),
      json: async () => ({
        items: [
          {
            id: 101,
            kind: "address",
            label: "220 Algonquin Blvd E",
            community: "Timmins",
            postal_code: "P4N 1B3",
            lat: 48.4776,
            lng: -81.3302,
          },
        ],
      }),
    } as Response);

    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);

    const input = screen.getByRole("combobox", { name: /street address/i });
    await user.type(input, "220 algonquin");

    await waitFor(() => {
      expect(screen.getByText("220 Algonquin Blvd E")).toBeInTheDocument();
    });
    expect(screen.getByText(/Timmins · P4N 1B3/i)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/public/demo/gis/autocomplete?q=220+algonquin"),
    );

    await user.click(screen.getByRole("option", { name: /220 Algonquin Blvd E/i }));
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        label: "220 Algonquin Blvd E",
        lat: 48.4776,
        lng: -81.3302,
      }),
    );
  });
});
