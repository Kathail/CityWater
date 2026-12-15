import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildShiftTimesheetUrl,
  buildStampedPhotoFilename,
  getMyGpsContext,
  listMaterialPresets,
  quickCompleteWoAsset,
  swapSpareVehicle,
} from "./fieldOpsApi";

describe("fieldOpsApi", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("builds shift-timesheet URL with encoded parameters", () => {
    const url = buildShiftTimesheetUrl("pdf", {
      from: "2026-12-01",
      to: "2026-12-15",
      user_uid: "u/op 1",
    });
    expect(url).toBe(
      "/api/v1/reports/shift-timesheet?format=pdf&from=2026-12-01&to=2026-12-15&user_uid=u%2Fop+1",
    );
  });

  it("builds allowlisted stamped filenames preserving file extension", () => {
    const file = new File(["img"], "IMG_999.PNG", { type: "image/png" });
    const { filename, metadata } = buildStampedPhotoFilename({
      file,
      stage: "after",
      assetUid: "MH-204/A",
      address: "55 Algonquin Blvd E!",
      coords: { lat: 48.475812, lng: -81.330519 },
      capturedAt: new Date("2026-12-15T16:45:00Z"),
    });
    expect(filename).toBe(
      "after_MH-204-A_20261215T164500Z_48.47581_-81.33052_55-Algonquin-Blvd-E.png",
    );
    expect(metadata.stage).toBe("after");
    expect(metadata.assetUid).toBe("MH-204/A");
  });

  it("calls the real Phase 5A endpoints with URL-encoded segments", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.startsWith("/api/v1/material-presets")) {
        return Promise.resolve(
          new Response(JSON.stringify({ items: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    await swapSpareVehicle("SPARE-02");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/field/me/profile",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ spare_vehicle: "SPARE-02" }),
      }),
    );

    await getMyGpsContext(48.47, -81.33);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/field/me/context?lat=48.47&lng=-81.33",
      expect.any(Object),
    );

    await listMaterialPresets({ category: "main_break" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/material-presets?category=main_break",
      expect.any(Object),
    );

    await quickCompleteWoAsset("WO/2026-1", "HYD 01", { preset_codes: ["CLAMP-6"] });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/work-orders/WO%2F2026-1/assets/HYD%2001/quick-complete",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
