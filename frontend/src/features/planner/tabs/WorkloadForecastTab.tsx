import { useId, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Panel } from "../../../components/Panel";
import { EmptyState, ErrorState, LoadingState } from "../../../components/States";
import { StatusPill } from "../../../components/StatusPill";
import { formatDate } from "../../../lib/format";
import {
  getWorkloadForecast,
} from "../../../lib/plannerApi";
import { translateApiError } from "../../../lib/translateApiError";
import { useDebouncedValue } from "../../../lib/useDebouncedValue";

export function ForecastTab() {
  const [capacityOverride, setCapacityOverride] = useState("");
  const debouncedCapacity = useDebouncedValue(capacityOverride, 250);
  const capId = useId();

  const parsedCapacity = Number(debouncedCapacity);
  const query = useQuery({
    queryKey: [
      "planner",
      "forecast",
      {
        weeks: 13,
        weekly_capacity_hours:
          Number.isFinite(parsedCapacity) && parsedCapacity > 0 ? parsedCapacity : undefined,
      },
    ],
    queryFn: () =>
      getWorkloadForecast({
        weeks: 13,
        weekly_capacity_hours:
          Number.isFinite(parsedCapacity) && parsedCapacity > 0 ? parsedCapacity : undefined,
      }),
    placeholderData: keepPreviousData,
  });

  if (query.isLoading && !query.data) {
    return <LoadingState label="Loading 90-day crew workload forecast…" />;
  }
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
  const weeks = data?.weeks ?? [];
  const summary = data?.summary ?? {
    total_demand_hours: 0,
    total_capacity_hours: 0,
    avg_utilization_pct: 0,
    overloaded_weeks: 0,
    weekly_capacity_hours: 160,
  };
  const aging = data?.deferred_aging ?? {
    bucket_0_30: { count: 0, estimated_hours: 0 },
    bucket_31_90: { count: 0, estimated_hours: 0 },
    bucket_90_plus: { count: 0, estimated_hours: 0 },
    total_deferred: 0,
    total_deferred_hours: 0,
  };

  const maxBarHours = Math.max(
    summary.weekly_capacity_hours * 1.25,
    ...weeks.map((w) => Math.max(w.total_hours, w.capacity_hours)),
    1,
  );
  const capacityLinePct = Math.min(100, (summary.weekly_capacity_hours / maxBarHours) * 100);

  return (
    <div className="space-y-4">
      {/* Top 90-day KPI strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
          <p className="section-label">90-Day Demand</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-100">
            {summary.total_demand_hours.toFixed(0)}h
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">PM + scheduled + backlog</p>
        </div>

        <div className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
          <p className="section-label">90-Day Capacity</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-100">
            {summary.total_capacity_hours.toFixed(0)}h
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">
            {summary.weekly_capacity_hours}h / week baseline
          </p>
        </div>

        <div className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
          <p className="section-label">Avg Utilization</p>
          <p
            className={`mt-2 font-mono text-2xl font-semibold ${
              summary.avg_utilization_pct > 100
                ? "text-rose-200"
                : summary.avg_utilization_pct >= 85
                  ? "text-amber-200"
                  : "text-signal"
            }`}
          >
            {summary.avg_utilization_pct.toFixed(1)}%
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">Across 13-week horizon</p>
        </div>

        <div
          className={`rounded-md border p-4 ${
            summary.overloaded_weeks > 0
              ? "border-rose-500/40 bg-rose-500/5"
              : "border-slate-800 bg-slate-900/60"
          }`}
        >
          <p className="section-label">Overloaded Weeks</p>
          <p
            className={`mt-2 font-mono text-2xl font-semibold ${
              summary.overloaded_weeks > 0 ? "text-rose-200" : "text-emerald-200"
            }`}
          >
            {summary.overloaded_weeks} / {weeks.length || 13}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">Exceeding crew capacity</p>
        </div>
      </div>

      {/* Deferred-PM Aging Bucket Cards */}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-baseline justify-between">
            <p className="section-label">Deferred Aging · 0–30d</p>
            <StatusPill tone="neutral">0–30d</StatusPill>
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-100">
            {aging.bucket_0_30.count}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">
            {aging.bucket_0_30.estimated_hours.toFixed(1)} est. hrs deferred
          </p>
        </div>

        <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-4">
          <div className="flex items-baseline justify-between">
            <p className="section-label text-amber-200">Deferred Aging · 31–90d</p>
            <StatusPill tone="warning">31–90d</StatusPill>
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-amber-200">
            {aging.bucket_31_90.count}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">
            {aging.bucket_31_90.estimated_hours.toFixed(1)} est. hrs deferred
          </p>
        </div>

        <div className="rounded-md border border-rose-500/30 bg-rose-500/5 p-4">
          <div className="flex items-baseline justify-between">
            <p className="section-label text-rose-200">Deferred Aging · 90d+</p>
            <StatusPill tone="danger">90d+</StatusPill>
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-rose-200">
            {aging.bucket_90_plus.count}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">
            {aging.bucket_90_plus.estimated_hours.toFixed(1)} est. hrs deferred
          </p>
        </div>
      </div>

      {/* 13-week Workload vs Capacity Bar Chart */}
      <Panel
        title="13-week crew workload vs. capacity"
        trailing={
          <div className="flex items-center gap-2">
            <label htmlFor={capId} className="section-label">
              Weekly cap (h)
            </label>
            <input
              id={capId}
              type="number"
              min={10}
              step={10}
              placeholder={String(summary.weekly_capacity_hours)}
              className="w-24 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
              value={capacityOverride}
              onChange={(e) => setCapacityOverride(e.target.value)}
            />
          </div>
        }
      >
        {weeks.length === 0 ? (
          <EmptyState title="No forecast weeks returned" />
        ) : (
          <div className="space-y-4">
            {/* Legend */}
            <div className="flex flex-wrap items-center gap-4 font-mono text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-sm bg-signal/80" />
                Normal load (&lt;85%)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-sm bg-amber-400/80" />
                High load (85–100%)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-sm bg-rose-500/85" />
                Overloaded (&gt;100%)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block w-4 border-t border-dashed border-slate-300" />
                Capacity line ({summary.weekly_capacity_hours}h)
              </span>
            </div>

            {/* Vertical 13-week skyline chart */}
            <div
              role="img"
              aria-label={`13-week crew workload bar chart showing ${summary.overloaded_weeks} overloaded week(s) against ${summary.weekly_capacity_hours} hours weekly capacity`}
              className="relative rounded border border-slate-800 bg-slate-950/70 px-3 pb-3 pt-6"
            >
              <div className="relative h-52">
                {/* Horizontal dashed capacity reference line */}
                <div
                  className="pointer-events-none absolute inset-x-0 z-10 border-t border-dashed border-slate-300/70"
                  style={{ bottom: `${capacityLinePct}%` }}
                >
                  <span className="absolute -top-4 right-0 bg-slate-950/90 px-1 font-mono text-[10px] text-slate-300">
                    CAP {summary.weekly_capacity_hours}h
                  </span>
                </div>

                {/* 13 bars */}
                <div
                  className="grid h-full items-end gap-1.5"
                  style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }}
                >
                  {weeks.map((week) => {
                    const heightPct = Math.min(100, (week.total_hours / maxBarHours) * 100);
                    const isOver = week.overloaded || week.total_hours > week.capacity_hours;
                    const isHigh = !isOver && week.utilization_pct >= 85;
                    const barClass = isOver
                      ? "bg-rose-500/85 border-rose-400"
                      : isHigh
                        ? "bg-amber-400/80 border-amber-300"
                        : "bg-signal/70 border-signal";

                    return (
                      <div
                        key={week.week_start}
                        className="flex h-full flex-col items-center justify-end"
                      >
                        <span
                          className={`mb-1 font-mono text-[10px] ${
                            isOver ? "text-rose-200 font-semibold" : "text-slate-400"
                          }`}
                        >
                          {Math.round(week.total_hours)}h
                        </span>
                        <div
                          className={`w-full rounded-t border-t ${barClass}`}
                          style={{ height: `${Math.max(heightPct, 3)}%` }}
                          title={`${week.week_label}: ${week.total_hours}h / ${week.capacity_hours}h (${week.utilization_pct.toFixed(0)}%)`}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>

              <div
                className="mt-2 grid gap-1.5 border-t border-dashed border-slate-800 pt-2 text-center"
                style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }}
              >
                {weeks.map((week) => (
                  <span
                    key={week.week_start}
                    className={`truncate font-mono text-[10px] ${
                      week.overloaded ? "text-rose-200 font-semibold" : "text-slate-400"
                    }`}
                  >
                    {week.week_label}
                  </span>
                ))}
              </div>
            </div>

            {/* Accessible tabular breakdown */}
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-dashed border-slate-800 text-slate-400">
                    <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                      Week
                    </th>
                    <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                      PM Hrs
                    </th>
                    <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                      Scheduled
                    </th>
                    <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                      Backlog
                    </th>
                    <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                      Total / Cap
                    </th>
                    <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                      Utilization
                    </th>
                    <th className="py-2 font-mono text-[11px] uppercase tracking-wider">Load</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-dashed divide-slate-800/80">
                  {weeks.map((week) => {
                    const isOver = week.overloaded || week.total_hours > week.capacity_hours;
                    const isHigh = !isOver && week.utilization_pct >= 85;
                    return (
                      <tr key={week.week_start} className="hover:bg-slate-900/50">
                        <td className="py-2 pr-3 font-mono text-xs text-slate-200">
                          {week.week_label}{" "}
                          <span className="text-slate-400">({formatDate(week.week_start)})</span>
                        </td>
                        <td className="py-2 pr-3 font-mono text-xs text-slate-300">
                          {week.pm_hours.toFixed(1)}h
                        </td>
                        <td className="py-2 pr-3 font-mono text-xs text-slate-300">
                          {week.scheduled_hours.toFixed(1)}h
                        </td>
                        <td className="py-2 pr-3 font-mono text-xs text-slate-300">
                          {week.backlog_hours.toFixed(1)}h
                        </td>
                        <td className="py-2 pr-3 font-mono text-xs text-slate-100">
                          {week.total_hours.toFixed(1)}h / {week.capacity_hours.toFixed(0)}h
                        </td>
                        <td className="py-2 pr-3 font-mono text-xs text-slate-200">
                          {week.utilization_pct.toFixed(0)}%
                        </td>
                        <td className="py-2">
                          <StatusPill tone={isOver ? "danger" : isHigh ? "warning" : "success"} dot>
                            {isOver ? "Overloaded" : isHigh ? "High" : "Balanced"}
                          </StatusPill>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}

// ============================================================================
// Tab 6: Multi-Year Inspection Programs
// ============================================================================

