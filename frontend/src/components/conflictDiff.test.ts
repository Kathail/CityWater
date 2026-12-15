import { describe, expect, it } from "vitest";
import { computeFieldDiff, formatDiffValue, resolveLiveTarget } from "./conflictDiff";

describe("conflictDiff helpers", () => {
  it("resolves direct and nested route-stop PATCH targets", () => {
    expect(resolveLiveTarget("PATCH", "/api/v1/work-orders/WO-2026-0001")).toEqual({
      url: "/api/v1/work-orders/WO-2026-0001",
    });
    expect(resolveLiveTarget("PATCH", "/api/v1/work-orders/WO-1/assets/HYD-001")).toEqual({
      url: "/api/v1/work-orders/WO-1",
      nestedAssetUid: "HYD-001",
    });
    expect(resolveLiveTarget("POST", "/api/v1/work-orders")).toBeNull();
    expect(resolveLiveTarget("DELETE", "/api/v1/assets/HYD-1")).toBeNull();
  });

  it("computes flattened field-level diff sorted with changed fields first", () => {
    const server = {
      priority: "normal",
      resolution: "Old note",
      task_data: { static_psi: 60, residual_psi: 45 },
    };
    const queued = {
      priority: "normal",
      resolution: "Field note",
      task_data: { static_psi: 65, residual_psi: 45 },
    };
    const rows = computeFieldDiff(server, queued);
    expect(rows.map((r) => [r.field, r.changed])).toEqual([
      ["resolution", true],
      ["task_data.static_psi", true],
      ["priority", false],
      ["task_data.residual_psi", false],
    ]);
    expect(formatDiffValue(null)).toBe("—");
    expect(formatDiffValue(65)).toBe("65");
  });
});
