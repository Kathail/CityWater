export type UnitSystem = "metric" | "imperial";

const MM_PER_INCH = 25.4;
const FEET_PER_METER = 3.280839895;

export function getTenantUnits(settings?: Record<string, unknown> | null): UnitSystem {
  return settings?.units === "imperial" ? "imperial" : "metric";
}

export function mmToInches(mm: number): number {
  return mm / MM_PER_INCH;
}

export function metersToFeet(meters: number): number {
  return meters * FEET_PER_METER;
}

function toFiniteNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Format pipe/valve diameter stored canonically in millimeters.
 * In imperial mode, shows inches with the canonical mm value in parentheses so
 * municipal crews can cross-reference nominal pipe sizes cleanly.
 */
export function formatDiameter(
  mm: number | string | null | undefined,
  units: UnitSystem,
): string | null {
  const n = toFiniteNumber(mm);
  if (n === null) return null;
  if (units === "imperial") {
    const inches = mmToInches(n);
    const formatted =
      Math.abs(inches - Math.round(inches)) < 0.08 ? String(Math.round(inches)) : inches.toFixed(1);
    return `${formatted} in (${n} mm)`;
  }
  return `${n} mm`;
}

export function formatLength(
  meters: number | string | null | undefined,
  units: UnitSystem,
): string | null {
  const n = toFiniteNumber(meters);
  if (n === null) return null;
  if (units === "imperial") {
    return `${metersToFeet(n).toFixed(1)} ft`;
  }
  return `${n.toFixed(1)} m`;
}

export function formatDepth(
  meters: number | string | null | undefined,
  units: UnitSystem,
): string | null {
  const n = toFiniteNumber(meters);
  if (n === null) return null;
  if (units === "imperial") {
    return `${metersToFeet(n).toFixed(2)} ft`;
  }
  return `${n.toFixed(2)} m`;
}
