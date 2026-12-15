import type { PillTone } from "../../components/StatusPill";
import type {
  CrewDispatchStatus,
  DispatchPriority,
  IncomingQueueItem,
  SlaState,
} from "./dispatchPanelTypes";

/**
 * Pure SLA countdown, badge styling, distance formatting, and priority sorting
 * helpers for the Dispatcher workspace.
 */

export const SLA_TARGET_MINUTES: Record<DispatchPriority, number> = {
  emergency: 30,
  high: 120,
  normal: 480,
  low: 1440,
};

export const SLA_TARGET_LABELS: Record<DispatchPriority, string> = {
  emergency: "30m",
  high: "2h",
  normal: "8h",
  low: "24h",
};

export const PRIORITY_SORT_RANK: Record<DispatchPriority, number> = {
  emergency: 0,
  high: 1,
  normal: 2,
  low: 3,
};

export interface SlaBadgeStyle {
  tone: PillTone;
  label: string;
  className: string;
}

/**
 * WCAG 2.1 AA compliant badge tokens (all foregrounds >= 4.5:1 on slate-900/950),
 * aligned with `StatusPill` and `STYLE_GUIDE.md`.
 */
export const SLA_BADGE_STYLES: Record<SlaState, SlaBadgeStyle> = {
  ok: {
    tone: "success",
    label: "On Track",
    className: "bg-emerald-500/15 text-emerald-200 ring-emerald-500/30",
  },
  at_risk: {
    tone: "warning",
    label: "At Risk",
    className: "bg-amber-500/15 text-amber-200 ring-amber-500/40",
  },
  breached: {
    tone: "danger",
    label: "Breached",
    className: "bg-rose-500/15 text-rose-200 ring-rose-500/40",
  },
};

export const CREW_STATUS_TONE: Record<CrewDispatchStatus, PillTone> = {
  available: "success",
  en_route: "info",
  on_site: "warning",
  out_of_service: "muted",
};

export const CREW_STATUS_LABEL: Record<CrewDispatchStatus, string> = {
  available: "available",
  en_route: "en route",
  on_site: "on site",
  out_of_service: "out of service",
};

function formatMinuteSpan(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  if (safe < 60) {
    return `${safe}m`;
  }
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  return mins === 0 ? `${hours}h` : `${hours}h ${mins}m`;
}

/**
 * Format remaining SLA minutes into a concise monospace countdown label:
 * - `18`   -> `"18m left"`
 * - `135`  -> `"2h 15m left"`
 * - `120`  -> `"2h left"`
 * - `0`    -> `"0m left"`
 * - `-12`  -> `"12m OVERDUE"`
 * - `-135` -> `"2h 15m OVERDUE"`
 */
export function formatSlaCountdown(remainingMinutes: number): string {
  if (!Number.isFinite(remainingMinutes)) {
    return "—";
  }
  if (remainingMinutes < 0) {
    const overdue = Math.max(1, Math.round(Math.abs(remainingMinutes)));
    return `${formatMinuteSpan(overdue)} OVERDUE`;
  }
  return `${formatMinuteSpan(remainingMinutes)} left`;
}

/** Format a priority's SLA target budget (`30m`, `2h`, `8h`, `24h`). */
export function formatSlaTarget(priority: DispatchPriority, targetMinutes?: number): string {
  if (targetMinutes !== undefined && Number.isFinite(targetMinutes) && targetMinutes > 0) {
    return formatMinuteSpan(targetMinutes);
  }
  return SLA_TARGET_LABELS[priority] ?? "8h";
}

/**
 * Derive SLA state from remaining minutes and total SLA budget.
 * - `< 0`: `"breached"`
 * - `<= 25%` of target budget: `"at_risk"`
 * - otherwise: `"ok"`
 */
export function computeSlaState(remainingMinutes: number, targetMinutes: number): SlaState {
  if (remainingMinutes < 0) return "breached";
  const threshold = targetMinutes > 0 ? targetMinutes * 0.25 : 15;
  if (remainingMinutes <= threshold) return "at_risk";
  return "ok";
}

/**
 * Compute live remaining SLA minutes at `nowMs`. Prefers `sla_due_at` when valid
 * so countdown timers advance accurately every 30s; falls back to shifting
 * `sla_remaining_minutes` by elapsed time since `capturedAtMs`.
 */
export function computeLiveRemainingMinutes(
  item: Pick<IncomingQueueItem, "sla_due_at" | "sla_remaining_minutes">,
  nowMs: number,
  capturedAtMs?: number,
): number {
  if (item.sla_due_at) {
    const dueMs = Date.parse(item.sla_due_at);
    if (!Number.isNaN(dueMs)) {
      return (dueMs - nowMs) / 60_000;
    }
  }
  if (capturedAtMs !== undefined) {
    return item.sla_remaining_minutes - (nowMs - capturedAtMs) / 60_000;
  }
  return item.sla_remaining_minutes;
}

export function getSlaBadgeStyle(state: SlaState): SlaBadgeStyle {
  return SLA_BADGE_STYLES[state];
}

export function getPrioritySortRank(priority: string): number {
  if (priority in PRIORITY_SORT_RANK) {
    return PRIORITY_SORT_RANK[priority as DispatchPriority];
  }
  return 99;
}

/**
 * Comparator for incoming service requests:
 * 1. Priority: emergency > high > normal > low
 * 2. Age: oldest `reported_at` first
 * 3. Deterministic tie-breaker: `sr_number` ascending
 */
export function compareQueueItems(
  a: Pick<IncomingQueueItem, "priority" | "reported_at" | "sr_number">,
  b: Pick<IncomingQueueItem, "priority" | "reported_at" | "sr_number">,
): number {
  const rankDiff = getPrioritySortRank(a.priority) - getPrioritySortRank(b.priority);
  if (rankDiff !== 0) return rankDiff;

  const aTime = Date.parse(a.reported_at);
  const bTime = Date.parse(b.reported_at);
  const aValid = !Number.isNaN(aTime);
  const bValid = !Number.isNaN(bTime);
  if (aValid && bValid && aTime !== bTime) {
    return aTime - bTime;
  }
  if (aValid !== bValid) {
    return aValid ? -1 : 1;
  }

  return a.sr_number.localeCompare(b.sr_number);
}

/** Return a new array of queue items sorted by priority then oldest first. */
export function sortQueueItems<
  T extends Pick<IncomingQueueItem, "priority" | "reported_at" | "sr_number">,
>(items: readonly T[]): T[] {
  return [...items].sort(compareQueueItems);
}

/** Format distance in kilometres (or metres below 0.1 km) for crew badges. */
export function formatCrewDistance(
  distanceKm: number | null | undefined,
  distanceM?: number | null,
): string | null {
  const km =
    distanceKm !== null && distanceKm !== undefined && Number.isFinite(distanceKm)
      ? distanceKm
      : distanceM !== null && distanceM !== undefined && Number.isFinite(distanceM)
        ? distanceM / 1000
        : null;
  if (km === null || km < 0) return null;
  if (km < 0.1) {
    return `${Math.round(km * 1000)} m`;
  }
  return `${km.toFixed(1)} km`;
}

export function formatCrewStatusLabel(status: CrewDispatchStatus): string {
  return CREW_STATUS_LABEL[status] ?? status.replace(/_/g, " ");
}

export function formatCategoryLabel(category: string): string {
  return category.replace(/_/g, " ");
}
