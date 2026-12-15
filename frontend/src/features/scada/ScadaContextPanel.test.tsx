import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rotateScadaWebhookSecret, type ScadaContextResponse } from "../../lib/scadaBactiApi";
import { ScadaContextPanel } from "./ScadaContextPanel";

const SAMPLE_SCADA_CONTEXT: ScadaContextResponse = {
  summary: {
    total_points: 4,
    active_alarms: 1,
    warning_points: 1,
    alarm_points: 1,
  },
  points: [
    {
      id: 101,
      point_code: "TIM-ZP-01",
      name: "South Porcupine Zone Pressure",
      category: "zone_pressure",
      value: 34.5,
      unit: "psi",
      status: "alarm",
      asset_uid: "WAT-MAIN-01",
      distance_m: 120.4,
      recorded_at: "2026-05-06T14:25:00Z",
    },
    {
      id: 102,
      point_code: "TIM-RES-02",
      name: "Hollinger Reservoir Level",
      category: "reservoir_level",
      value: 4.82,
      unit: "m",
      status: "normal",
      recorded_at: "2026-05-06T14:24:00Z",
    },
    {
      id: 103,
      point_code: "TIM-BP-03",
      name: "Schumacher Booster Pump #2",
      category: "booster_pump",
      value: 145,
      unit: "L/s",
      status: "warning",
      recorded_at: "2026-05-06T14:23:00Z",
    },
    {
      id: 104,
      point_code: "TIM-LS-04",
      name: "Mattagami Lift-Station Wet Well",
      category: "lift_station_wet_well",
      value: 2.1,
      unit: "m",
      status: "normal",
      recorded_at: "2026-05-06T14:22:00Z",
    },
  ],
  alarms: [
    {
      id: 501,
      alarm_key: "TIM-ZP-01:low_pressure",
      point_id: 101,
      point_code: "TIM-ZP-01",
      point_name: "South Porcupine Zone Pressure",
      category: "zone_pressure",
      severity: "alarm",
      status: "active",
      message: "Zone pressure dropped below 40 psi threshold",
      occurrence_count: 4,
      last_seen_at: "2026-05-06T14:25:00Z",
      wo_number: "WO-2026-0099",
    },
    {
      id: 502,
      alarm_key: "TIM-BP-03:high_amp",
      point_id: 103,
      point_code: "TIM-BP-03",
      point_name: "Schumacher Booster Pump #2",
      category: "booster_pump",
      severity: "warning",
      status: "acknowledged",
      message: "Booster pump draw elevated",
      occurrence_count: 2,
      last_seen_at: "2026-05-06T14:10:00Z",
      acknowledged_at: "2026-05-06T14:15:00Z",
      acknowledged_by_name: "K. Cahill",
    },
  ],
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

describe("ScadaContextPanel", () => {
  const fetchSpy = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>();

  beforeEach(() => {
    fetchSpy.mockReset();
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("displays READ-ONLY guardrail, fetches scoped context, and groups all 4 telemetry categories", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(SAMPLE_SCADA_CONTEXT));

    renderWithProviders(
      <ScadaContextPanel
        assetUid="WAT-MAIN-01"
        serviceAreaId={7}
        lat={48.4758}
        lng={-81.3305}
        radiusM={500}
        tenantSlug="city of timmins"
        refetchInterval={false}
      />,
    );

    expect(screen.getByText(/READ-ONLY TELEMETRY · ZERO PLANT CONTROL/i)).toBeInTheDocument();

    const zoneSection = await screen.findByRole("region", { name: "Zone Pressure" });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const requestedUrl = String(fetchSpy.mock.calls[0][0]);
    expect(requestedUrl).toBe(
      "/api/v1/scada/context?asset_uid=WAT-MAIN-01&service_area_id=7&lat=48.4758&lng=-81.3305&radius_m=500",
    );

    // All 4 telemetry category groups render with monospace values and units
    expect(within(zoneSection).getByText("South Porcupine Zone Pressure")).toBeInTheDocument();
    expect(within(zoneSection).getByText("34.5")).toBeInTheDocument();
    expect(within(zoneSection).getByText("psi")).toBeInTheDocument();
    expect(within(zoneSection).getByText("alarm")).toBeInTheDocument();

    const reservoirSection = screen.getByRole("region", { name: "Reservoir / Tank Levels" });
    expect(within(reservoirSection).getByText("Hollinger Reservoir Level")).toBeInTheDocument();
    expect(within(reservoirSection).getByText("4.82")).toBeInTheDocument();

    const boosterSection = screen.getByRole("region", { name: "Booster Pumps" });
    expect(within(boosterSection).getByText("Schumacher Booster Pump #2")).toBeInTheDocument();
    expect(within(boosterSection).getByText("145")).toBeInTheDocument();
    expect(within(boosterSection).getByText("warning")).toBeInTheDocument();

    const wetWellSection = screen.getByRole("region", { name: "Lift-Station Wet Wells" });
    expect(within(wetWellSection).getByText("Mattagami Lift-Station Wet Well")).toBeInTheDocument();
    expect(within(wetWellSection).getByText("2.1")).toBeInTheDocument();

    // Deduplicated occurrence count and encoded WO link
    expect(screen.getByLabelText("4 deduplicated occurrences")).toHaveTextContent("×4");
    const woLink = screen.getByRole("link", { name: "WO-2026-0099" });
    expect(woLink).toHaveAttribute("href", "/city%20of%20timmins/work-orders/WO-2026-0099");
  });

  it("acknowledges an active alarm on 1-click and refreshes telemetry", async () => {
    const user = userEvent.setup();
    const ackedContext: ScadaContextResponse = {
      ...SAMPLE_SCADA_CONTEXT,
      summary: { ...SAMPLE_SCADA_CONTEXT.summary, active_alarms: 0 },
      alarms: [
        {
          ...SAMPLE_SCADA_CONTEXT.alarms[0],
          status: "acknowledged",
          acknowledged_at: "2026-05-06T14:26:00Z",
          acknowledged_by_name: "Supervisor",
        },
        SAMPLE_SCADA_CONTEXT.alarms[1],
      ],
    };

    fetchSpy
      .mockResolvedValueOnce(jsonResponse(SAMPLE_SCADA_CONTEXT))
      .mockResolvedValueOnce(jsonResponse(ackedContext.alarms[0]))
      .mockResolvedValueOnce(jsonResponse(ackedContext));

    renderWithProviders(<ScadaContextPanel assetUid="WAT-MAIN-01" refetchInterval={false} />);

    const ackButton = await screen.findByRole("button", { name: "Acknowledge" });
    // Only the active alarm has an Acknowledge button (already-acknowledged alarm does not)
    expect(screen.getAllByRole("button", { name: "Acknowledge" })).toHaveLength(1);

    await user.click(ackButton);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        "/api/v1/scada/alarms/501/ack",
        expect.objectContaining({ method: "POST" }),
      );
    });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Acknowledge" })).not.toBeInTheDocument();
    });
  });

  it("hides the Acknowledge button when readOnly is true", async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse(SAMPLE_SCADA_CONTEXT));

    renderWithProviders(
      <ScadaContextPanel assetUid="WAT-MAIN-01" readOnly refetchInterval={false} />,
    );

    await waitFor(() => {
      expect(screen.getByText("Zone pressure dropped below 40 psi threshold")).toBeInTheDocument();
    });

    expect(screen.queryByRole("button", { name: "Acknowledge" })).not.toBeInTheDocument();
  });

  it("renders empty state when no points or alarms match", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        points: [],
        alarms: [],
        summary: { total_points: 0, active_alarms: 0, warning_points: 0, alarm_points: 0 },
      }),
    );

    renderWithProviders(<ScadaContextPanel refetchInterval={false} />);

    await waitFor(() => {
      expect(screen.getByText("No telemetry readings in range")).toBeInTheDocument();
    });
  });

  it("surfaces error state when context fetch fails", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ error: { code: "scada_unavailable", message: "SCADA feed offline" } }, 503),
    );

    renderWithProviders(<ScadaContextPanel refetchInterval={false} />);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("SCADA feed offline");
    });
  });

  it("posts to /api/v1/scada/webhook-secret when rotating webhook secret", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ webhook_secret: "whsec_live_123", auto_intake: true }),
    );

    const res = await rotateScadaWebhookSecret({ auto_intake: true });
    expect(res).toEqual({ webhook_secret: "whsec_live_123", auto_intake: true });
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/v1/scada/webhook-secret",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ scada_auto_intake: true }),
      }),
    );
  });
});
