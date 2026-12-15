import { useEffect, useMemo, useState } from "react";
import { Button } from "../../components/Button";
import { Panel } from "../../components/Panel";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import { formatRelative } from "../../lib/format";
import { DOMAIN_DOT, DOMAIN_LABEL_SHORT } from "../../lib/theme";
import type {
  DispatchCrewSummary,
  DispatchPriority,
  IncomingQueueItem,
  SlaState,
} from "./dispatchPanelTypes";
import {
  SLA_TARGET_MINUTES,
  computeLiveRemainingMinutes,
  computeSlaState,
  formatCategoryLabel,
  formatCrewDistance,
  formatCrewStatusLabel,
  formatSlaCountdown,
  formatSlaTarget,
  getSlaBadgeStyle,
  sortQueueItems,
} from "./slaUtils";

const CREW_STATUS_DOT: Record<string, string> = {
  available: "bg-emerald-400",
  en_route: "bg-signal",
  on_site: "bg-amber-400",
  out_of_service: "bg-slate-500",
};

type QueueFilter = "all" | "emergency" | "sla_risk";

const PRIORITY_TONE: Record<DispatchPriority, PillTone> = {
  emergency: "danger",
  high: "warning",
  normal: "info",
  low: "muted",
};

const DOMAIN_KEY_MAP: Record<string, string> = {
  water: "water_system",
  sewer: "sewer_system",
  storm: "storm_system",
};

export interface IncomingQueuePanelProps {
  items: IncomingQueueItem[];
  /** Optional full crew roster for manual override selection. */
  crews?: DispatchCrewSummary[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** SR currently being assigned - disables its CTA and displays progress. */
  assigningSrNumber?: string | null;
  /** Currently focused SR on the live dispatch map. */
  selectedSrNumber?: string | null;
  /** Hide mutating controls (Assign Nearest, crew override, Notify Caller) for readonly roles. */
  readOnly?: boolean;
  onAssignNearest: (srNumber: string, crewId?: number) => void | Promise<void>;
  onNotifyCaller: (item: IncomingQueueItem) => void;
  onFocusOnMap?: (item: IncomingQueueItem) => void;
}

interface EnrichedQueueItem {
  item: IncomingQueueItem;
  liveRemainingMinutes: number;
  liveSlaState: SlaState;
  targetMinutes: number;
}

export function IncomingQueuePanel({
  items,
  crews = [],
  loading = false,
  error = null,
  onRetry,
  assigningSrNumber = null,
  selectedSrNumber = null,
  readOnly = false,
  onAssignNearest,
  onNotifyCaller,
  onFocusOnMap,
}: IncomingQueuePanelProps) {
  const [filter, setFilter] = useState<QueueFilter>("all");
  const [crewOverrides, setCrewOverrides] = useState<Record<string, number | undefined>>({});
  const [capturedAtMs, setCapturedAtMs] = useState<number>(() => Date.now());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Reset reference snapshot whenever fresh queue data arrives from the server.
  useEffect(() => {
    const now = Date.now();
    setCapturedAtMs(now);
    setNowMs(now);
  }, [items]);

  // Live SLA timer refresh every 30s.
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  const enrichedItems = useMemo<EnrichedQueueItem[]>(() => {
    const sorted = sortQueueItems(items);
    return sorted.map((item) => {
      const targetMinutes =
        item.sla_target_minutes > 0
          ? item.sla_target_minutes
          : (SLA_TARGET_MINUTES[item.priority] ?? 480);
      const liveRemainingMinutes = computeLiveRemainingMinutes(item, nowMs, capturedAtMs);
      const liveSlaState = computeSlaState(liveRemainingMinutes, targetMinutes);
      return {
        item,
        liveRemainingMinutes,
        liveSlaState,
        targetMinutes,
      };
    });
  }, [items, nowMs, capturedAtMs]);

  const counts = useMemo(() => {
    let emergency = 0;
    let slaRisk = 0;
    for (const entry of enrichedItems) {
      if (entry.item.priority === "emergency") emergency += 1;
      if (entry.liveSlaState === "at_risk" || entry.liveSlaState === "breached") slaRisk += 1;
    }
    return {
      all: enrichedItems.length,
      emergency,
      slaRisk,
    };
  }, [enrichedItems]);

  const visibleItems = useMemo(() => {
    if (filter === "emergency") {
      return enrichedItems.filter((e) => e.item.priority === "emergency");
    }
    if (filter === "sla_risk") {
      return enrichedItems.filter(
        (e) => e.liveSlaState === "at_risk" || e.liveSlaState === "breached",
      );
    }
    return enrichedItems;
  }, [enrichedItems, filter]);

  const handleAssign = (srNumber: string) => {
    const overrideId = crewOverrides[srNumber];
    if (overrideId !== undefined) {
      void onAssignNearest(srNumber, overrideId);
    } else {
      void onAssignNearest(srNumber);
    }
  };

  return (
    <Panel
      title="Incoming Queue"
      trailing={
        <div className="flex flex-wrap items-center gap-2">
          {counts.emergency > 0 && (
            <span className="relative inline-flex items-center">
              <span
                aria-hidden="true"
                className="absolute -left-0.5 inline-flex h-2 w-2 animate-ping-slow rounded-full bg-rose-400/60"
              />
              <span
                aria-hidden="true"
                className="relative h-2 w-2 rounded-full bg-rose-400 animate-pulse-soft"
              />
              <span className="ml-2 font-mono text-[10px] uppercase tracking-wider text-rose-200">
                {counts.emergency} EMERGENCY
              </span>
            </span>
          )}
          {readOnly && <StatusPill tone="muted">Read-only</StatusPill>}
          <span className="font-mono text-[11px] tabular-nums text-slate-400">
            {counts.all} queued
          </span>
        </div>
      }
    >
      {/* Filter chips */}
      <div
        role="group"
        aria-label="Filter incoming queue"
        className="mb-3 flex flex-wrap items-center gap-1.5 border-b border-dashed border-slate-800 pb-3"
      >
        {(
          [
            { id: "all", label: "All", count: counts.all },
            { id: "emergency", label: "Emergency", count: counts.emergency },
            { id: "sla_risk", label: "SLA At Risk / Breached", count: counts.slaRisk },
          ] as const
        ).map((chip) => {
          const active = filter === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(chip.id)}
              className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors ${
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

      {loading && items.length === 0 ? (
        <LoadingState label="Loading incoming dispatch queue…" />
      ) : error ? (
        <ErrorState message={error} retry={onRetry} />
      ) : visibleItems.length === 0 ? (
        <EmptyState
          title={
            items.length === 0
              ? "Incoming dispatch queue is clear."
              : "No incoming requests match this filter."
          }
          hint={
            items.length === 0
              ? "New and triaged service requests will appear here automatically."
              : "Switch back to All to inspect every queued service request."
          }
        />
      ) : (
        <ul className="space-y-3" aria-label="Priority-sorted incoming service requests">
          {visibleItems.map(({ item, liveRemainingMinutes, liveSlaState, targetMinutes }) => {
            const slaStyle = getSlaBadgeStyle(liveSlaState);
            const countdown = formatSlaCountdown(liveRemainingMinutes);
            const targetLabel = formatSlaTarget(item.priority, targetMinutes);
            const domainKey = DOMAIN_KEY_MAP[item.domain] ?? item.domain;
            const domainDot = DOMAIN_DOT[domainKey] ?? "bg-slate-400";
            const domainShort = DOMAIN_LABEL_SHORT[domainKey] ?? item.domain;
            const isSelected = selectedSrNumber === item.sr_number;
            const isAssigning = assigningSrNumber === item.sr_number;
            const selectedCrewId = crewOverrides[item.sr_number];
            const nearestCrews = item.nearest_crews.slice(0, 3);
            const topNearest = nearestCrews[0];
            const selectId = `crew-override-${item.sr_number}`;

            // Merge nearest crews + general crew roster without duplicate IDs
            const seenCrewIds = new Set(item.nearest_crews.map((c) => c.crew_id));
            const extraCrews = crews.filter((c) => !seenCrewIds.has(c.id));

            return (
              <li
                key={item.sr_number}
                data-sr-number={item.sr_number}
                className={`rounded-md border p-3 transition-colors ${
                  isSelected
                    ? "border-signal/60 bg-slate-900"
                    : liveSlaState === "breached"
                      ? "border-rose-500/40 bg-slate-900/80"
                      : "border-slate-800 bg-slate-900/60"
                }`}
              >
                {/* Row 1: SR identifier, priority, domain, and live SLA badge */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="font-mono text-xs font-semibold text-slate-100">
                      {item.sr_number}
                    </span>
                    <StatusPill tone={PRIORITY_TONE[item.priority]} dot>
                      {item.priority}
                    </StatusPill>
                    <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-slate-300">
                      <span
                        aria-hidden="true"
                        className={`inline-block h-1.5 w-1.5 rounded-full ${domainDot}`}
                      />
                      {domainShort}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">
                      {formatCategoryLabel(item.category)}
                    </span>
                  </div>

                  <div
                    className="flex items-center gap-1.5"
                    aria-label={`SLA ${targetLabel}: ${countdown} (${slaStyle.label})`}
                  >
                    <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                      SLA {targetLabel}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums ring-1 ${slaStyle.className}`}
                    >
                      <span
                        aria-hidden="true"
                        className="inline-block h-1.5 w-1.5 rounded-full bg-current"
                      />
                      {countdown}
                    </span>
                  </div>
                </div>

                {/* Row 2: Address, caller metadata, and description */}
                <div className="mt-2 space-y-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-sm font-medium text-slate-100">
                      {item.reported_address ?? "Address not provided"}
                    </p>
                    <span className="font-mono text-[11px] text-slate-400">
                      {formatRelative(item.reported_at)}
                    </span>
                  </div>
                  {item.description && (
                    <p className="line-clamp-2 text-xs text-slate-300">{item.description}</p>
                  )}
                  {(item.caller_name || item.caller_phone || item.caller_email) && (
                    <p className="font-mono text-[11px] text-slate-400">
                      {[item.caller_name, item.caller_phone, item.caller_email]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                </div>

                {/* Row 3: Nearest available crews */}
                <div className="mt-2.5 border-t border-dashed border-slate-800 pt-2">
                  <p className="section-label mb-1.5">Nearest Crews</p>
                  {nearestCrews.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {nearestCrews.map((crew) => {
                        const dist = formatCrewDistance(crew.distance_km, crew.distance_m);
                        const statusLabel = formatCrewStatusLabel(crew.status);
                        const dotClass = CREW_STATUS_DOT[crew.status] ?? "bg-slate-400";
                        return (
                          <span
                            key={crew.crew_id}
                            className="inline-flex items-center gap-1.5 rounded border border-slate-800 bg-slate-950/60 px-2 py-0.5 font-mono text-[11px] text-slate-200"
                          >
                            <span
                              aria-hidden="true"
                              className={`inline-block h-1.5 w-1.5 rounded-full ${dotClass}`}
                            />
                            <span>
                              {dist ? `${dist} · ` : ""}
                              {crew.crew_name}
                              {` · ${statusLabel}`}
                            </span>
                          </span>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="font-mono text-[11px] text-slate-400">
                      No positioned available crews nearby
                    </p>
                  )}
                </div>

                {/* Row 4: Action bar (single #67e8f9 primary CTA + secondary actions) */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-slate-800 pt-2.5">
                  {!readOnly ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <label htmlFor={selectId} className="sr-only">
                        Crew override for {item.sr_number}
                      </label>
                      <select
                        id={selectId}
                        aria-label={`Crew override for ${item.sr_number}`}
                        value={selectedCrewId !== undefined ? String(selectedCrewId) : ""}
                        disabled={isAssigning}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setCrewOverrides((prev) => ({
                            ...prev,
                            [item.sr_number]: raw ? Number(raw) : undefined,
                          }));
                        }}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-200 focus:border-signal"
                      >
                        <option value="">
                          {topNearest
                            ? `Auto nearest (${topNearest.crew_name})`
                            : "Auto nearest crew"}
                        </option>
                        {item.nearest_crews.map((crew) => {
                          const dist = formatCrewDistance(crew.distance_km, crew.distance_m);
                          return (
                            <option key={crew.crew_id} value={String(crew.crew_id)}>
                              {crew.crew_name}
                              {dist ? ` (${dist})` : ""} · {formatCrewStatusLabel(crew.status)}
                            </option>
                          );
                        })}
                        {extraCrews.map((crew) => (
                          <option key={crew.id} value={String(crew.id)}>
                            {crew.name} · {formatCrewStatusLabel(crew.status)}
                          </option>
                        ))}
                      </select>

                      <Button
                        variant="primary"
                        size="sm"
                        disabled={isAssigning}
                        onClick={() => handleAssign(item.sr_number)}
                      >
                        {isAssigning
                          ? "Assigning…"
                          : selectedCrewId !== undefined
                            ? "Assign Crew"
                            : "Assign Nearest"}
                      </Button>

                      <Button variant="secondary" size="sm" onClick={() => onNotifyCaller(item)}>
                        Notify Caller
                      </Button>
                    </div>
                  ) : (
                    <span className="font-mono text-[11px] text-slate-400">
                      Dispatch actions restricted
                    </span>
                  )}

                  {onFocusOnMap && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onFocusOnMap(item)}
                      aria-pressed={isSelected}
                    >
                      Focus on Map
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
