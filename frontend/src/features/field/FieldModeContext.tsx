import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import type { FieldServiceArea } from "../../lib/fieldOpsApi";
import {
  FieldModeContext,
  type DeviceTier,
  type FieldModeContextValue,
  type ViewportTier,
  fieldModeStorageKey,
} from "./useFieldMode";

const DESKTOP_MIN_PX = 1280;
const LAPTOP_MIN_PX = 1024;

function readCoarsePointer(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(pointer: coarse)").matches;
}

function readViewportTier(): ViewportTier {
  if (typeof window === "undefined") return "desktop";
  const width = window.innerWidth;
  if (width >= DESKTOP_MIN_PX) return "desktop";
  if (width >= LAPTOP_MIN_PX) return "laptop";
  return "compact";
}

function readStoredOverride(tenantSlug?: string, userId?: number): boolean | null {
  if (!tenantSlug || userId === undefined || typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(fieldModeStorageKey(tenantSlug, userId));
    if (raw === "on") return true;
    if (raw === "off") return false;
    return null;
  } catch {
    return null;
  }
}

function writeStoredOverride(
  tenantSlug: string | undefined,
  userId: number | undefined,
  value: boolean | null,
): void {
  if (!tenantSlug || userId === undefined || typeof window === "undefined") return;
  try {
    const key = fieldModeStorageKey(tenantSlug, userId);
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value ? "on" : "off");
    }
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export interface FieldModeProviderProps {
  tenantSlug?: string;
  userId?: number;
  children: ReactNode;
}

/**
 * Provides Three-Device Ergonomics detection and 1-tap iPad Field Mode state:
 *  - Desktop (>=1280px): dense multi-column operations console
 *  - Laptop (1024px–1279px): 2-pane investigator workspace
 *  - iPad / Field Mode: `(pointer: coarse)` auto-detection OR explicit 1-tap toggle
 *    persisted per `(tenantSlug, userId)` in localStorage.
 *
 * Syncs `data-field-mode="true"` and `data-device-tier` onto `<html>`.
 */
export function FieldModeProvider({ tenantSlug, userId, children }: FieldModeProviderProps) {
  const [isCoarsePointer, setIsCoarsePointer] = useState<boolean>(readCoarsePointer);
  const [viewportTier, setViewportTier] = useState<ViewportTier>(readViewportTier);
  const [manualOverride, setManualOverride] = useState<boolean | null>(() =>
    readStoredOverride(tenantSlug, userId),
  );
  const [activeDistrict, setActiveDistrict] = useState<FieldServiceArea | null>(null);

  // Re-load per-user preference and clear district when authenticated session changes.
  useEffect(() => {
    setManualOverride(readStoredOverride(tenantSlug, userId));
    setActiveDistrict(null);
  }, [tenantSlug, userId]);

  // Listen for live pointer capability changes (e.g. iPad keyboard/trackpad attach/detach).
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia("(pointer: coarse)");
    setIsCoarsePointer(mql.matches);
    const onChange = (event: MediaQueryListEvent) => {
      setIsCoarsePointer(event.matches);
    };
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    // Safari <14 fallback
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, []);

  // Track responsive Desktop (>=1280px) vs Laptop (1024-1279px) vs Compact (<1024px).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => {
      setViewportTier(readViewportTier());
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const fieldMode = manualOverride !== null ? manualOverride : isCoarsePointer;

  const deviceTier: DeviceTier = useMemo(() => {
    if (fieldMode) return "field";
    if (viewportTier === "desktop") return "desktop";
    if (viewportTier === "laptop") return "laptop";
    return "field";
  }, [fieldMode, viewportTier]);

  // Sync `data-field-mode="true"` and `data-device-tier` on <html>.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    if (fieldMode) {
      root.setAttribute("data-field-mode", "true");
    } else {
      root.removeAttribute("data-field-mode");
    }
    root.setAttribute("data-device-tier", deviceTier);

    return () => {
      root.removeAttribute("data-field-mode");
      root.removeAttribute("data-device-tier");
    };
  }, [fieldMode, deviceTier]);

  const setFieldMode = useCallback(
    (enabled: boolean | null) => {
      setManualOverride(enabled);
      writeStoredOverride(tenantSlug, userId, enabled);
    },
    [tenantSlug, userId],
  );

  const toggleFieldMode = useCallback(() => {
    const next = !fieldMode;
    setManualOverride(next);
    writeStoredOverride(tenantSlug, userId, next);
  }, [fieldMode, tenantSlug, userId]);

  const value = useMemo<FieldModeContextValue>(
    () => ({
      fieldMode,
      isCoarsePointer,
      manualOverride,
      viewportTier,
      deviceTier,
      toggleFieldMode,
      setFieldMode,
      activeDistrict,
      setActiveDistrict,
    }),
    [
      fieldMode,
      isCoarsePointer,
      manualOverride,
      viewportTier,
      deviceTier,
      toggleFieldMode,
      setFieldMode,
      activeDistrict,
      setActiveDistrict,
    ],
  );

  return <FieldModeContext.Provider value={value}>{children}</FieldModeContext.Provider>;
}
