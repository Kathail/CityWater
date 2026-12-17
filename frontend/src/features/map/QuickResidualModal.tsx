import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { StatusPill } from "../../components/StatusPill";
import {
  listWaterQualityReadings,
  logAssetResidual,
  OREG_170_MIN_FREE_CHLORINE_MG_L,
  type WaterQualityReadingOut,
} from "../../lib/oroApi";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";

interface Props {
  open: boolean;
  assetUid: string;
  assetAddress?: string | null;
  onClose: () => void;
  onLogged?: (reading: WaterQualityReadingOut) => void;
}

export function QuickResidualModal({ open, assetUid, assetAddress, onClose, onLogged }: Props) {
  const queryClient = useQueryClient();
  const [freeCl, setFreeCl] = useState("");
  const [turbidity, setTurbidity] = useState("");
  const [totalCl, setTotalCl] = useState("");
  const [tempC, setTempC] = useState("");
  const [flushMin, setFlushMin] = useState("");
  const [notes, setNotes] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  const freeClId = useId();
  const turbidityId = useId();
  const totalClId = useId();
  const tempId = useId();
  const flushId = useId();
  const notesId = useId();
  const errId = useId();

  const recentQuery = useQuery({
    queryKey: ["water-quality-readings", assetUid],
    queryFn: () => listWaterQualityReadings({ asset_uid: assetUid, page_size: 3 }),
    enabled: open && Boolean(assetUid),
    staleTime: 30_000,
  });

  const parsedFreeCl = freeCl.trim() !== "" ? Number(freeCl) : null;
  const isLowFreeChlorine =
    parsedFreeCl !== null &&
    Number.isFinite(parsedFreeCl) &&
    parsedFreeCl >= 0 &&
    parsedFreeCl < OREG_170_MIN_FREE_CHLORINE_MG_L;

  const mutation = useMutation({
    mutationFn: () => {
      const parseNum = (raw: string): number | undefined => {
        const t = raw.trim();
        if (!t) return undefined;
        const n = Number(t);
        return Number.isFinite(n) ? n : undefined;
      };
      return logAssetResidual(assetUid, {
        free_chlorine_mg_l: parseNum(freeCl),
        turbidity_ntu: parseNum(turbidity),
        total_chlorine_mg_l: parseNum(totalCl),
        temperature_c: parseNum(tempC),
        flush_duration_min: flushMin.trim() ? Math.round(Number(flushMin)) : undefined,
        notes: notes.trim() || undefined,
      });
    },
    onSuccess: async (reading) => {
      await queryClient.invalidateQueries({ queryKey: ["water-quality-readings", assetUid] });
      if (reading.low_residual_flag) {
        showToast({
          tone: "danger",
          message: `Residual logged for ${assetUid}: LOW free Cl₂ (< 0.05 mg/L) flagged for ORO review.`,
          ttl: 8000,
        });
      } else {
        showToast({
          tone: "success",
          message: `Logged water quality residual for ${assetUid}.`,
        });
      }
      onLogged?.(reading);
      resetAndClose();
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        showToast({
          tone: "info",
          message: `Residual for ${assetUid} saved offline: will sync when you reconnect.`,
        });
        resetAndClose();
        return;
      }
      setValidationError(translateApiError(err));
    },
  });

  function resetAndClose() {
    setFreeCl("");
    setTurbidity("");
    setTotalCl("");
    setTempC("");
    setFlushMin("");
    setNotes("");
    setValidationError(null);
    onClose();
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setValidationError(null);
    const hasAny =
      freeCl.trim() !== "" ||
      turbidity.trim() !== "" ||
      totalCl.trim() !== "" ||
      tempC.trim() !== "";
    if (!hasAny) {
      setValidationError(
        "Enter at least one measurement (free chlorine, turbidity, total chlorine, or temperature).",
      );
      return;
    }
    if (freeCl.trim() !== "" && (Number.isNaN(Number(freeCl)) || Number(freeCl) < 0)) {
      setValidationError("Free chlorine must be a non-negative number.");
      return;
    }
    if (turbidity.trim() !== "" && (Number.isNaN(Number(turbidity)) || Number(turbidity) < 0)) {
      setValidationError("Turbidity must be a non-negative number.");
      return;
    }
    mutation.mutate();
  }

  return (
    <Modal
      open={open}
      onClose={resetAndClose}
      eyebrow="O. Reg. 170/03 · Water Quality"
      title={`Log residual · ${assetUid}`}
      maxWidthClass="max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-3" noValidate>
        {assetAddress && (
          <p className="font-mono text-xs text-slate-400">Location: {assetAddress}</p>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor={freeClId}
              className="block font-mono text-[11px] uppercase tracking-wider text-slate-300"
            >
              Free Chlorine (mg/L)
            </label>
            <input
              id={freeClId}
              data-autofocus
              type="number"
              step="0.01"
              min="0"
              max="20"
              inputMode="decimal"
              value={freeCl}
              onChange={(e) => {
                setFreeCl(e.target.value);
                setValidationError(null);
              }}
              aria-invalid={Boolean(validationError)}
              aria-describedby={validationError ? errId : undefined}
              placeholder="e.g. 0.45"
              className="input font-mono"
            />
          </div>

          <div>
            <label
              htmlFor={turbidityId}
              className="block font-mono text-[11px] uppercase tracking-wider text-slate-300"
            >
              Turbidity (NTU)
            </label>
            <input
              id={turbidityId}
              type="number"
              step="0.01"
              min="0"
              max="1000"
              inputMode="decimal"
              value={turbidity}
              onChange={(e) => {
                setTurbidity(e.target.value);
                setValidationError(null);
              }}
              aria-invalid={Boolean(validationError)}
              aria-describedby={validationError ? errId : undefined}
              placeholder="e.g. 0.35"
              className="input font-mono"
            />
          </div>
        </div>

        {isLowFreeChlorine && (
          <div
            role="alert"
            className="rounded border border-rose-500/50 bg-rose-500/10 px-3 py-2 text-xs text-rose-100"
          >
            <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-rose-200">
              Low Residual Warning (&lt; 0.05 mg/L · O. Reg. 170/03)
            </p>
            <p className="mt-0.5 text-slate-200">
              This reading is below the Ontario regulatory minimum of 0.05 mg/L free chlorine and
              will be flagged immediately for ORO review.
            </p>
          </div>
        )}

        <div className="grid grid-cols-3 gap-2">
          <div>
            <label
              htmlFor={totalClId}
              className="block font-mono text-[10px] uppercase tracking-wider text-slate-400"
            >
              Total Cl₂ (mg/L)
            </label>
            <input
              id={totalClId}
              type="number"
              step="0.01"
              min="0"
              max="20"
              inputMode="decimal"
              value={totalCl}
              onChange={(e) => setTotalCl(e.target.value)}
              placeholder="Optional"
              className="input font-mono text-xs"
            />
          </div>
          <div>
            <label
              htmlFor={tempId}
              className="block font-mono text-[10px] uppercase tracking-wider text-slate-400"
            >
              Temp (°C)
            </label>
            <input
              id={tempId}
              type="number"
              step="0.1"
              min="-10"
              max="60"
              inputMode="decimal"
              value={tempC}
              onChange={(e) => setTempC(e.target.value)}
              placeholder="Optional"
              className="input font-mono text-xs"
            />
          </div>
          <div>
            <label
              htmlFor={flushId}
              className="block font-mono text-[10px] uppercase tracking-wider text-slate-400"
            >
              Flush (min)
            </label>
            <input
              id={flushId}
              type="number"
              step="1"
              min="0"
              max="1440"
              inputMode="numeric"
              value={flushMin}
              onChange={(e) => setFlushMin(e.target.value)}
              placeholder="Optional"
              className="input font-mono text-xs"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor={notesId}
            className="block font-mono text-[10px] uppercase tracking-wider text-slate-400"
          >
            Field notes
          </label>
          <textarea
            id={notesId}
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Flushing condition, water clarity, sample tap notes…"
            className="input text-xs"
          />
        </div>

        {validationError && (
          <div id={errId}>
            <Alert>{validationError}</Alert>
          </div>
        )}
        {mutation.isError && !isOfflineQueuedError(mutation.error) && (
          <Alert>{translateApiError(mutation.error)}</Alert>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-dashed border-slate-800 pt-3">
          <Button variant="ghost" onClick={resetAndClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={mutation.isPending}>
            {mutation.isPending ? "Logging…" : "Save residual"}
          </Button>
        </div>

        {recentQuery.data && recentQuery.data.items.length > 0 && (
          <div className="space-y-1.5 border-t border-dashed border-slate-800 pt-3">
            <p className="section-label">Recent readings</p>
            <ul className="space-y-1">
              {recentQuery.data.items.map((r) => (
                <li
                  key={r.id}
                  className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/60 px-2.5 py-1.5 font-mono text-xs"
                >
                  <span className="text-slate-200">
                    {r.free_chlorine_mg_l !== null ? `Free ${r.free_chlorine_mg_l} mg/L` : "—"}
                    {r.turbidity_ntu !== null ? ` · ${r.turbidity_ntu} NTU` : ""}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {r.low_residual_flag && <StatusPill tone="danger">ORO flag</StatusPill>}
                    <span className="text-[10px] text-slate-400">
                      {new Date(r.sampled_at).toLocaleDateString()}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </form>
    </Modal>
  );
}
