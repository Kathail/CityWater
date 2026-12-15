import { useId, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Panel } from "../../../components/Panel";
import { EmptyState, ErrorState, LoadingState } from "../../../components/States";
import { StatusPill } from "../../../components/StatusPill";
import { formatDate } from "../../../lib/format";
import {
  PLANNER_ASSET_CLASSES,
  REGULATORY_FRAMEWORKS,
  getComplianceDashboard,
  type ComplianceStatus,
} from "../../../lib/plannerApi";
import { translateApiError } from "../../../lib/translateApiError";
import { useDebouncedValue } from "../../../lib/useDebouncedValue";
import {
  SafeAssetLink,
  complianceStatusLabel,
  complianceStatusTone,
} from "../plannerShared";

// ============================================================================
// Tab 1: Regulatory Compliance
// ============================================================================

export function ComplianceTab({ tenantSlug }: { tenantSlug?: string }) {
  const [framework, setFramework] = useState("all");
  const [classCode, setClassCode] = useState("all");
  const [status, setStatus] = useState<ComplianceStatus | "all">("all");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 250);

  const fwId = useId();
  const classId = useId();
  const statusId = useId();
  const searchId = useId();

  const query = useQuery({
    queryKey: ["planner", "compliance", { framework, classCode, status, search: debouncedSearch }],
    queryFn: () =>
      getComplianceDashboard({
        framework,
        class_code: classCode,
        status,
        q: debouncedSearch,
      }),
    placeholderData: keepPreviousData,
  });

  if (query.isLoading && !query.data)
    return <LoadingState label="Loading regulatory compliance…" />;
  if (query.isError && !query.data) {
    return (
      <ErrorState
        message={translateApiError(query.error)}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const data = query.data;
  const summary = data?.summary ?? {
    total_assets: 0,
    overdue_count: 0,
    due_quarter_count: 0,
    compliant_count: 0,
    compliance_pct: 0,
  };
  const items = data?.items ?? [];
  const frameworks = data?.by_framework ?? [];

  const pctColor =
    summary.compliance_pct >= 90
      ? "text-emerald-200"
      : summary.compliance_pct >= 75
        ? "text-amber-200"
        : "text-rose-200";

  return (
    <div className="space-y-4">
      {/* KPI strip - single editorial serif numeral on Compliance % */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
          <p className="section-label">Compliance %</p>
          <p className={`mt-1 font-display text-4xl leading-none ${pctColor}`}>
            {summary.compliance_pct.toFixed(1)}%
          </p>
          <p className="mt-2 font-mono text-xs text-slate-400">
            {summary.compliant_count} / {summary.total_assets} regulated assets on schedule
          </p>
        </div>

        <div className="rounded-md border border-rose-500/30 bg-rose-500/5 p-4">
          <p className="section-label text-rose-200">Overdue</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-rose-200">
            {summary.overdue_count}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">Past regulatory interval</p>
        </div>

        <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-4">
          <p className="section-label text-amber-200">Due This Quarter</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-amber-200">
            {summary.due_quarter_count}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">Next 90 days window</p>
        </div>

        <div className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
          <p className="section-label">Compliant</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-emerald-200">
            {summary.compliant_count}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">Within inspection interval</p>
        </div>
      </div>

      {/* Framework breakdown cards */}
      {frameworks.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {frameworks.map((fw) => {
            const active = framework === fw.framework;
            return (
              <button
                key={fw.framework}
                type="button"
                onClick={() => setFramework(active ? "all" : fw.framework)}
                className={`rounded-md border p-3 text-left transition-colors ${
                  active
                    ? "border-signal/60 bg-signal/10"
                    : "border-slate-800 bg-slate-900/40 hover:border-slate-700 hover:bg-slate-900"
                }`}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-slate-100">
                    {fw.framework}
                  </span>
                  <span className="font-mono text-xs text-signal">
                    {fw.compliance_pct.toFixed(0)}%
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap gap-3 font-mono text-[11px] text-slate-400">
                  <span className={fw.overdue_count > 0 ? "text-rose-300" : "text-slate-400"}>
                    {fw.overdue_count} overdue
                  </span>
                  <span>{fw.due_quarter_count} due Q</span>
                  <span>{fw.total_assets} total</span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Filter bar */}
      <Panel
        title="Asset compliance schedule"
        trailing={
          <span className="font-mono text-xs text-slate-400">
            {data?.total ?? items.length} rows
          </span>
        }
      >
        <div className="mb-4 grid gap-3 border-b border-dashed border-slate-800 pb-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor={fwId} className="section-label">
              Framework
            </label>
            <select
              id={fwId}
              className="input"
              value={framework}
              onChange={(e) => setFramework(e.target.value)}
            >
              <option value="all">All frameworks</option>
              {REGULATORY_FRAMEWORKS.map((fw) => (
                <option key={fw.value} value={fw.value}>
                  {fw.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={classId} className="section-label">
              Asset class
            </label>
            <select
              id={classId}
              className="input"
              value={classCode}
              onChange={(e) => setClassCode(e.target.value)}
            >
              <option value="all">All classes</option>
              {PLANNER_ASSET_CLASSES.map((ac) => (
                <option key={ac.code} value={ac.code}>
                  {ac.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={statusId} className="section-label">
              Compliance status
            </label>
            <select
              id={statusId}
              className="input"
              value={status}
              onChange={(e) => setStatus(e.target.value as ComplianceStatus | "all")}
            >
              <option value="all">All statuses</option>
              <option value="overdue">Overdue</option>
              <option value="due_quarter">Due This Quarter</option>
              <option value="compliant">Compliant</option>
            </select>
          </div>

          <div>
            <label htmlFor={searchId} className="section-label">
              Search
            </label>
            <input
              id={searchId}
              type="search"
              className="input"
              placeholder="Asset UID, rule, street…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {items.length === 0 ? (
          <EmptyState
            title="No compliance records match these filters"
            hint="Adjust framework, class, or status filters to inspect other regulated assets."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-dashed border-slate-800 text-slate-400">
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Asset
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Class
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Framework
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    PM Rule / Interval
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Last Completed
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Next Due
                  </th>
                  <th className="py-2 font-mono text-[11px] uppercase tracking-wider">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-dashed divide-slate-800/80">
                {items.map((row) => (
                  <tr
                    key={`${row.asset_uid}-${row.rule_id ?? row.rule_name}`}
                    className="hover:bg-slate-900/50"
                  >
                    <td className="py-2.5 pr-3">
                      <SafeAssetLink slug={tenantSlug} assetUid={row.asset_uid} />
                      {row.location_label && (
                        <p className="text-xs text-slate-400">{row.location_label}</p>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-300">
                      {row.class_code}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-200">
                      {row.framework}
                    </td>
                    <td className="py-2.5 pr-3">
                      <p className="text-sm text-slate-100">{row.rule_name}</p>
                      <p className="font-mono text-xs text-slate-400">{row.interval_days} days</p>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-300">
                      {row.last_completed_at ? formatDate(row.last_completed_at) : "Never"}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-200">
                      {row.next_due_at ? formatDate(row.next_due_at) : "—"}
                    </td>
                    <td className="py-2.5">
                      <div className="flex flex-col items-start gap-1">
                        <StatusPill tone={complianceStatusTone(row.status)} dot>
                          {complianceStatusLabel(row.status)}
                        </StatusPill>
                        {row.status === "overdue" && row.days_overdue > 0 && (
                          <span className="font-mono text-[11px] text-rose-300">
                            {row.days_overdue}d overdue
                          </span>
                        )}
                        {row.status === "due_quarter" && row.days_until_due !== null && (
                          <span className="font-mono text-[11px] text-amber-200">
                            in {row.days_until_due}d
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

// ============================================================================
// Tab 2: Conditional JSONB PM Rules
// ============================================================================

