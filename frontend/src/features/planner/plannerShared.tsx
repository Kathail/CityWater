/* eslint-disable react-refresh/only-export-components */
import { Link, useInRouterContext } from "react-router-dom";
import type { PillTone } from "../../components/StatusPill";
import type {
  BacklogSeverity,
  BacklogStatus,
  ComplianceStatus,
  ProgramStatus,
} from "../../lib/plannerApi";

export const CLUSTER_COLORS = [
  "#67e8f9", // signal cyan
  "#34d399", // emerald
  "#fbbf24", // amber
  "#a78bfa", // violet
  "#38bdf8", // sky
  "#fb7185", // rose
];

export function complianceStatusTone(status: ComplianceStatus): PillTone {
  switch (status) {
    case "overdue":
      return "danger";
    case "due_quarter":
      return "warning";
    case "compliant":
      return "success";
  }
}

export function complianceStatusLabel(status: ComplianceStatus): string {
  switch (status) {
    case "overdue":
      return "Overdue";
    case "due_quarter":
      return "Due This Quarter";
    case "compliant":
      return "Compliant";
  }
}

export function severityTone(severity: BacklogSeverity): PillTone {
  switch (severity) {
    case "critical":
      return "danger";
    case "high":
      return "warning";
    case "medium":
      return "info";
    case "low":
      return "neutral";
  }
}

export function backlogStatusTone(status: BacklogStatus): PillTone {
  switch (status) {
    case "open":
      return "info";
    case "deferred":
      return "warning";
    case "converted":
      return "success";
    case "closed":
      return "muted";
  }
}

export function agingTone(days: number): PillTone {
  if (days >= 90) return "danger";
  if (days >= 31) return "warning";
  return "neutral";
}

export function programStatusTone(status: ProgramStatus): PillTone {
  switch (status) {
    case "active":
      return "info";
    case "completed":
      return "success";
    case "paused":
      return "warning";
    case "planned":
      return "neutral";
  }
}

export function SafeAssetLink({ slug, assetUid }: { slug?: string; assetUid: string }) {
  const inRouter = useInRouterContext();
  if (inRouter && slug) {
    return (
      <Link
        to={`/${encodeURIComponent(slug)}/assets/${encodeURIComponent(assetUid)}`}
        className="font-mono text-xs font-medium text-signal hover:underline"
      >
        {assetUid}
      </Link>
    );
  }
  return <span className="font-mono text-xs font-medium text-signal">{assetUid}</span>;
}

export function SafeWoLink({ slug, woNumber }: { slug?: string; woNumber: string }) {
  const inRouter = useInRouterContext();
  if (inRouter && slug) {
    return (
      <Link
        to={`/${encodeURIComponent(slug)}/work-orders/${encodeURIComponent(woNumber)}`}
        className="font-mono text-xs font-medium text-emerald-200 hover:underline"
      >
        {woNumber}
      </Link>
    );
  }
  return <span className="font-mono text-xs font-medium text-emerald-200">{woNumber}</span>;
}
