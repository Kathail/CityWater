import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BactiChecklist, BactiChecklistListResponse } from "../../lib/scadaBactiApi";
import { BactiChecklistCard } from "./BactiChecklistCard";

const TRACKER_AWAITING_2ND: BactiChecklist = {
  id: 42,
  status: "awaiting_2nd_clear_sample",
  wo_number: "WO-2026-0140",
  asset_uid: "WAT-MAIN-044",
  asset_address: "215 Algonquin Blvd E",
  break_category: "category_2",
  break_repaired_at: "2026-05-05T10:00:00Z",
  sample_1_due_at: "2026-05-06T10:00:00Z",
  sample_1_collected_at: "2026-05-06T09:15:00Z",
  sample_1_result: "clear",
  sample_1_lab_ref: "LAB-2026-881",
  sample_2_due_at: "2026-05-07T10:00:00Z",
  sample_2_collected_at: null,
  sample_2_result: "pending",
  sample_2_lab_ref: null,
};

const TRACKER_BOTH_CLEAR: BactiChecklist = {
  ...TRACKER_AWAITING_2ND,
  sample_2_collected_at: "2026-05-07T09:05:00Z",
  sample_2_result: "clear",
  sample_2_lab_ref: "LAB-2026-904",
  ready_for_oro_clear: true,
};

const TRACKER_CLEARED: BactiChecklist = {
  ...TRACKER_BOTH_CLEAR,
  status: "cleared",
  oro_cleared_at: "2026-05-07T11:30:00Z",
  oro_cleared_by_name: "J. Supervisor",
  oro_notes: "Both 24h and 48h MECP lab sheets verified clear",
};

const DASHBOARD_LIST: BactiChecklistListResponse = {
  items: [
    TRACKER_AWAITING_2ND,
    {
      id: 43,
      status: "cleared",
      wo_number: "WO-2026-0112",
      asset_uid: "WAT-MAIN-009",
      asset_address: "88 Cedar St N",
      break_repaired_at: "2026-05-01T12:00:00Z",
      sample_1_collected_at: "2026-05-02T11:00:00Z",
      sample_1_result: "clear",
      sample_1_lab_ref: "LAB-2026-700",
      sample_2_collected_at: "2026-05-03T11:00:00Z",
      sample_2_result: "clear",
      sample_2_lab_ref: "LAB-2026-712",
      oro_cleared_at: "2026-05-03T14:00:00Z",
    },
  ],
  summary: {
    awaiting_1st_sample: 0,
    awaiting_2nd_clear_sample: 1,
    failed_resample_required: 0,
    cleared: 1,
    active_total: 1,
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderWithProviders(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("BactiChecklistCard", () => {
  const fetchSpy = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>();

  beforeEach(() => {
    fetchSpy.mockReset();
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders dashboard summary mode with AWAITING 2ND CLEAR SAMPLE banner and encoded WO links", async () => {
    const user = userEvent.setup();
    fetchSpy.mockResolvedValueOnce(jsonResponse(DASHBOARD_LIST));

    renderWithProviders(
      <BactiChecklistCard mode="dashboard" tenantSlug="timmins water" refetchInterval={false} />,
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("AWAITING 2ND CLEAR SAMPLE");
    expect(alert).toHaveTextContent("1 break pending 48h clear sample");

    const woLink = screen.getByRole("link", { name: "WO-2026-0140" });
    expect(woLink).toHaveAttribute("href", "/timmins%20water/work-orders/WO-2026-0140");
    expect(screen.getByText("215 Algonquin Blvd E")).toBeInTheDocument();
    expect(screen.getByText("24h: Clear")).toBeInTheDocument();
    expect(screen.getByText("48h: Pending")).toBeInTheDocument();

    // Cleared items toggle
    expect(screen.queryByText("WO-2026-0112")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Show ORO cleared \(1\)/i }));
    expect(screen.getByText("WO-2026-0112")).toBeInTheDocument();
  });

  it("starts a 24h + 48h bacti tracker from single-WO mode when none exists", async () => {
    const user = userEvent.setup();
    const emptyResponse: BactiChecklistListResponse = {
      items: [],
      summary: {
        awaiting_1st_sample: 0,
        awaiting_2nd_clear_sample: 0,
        failed_resample_required: 0,
        cleared: 0,
        active_total: 0,
      },
    };
    const createdTracker: BactiChecklist = {
      id: 77,
      status: "awaiting_1st_sample",
      wo_number: "WO-2026-0140",
      asset_uid: "WAT-MAIN-044",
      break_repaired_at: "2026-05-06T08:00:00Z",
      sample_1_collected_at: null,
      sample_1_result: "pending",
      sample_1_lab_ref: null,
      sample_2_collected_at: null,
      sample_2_result: "pending",
      sample_2_lab_ref: null,
    };

    fetchSpy
      .mockResolvedValueOnce(jsonResponse(emptyResponse))
      .mockResolvedValueOnce(jsonResponse(createdTracker, 201))
      .mockResolvedValueOnce(
        jsonResponse({
          items: [createdTracker],
          summary: {
            awaiting_1st_sample: 1,
            awaiting_2nd_clear_sample: 0,
            failed_resample_required: 0,
            cleared: 0,
            active_total: 1,
          },
        }),
      );

    renderWithProviders(
      <BactiChecklistCard
        woNumber="WO-2026-0140"
        assetUid="WAT-MAIN-044"
        reportNumber="IR-2026-012"
        canOroClear
      />,
    );

    const startBtn = await screen.findByRole("button", { name: "Start 24h + 48h Bacti Tracker" });
    await user.click(startBtn);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        "/api/v1/water-quality/bacti",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            wo_number: "WO-2026-0140",
            report_number: "IR-2026-012",
            asset_uid: "WAT-MAIN-044",
          }),
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByText("Awaiting 1st Sample")).toBeInTheDocument();
    });
  });

  it("records inline Sample 2 Clear + lab ref and gates ORO Clear until both samples are Clear", async () => {
    const user = userEvent.setup();

    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse({
          items: [TRACKER_AWAITING_2ND],
          summary: DASHBOARD_LIST.summary,
        }),
      )
      .mockResolvedValueOnce(jsonResponse(TRACKER_BOTH_CLEAR))
      .mockResolvedValueOnce(
        jsonResponse({
          items: [TRACKER_BOTH_CLEAR],
          summary: DASHBOARD_LIST.summary,
        }),
      )
      .mockResolvedValueOnce(jsonResponse(TRACKER_CLEARED))
      .mockResolvedValueOnce(
        jsonResponse({
          items: [TRACKER_CLEARED],
          summary: {
            awaiting_1st_sample: 0,
            awaiting_2nd_clear_sample: 0,
            failed_resample_required: 0,
            cleared: 1,
            active_total: 0,
          },
        }),
      );

    renderWithProviders(<BactiChecklistCard woNumber="WO-2026-0140" canOroClear />);

    // Initially Sample 1 is Clear and Sample 2 is Pending -> ORO Clear must be disabled
    const oroBtn = await screen.findByRole("button", { name: "ORO Clear" });
    expect(oroBtn).toBeDisabled();

    // Enter Sample 2 lab ref and click Sample 2 Clear chip
    const sample2LabInput = screen.getByLabelText("Sample 2 Lab Ref");
    await user.type(sample2LabInput, "LAB-2026-904");

    const sample2Group = screen.getByRole("group", { name: "Sample 2 (48h) result" });
    await user.click(within(sample2Group).getByRole("button", { name: "Clear" }));

    await waitFor(() => {
      const patchCall = fetchSpy.mock.calls.find(
        ([url, init]) => url === "/api/v1/water-quality/bacti/42" && init?.method === "PATCH",
      );
      expect(patchCall).toBeDefined();
      const parsedBody = JSON.parse(String(patchCall?.[1]?.body)) as Record<string, unknown>;
      expect(parsedBody.sample_2_result).toBe("clear");
      expect(parsedBody.sample_2_lab_ref).toBe("LAB-2026-904");
      expect(typeof parsedBody.sample_2_collected_at).toBe("string");
    });

    // Once both samples are clear, ORO Clear unlocks
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "ORO Clear" })).toBeEnabled();
    });

    const notesInput = screen.getByLabelText("ORO Notes (optional)");
    await user.type(notesInput, "Both 24h and 48h MECP lab sheets verified clear");
    await user.click(screen.getByRole("button", { name: "ORO Clear" }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        "/api/v1/water-quality/bacti/42/oro-clear",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            oro_notes: "Both 24h and 48h MECP lab sheets verified clear",
          }),
        }),
      );
    });

    await waitFor(() => {
      expect(
        screen.getByText(/Both 24h and 48h MECP lab sheets verified clear/i),
      ).toBeInTheDocument();
    });
  });

  it("hides ORO Clear button for non-supervisor/non-admin users", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        items: [TRACKER_BOTH_CLEAR],
        summary: DASHBOARD_LIST.summary,
      }),
    );

    renderWithProviders(<BactiChecklistCard woNumber="WO-2026-0140" canOroClear={false} />);

    await waitFor(() => {
      expect(
        screen.getByText(/Supervisor or Admin \(ORO\) sign-off is required/i),
      ).toBeInTheDocument();
    });

    expect(screen.queryByRole("button", { name: "ORO Clear" })).not.toBeInTheDocument();
  });

  it("hides start button in single-WO mode when readOnly is true", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        items: [],
        summary: {
          awaiting_1st_sample: 0,
          awaiting_2nd_clear_sample: 0,
          failed_resample_required: 0,
          cleared: 0,
          active_total: 0,
        },
      }),
    );

    renderWithProviders(<BactiChecklistCard woNumber="WO-2026-0140" readOnly />);

    await waitFor(() => {
      expect(
        screen.getByText(/No 2-step bacteriological sample tracker has been started/i),
      ).toBeInTheDocument();
    });

    expect(
      screen.queryByRole("button", { name: "Start 24h + 48h Bacti Tracker" }),
    ).not.toBeInTheDocument();
  });
});
