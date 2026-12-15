import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Panel } from "../../components/Panel";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import { formatDateTime } from "../../lib/format";
import {
  bactiChecklistsQueryKey,
  createBactiChecklist,
  listBactiChecklists,
  oroClearBactiChecklist,
  updateBactiChecklist,
  type BactiChecklist,
  type BactiChecklistListResponse,
  type BactiChecklistStatus,
  type BactiChecklistUpdateRequest,
  type BactiSampleResult,
} from "../../lib/scadaBactiApi";
import { translateApiError } from "../../lib/translateApiError";
import type { AuthEnvelope } from "../auth/api";
import { ME_QUERY_KEY } from "../auth/useAuth";

export interface BactiChecklistCardProps {
  /**
   * "dashboard" renders the multi-break summary with live AWAITING 2ND CLEAR SAMPLE
   * alert banner; "work-order" renders the single-WO 24h + 48h interactive workflow.
   * Defaults to "work-order" when `woNumber` is provided, otherwise "dashboard".
   */
  mode?: "dashboard" | "work-order";
  /** Work order number for single-WO detail mode. */
  woNumber?: string;
  /** Optional incident report number to attach when starting a tracker. */
  reportNumber?: string;
  /** Optional asset UID to filter or attach when starting a tracker. */
  assetUid?: string;
  /** Optional ISO timestamp for when the watermain break was repaired. */
  breakRepairedAt?: string;
  /** Tenant slug for clickable work order links in dashboard mode. */
  tenantSlug?: string;
  /** Whether the active operator may perform supervisor/admin ORO Clear sign-off. */
  canOroClear?: boolean;
  /** Disable all mutating controls (e.g. readonly role). */
  readOnly?: boolean;
  /** Polling interval in ms (defaults to 60_000 in dashboard mode, false in WO mode). */
  refetchInterval?: number | false;
  className?: string;
}

const STATUS_META: Record<BactiChecklistStatus, { label: string; tone: PillTone }> = {
  awaiting_1st_sample: { label: "Awaiting 1st Sample", tone: "info" },
  awaiting_2nd_clear_sample: { label: "AWAITING 2ND CLEAR SAMPLE", tone: "warning" },
  failed_resample_required: { label: "Resample Required", tone: "danger" },
  cleared: { label: "ORO Cleared", tone: "success" },
};

function sampleTone(result: BactiSampleResult | null): PillTone {
  if (result === "clear") return "success";
  if (result === "positive") return "danger";
  return "muted";
}

function sampleLabel(result: BactiSampleResult | null): string {
  if (result === "clear") return "Clear";
  if (result === "positive") return "Positive";
  return "Pending";
}

interface SampleStepProps {
  stepNumber: 1 | 2;
  horizonLabel: string;
  result: BactiSampleResult | null;
  collectedAt: string | null;
  dueAt?: string | null;
  initialLabRef: string | null;
  disabled: boolean;
  isSaving: boolean;
  onSelectResult: (next: "clear" | "positive", labRef: string) => void;
  onSaveLabRef: (labRef: string) => void;
}

function SampleStepEditor({
  stepNumber,
  horizonLabel,
  result,
  collectedAt,
  dueAt,
  initialLabRef,
  disabled,
  isSaving,
  onSelectResult,
  onSaveLabRef,
}: SampleStepProps) {
  const inputId = useId();
  const [labRef, setLabRef] = useState(initialLabRef ?? "");

  useEffect(() => {
    setLabRef(initialLabRef ?? "");
  }, [initialLabRef]);

  const trimmed = labRef.trim();
  const serverTrimmed = (initialLabRef ?? "").trim();
  const labRefDirty = trimmed !== serverTrimmed;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (disabled || isSaving) return;
    onSaveLabRef(trimmed);
  }

  return (
    <div className="rounded-md border border-slate-800 bg-slate-900/60 p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-slate-800 pb-2">
        <div>
          <h3 className="section-label-strong">
            Sample {stepNumber} · {horizonLabel}
          </h3>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-slate-400">
            {dueAt && <span>Due {formatDateTime(dueAt)}</span>}
            {collectedAt && <span>Collected {formatDateTime(collectedAt)}</span>}
          </div>
        </div>
        <StatusPill tone={sampleTone(result)} dot>
          {sampleLabel(result)}
        </StatusPill>
      </div>

      {/* 1-tap Clear / Positive result chips */}
      <div
        role="group"
        aria-label={`Sample ${stepNumber} (${horizonLabel}) result`}
        className="flex flex-wrap items-center gap-2"
      >
        <button
          type="button"
          aria-pressed={result === "clear"}
          disabled={disabled || isSaving}
          onClick={() => onSelectResult("clear", trimmed)}
          className={`rounded border px-2.5 py-1 font-mono text-xs uppercase tracking-wider transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            result === "clear"
              ? "border-emerald-500/60 bg-emerald-500/20 text-emerald-200"
              : "border-slate-700 bg-slate-900 text-slate-200 hover:border-emerald-500/40 hover:text-emerald-200"
          }`}
        >
          Clear
        </button>
        <button
          type="button"
          aria-pressed={result === "positive"}
          disabled={disabled || isSaving}
          onClick={() => onSelectResult("positive", trimmed)}
          className={`rounded border px-2.5 py-1 font-mono text-xs uppercase tracking-wider transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            result === "positive"
              ? "border-rose-500/60 bg-rose-500/20 text-rose-200"
              : "border-slate-700 bg-slate-900 text-slate-200 hover:border-rose-500/40 hover:text-rose-200"
          }`}
        >
          Positive
        </button>
      </div>

      {/* Lab reference input */}
      <form onSubmit={handleSubmit} className="flex flex-wrap items-end gap-2">
        <div className="min-w-[180px] flex-1">
          <label
            htmlFor={inputId}
            className="block font-mono text-[10px] uppercase tracking-[0.16em] text-slate-400"
          >
            Sample {stepNumber} Lab Ref
          </label>
          <input
            id={inputId}
            type="text"
            value={labRef}
            onChange={(e) => setLabRef(e.target.value)}
            disabled={disabled || isSaving}
            placeholder="e.g. LAB-2026-0412-A"
            className="input font-mono text-xs"
          />
        </div>
        {!disabled && (
          <Button type="submit" variant="secondary" size="sm" disabled={isSaving || !labRefDirty}>
            Save Ref
          </Button>
        )}
      </form>
    </div>
  );
}

export function BactiChecklistCard({
  mode,
  woNumber,
  reportNumber,
  assetUid,
  breakRepairedAt,
  tenantSlug,
  canOroClear,
  readOnly,
  refetchInterval,
  className = "",
}: BactiChecklistCardProps) {
  const queryClient = useQueryClient();
  const oroNotesId = useId();
  const [actionError, setActionError] = useState<string | null>(null);
  const [oroNotes, setOroNotes] = useState("");
  const [showCleared, setShowCleared] = useState(false);

  const effectiveMode: "dashboard" | "work-order" = mode ?? (woNumber ? "work-order" : "dashboard");
  const effectiveRefetch =
    refetchInterval !== undefined
      ? refetchInterval
      : effectiveMode === "dashboard"
        ? 60_000
        : false;

  const cachedAuth = queryClient.getQueryData<AuthEnvelope>(ME_QUERY_KEY);
  const cachedRoles = cachedAuth?.user?.roles ?? [];
  const effectiveCanOroClear =
    canOroClear !== undefined
      ? canOroClear
      : cachedRoles.some((r) => r.code === "admin" || r.code === "supervisor");
  const effectiveReadOnly =
    readOnly !== undefined
      ? readOnly
      : cachedAuth
        ? !cachedRoles.some((r) => ["admin", "supervisor", "dispatcher", "tech"].includes(r.code))
        : false;

  const queryParams = useMemo(
    () =>
      effectiveMode === "work-order"
        ? { wo_number: woNumber, asset_uid: woNumber ? undefined : assetUid }
        : { asset_uid: assetUid },
    [effectiveMode, woNumber, assetUid],
  );

  const bactiQuery = useQuery<BactiChecklistListResponse, Error>({
    queryKey: bactiChecklistsQueryKey(queryParams),
    queryFn: () => listBactiChecklists(queryParams),
    refetchInterval: effectiveRefetch,
    refetchIntervalInBackground: false,
  });

  const invalidateBacti = () => {
    void queryClient.invalidateQueries({ queryKey: ["water-quality-bacti"] });
  };

  const createMutation = useMutation<BactiChecklist, Error, void>({
    mutationFn: () =>
      createBactiChecklist({
        wo_number: woNumber,
        report_number: reportNumber,
        asset_uid: assetUid,
        break_repaired_at: breakRepairedAt,
      }),
    onMutate: () => setActionError(null),
    onSuccess: () => invalidateBacti(),
    onError: (err) => setActionError(translateApiError(err)),
  });

  const updateMutation = useMutation<
    BactiChecklist,
    Error,
    { id: number; patch: BactiChecklistUpdateRequest }
  >({
    mutationFn: ({ id, patch }) => updateBactiChecklist(id, patch),
    onMutate: () => setActionError(null),
    onSuccess: () => invalidateBacti(),
    onError: (err) => setActionError(translateApiError(err)),
  });

  const oroClearMutation = useMutation<BactiChecklist, Error, { id: number; notes: string }>({
    mutationFn: ({ id, notes }) =>
      oroClearBactiChecklist(id, notes.trim() ? { oro_notes: notes.trim() } : {}),
    onMutate: () => setActionError(null),
    onSuccess: () => {
      setOroNotes("");
      invalidateBacti();
    },
    onError: (err) => setActionError(translateApiError(err)),
  });

  const summary = bactiQuery.data?.summary;
  const items = bactiQuery.data?.items ?? [];
  const encSlug = tenantSlug ? encodeURIComponent(tenantSlug) : null;

  if (effectiveMode === "dashboard") {
    const activeItems = items.filter((item) => item.status !== "cleared");
    const clearedItems = items.filter((item) => item.status === "cleared");
    const awaitingSecond = summary?.awaiting_2nd_clear_sample ?? 0;
    const resampleRequired = summary?.failed_resample_required ?? 0;
    const activeTotal = summary?.active_total ?? activeItems.length;

    return (
      <Panel
        className={className}
        title={
          <div className="min-w-0">
            <h2 className="section-label-strong">2-Step Bacti Sample Checklist</h2>
            <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-slate-400">
              O. Reg. 170/03 · Category 2 Watermain Breaks
            </p>
          </div>
        }
        trailing={
          summary ? (
            <StatusPill tone={activeTotal > 0 ? "warning" : "success"} dot>
              {activeTotal} Active
            </StatusPill>
          ) : null
        }
      >
        <div className="space-y-3">
          {bactiQuery.isLoading && !bactiQuery.data && (
            <LoadingState label="Loading bacti sample trackers…" />
          )}

          {bactiQuery.isError && !bactiQuery.data && (
            <ErrorState
              message={translateApiError(bactiQuery.error)}
              retry={() => void bactiQuery.refetch()}
            />
          )}

          {awaitingSecond > 0 && (
            <Alert variant="warning">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-wider">
                  <span
                    aria-hidden="true"
                    className="inline-block h-2 w-2 rounded-full bg-amber-400 animate-pulse-soft"
                  />
                  AWAITING 2ND CLEAR SAMPLE
                </span>
                <span className="font-mono text-xs tabular-nums">
                  {awaitingSecond} {awaitingSecond === 1 ? "break" : "breaks"} pending 48h clear
                  sample
                </span>
              </div>
            </Alert>
          )}

          {resampleRequired > 0 && (
            <Alert variant="error">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold uppercase tracking-wider">
                  POSITIVE BACTI · RESAMPLE REQUIRED
                </span>
                <span className="font-mono text-xs tabular-nums">
                  {resampleRequired} {resampleRequired === 1 ? "break" : "breaks"} require
                  re-flushing and resampling
                </span>
              </div>
            </Alert>
          )}

          {summary && (
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded border border-slate-800 bg-slate-900/60 px-2.5 py-2">
                <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                  Awaiting 1st
                </dt>
                <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-100">
                  {summary.awaiting_1st_sample}
                </dd>
              </div>
              <div className="rounded border border-slate-800 bg-slate-900/60 px-2.5 py-2">
                <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                  Awaiting 2nd
                </dt>
                <dd
                  className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
                    summary.awaiting_2nd_clear_sample > 0 ? "text-amber-200" : "text-slate-100"
                  }`}
                >
                  {summary.awaiting_2nd_clear_sample}
                </dd>
              </div>
              <div className="rounded border border-slate-800 bg-slate-900/60 px-2.5 py-2">
                <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                  Resample
                </dt>
                <dd
                  className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
                    summary.failed_resample_required > 0 ? "text-rose-200" : "text-slate-100"
                  }`}
                >
                  {summary.failed_resample_required}
                </dd>
              </div>
              <div className="rounded border border-slate-800 bg-slate-900/60 px-2.5 py-2">
                <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                  ORO Cleared
                </dt>
                <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-emerald-200">
                  {summary.cleared}
                </dd>
              </div>
            </dl>
          )}

          {bactiQuery.data && activeItems.length === 0 && (
            <EmptyState
              title="No active Category 2 bacti trackers"
              hint="New 24h + 48h trackers auto-spawn on Category 2 watermain breaks."
            />
          )}

          {activeItems.length > 0 && (
            <ul className="divide-y divide-dashed divide-slate-800 rounded-md border border-slate-800 bg-slate-900/60 px-3">
              {activeItems.map((item) => {
                const meta = STATUS_META[item.status] ?? {
                  label: item.status,
                  tone: "neutral" as PillTone,
                };
                return (
                  <li key={item.id} className="space-y-1.5 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {item.wo_number ? (
                          encSlug ? (
                            <Link
                              to={`/${encSlug}/work-orders/${encodeURIComponent(item.wo_number)}`}
                              className="font-mono text-xs font-semibold text-signal underline hover:text-cyan-100"
                            >
                              {item.wo_number}
                            </Link>
                          ) : (
                            <span className="font-mono text-xs font-semibold text-slate-100">
                              {item.wo_number}
                            </span>
                          )
                        ) : (
                          <span className="font-mono text-xs font-semibold text-slate-100">
                            Tracker #{item.id}
                          </span>
                        )}
                        {item.asset_uid && (
                          <span className="font-mono text-[11px] text-slate-300">
                            {item.asset_uid}
                          </span>
                        )}
                      </div>
                      <StatusPill tone={meta.tone} dot>
                        {meta.label}
                      </StatusPill>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {item.asset_address && (
                          <span className="text-slate-300">{item.asset_address}</span>
                        )}
                        {item.break_repaired_at && (
                          <span className="font-mono text-[11px]">
                            Repaired {formatDateTime(item.break_repaired_at)}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusPill tone={sampleTone(item.sample_1_result)}>
                          24h: {sampleLabel(item.sample_1_result)}
                        </StatusPill>
                        <StatusPill tone={sampleTone(item.sample_2_result)}>
                          48h: {sampleLabel(item.sample_2_result)}
                        </StatusPill>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {clearedItems.length > 0 && (
            <div className="border-t border-dashed border-slate-800 pt-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowCleared((prev) => !prev)}
                aria-expanded={showCleared}
              >
                {showCleared
                  ? `Hide ORO cleared (${clearedItems.length})`
                  : `Show ORO cleared (${clearedItems.length})`}
              </Button>
              {showCleared && (
                <ul className="mt-2 divide-y divide-dashed divide-slate-800 rounded-md border border-slate-800 bg-slate-900/60 px-3">
                  {clearedItems.map((item) => (
                    <li
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2"
                    >
                      <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                        <span className="text-slate-200">
                          {item.wo_number ?? `Tracker #${item.id}`}
                        </span>
                        {item.asset_uid && <span className="text-slate-400">{item.asset_uid}</span>}
                        {item.oro_cleared_at && (
                          <span className="text-[11px] text-slate-400">
                            Cleared {formatDateTime(item.oro_cleared_at)}
                          </span>
                        )}
                      </div>
                      <StatusPill tone="success" dot>
                        ORO Cleared
                      </StatusPill>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </Panel>
    );
  }

  // Single-WO detail mode
  const checklist = items[0] ?? null;
  const statusMeta = checklist
    ? (STATUS_META[checklist.status] ?? { label: checklist.status, tone: "neutral" as PillTone })
    : null;
  const isCleared = checklist?.status === "cleared";
  const bothSamplesClear =
    checklist?.sample_1_result === "clear" && checklist?.sample_2_result === "clear";

  return (
    <Panel
      className={className}
      title={
        <div className="min-w-0">
          <h2 className="section-label-strong">2-Step Bacti Sample Checklist</h2>
          <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-slate-400">
            O. Reg. 170/03 · 24h + 48h Bacteriological Clearance
          </p>
        </div>
      }
      trailing={
        statusMeta ? (
          <StatusPill tone={statusMeta.tone} dot>
            {statusMeta.label}
          </StatusPill>
        ) : null
      }
    >
      <div className="space-y-3">
        {actionError && <Alert variant="error">{actionError}</Alert>}

        {bactiQuery.isLoading && !bactiQuery.data && (
          <LoadingState label="Loading bacti sample checklist…" />
        )}

        {bactiQuery.isError && !bactiQuery.data && (
          <ErrorState
            message={translateApiError(bactiQuery.error)}
            retry={() => void bactiQuery.refetch()}
          />
        )}

        {bactiQuery.data && !checklist && (
          <div className="rounded-md border border-dashed border-slate-800 bg-slate-900/60 p-4 space-y-3">
            <p className="text-sm text-slate-200">
              No 2-step bacteriological sample tracker has been started for this work order yet.
            </p>
            <p className="font-mono text-[11px] text-slate-400">
              Category 2 watermain breaks require two consecutive clear samples at 24h and 48h
              followed by ORO sign-off.
            </p>
            {!effectiveReadOnly && (
              <Button
                variant="primary"
                disabled={createMutation.isPending}
                onClick={() => createMutation.mutate()}
              >
                {createMutation.isPending ? "Starting Tracker…" : "Start 24h + 48h Bacti Tracker"}
              </Button>
            )}
          </div>
        )}

        {checklist && (
          <>
            {checklist.status === "awaiting_2nd_clear_sample" && (
              <Alert variant="warning">
                <span className="font-mono text-xs font-semibold uppercase tracking-wider">
                  AWAITING 2ND CLEAR SAMPLE
                </span>{" "}
                — Sample 1 (24h) is clear. Record Sample 2 (48h) clear before ORO sign-off.
              </Alert>
            )}

            {checklist.status === "failed_resample_required" && (
              <Alert variant="error">
                Positive bacteriological result recorded. Re-flush main and collect replacement
                samples before requesting ORO clearance.
              </Alert>
            )}

            {checklist.break_repaired_at && (
              <p className="font-mono text-[11px] text-slate-400">
                Break repaired{" "}
                <time dateTime={checklist.break_repaired_at} className="text-slate-200">
                  {formatDateTime(checklist.break_repaired_at)}
                </time>
              </p>
            )}

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <SampleStepEditor
                stepNumber={1}
                horizonLabel="24h"
                result={checklist.sample_1_result}
                collectedAt={checklist.sample_1_collected_at}
                dueAt={checklist.sample_1_due_at}
                initialLabRef={checklist.sample_1_lab_ref}
                disabled={effectiveReadOnly || isCleared}
                isSaving={updateMutation.isPending}
                onSelectResult={(next, labRef) =>
                  updateMutation.mutate({
                    id: checklist.id,
                    patch: {
                      sample_1_result: next,
                      sample_1_collected_at:
                        checklist.sample_1_collected_at ?? new Date().toISOString(),
                      ...(labRef ? { sample_1_lab_ref: labRef } : {}),
                    },
                  })
                }
                onSaveLabRef={(labRef) =>
                  updateMutation.mutate({
                    id: checklist.id,
                    patch: {
                      sample_1_lab_ref: labRef || null,
                    },
                  })
                }
              />

              <SampleStepEditor
                stepNumber={2}
                horizonLabel="48h"
                result={checklist.sample_2_result}
                collectedAt={checklist.sample_2_collected_at}
                dueAt={checklist.sample_2_due_at}
                initialLabRef={checklist.sample_2_lab_ref}
                disabled={effectiveReadOnly || isCleared}
                isSaving={updateMutation.isPending}
                onSelectResult={(next, labRef) =>
                  updateMutation.mutate({
                    id: checklist.id,
                    patch: {
                      sample_2_result: next,
                      sample_2_collected_at:
                        checklist.sample_2_collected_at ?? new Date().toISOString(),
                      ...(labRef ? { sample_2_lab_ref: labRef } : {}),
                    },
                  })
                }
                onSaveLabRef={(labRef) =>
                  updateMutation.mutate({
                    id: checklist.id,
                    patch: {
                      sample_2_lab_ref: labRef || null,
                    },
                  })
                }
              />
            </div>

            {isCleared ? (
              <Alert variant="success">
                <div className="space-y-1">
                  <p className="font-mono text-xs font-semibold uppercase tracking-wider">
                    ORO Cleared
                    {checklist.oro_cleared_at
                      ? ` · ${formatDateTime(checklist.oro_cleared_at)}`
                      : ""}
                    {checklist.oro_cleared_by_name ? ` · ${checklist.oro_cleared_by_name}` : ""}
                  </p>
                  {checklist.oro_notes && (
                    <p className="text-xs text-emerald-100">{checklist.oro_notes}</p>
                  )}
                </div>
              </Alert>
            ) : effectiveCanOroClear && !effectiveReadOnly ? (
              <div className="rounded-md border border-slate-800 bg-slate-900/60 p-3 space-y-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-dashed border-slate-800 pb-1.5">
                  <h3 className="section-label-strong">ORO Clearance Sign-Off</h3>
                  <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                    Supervisor / Admin
                  </span>
                </div>
                <div>
                  <label
                    htmlFor={oroNotesId}
                    className="block font-mono text-[10px] uppercase tracking-[0.16em] text-slate-400"
                  >
                    ORO Notes (optional)
                  </label>
                  <input
                    id={oroNotesId}
                    type="text"
                    value={oroNotes}
                    onChange={(e) => setOroNotes(e.target.value)}
                    disabled={!bothSamplesClear || oroClearMutation.isPending}
                    placeholder="e.g. Both lab reports verified — boil water advisory lifted"
                    className="input text-xs"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-mono text-[11px] text-slate-400">
                    {bothSamplesClear
                      ? "Both 24h and 48h samples are Clear. Ready for ORO sign-off."
                      : "ORO Clear unlocks once both 24h and 48h samples are marked Clear."}
                  </p>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={!bothSamplesClear || oroClearMutation.isPending}
                    onClick={() => oroClearMutation.mutate({ id: checklist.id, notes: oroNotes })}
                  >
                    {oroClearMutation.isPending ? "Clearing…" : "ORO Clear"}
                  </Button>
                </div>
              </div>
            ) : (
              <p className="font-mono text-[11px] text-slate-400">
                Supervisor or Admin (ORO) sign-off is required once both 24h and 48h samples are
                marked Clear.
              </p>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}
