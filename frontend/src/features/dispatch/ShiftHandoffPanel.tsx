import { type FormEvent, useId, useMemo, useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Panel } from "../../components/Panel";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import { formatDateTime } from "../../lib/format";
import type {
  CreateHandoffInput,
  DispatchHandoffItem,
  DispatchOperatorOption,
  HandoffEntryType,
  HandoffSeverity,
} from "./dispatchPanelTypes";

export interface ShiftHandoffPanelProps {
  entries: readonly DispatchHandoffItem[];
  /** Optional list of operators for the on-call operator picker. */
  operators?: readonly DispatchOperatorOption[];
  loading?: boolean;
  error?: string | null;
  submitError?: string | null;
  submitting?: boolean;
  acknowledgingId?: number | null;
  /** Hide composer form and mutating actions for readonly roles. */
  readOnly?: boolean;
  /** Allow acknowledging unacknowledged handoffs (supervisors/admins). Defaults to `!readOnly`. */
  canAcknowledge?: boolean;
  onCreateEntry: (input: CreateHandoffInput) => void | Promise<void>;
  onAcknowledge?: (entryId: number) => void | Promise<void>;
  onRetry?: () => void;
}

const SEVERITY_TONE: Record<HandoffSeverity, PillTone> = {
  info: "neutral",
  warning: "warning",
  urgent: "danger",
};

const SEVERITY_CHIP_ACTIVE: Record<HandoffSeverity, string> = {
  info: "border-slate-500/60 bg-slate-500/20 text-slate-100",
  warning: "border-amber-500/60 bg-amber-500/15 text-amber-200",
  urgent: "border-rose-500/60 bg-rose-500/15 text-rose-200",
};

const DEFAULT_SHIFT_BY_TYPE: Record<HandoffEntryType, string> = {
  shift_handoff: "Day → Afternoon",
  on_call_escalation: "After-Hours On-Call",
};

const SHIFT_PRESETS = ["Day → Afternoon", "Afternoon → Night", "After-Hours On-Call"] as const;

type FeedFilter = "all" | "unacknowledged";

export function ShiftHandoffPanel({
  entries,
  operators = [],
  loading = false,
  error = null,
  submitError = null,
  submitting = false,
  acknowledgingId = null,
  readOnly = false,
  canAcknowledge,
  onCreateEntry,
  onAcknowledge,
  onRetry,
}: ShiftHandoffPanelProps) {
  const allowAcknowledge = canAcknowledge ?? !readOnly;

  const shiftLabelId = useId();
  const shiftLabelErrorId = useId();
  const onCallSelectId = useId();
  const linkedSrId = useId();
  const linkedWoId = useId();
  const summaryId = useId();
  const summaryErrorId = useId();

  const [entryType, setEntryType] = useState<HandoffEntryType>("shift_handoff");
  const [severity, setSeverity] = useState<HandoffSeverity>("info");
  const [shiftLabel, setShiftLabel] = useState<string>(DEFAULT_SHIFT_BY_TYPE.shift_handoff);
  const [customShiftLabel, setCustomShiftLabel] = useState<boolean>(false);
  const [onCallUserId, setOnCallUserId] = useState<string>("");
  const [linkedSr, setLinkedSr] = useState<string>("");
  const [linkedWo, setLinkedWo] = useState<string>("");
  const [summary, setSummary] = useState<string>("");
  const [feedFilter, setFeedFilter] = useState<FeedFilter>("all");
  const [formErrors, setFormErrors] = useState<{ shiftLabel?: string; summary?: string }>({});

  const sortedEntries = useMemo(() => {
    return [...entries].sort((a, b) => {
      const diff = Date.parse(b.created_at) - Date.parse(a.created_at);
      if (Number.isFinite(diff) && diff !== 0) return diff;
      return b.id - a.id;
    });
  }, [entries]);

  const unacknowledgedCount = useMemo(
    () => sortedEntries.filter((e) => !e.acknowledged_at).length,
    [sortedEntries],
  );

  const visibleEntries = useMemo(() => {
    if (feedFilter === "unacknowledged") {
      return sortedEntries.filter((e) => !e.acknowledged_at);
    }
    return sortedEntries;
  }, [sortedEntries, feedFilter]);

  const handleEntryTypeChange = (next: HandoffEntryType) => {
    setEntryType(next);
    if (!customShiftLabel) {
      setShiftLabel(DEFAULT_SHIFT_BY_TYPE[next]);
    }
    if (next === "on_call_escalation" && severity === "info") {
      setSeverity("warning");
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (readOnly || submitting) return;

    const trimmedShift = shiftLabel.trim();
    const trimmedSummary = summary.trim();
    const nextErrors: { shiftLabel?: string; summary?: string } = {};

    if (!trimmedShift) {
      nextErrors.shiftLabel = "Shift label is required.";
    }
    if (!trimmedSummary) {
      nextErrors.summary = "Handoff summary is required.";
    }
    if (Object.keys(nextErrors).length > 0) {
      setFormErrors(nextErrors);
      return;
    }

    setFormErrors({});
    const payload: CreateHandoffInput = {
      entry_type: entryType,
      severity,
      shift_label: trimmedShift,
      summary: trimmedSummary,
      on_call_user_id: onCallUserId ? Number(onCallUserId) : null,
      linked_sr_number: linkedSr.trim() ? linkedSr.trim().toUpperCase() : null,
      linked_wo_number: linkedWo.trim() ? linkedWo.trim().toUpperCase() : null,
    };

    try {
      await onCreateEntry(payload);
      setSummary("");
      setLinkedSr("");
      setLinkedWo("");
    } catch {
      // Parent handles and surfaces submitError; preserve form values for retry.
    }
  };

  return (
    <Panel
      title="Shift Handoff & On-Call Escalations"
      trailing={
        <div className="flex flex-wrap items-center gap-2">
          {unacknowledgedCount > 0 ? (
            <StatusPill tone="warning" dot>
              {unacknowledgedCount} unacknowledged
            </StatusPill>
          ) : (
            <StatusPill tone="success" dot>
              All acknowledged
            </StatusPill>
          )}
          <span className="font-mono text-[11px] tabular-nums text-slate-400">
            {sortedEntries.length} logged
          </span>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Quick composer form */}
        {!readOnly && (
          <form
            onSubmit={(e) => void handleSubmit(e)}
            noValidate
            className="space-y-3 rounded-md border border-slate-800 bg-slate-900/60 p-3"
          >
            {submitError && <Alert variant="error">{submitError}</Alert>}

            {/* Entry type toggle + Severity chips */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                role="group"
                aria-label="Handoff entry type"
                className="inline-flex rounded border border-slate-800 bg-slate-950 p-0.5"
              >
                {(
                  [
                    { id: "shift_handoff", label: "Shift Handoff" },
                    { id: "on_call_escalation", label: "On-Call Escalation" },
                  ] as const
                ).map((opt) => {
                  const active = entryType === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleEntryTypeChange(opt.id)}
                      className={`rounded px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors ${
                        active
                          ? "bg-signal/15 text-signal ring-1 ring-signal/40"
                          : "text-slate-300 hover:text-slate-100"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div role="group" aria-label="Entry severity" className="flex items-center gap-1.5">
                {(
                  [
                    { id: "info", label: "Info" },
                    { id: "warning", label: "Warning" },
                    { id: "urgent", label: "Urgent" },
                  ] as const
                ).map((chip) => {
                  const active = severity === chip.id;
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSeverity(chip.id)}
                      className={`rounded border px-2 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors ${
                        active
                          ? SEVERITY_CHIP_ACTIVE[chip.id]
                          : "border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700 hover:text-slate-100"
                      }`}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Shift label + On-call operator */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor={shiftLabelId} className="section-label block">
                  Shift Label
                </label>
                <input
                  id={shiftLabelId}
                  type="text"
                  value={shiftLabel}
                  onChange={(e) => {
                    setShiftLabel(e.target.value);
                    setCustomShiftLabel(true);
                    if (formErrors.shiftLabel) {
                      setFormErrors((prev) => ({ ...prev, shiftLabel: undefined }));
                    }
                  }}
                  placeholder="Day → Afternoon"
                  aria-invalid={Boolean(formErrors.shiftLabel)}
                  aria-describedby={formErrors.shiftLabel ? shiftLabelErrorId : undefined}
                  className="input font-mono text-xs"
                />
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {SHIFT_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setShiftLabel(preset);
                        setCustomShiftLabel(true);
                        if (formErrors.shiftLabel) {
                          setFormErrors((prev) => ({ ...prev, shiftLabel: undefined }));
                        }
                      }}
                      className="rounded border border-slate-800 bg-slate-950/60 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 transition-colors hover:border-slate-700 hover:text-slate-100"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                {formErrors.shiftLabel && (
                  <p id={shiftLabelErrorId} className="mt-1 text-xs text-rose-300">
                    {formErrors.shiftLabel}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor={onCallSelectId} className="section-label block">
                  On-Call Operator (Optional)
                </label>
                <select
                  id={onCallSelectId}
                  value={onCallUserId}
                  onChange={(e) => setOnCallUserId(e.target.value)}
                  className="input text-xs"
                >
                  <option value="">— None —</option>
                  {operators.map((op) => (
                    <option key={op.id} value={String(op.id)}>
                      {op.full_name}
                      {op.role ? ` (${op.role})` : ""}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Linked SR / WO codes */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor={linkedSrId} className="section-label block">
                  Linked SR Code (Optional)
                </label>
                <input
                  id={linkedSrId}
                  type="text"
                  value={linkedSr}
                  onChange={(e) => setLinkedSr(e.target.value)}
                  placeholder="SR-2026-0042"
                  className="input font-mono text-xs uppercase"
                />
              </div>
              <div>
                <label htmlFor={linkedWoId} className="section-label block">
                  Linked WO Code (Optional)
                </label>
                <input
                  id={linkedWoId}
                  type="text"
                  value={linkedWo}
                  onChange={(e) => setLinkedWo(e.target.value)}
                  placeholder="WO-2026-0118"
                  className="input font-mono text-xs uppercase"
                />
              </div>
            </div>

            {/* Summary textarea */}
            <div>
              <label htmlFor={summaryId} className="section-label block">
                Handoff Summary
              </label>
              <textarea
                id={summaryId}
                rows={3}
                value={summary}
                onChange={(e) => {
                  setSummary(e.target.value);
                  if (formErrors.summary) {
                    setFormErrors((prev) => ({ ...prev, summary: undefined }));
                  }
                }}
                placeholder="Open valves, active main breaks, pending caller callbacks, or after-hours escalation instructions…"
                aria-invalid={Boolean(formErrors.summary)}
                aria-describedby={formErrors.summary ? summaryErrorId : undefined}
                className="input text-sm"
              />
              {formErrors.summary && (
                <p id={summaryErrorId} className="mt-1 text-xs text-rose-300">
                  {formErrors.summary}
                </p>
              )}
            </div>

            {/* Single #67e8f9 primary CTA */}
            <div className="flex items-center justify-end border-t border-dashed border-slate-800 pt-2.5">
              <Button variant="primary" size="sm" type="submit" disabled={submitting}>
                {submitting
                  ? "Logging…"
                  : entryType === "on_call_escalation"
                    ? "Log On-Call Escalation"
                    : "Log Shift Handoff"}
              </Button>
            </div>
          </form>
        )}

        {/* Log feed header + filter */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-slate-800 pb-2">
          <h3 className="section-label-strong">Handoff Log Feed</h3>
          <div role="group" aria-label="Filter handoff log" className="flex items-center gap-1.5">
            {(
              [
                { id: "all", label: "All", count: sortedEntries.length },
                { id: "unacknowledged", label: "Unacknowledged", count: unacknowledgedCount },
              ] as const
            ).map((chip) => {
              const active = feedFilter === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFeedFilter(chip.id)}
                  className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 font-mono text-[11px] uppercase tracking-wider transition-colors ${
                    active
                      ? "border-signal/50 bg-signal/15 text-signal"
                      : "border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700 hover:text-slate-100"
                  }`}
                >
                  <span>{chip.label}</span>
                  <span className="tabular-nums text-slate-400">{chip.count}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Chronological log feed */}
        {loading && sortedEntries.length === 0 ? (
          <LoadingState label="Loading shift handoff log…" />
        ) : error ? (
          <ErrorState message={error} retry={onRetry} />
        ) : visibleEntries.length === 0 ? (
          <EmptyState
            title={
              sortedEntries.length === 0
                ? "No shift handoff entries logged yet."
                : "No unacknowledged handoff entries."
            }
            hint={
              sortedEntries.length === 0
                ? "Record shift turnover notes or after-hours escalations above."
                : "Every shift handoff and escalation has been acknowledged."
            }
          />
        ) : (
          <ol className="space-y-2.5" aria-label="Shift handoff and escalation log">
            {visibleEntries.map((entry) => {
              const isAcknowledged = Boolean(entry.acknowledged_at);
              const isAcknowledging = acknowledgingId === entry.id;
              return (
                <li
                  key={entry.id}
                  className={`rounded-md border p-3 ${
                    !isAcknowledged && entry.severity === "urgent"
                      ? "border-rose-500/40 bg-slate-900/80"
                      : "border-slate-800 bg-slate-900/60"
                  }`}
                >
                  {/* Top row: entry type, severity, shift label, timestamp */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusPill
                        tone={entry.entry_type === "on_call_escalation" ? "warning" : "info"}
                      >
                        {entry.entry_type === "on_call_escalation"
                          ? "On-Call Escalation"
                          : "Shift Handoff"}
                      </StatusPill>
                      <StatusPill tone={SEVERITY_TONE[entry.severity]} dot>
                        {entry.severity}
                      </StatusPill>
                      <span className="font-mono text-xs text-slate-200">{entry.shift_label}</span>
                    </div>
                    <span className="font-mono text-[11px] tabular-nums text-slate-400">
                      {entry.created_by_name ? `${entry.created_by_name} · ` : ""}
                      {formatDateTime(entry.created_at)}
                    </span>
                  </div>

                  {/* Summary */}
                  <p className="mt-2 whitespace-pre-wrap text-sm text-slate-100">{entry.summary}</p>

                  {/* Metadata badges + Acknowledge action */}
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-slate-800 pt-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {entry.on_call_user_name && (
                        <span className="inline-flex items-center gap-1 rounded border border-slate-800 bg-slate-950/60 px-2 py-0.5 font-mono text-[11px] text-slate-200">
                          <span className="text-slate-400">On-Call:</span>
                          {entry.on_call_user_name}
                        </span>
                      )}
                      {entry.linked_sr_number && (
                        <span className="inline-flex items-center rounded border border-slate-800 bg-slate-950/60 px-2 py-0.5 font-mono text-[11px] text-signal">
                          {entry.linked_sr_number}
                        </span>
                      )}
                      {entry.linked_wo_number && (
                        <span className="inline-flex items-center rounded border border-slate-800 bg-slate-950/60 px-2 py-0.5 font-mono text-[11px] text-cyan-200">
                          {entry.linked_wo_number}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {isAcknowledged ? (
                        <span className="inline-flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-slate-400">
                          <StatusPill tone="success" dot>
                            Acknowledged
                          </StatusPill>
                          <span>
                            {entry.acknowledged_by_name
                              ? `by ${entry.acknowledged_by_name} · `
                              : ""}
                            {formatDateTime(entry.acknowledged_at)}
                          </span>
                        </span>
                      ) : allowAcknowledge && onAcknowledge ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={isAcknowledging}
                          onClick={() => void onAcknowledge(entry.id)}
                        >
                          {isAcknowledging ? "Acknowledging…" : "Acknowledge"}
                        </Button>
                      ) : (
                        <StatusPill tone="warning" dot>
                          Unacknowledged
                        </StatusPill>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </Panel>
  );
}
