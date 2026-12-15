import { describe, expect, it } from "vitest";
import { formatDepth, formatDiameter, formatLength, getTenantUnits } from "./units";

describe("units helpers", () => {
  it("resolves tenant unit system with metric fallback", () => {
    expect(getTenantUnits(undefined)).toBe("metric");
    expect(getTenantUnits({})).toBe("metric");
    expect(getTenantUnits({ units: "metric" })).toBe("metric");
    expect(getTenantUnits({ units: "imperial" })).toBe("imperial");
  });

  it("formats diameter, length, and depth for metric and imperial", () => {
    expect(formatDiameter(200, "metric")).toBe("200 mm");
    expect(formatDiameter(150, "imperial")).toBe("5.9 in (150 mm)");
    expect(formatDiameter(203, "imperial")).toBe("8 in (203 mm)");
    expect(formatDiameter(null, "imperial")).toBeNull();

    expect(formatLength(100, "metric")).toBe("100.0 m");
    expect(formatLength(100, "imperial")).toBe("328.1 ft");

    expect(formatDepth("2.0", "metric")).toBe("2.00 m");
    expect(formatDepth("2.0", "imperial")).toBe("6.56 ft");
  });
});
