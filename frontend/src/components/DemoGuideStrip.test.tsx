import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as apiClient from "../lib/apiClient";
import * as incidentReportsApi from "../lib/incidentReportsApi";
import { DemoGuideStrip } from "./DemoGuideStrip";

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="location-echo">{`${loc.pathname}${loc.search}`}</div>;
}

describe("DemoGuideStrip", () => {
  afterEach(() => {
    window.sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it("navigates to map watermain isolation replay on first button click", async () => {
    vi.spyOn(apiClient, "apiJson").mockResolvedValueOnce({
      items: [{ asset_uid: "WM-TIM-001" }],
    });

    render(
      <MemoryRouter initialEntries={["/demo"]}>
        <DemoGuideStrip slug="demo" />
        <Routes>
          <Route path="*" element={<LocationEcho />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Try: Isolate a Watermain Break/i }));

    await waitFor(() => {
      expect(screen.getByTestId("location-echo")).toHaveTextContent("/demo/map?isolate=WM-TIM-001");
    });
  });

  it("navigates to sewer jetting trace replay on second button click", async () => {
    vi.spyOn(apiClient, "apiJson").mockResolvedValueOnce({
      items: [{ asset_uid: "SM-TIM-014" }],
    });

    render(
      <MemoryRouter initialEntries={["/demo"]}>
        <DemoGuideStrip slug="demo" />
        <Routes>
          <Route path="*" element={<LocationEcho />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Try: Find Sewer Jetting Manholes/i }));

    await waitFor(() => {
      expect(screen.getByTestId("location-echo")).toHaveTextContent(
        "/demo/map?sewer_trace=SM-TIM-014",
      );
    });
  });

  it("opens break report PDF preview when a report exists and can be dismissed", async () => {
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    vi.spyOn(incidentReportsApi, "listWatermainBreakReports").mockResolvedValueOnce({
      items: [
        {
          id: 1,
          report_number: "WMB-2026-0001",
          report_type: "watermain_break",
          status: "finalized",
          wo_number: "WO-2026-0010",
          asset_uid: "WM-TIM-001",
          finalized_at: "2026-02-10T14:00:00Z",
          finalized_by: 1,
          report_snapshot: {},
          created_at: "2026-02-10T10:00:00Z",
          updated_at: "2026-02-10T14:00:00Z",
        },
      ],
      total: 1,
    });

    render(
      <MemoryRouter initialEntries={["/demo"]}>
        <DemoGuideStrip slug="demo" />
      </MemoryRouter>,
    );

    expect(screen.getByText("DEMO")).toBeInTheDocument();
    expect(screen.getByText("Resets nightly")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /citywater\.ca/i })).toHaveAttribute(
      "href",
      "https://citywater.ca",
    );

    fireEvent.click(screen.getByRole("button", { name: /Try: Preview a Break Report PDF/i }));

    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledWith(
        "/api/v1/reports/watermain-breaks/WMB-2026-0001.pdf",
        "_blank",
        "noopener,noreferrer",
      );
    });

    fireEvent.click(screen.getByRole("button", { name: /Dismiss guided tour/i }));
    expect(screen.queryByRole("region", { name: /Guided demo workflows/i })).toBeNull();
  });
});
