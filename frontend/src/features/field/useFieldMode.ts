import { createContext, useContext } from "react";
import type { FieldServiceArea } from "../../lib/fieldOpsApi";

export type DeviceTier = "desktop" | "laptop" | "field";
export type ViewportTier = "desktop" | "laptop" | "compact";

export interface FieldModeContextValue {
  /** True when gloved-hand iPad Field Mode ergonomics are active. */
  fieldMode: boolean;
  /** True when the browser reports a coarse primary pointer (touch/iPad). */
  isCoarsePointer: boolean;
  /** Explicit user override (`true` forced on, `false` forced off, `null` auto). */
  manualOverride: boolean | null;
  /** Responsive viewport tier: desktop >= 1280px, laptop 1024-1279px, compact < 1024px. */
  viewportTier: ViewportTier;
  /** Effective Three-Device Ergonomics tier (`field` when fieldMode is on). */
  deviceTier: DeviceTier;
  /** 1-tap toggle between Field Mode ON and OFF (persisted per tenant + user). */
  toggleFieldMode: () => void;
  /** Explicitly set Field Mode on/off, or pass `null` to return to auto detection. */
  setFieldMode: (enabled: boolean | null) => void;
  /** Currently selected Timmins service area / district for field work. */
  activeDistrict: FieldServiceArea | null;
  setActiveDistrict: (area: FieldServiceArea | null) => void;
}

export const FieldModeContext = createContext<FieldModeContextValue | null>(null);

const FALLBACK_CONTEXT: FieldModeContextValue = {
  fieldMode: false,
  isCoarsePointer: false,
  manualOverride: null,
  viewportTier: "desktop",
  deviceTier: "desktop",
  toggleFieldMode: () => {},
  setFieldMode: () => {},
  activeDistrict: null,
  setActiveDistrict: () => {},
};

/**
 * Access responsive Three-Device Ergonomics and Field Mode state.
 * Safe to call outside `FieldModeProvider` (falls back to desktop defaults).
 */
export function useFieldMode(): FieldModeContextValue {
  return useContext(FieldModeContext) ?? FALLBACK_CONTEXT;
}

export function fieldModeStorageKey(tenantSlug: string, userId: number): string {
  return `citywater:field-mode:${tenantSlug}:${userId}`;
}
