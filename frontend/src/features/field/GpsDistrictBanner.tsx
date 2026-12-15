import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../components/Button";
import { StatusPill } from "../../components/StatusPill";
import {
  type FieldGpsContext,
  type FieldServiceArea,
  getMyGpsContext,
} from "../../lib/fieldOpsApi";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useFieldMode } from "./useFieldMode";

export interface GpsDistrictBannerProps {
  /** Increment to trigger an explicit geolocation refresh from a parent bar. */
  checkNonce?: number;
  /** When true, automatically checks geolocation on mount (e.g. after opt-in). */
  autoCheck?: boolean;
  /** Optional polling interval in milliseconds when GPS monitoring is active. */
  pollIntervalMs?: number;
  /** Called whenever a GPS check starts or finishes. */
  onLoadingChange?: (loading: boolean) => void;
  /** Called when the operator confirms a 1-tap district switch. */
  onDistrictSwitch?: (area: FieldServiceArea, context: FieldGpsContext) => void;
}

function selectPrimaryDistrict(areas: FieldServiceArea[]): FieldServiceArea | null {
  if (!areas.length) return null;
  return areas.find((a) => a.kind === "maintenance") ?? areas[0];
}

function requestCurrentPosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      reject(new Error("Geolocation is unavailable on this device."));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: 8000,
      maximumAge: 30_000,
    });
  });
}

/**
 * Non-intrusive GPS service-area banner.
 *
 * Checks browser geolocation on opt-in, manual refresh, or already-granted
 * permission, queries `GET /api/v1/field/me/context`, and shows a 1-tap
 * district-switch prompt whenever the crew drives into another Timmins
 * service area.
 */
export function GpsDistrictBanner({
  checkNonce = 0,
  autoCheck = false,
  pollIntervalMs = 180_000,
  onLoadingChange,
  onDistrictSwitch,
}: GpsDistrictBannerProps) {
  const { activeDistrict, setActiveDistrict } = useFieldMode();
  const [context, setContext] = useState<FieldGpsContext | null>(null);
  const [dismissedAreaId, setDismissedAreaId] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [optedIn, setOptedIn] = useState(autoCheck);
  const inFlightRef = useRef(false);
  const lastNonceRef = useRef(0);

  const checkLocation = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    onLoadingChange?.(true);
    setErrorMsg(null);
    try {
      const pos = await requestCurrentPosition();
      const ctx = await getMyGpsContext(pos.coords.latitude, pos.coords.longitude);
      setContext(ctx);
      setOptedIn(true);
      const detected = selectPrimaryDistrict(ctx.service_areas);
      if (detected && dismissedAreaId !== null && detected.id !== dismissedAreaId) {
        setDismissedAreaId(null);
      }
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && typeof err.code === "number") {
        // Standard GeolocationPositionError codes: 1 = denied, 2 = unavailable, 3 = timeout
        if (err.code === 1) {
          setErrorMsg("Location permission denied — enable GPS to detect service districts.");
        } else if (err.code === 3) {
          setErrorMsg("GPS fix timed out — tap Retry when outdoors.");
        } else {
          setErrorMsg("Unable to determine GPS position right now.");
        }
      } else if (err instanceof Error && err.message.includes("Geolocation is unavailable")) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(translateApiError(err));
      }
    } finally {
      inFlightRef.current = false;
      onLoadingChange?.(false);
    }
  }, [dismissedAreaId, onLoadingChange]);

  // Trigger whenever parent increments `checkNonce`.
  useEffect(() => {
    if (checkNonce > 0 && checkNonce !== lastNonceRef.current) {
      lastNonceRef.current = checkNonce;
      void checkLocation();
    }
  }, [checkNonce, checkLocation]);

  // Auto-check on mount if explicitly opted in OR if browser already granted geolocation permission.
  useEffect(() => {
    if (autoCheck) {
      void checkLocation();
      return;
    }
    let cancelled = false;
    const perms = typeof navigator !== "undefined" ? navigator.permissions : undefined;
    if (perms && typeof perms.query === "function") {
      perms
        .query({ name: "geolocation" as PermissionName })
        .then((status) => {
          if (!cancelled && status.state === "granted") {
            void checkLocation();
          }
        })
        .catch(() => {
          // Permissions API not supported for geolocation in some Safari builds.
        });
    }
    return () => {
      cancelled = true;
    };
  }, [autoCheck, checkLocation]);

  // Periodic background refresh once opted in.
  useEffect(() => {
    if (!optedIn || pollIntervalMs <= 0) return;
    const id = window.setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void checkLocation();
      }
    }, pollIntervalMs);
    return () => window.clearInterval(id);
  }, [optedIn, pollIntervalMs, checkLocation]);

  const detectedDistrict = context ? selectPrimaryDistrict(context.service_areas) : null;

  if (errorMsg) {
    return (
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-200 sm:px-4"
      >
        <span>{errorMsg}</span>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void checkLocation()}
            className="min-h-11 sm:min-h-0"
          >
            Retry GPS
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setErrorMsg(null)}
            className="min-h-11 sm:min-h-0"
          >
            Dismiss
          </Button>
        </div>
      </div>
    );
  }

  if (!detectedDistrict || !context) return null;
  if (dismissedAreaId === detectedDistrict.id) return null;
  if (activeDistrict && activeDistrict.id === detectedDistrict.id) return null;

  const isSwitching = activeDistrict !== null && activeDistrict.id !== detectedDistrict.id;
  const nearbyCount = context.nearby_assets.length;
  const dailyWoCount = context.daily_work_orders.length;

  function handleConfirmSwitch() {
    if (!detectedDistrict || !context) return;
    setActiveDistrict(detectedDistrict);
    setDismissedAreaId(null);
    onDistrictSwitch?.(detectedDistrict, context);
    showToast({
      tone: "info",
      message: `Active district switched to ${detectedDistrict.name}.`,
    });
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-signal/35 bg-signal/10 px-3 py-2 text-sm text-slate-100 sm:px-4"
    >
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <StatusPill tone="info" dot>
          GPS District
        </StatusPill>
        <p className="text-xs text-slate-100 sm:text-sm">
          {isSwitching ? (
            <>
              Entered <span className="font-semibold text-signal">{detectedDistrict.name}</span>{" "}
              <span className="text-slate-400">(currently {activeDistrict.name})</span>
            </>
          ) : (
            <>
              Located in <span className="font-semibold text-signal">{detectedDistrict.name}</span>
            </>
          )}
        </p>
        <span className="font-mono text-[11px] text-slate-300">
          {nearbyCount} nearby asset{nearbyCount === 1 ? "" : "s"}
          {dailyWoCount > 0 ? ` · ${dailyWoCount} daily WO${dailyWoCount === 1 ? "" : "s"}` : ""}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          size="sm"
          onClick={handleConfirmSwitch}
          className="field-target min-h-11 sm:min-h-9"
        >
          {isSwitching ? `Switch to ${detectedDistrict.name}` : `Use ${detectedDistrict.name}`}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setDismissedAreaId(detectedDistrict.id)}
          className="field-target min-h-11 sm:min-h-9"
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}
