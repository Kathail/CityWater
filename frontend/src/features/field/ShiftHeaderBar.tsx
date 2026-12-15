import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { StatusPill } from "../../components/StatusPill";
import {
  SHIFT_PROFILE_QUERY_KEY,
  type ShiftProfile,
  downloadShiftTimesheet,
  getMyShiftProfile,
  swapSpareVehicle,
} from "../../lib/fieldOpsApi";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useFieldMode } from "./useFieldMode";

const QUICK_SPARE_VEHICLES = ["SPARE-01", "SPARE-02", "VAC-03", "SVC-12"] as const;

export interface ShiftHeaderBarProps {
  /** Whether the authenticated user may swap their truck (admin, supervisor, tech). */
  canMutateProfile?: boolean;
  /** Whether the authenticated user may export a shift timesheet. */
  canExportTimesheet?: boolean;
  /** Optional callback to trigger a GPS district refresh from the header bar. */
  onRequestGpsCheck?: () => void;
  /** Whether a GPS context lookup is currently running. */
  gpsLoading?: boolean;
}

/**
 * Compact operations-console shift bar rendered inside `TenantShell`.
 *
 * Surfaces:
 *  - Active truck indicator (`TRK-412 · TAP TO SWAP`) with a 1-tap spare-truck `<Modal>`
 *  - Active GPS district indicator (when resolved)
 *  - 1-tap `Field Mode` toggle (persisted per tenant + user)
 *  - 1-click `End Shift & Export Timesheet` (CSV + PDF)
 */
export function ShiftHeaderBar({
  canMutateProfile = true,
  canExportTimesheet = true,
  onRequestGpsCheck,
  gpsLoading = false,
}: ShiftHeaderBarProps) {
  const queryClient = useQueryClient();
  const { fieldMode, deviceTier, toggleFieldMode, activeDistrict } = useFieldMode();

  const [swapOpen, setSwapOpen] = useState(false);
  const [spareInput, setSpareInput] = useState("");
  const [modalError, setModalError] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<"csv" | "pdf" | null>(null);
  const spareInputId = useId();

  const profileQuery = useQuery<ShiftProfile, Error>({
    queryKey: SHIFT_PROFILE_QUERY_KEY,
    queryFn: getMyShiftProfile,
    staleTime: 60_000,
    retry: false,
  });

  const swapMutation = useMutation({
    mutationFn: (vehicle: string | null) => swapSpareVehicle(vehicle),
    onSuccess: (updated) => {
      queryClient.setQueryData(SHIFT_PROFILE_QUERY_KEY, updated);
      setModalError(null);
      setSwapOpen(false);
      setSpareInput("");
      showToast({
        tone: "success",
        message: updated.using_spare_vehicle
          ? `Swapped to spare unit ${updated.active_vehicle} for today's shift.`
          : `Reverted to assigned unit ${updated.active_vehicle ?? "none"}.`,
      });
    },
    onError: (err: Error) => {
      setModalError(translateApiError(err));
    },
  });

  const profile = profileQuery.data;
  const activeVehicle = profile?.active_vehicle ?? null;
  const usingSpare = profile?.using_spare_vehicle ?? false;

  function openSwapModal() {
    if (!canMutateProfile) return;
    setModalError(null);
    setSpareInput(profile?.spare_vehicle ?? "");
    setSwapOpen(true);
  }

  function handleSwapSubmit(e: FormEvent) {
    e.preventDefault();
    const cleaned = spareInput.trim();
    if (!cleaned) {
      setModalError("Enter a spare truck unit number (e.g. TRK-418 or SPARE-01).");
      return;
    }
    swapMutation.mutate(cleaned);
  }

  async function handleExportTimesheet(format: "csv" | "pdf") {
    setExportingFormat(format);
    try {
      const { filename } = await downloadShiftTimesheet(format, {
        user_uid: profile?.user_uid,
      });
      showToast({
        tone: "success",
        message: `Shift timesheet exported (${filename}).`,
      });
    } catch (err) {
      showToast({
        tone: "danger",
        message: translateApiError(err),
      });
    } finally {
      setExportingFormat(null);
    }
  }

  const truckLabel = activeVehicle
    ? `${usingSpare ? "SPARE " : ""}${activeVehicle}`
    : "NO TRUCK SET";

  const tierLabel =
    deviceTier === "field" ? "FIELD" : deviceTier === "laptop" ? "LAPTOP" : "DESKTOP";

  return (
    <>
      <div
        role="region"
        aria-label="Shift operations bar"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-slate-800 bg-slate-900/90 px-3 py-1.5 sm:px-4 print:hidden"
      >
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {canMutateProfile ? (
            <button
              type="button"
              onClick={openSwapModal}
              aria-label={
                activeVehicle
                  ? `Active truck ${activeVehicle}, tap to swap spare truck`
                  : "Set active or spare truck"
              }
              className={`field-target inline-flex items-center gap-2 rounded border px-2.5 py-1 font-mono text-xs transition-colors ${
                usingSpare
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-200 hover:border-amber-400 hover:bg-amber-500/20"
                  : "border-slate-700 bg-slate-950/70 text-slate-200 hover:border-signal/50 hover:text-signal"
              }`}
            >
              <span
                aria-hidden="true"
                className={`inline-block h-2 w-2 rounded-full ${
                  usingSpare ? "bg-amber-400" : activeVehicle ? "bg-signal" : "bg-slate-500"
                }`}
              />
              <span className="font-semibold tracking-wide">{truckLabel}</span>
              <span className="text-[10px] uppercase tracking-wider text-slate-400">
                · TAP TO SWAP
              </span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-2 rounded border border-slate-800 bg-slate-950/60 px-2.5 py-1 font-mono text-xs text-slate-300">
              <span>{truckLabel}</span>
            </span>
          )}

          {profile?.home_crew_name && (
            <span className="hidden font-mono text-[11px] uppercase tracking-wider text-slate-400 sm:inline">
              {profile.home_crew_name}
            </span>
          )}

          {activeDistrict && (
            <StatusPill tone="info" dot>
              {activeDistrict.name}
            </StatusPill>
          )}

          {onRequestGpsCheck && (
            <button
              type="button"
              onClick={onRequestGpsCheck}
              disabled={gpsLoading}
              aria-label="Check GPS service district"
              className="field-target inline-flex items-center gap-1.5 rounded border border-slate-800 bg-slate-950/50 px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-900 hover:text-slate-100 disabled:cursor-not-allowed disabled:text-slate-500"
            >
              {gpsLoading ? "Locating…" : "GPS Zone"}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggleFieldMode}
            aria-pressed={fieldMode}
            aria-label={fieldMode ? "Disable iPad Field Mode" : "Enable iPad Field Mode"}
            className={`field-target inline-flex items-center gap-2 rounded border px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors ${
              fieldMode
                ? "border-signal/60 bg-signal/15 text-signal hover:bg-signal/25"
                : "border-slate-700 bg-slate-950/60 text-slate-300 hover:border-slate-600 hover:text-slate-100"
            }`}
          >
            <span
              aria-hidden="true"
              className={`inline-block h-1.5 w-1.5 rounded-full ${
                fieldMode ? "bg-signal" : "bg-slate-400"
              }`}
            />
            <span>{fieldMode ? "Field Mode: ON" : "Field Mode"}</span>
            <span className="hidden text-[10px] text-slate-400 lg:inline">[{tierLabel}]</span>
          </button>

          {canExportTimesheet && (
            <div className="inline-flex items-center gap-1">
              <Button
                variant="secondary"
                size="sm"
                className="field-target font-mono text-[11px]"
                disabled={exportingFormat !== null}
                onClick={() => void handleExportTimesheet("csv")}
              >
                {exportingFormat === "csv" ? "Exporting…" : "End Shift & Export Timesheet"}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Export shift timesheet as PDF"
                className="field-target font-mono text-[11px] uppercase"
                disabled={exportingFormat !== null}
                onClick={() => void handleExportTimesheet("pdf")}
              >
                {exportingFormat === "pdf" ? "PDF…" : "PDF"}
              </Button>
            </div>
          )}
        </div>
      </div>

      <Modal
        open={swapOpen}
        onClose={() => {
          if (!swapMutation.isPending) setSwapOpen(false);
        }}
        eyebrow="Shift Vehicle Override"
        title="Swap Spare Truck"
        dismissible={!swapMutation.isPending}
      >
        <div className="space-y-4">
          <dl className="grid grid-cols-2 gap-3 rounded border border-slate-800 bg-slate-950/60 p-3">
            <div>
              <dt className="section-label">Assigned Truck</dt>
              <dd className="mt-0.5 font-mono text-sm text-slate-200">
                {profile?.assigned_vehicle ?? "Unassigned"}
              </dd>
            </div>
            <div>
              <dt className="section-label">Active Today</dt>
              <dd className="mt-0.5 font-mono text-sm text-signal">
                {activeVehicle ?? "None"}
                {usingSpare && (
                  <span className="ml-1.5 text-[10px] uppercase text-amber-300">(Spare)</span>
                )}
              </dd>
            </div>
          </dl>

          <div>
            <p className="section-label mb-2">Quick Spare Units</p>
            <div className="flex flex-wrap gap-2">
              {QUICK_SPARE_VEHICLES.map((unit) => (
                <button
                  key={unit}
                  type="button"
                  onClick={() => setSpareInput(unit)}
                  className={`min-h-11 rounded border px-3 py-1.5 font-mono text-xs transition-colors ${
                    spareInput.trim().toUpperCase() === unit
                      ? "border-signal bg-signal/15 text-signal"
                      : "border-slate-700 bg-slate-950/60 text-slate-200 hover:border-slate-600"
                  }`}
                >
                  {unit}
                </button>
              ))}
            </div>
          </div>

          <form onSubmit={handleSwapSubmit} className="space-y-3">
            <div>
              <label htmlFor={spareInputId} className="section-label block">
                Spare Unit Number (Today&apos;s Shift)
              </label>
              <input
                id={spareInputId}
                type="text"
                data-autofocus
                value={spareInput}
                onChange={(e) => setSpareInput(e.target.value)}
                placeholder="e.g. TRK-418 or SPARE-01"
                maxLength={64}
                aria-invalid={modalError ? "true" : undefined}
                className="input mt-1 min-h-11 font-mono"
              />
            </div>

            {modalError && <Alert variant="error">{modalError}</Alert>}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-dashed border-slate-800">
              {usingSpare ? (
                <Button
                  variant="ghost"
                  onClick={() => swapMutation.mutate(null)}
                  disabled={swapMutation.isPending}
                  className="min-h-11"
                >
                  Revert to {profile?.assigned_vehicle ?? "assigned"}
                </Button>
              ) : (
                <span className="text-xs text-slate-400">Applies to today&apos;s shift only.</span>
              )}
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  onClick={() => setSwapOpen(false)}
                  disabled={swapMutation.isPending}
                  className="min-h-11"
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={swapMutation.isPending} className="min-h-11">
                  {swapMutation.isPending ? "Saving…" : "Activate Spare Truck"}
                </Button>
              </div>
            </div>
          </form>
        </div>
      </Modal>
    </>
  );
}
