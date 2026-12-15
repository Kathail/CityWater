import { describe, expect, it } from "vitest";
import {
  SLA_TARGET_MINUTES,
  compareQueueItems,
  computeLiveRemainingMinutes,
  computeSlaState,
  formatCrewDistance,
  formatCrewStatusLabel,
  formatSlaCountdown,
  formatSlaTarget,
  getSlaBadgeStyle,
  sortQueueItems,
} from "./slaUtils";

describe("slaUtils", () => {
  describe("formatSlaCountdown", () => {
    it("formats remaining minutes under an hour", () => {
      expect(formatSlaCountdown(18)).toBe("18m left");
      expect(formatSlaCountdown(0)).toBe("0m left");
      expect(formatSlaCountdown(59)).toBe("59m left");
    });

    it("formats remaining hours and minutes", () => {
      expect(formatSlaCountdown(120)).toBe("2h left");
      expect(formatSlaCountdown(135)).toBe("2h 15m left");
      expect(formatSlaCountdown(1440)).toBe("24h left");
    });

    it("formats overdue durations clearly", () => {
      expect(formatSlaCountdown(-12)).toBe("12m OVERDUE");
      expect(formatSlaCountdown(-0.2)).toBe("1m OVERDUE");
      expect(formatSlaCountdown(-135)).toBe("2h 15m OVERDUE");
      expect(formatSlaCountdown(-60)).toBe("1h OVERDUE");
    });

    it("returns em dash for non-finite values", () => {
      expect(formatSlaCountdown(Number.NaN)).toBe("—");
      expect(formatSlaCountdown(Number.POSITIVE_INFINITY)).toBe("—");
    });
  });

  describe("formatSlaTarget", () => {
    it("maps each priority to its expected SLA target label", () => {
      expect(SLA_TARGET_MINUTES.emergency).toBe(30);
      expect(SLA_TARGET_MINUTES.high).toBe(120);
      expect(SLA_TARGET_MINUTES.normal).toBe(480);
      expect(SLA_TARGET_MINUTES.low).toBe(1440);

      expect(formatSlaTarget("emergency")).toBe("30m");
      expect(formatSlaTarget("high")).toBe("2h");
      expect(formatSlaTarget("normal")).toBe("8h");
      expect(formatSlaTarget("low")).toBe("24h");
      expect(formatSlaTarget("high", 90)).toBe("1h 30m");
    });
  });

  describe("computeSlaState & getSlaBadgeStyle", () => {
    it("classifies ok, at_risk, and breached accurately", () => {
      expect(computeSlaState(20, 30)).toBe("ok");
      expect(computeSlaState(7, 30)).toBe("at_risk");
      expect(computeSlaState(0, 30)).toBe("at_risk");
      expect(computeSlaState(-1, 30)).toBe("breached");
      expect(computeSlaState(30, 120)).toBe("at_risk");
      expect(computeSlaState(31, 120)).toBe("ok");
    });

    it("returns WCAG-AA compliant badge tokens for every SLA state", () => {
      expect(getSlaBadgeStyle("ok")).toMatchObject({
        tone: "success",
        label: "On Track",
      });
      expect(getSlaBadgeStyle("at_risk")).toMatchObject({
        tone: "warning",
        label: "At Risk",
      });
      expect(getSlaBadgeStyle("breached")).toMatchObject({
        tone: "danger",
        label: "Breached",
      });
      expect(getSlaBadgeStyle("ok").className).toContain("text-emerald-200");
      expect(getSlaBadgeStyle("at_risk").className).toContain("text-amber-200");
      expect(getSlaBadgeStyle("breached").className).toContain("text-rose-200");
    });
  });

  describe("computeLiveRemainingMinutes", () => {
    it("computes remaining minutes from sla_due_at when present", () => {
      const now = Date.parse("2026-12-15T18:00:00Z");
      expect(
        computeLiveRemainingMinutes(
          { sla_due_at: "2026-12-15T18:18:00Z", sla_remaining_minutes: 25 },
          now,
        ),
      ).toBeCloseTo(18, 5);
    });

    it("falls back to shifting sla_remaining_minutes by elapsed time", () => {
      const captured = Date.parse("2026-12-15T18:00:00Z");
      const later = Date.parse("2026-12-15T18:05:00Z");
      expect(
        computeLiveRemainingMinutes({ sla_due_at: "", sla_remaining_minutes: 20 }, later, captured),
      ).toBeCloseTo(15, 5);
    });
  });

  describe("sortQueueItems", () => {
    it("sorts by emergency > high > normal > low, then oldest reported_at first", () => {
      const items = [
        { sr_number: "SR-004", priority: "low" as const, reported_at: "2026-12-15T10:00:00Z" },
        { sr_number: "SR-003", priority: "normal" as const, reported_at: "2026-12-15T11:00:00Z" },
        {
          sr_number: "SR-002",
          priority: "emergency" as const,
          reported_at: "2026-12-15T12:15:00Z",
        },
        {
          sr_number: "SR-001",
          priority: "emergency" as const,
          reported_at: "2026-12-15T12:00:00Z",
        },
        { sr_number: "SR-005", priority: "high" as const, reported_at: "2026-12-15T09:00:00Z" },
      ];

      const sorted = sortQueueItems(items);
      expect(sorted.map((x) => x.sr_number)).toEqual([
        "SR-001",
        "SR-002",
        "SR-005",
        "SR-003",
        "SR-004",
      ]);
      // Input array is not mutated
      expect(items[0].sr_number).toBe("SR-004");
    });

    it("breaks identical priority and timestamp ties deterministically by sr_number", () => {
      const a = {
        sr_number: "SR-010",
        priority: "high" as const,
        reported_at: "2026-12-15T12:00:00Z",
      };
      const b = {
        sr_number: "SR-009",
        priority: "high" as const,
        reported_at: "2026-12-15T12:00:00Z",
      };
      expect(compareQueueItems(a, b)).toBeGreaterThan(0);
    });
  });

  describe("crew formatting helpers", () => {
    it("formats kilometres and metres cleanly", () => {
      expect(formatCrewDistance(1.42)).toBe("1.4 km");
      expect(formatCrewDistance(0.08)).toBe("80 m");
      expect(formatCrewDistance(null, 2350)).toBe("2.4 km");
      expect(formatCrewDistance(null)).toBeNull();
    });

    it("formats crew status labels cleanly", () => {
      expect(formatCrewStatusLabel("available")).toBe("available");
      expect(formatCrewStatusLabel("en_route")).toBe("en route");
      expect(formatCrewStatusLabel("on_site")).toBe("on site");
      expect(formatCrewStatusLabel("out_of_service")).toBe("out of service");
    });
  });
});
