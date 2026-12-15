import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { DOMAIN_DOT, DOMAIN_LABEL_SHORT } from "../../lib/theme";
import type { DashboardAreaRow, DashboardResponse } from "./api";
import type { DashTab } from "./DashboardTabs";

/**
 * The strip beneath the map. Three slim panels in one rule:
 *  · Throughput 7d sparkline + closed-this-week chip.
 *  · Service area chips - domain-coloured pills that deep-link to
 *    /map?area=<code>.
 *  · Today's category mix as a tiny stacked bar.
 *
 * Visual rule: every panel uses the same hairline rule chrome and
 * `.section-label` captions so the eye reads the strip as one
 * continuous band rather than three competing cards.
 */

interface Props {
  data: DashboardResponse;
  slug: string;
  tab: DashTab;
}

export function SystemPulseStrip({ data, slug, tab }: Props) {
  return (
    <section aria-label="System pulse" className="pulse-container console-panel">
      <div className="pulse-grid">
        <Spark
          throughput={data.throughput_14d}
          closedThisWeek={data.wo_kpis.completed_this_week}
          slug={slug}
        />
        <AreaChips areas={data.by_area} slug={slug} />
        <CategoryMix buckets={data.wo_by_category_30d} slug={slug} tab={tab} />
      </div>
    </section>
  );
}

function Spark({
  throughput,
  closedThisWeek,
  slug,
}: {
  throughput: DashboardResponse["throughput_14d"];
  closedThisWeek: number;
  slug: string;
}) {
  // Backend ships 14 days oldest-first. Trailing 7 are "this week" bars;
  // the leading 7 are last week's reference for the WoW caption + the
  // ghost reference line drawn behind today's bars.
  const lastWeek = throughput.slice(0, 7);
  const thisWeek = throughput.slice(-7);
  const lastWeekTotal = lastWeek.reduce((s, d) => s + d.completed, 0);
  const delta = closedThisWeek - lastWeekTotal;
  const max = Math.max(1, ...thisWeek.map((d) => d.completed), ...lastWeek.map((d) => d.completed));
  return (
    <div className="pulse-spark p-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <h3 className="section-label-strong">Throughput</h3>
        <span className="section-label whitespace-nowrap">
          7d · <span className="tabular-nums text-slate-200">{closedThisWeek}</span> this wk
        </span>
      </div>
      {/* Week-over-week caption - operator's first read of this panel.
          A bare "6 this week" doesn't tell them whether the team is
          ahead, behind, or holding steady; the comparison does. */}
      <div className="mb-2 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 font-mono text-[11px] uppercase tracking-wider">
        <span
          className={`tabular-nums ${
            delta > 0 ? "text-emerald-300" : delta < 0 ? "text-rose-300" : "text-slate-400"
          }`}
        >
          {delta > 0 ? "▲" : delta < 0 ? "▼" : "·"} {Math.abs(delta)}
        </span>
        <span className="text-slate-400">vs last wk ({lastWeekTotal})</span>
      </div>
      <div
        className="relative flex h-20 items-stretch gap-1"
        role="group"
        aria-label={`Daily completed work for the past 7 days. ${closedThisWeek} this week, ${lastWeekTotal} last week.`}
      >
        {/* Ghost reference line at last week's daily average - gives
            today's bars something to be measured against without
            cluttering with 14 actual bars. */}
        {lastWeekTotal > 0 && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 border-t border-dashed border-slate-700/70"
            style={{ bottom: `${(lastWeekTotal / 7 / max) * 100}%` }}
            title={`Last week's daily average: ${(lastWeekTotal / 7).toFixed(1)}`}
          />
        )}
        {thisWeek.map((d, i) => {
          const ratio = max === 0 ? 0 : d.completed / max;
          const isToday = i === thisWeek.length - 1;
          const dayLabel = new Date(d.date).toLocaleDateString(undefined, { weekday: "short" });
          // Each bar links to the WO list filtered to that day's
          // completed work - reduces "I see throughput on Wed dropped,
          // what specifically did we close?" from a 4-click drill-down
          // to one. Days with zero completions still link (operator
          // sees an empty list, confirming the gap).
          return (
            <Link
              key={d.date}
              to={`/${encodeURIComponent(slug)}/work-orders?status=completed&completed_on=${encodeURIComponent(d.date)}`}
              className="group/bar relative flex flex-1 flex-col items-stretch gap-1"
              title={`${dayLabel}: ${d.completed} completed`}
              aria-label={`${dayLabel}: ${d.completed} completed work orders: open list`}
            >
              <div className="relative flex flex-1 items-end overflow-hidden rounded-sm bg-slate-800/40 transition-colors group-hover/bar:bg-slate-800/70">
                <div
                  className={`w-full rounded-sm transition-colors ${
                    isToday
                      ? "bg-signal group-hover/bar:bg-cyan-200"
                      : "bg-signal/40 group-hover/bar:bg-signal/70"
                  }`}
                  style={{ minHeight: d.completed > 0 ? "3px" : "0", height: `${ratio * 100}%` }}
                />
              </div>
              <span className="text-center font-mono text-[10px] uppercase text-slate-400 group-hover/bar:text-slate-200">
                {dayLabel.slice(0, 1)}
              </span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

const UTILITY_KINDS = ["water_system", "sewer_system", "storm_system"] as const;

interface CommunityAreaGroup {
  community: string;
  district: DashboardAreaRow | null;
  domains: Partial<Record<(typeof UTILITY_KINDS)[number], DashboardAreaRow>>;
  totalActive: number;
  totalOverdue: number;
}

const DOMAIN_SUFFIX_RE =
  /\s*(?:-\s*)?(?:water\s+(?:system|distribution)|sewer\s+system|sanitary\s+(?:system|collection)|storm\s+(?:system|drainage)|district|maintenance)$/i;

function extractCommunityName(name: string): string {
  const stripped = name.replace(DOMAIN_SUFFIX_RE, "").trim();
  return stripped || name.trim();
}

/**
 * Group multi-domain service areas sharing a community prefix (e.g. Timmins's 24
 * zones: "Timmins Central", "Timmins Central Water System", "Timmins Central Sewer
 * System", "Timmins Central Storm System", or "Timmins - Water Distribution") into
 * one clean row per community. Returns null when grouping does not reduce row count.
 */
function buildCommunityGroups(areas: DashboardAreaRow[]): CommunityAreaGroup[] | null {
  const byCommunity = new Map<string, CommunityAreaGroup>();

  for (const a of areas) {
    const community = extractCommunityName(a.name);
    if (!byCommunity.has(community)) {
      byCommunity.set(community, {
        community,
        district: null,
        domains: {},
        totalActive: 0,
        totalOverdue: 0,
      });
    }
    const group = byCommunity.get(community)!;
    if (a.kind === "maintenance") {
      group.district = a;
    } else {
      group.domains[a.kind] = a;
    }
  }

  // Only activate community matrix mode when grouping meaningfully reduces clutter
  // (reducing total rows by at least 30%).
  if (byCommunity.size === 0 || byCommunity.size > areas.length * 0.7) {
    return null;
  }

  const rows = Array.from(byCommunity.values());
  for (const row of rows) {
    const domainList = UTILITY_KINDS.map((k) => row.domains[k]).filter((d): d is DashboardAreaRow =>
      Boolean(d),
    );
    const activeFromDomains = domainList.reduce((sum, d) => sum + d.active_wos + d.active_srs, 0);
    const overdueFromDomains = domainList.reduce((sum, d) => sum + d.overdue_wos, 0);
    const districtActive = row.district ? row.district.active_wos + row.district.active_srs : 0;
    const districtOverdue = row.district ? row.district.overdue_wos : 0;
    const domainCounts = domainList.map((d) => d.active_wos + d.active_srs);
    const overlapsIdentically =
      domainCounts.length >= 2 &&
      domainCounts.every((c) => c === domainCounts[0]) &&
      (districtActive === 0 || districtActive === domainCounts[0]);
    row.totalActive = overlapsIdentically
      ? domainCounts[0]
      : Math.max(activeFromDomains, districtActive);
    row.totalOverdue = overlapsIdentically
      ? Math.max(districtOverdue, ...domainList.map((d) => d.overdue_wos))
      : Math.max(overdueFromDomains, districtOverdue);
  }

  rows.sort(
    (a, b) =>
      b.totalOverdue - a.totalOverdue ||
      b.totalActive - a.totalActive ||
      a.community.localeCompare(b.community),
  );
  return rows;
}

function AreaChips({ areas, slug }: { areas: DashboardResponse["by_area"]; slug: string }) {
  const [showAll, setShowAll] = useState(false);
  const encSlug = encodeURIComponent(slug);

  const communityGroups = useMemo(() => buildCommunityGroups(areas), [areas]);
  const sortedFlat = useMemo(
    () =>
      [...areas].sort(
        (a, b) =>
          b.overdue_wos - a.overdue_wos ||
          b.active_wos + b.active_srs - (a.active_wos + a.active_srs) ||
          a.name.localeCompare(b.name),
      ),
    [areas],
  );

  if (areas.length === 0) {
    return (
      <div className="pulse-areas p-4">
        <h3 className="mb-2 section-label-strong">Service areas</h3>
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-slate-400">
          None configured
        </p>
      </div>
    );
  }

  if (communityGroups) {
    const activeGroups = communityGroups.filter((g) => g.totalActive > 0 || g.totalOverdue > 0);
    const hasQuiet = activeGroups.length > 0 && activeGroups.length < communityGroups.length;
    const visibleGroups = !showAll && hasQuiet ? activeGroups : communityGroups;

    return (
      <div className="pulse-areas p-4">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 className="section-label-strong">Service areas</h3>
            <span className="hidden items-center gap-2.5 font-mono text-[10px] uppercase tracking-[0.14em] text-slate-400 sm:inline-flex">
              {UTILITY_KINDS.map((kind) => (
                <span key={kind} className="inline-flex items-center gap-1">
                  <span
                    aria-hidden="true"
                    className={`inline-block h-1.5 w-1.5 rounded-full ${DOMAIN_DOT[kind]}`}
                  />
                  {DOMAIN_LABEL_SHORT[kind]}
                </span>
              ))}
            </span>
          </div>
          <div className="flex items-center gap-3">
            {hasQuiet && (
              <button
                type="button"
                onClick={() => setShowAll((v) => !v)}
                className="font-mono text-[11px] uppercase tracking-[0.14em] text-slate-400 hover:text-signal"
              >
                {showAll ? "Active only" : `All ${communityGroups.length}`}
              </button>
            )}
            <Link
              to={`/${encSlug}/map`}
              className="section-label whitespace-nowrap hover:text-signal"
            >
              Open map →
            </Link>
          </div>
        </div>

        <ul className="divide-y divide-dashed divide-slate-800/80">
          {visibleGroups.map((group) => {
            const primaryArea =
              group.district ??
              group.domains.water_system ??
              group.domains.sewer_system ??
              group.domains.storm_system;
            const domainEntries = UTILITY_KINDS.map((kind) => ({
              kind,
              area: group.domains[kind],
            })).filter((e): e is { kind: (typeof UTILITY_KINDS)[number]; area: DashboardAreaRow } =>
              Boolean(e.area),
            );
            const counts = domainEntries.map((e) => e.area.active_wos + e.area.active_srs);
            const identicalDomainCounts =
              counts.length >= 2 && counts.every((c) => c === counts[0]);

            return (
              <li
                key={group.community}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 py-2 first:pt-0 last:pb-0"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {primaryArea ? (
                    <Link
                      to={`/${encSlug}/map?area=${encodeURIComponent(primaryArea.code)}`}
                      className="truncate text-[13px] font-medium text-slate-200 hover:text-signal"
                    >
                      {group.community}
                    </Link>
                  ) : (
                    <span className="truncate text-[13px] font-medium text-slate-200">
                      {group.community}
                    </span>
                  )}
                  {group.totalOverdue > 0 && (
                    <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.12em] text-rose-300">
                      {group.totalOverdue} overdue
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {identicalDomainCounts ? (
                    <>
                      <span className="font-mono text-xs font-medium tabular-nums text-slate-200">
                        {group.totalActive}
                      </span>
                      <div className="flex items-center gap-1">
                        {domainEntries.map(({ kind, area }) => (
                          <Link
                            key={area.id}
                            to={`/${encSlug}/map?area=${encodeURIComponent(area.code)}`}
                            title={`${group.community} · ${DOMAIN_LABEL_SHORT[kind]} · ${area.active_wos} open WO · ${area.active_srs} SR · ${area.overdue_wos} overdue`}
                            aria-label={`${group.community} ${DOMAIN_LABEL_SHORT[kind]}: ${area.active_wos + area.active_srs} active${area.overdue_wos > 0 ? `, ${area.overdue_wos} overdue` : ""}`}
                            className="inline-flex items-center gap-1 rounded border border-slate-800 bg-slate-900/60 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-100"
                          >
                            <span
                              aria-hidden="true"
                              className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${DOMAIN_DOT[kind]}`}
                            />
                            <span>{DOMAIN_LABEL_SHORT[kind]?.slice(0, 1)}</span>
                          </Link>
                        ))}
                      </div>
                    </>
                  ) : (
                    domainEntries.map(({ kind, area }) => {
                      const count = area.active_wos + area.active_srs;
                      const isHot = area.overdue_wos > 0;
                      return (
                        <Link
                          key={area.id}
                          to={`/${encSlug}/map?area=${encodeURIComponent(area.code)}`}
                          title={`${group.community} · ${DOMAIN_LABEL_SHORT[kind]} · ${area.active_wos} open WO · ${area.active_srs} SR · ${area.overdue_wos} overdue`}
                          aria-label={`${group.community} ${DOMAIN_LABEL_SHORT[kind]}: ${count} active${isHot ? `, ${area.overdue_wos} overdue` : ""}`}
                          className={`inline-flex min-w-[3.25rem] items-center justify-between gap-1.5 rounded border px-2 py-0.5 font-mono text-[11px] tabular-nums transition-colors ${
                            isHot
                              ? "border-rose-500/45 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20"
                              : count > 0
                                ? "border-slate-700/80 bg-slate-900/70 text-slate-200 hover:border-slate-500 hover:bg-slate-800/80"
                                : "border-slate-800/70 bg-slate-950/40 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${DOMAIN_DOT[kind]}`}
                          />
                          <span>{count}</span>
                        </Link>
                      );
                    })
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  const CAP = 6;
  const visibleFlat = showAll ? sortedFlat : sortedFlat.slice(0, CAP);
  return (
    <div className="pulse-areas p-4">
      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <h3 className="section-label-strong">Service areas</h3>
        <div className="flex items-center gap-3">
          {sortedFlat.length > CAP && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="font-mono text-[11px] uppercase tracking-[0.14em] text-slate-400 hover:text-signal"
            >
              {showAll ? "Top 6" : `All ${sortedFlat.length}`}
            </button>
          )}
          <Link
            to={`/${encSlug}/map`}
            className="section-label whitespace-nowrap hover:text-signal"
          >
            Open map →
          </Link>
        </div>
      </div>
      <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {visibleFlat.map((a) => {
          const total = a.active_wos + a.active_srs;
          const isHot = a.overdue_wos > 0;
          return (
            <li key={a.id} className="min-w-0">
              <Link
                to={`/${encSlug}/map?area=${encodeURIComponent(a.code)}`}
                className={`flex items-center justify-between gap-2 rounded border px-2.5 py-1.5 transition-colors ${
                  isHot
                    ? "border-rose-500/40 bg-rose-500/5 hover:bg-rose-500/10"
                    : "border-slate-800/80 bg-slate-900/50 hover:border-slate-600 hover:bg-slate-800/70"
                }`}
                title={`${DOMAIN_LABEL_SHORT[a.kind] ?? a.kind} · ${a.name} · ${a.active_wos} open · ${a.active_srs} SR · ${a.overdue_wos} overdue`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${DOMAIN_DOT[a.kind] ?? "bg-slate-500"}`}
                  />
                  <span className="min-w-0 truncate text-[12px] text-slate-200">{a.name}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums text-slate-400">
                  <span>{total}</span>
                  {isHot && (
                    <>
                      <span aria-hidden="true" className="text-[9px] text-rose-300">
                        ●
                      </span>
                      <span className="sr-only">has overdue work orders</span>
                    </>
                  )}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function CategoryMix({
  buckets,
  slug,
  tab,
}: {
  buckets: DashboardResponse["wo_by_category_30d"];
  slug: string;
  tab: DashTab;
}) {
  const total = buckets.reduce((s, b) => s + b.count, 0);
  const top = [...buckets].sort((a, b) => b.count - a.count).slice(0, 4);
  return (
    <div className="pulse-category p-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <h3 className="section-label-strong">{tab === "manager" ? "Mix · 30d" : "Category"}</h3>
        <span className="section-label whitespace-nowrap">
          <span className="tabular-nums text-slate-200">{total}</span> wo
        </span>
      </div>
      {total === 0 ? (
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-slate-400">
          Nothing logged
        </p>
      ) : (
        <ul className="space-y-1.5">
          {top.map((b) => {
            const pct = total === 0 ? 0 : (b.count / total) * 100;
            return (
              <li key={b.category} className="min-w-0">
                <Link
                  to={`/${encodeURIComponent(slug)}/work-orders?category=${encodeURIComponent(b.category)}`}
                  className="block group/cat"
                >
                  <div className="flex items-baseline justify-between gap-2 text-[12px]">
                    <span className="min-w-0 truncate capitalize text-slate-300 group-hover/cat:text-slate-100">
                      {b.category.replace(/_/g, " ")}
                    </span>
                    <span className="shrink-0 font-mono tabular-nums text-slate-400">
                      {b.count}
                    </span>
                  </div>
                  <div className="mt-1 h-[3px] w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full bg-signal/60 transition-all group-hover/cat:bg-signal"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
