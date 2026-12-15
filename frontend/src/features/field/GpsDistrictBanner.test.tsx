import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FieldModeProvider } from "./FieldModeContext";
import { GpsDistrictBanner } from "./GpsDistrictBanner";
import { useFieldMode } from "./useFieldMode";

function ActiveDistrictReadout() {
  const { activeDistrict } = useFieldMode();
  return <span data-testid="active-district">{activeDistrict?.name ?? "none"}</span>;
}

const GPS_CONTEXT_SOUTH_PORCUPINE = {
  location: { lat: 48.4852, lng: -81.2015 },
  service_areas: [
    {
      id: 14,
      code: "DIST-SP",
      name: "South Porcupine",
      kind: "maintenance",
      color: "#67e8f9",
    },
  ],
  nearby_assets: [
    {
      asset_uid: "HYD-SP-01",
      class_code: "HYD",
      class_name: "Hydrant",
      domain: "water",
      address_cached: "42 Bruce Ave",
      status: "active",
      distance_m: 18.4,
      geometry: null,
    },
  ],
  shift_profile: {
    user_uid: "u1",
    full_name: "Marc Tremblay",
    employee_number: "1042",
    assigned_vehicle: "TRK-412",
    home_crew_id: 1,
    home_crew_name: "Water A",
    default_labor_code: "OP",
    shift_pattern: "day",
    spare_vehicle: null,
    spare_vehicle_date: null,
    active_vehicle: "TRK-412",
    using_spare_vehicle: false,
  },
  active_vehicle: "TRK-412",
  using_spare_vehicle: false,
  daily_work_orders: [],
};

describe("GpsDistrictBanner", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("queries /api/v1/field/me/context and switches district in 1 tap", async () => {
    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      success({
        coords: {
          latitude: 48.4852,
          longitude: -81.2015,
          accuracy: 10,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: Date.now(),
        toJSON: () => ({}),
      } as GeolocationPosition);
    });

    vi.stubGlobal("navigator", {
      ...navigator,
      geolocation: { getCurrentPosition },
    });

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(GPS_CONTEXT_SOUTH_PORCUPINE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const onDistrictSwitch = vi.fn();
    const user = userEvent.setup();

    render(
      <FieldModeProvider tenantSlug="timmins" userId={1}>
        <ActiveDistrictReadout />
        <GpsDistrictBanner autoCheck onDistrictSwitch={onDistrictSwitch} pollIntervalMs={0} />
      </FieldModeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Use South Porcupine/i })).toBeInTheDocument();
    });
    expect(screen.getByText(/1 nearby asset/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Use South Porcupine/i }));

    expect(screen.getByTestId("active-district")).toHaveTextContent("South Porcupine");
    expect(onDistrictSwitch).toHaveBeenCalledWith(
      expect.objectContaining({ id: 14, name: "South Porcupine" }),
      expect.objectContaining({ active_vehicle: "TRK-412" }),
    );
    // Banner hides once active district matches detected district.
    expect(screen.queryByRole("button", { name: /Use South Porcupine/i })).not.toBeInTheDocument();
  });

  it("prompts to switch when driving into a different service area", async () => {
    let callIdx = 0;
    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      callIdx += 1;
      success({
        coords: {
          latitude: callIdx === 1 ? 48.4852 : 48.4758,
          longitude: callIdx === 1 ? -81.2015 : -81.3305,
          accuracy: 10,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: Date.now(),
        toJSON: () => ({}),
      } as GeolocationPosition);
    });

    vi.stubGlobal("navigator", {
      ...navigator,
      geolocation: { getCurrentPosition },
    });

    const timminsCoreContext = {
      ...GPS_CONTEXT_SOUTH_PORCUPINE,
      service_areas: [
        {
          id: 15,
          code: "DIST-CORE",
          name: "Timmins Core",
          kind: "maintenance",
          color: "#34d399",
        },
      ],
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(GPS_CONTEXT_SOUTH_PORCUPINE), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(timminsCoreContext), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    const { rerender } = render(
      <FieldModeProvider tenantSlug="timmins" userId={1}>
        <ActiveDistrictReadout />
        <GpsDistrictBanner checkNonce={1} pollIntervalMs={0} />
      </FieldModeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Use South Porcupine/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /Use South Porcupine/i }));
    expect(screen.getByTestId("active-district")).toHaveTextContent("South Porcupine");

    rerender(
      <FieldModeProvider tenantSlug="timmins" userId={1}>
        <ActiveDistrictReadout />
        <GpsDistrictBanner checkNonce={2} pollIntervalMs={0} />
      </FieldModeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Switch to Timmins Core/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /Switch to Timmins Core/i }));
    expect(screen.getByTestId("active-district")).toHaveTextContent("Timmins Core");
  });
});
