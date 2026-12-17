import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { ErrorState, LoadingState } from "../../components/States";
import { StatusPill } from "../../components/StatusPill";
import { PRIORITY_TEXT } from "../../lib/theme";
import type { TenantOut, UserOut } from "../auth/api";
import { WO_STATUS_TONE } from "../work-orders/tones";
import type { WoStatus } from "../work-orders/api";
import { CockpitGauges } from "./CockpitGauges";
import { LiveFeed } from "./LiveFeed";
import { SystemPulseStrip } from "./SystemPulseStrip";
import { DashboardTabs, type DashTab } from "./DashboardTabs";
import { BactiChecklistCard } from "../scada";
import { type DashboardQueueItem, type DashboardResponse, getDashboard } from "./api";

const MapPreview = lazy(() => import("./MapPreview").then((m) => ({ default: m.MapPreview })));

/**
 * Operations-console dashboard.
 *
 * Three-column desktop layout (stacks on <lg):
 *
 *   ┌───────────┬──────────────────────────┬──────────────┐
 *   │ Live feed │ Map preview              │ Readout      │
 *   │           │ ─────────                │ gauges       │
 *   │ activity  │ System pulse strip       │              │
 *   │           │                          │              │
 *   └───────────┴──────────────────────────┴──────────────┘
 *
 * Tab bar above the grid switches the active "lens":
 *   · supervisor - default. Triage queue + ops snapshot.
 *   · crew      - your stops, your queue, your route.
 *   · manager   - backlog burn-down, throughput, weekly digest.
 *
 * Each lens reuses the same column shell and swaps its content; the
 * gauge labels, feed filters, and pulse readouts change but the
 * shape doesn't. The familiar shell is the point - supervisors rarely
 * wear two hats at once, but the page should still feel like the same
 * page when they do.
 *
 * Visual direction: industrial cockpit. Plex Sans body, Plex Mono for
 * tabular reads, Instrument Serif for the gauge numerals. Single
 * signal cyan; everything else is slate.
 */

interface Props {
  user: UserOut;
  tenant: TenantOut;
}

export function Dashboard({ user, tenant }: Props) {
  const [search, setSearch] = useSearchParams();
  const isTechDefault =
    user.roles.some((r) => r.code === "tech") &&
    !user.roles.some((r) => r.code === "admin" || r.code === "supervisor");
  const defaultTab: DashTab = isTechDefault ? "crew" : "supervisor";
  const tabParam = search.get("tab");
  const tab: DashTab =
    tabParam === "supervisor" || tabParam === "crew" || tabParam === "manager"
      ? tabParam
      : defaultTab;

  const dash = useQuery<DashboardResponse, Error>({
    queryKey: ["dashboard", tenant.slug, user.id],
    queryFn: getDashboard,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });

  function setTab(next: DashTab) {
    setSearch(
      (prev) => {
        const nextSearch = new URLSearchParams(prev);
        if (next === defaultTab) nextSearch.delete("tab");
        else nextSearch.set("tab", next);
        return nextSearch;
      },
      { replace: true },
    );
  }

  return (
    <div className="relative min-h-full">
      {/* Faint dot grid behind the whole page (.dot-grid-bg from
          index.css) - operations-console feel without competing for
          attention. */}
      <div aria-hidden className="dot-grid-bg" />

      <div className="relative z-10 mx-auto max-w-[1600px] space-y-4 p-4 sm:p-6">
        <DashboardHeader user={user} tenant={tenant} tab={tab} onTabChange={setTab} />

        {dash.isLoading && !dash.data && <LoadingState />}
        {dash.isError && !dash.data && (
          <ErrorState message="Dashboard unavailable." retry={() => dash.refetch()} />
        )}

        {dash.data && (
          <DashboardGrid
            data={dash.data}
            tab={tab}
            slug={tenant.slug}
            userId={user.id}
            canOroClear={user.roles.some((r) => r.code === "admin" || r.code === "supervisor")}
            readOnly={
              !user.roles.some(
                (r) => r.code === "admin" || r.code === "supervisor" || r.code === "tech",
              )
            }
          />
        )}
      </div>
    </div>
  );
}

function DashboardHeader({
  user,
  tenant,
  tab,
  onTabChange,
}: Props & { tab: DashTab; onTabChange: (next: DashTab) => void }) {
  const now = new Date();
  const date = now.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const time = now.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-slate-800/70 pb-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <div className="flex items-baseline gap-2.5">
          <h1 className="section-label-strong">{tenant.name}</h1>
          <span aria-hidden="true" className="text-slate-600">
            /
          </span>
          <span className="section-label">Operations</span>
        </div>
        <div className="flex items-baseline gap-2 section-label">
          <span>{date}</span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span className="tabular-nums text-slate-300">{time}</span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span className="text-slate-300">{user.full_name.split(" ")[0]}</span>
        </div>
      </div>
      <DashboardTabs active={tab} onChange={onTabChange} />
    </header>
  );
}

function DashboardGrid({
  data,
  tab,
  slug,
  userId,
  canOroClear,
  readOnly,
}: {
  data: DashboardResponse;
  tab: DashTab;
  slug: string;
  userId: number;
  canOroClear: boolean;
  readOnly: boolean;
}) {
  const saveData =
    typeof navigator !== "undefined" &&
    Boolean(
      (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData,
    );
  const [mapReady, setMapReady] = useState(false);
  const mapSlotRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (mapReady || saveData) return;

    let idleId: number | null = null;
    let timerId: number | null = null;
    const scheduleReady = (timeoutMs: number) => {
      if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
        idleId = window.requestIdleCallback(() => setMapReady(true), { timeout: timeoutMs });
      } else {
        timerId = window.setTimeout(() => setMapReady(true), timeoutMs);
      }
    };

    const el = mapSlotRef.current;
    if (typeof IntersectionObserver === "function" && el) {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            observer.disconnect();
            scheduleReady(120);
          }
        },
        { rootMargin: "200px" },
      );
      observer.observe(el);
      return () => {
        observer.disconnect();
        if (idleId !== null && typeof window.cancelIdleCallback === "function") {
          window.cancelIdleCallback(idleId);
        }
        if (timerId !== null) window.clearTimeout(timerId);
      };
    }

    scheduleReady(250);
    return () => {
      if (idleId !== null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      }
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [mapReady, saveData]);

  return (
    <div
      id={`dash-tabpanel-${tab}`}
      role="tabpanel"
      aria-labelledby={`dash-tab-${tab}`}
      className="dash-container"
    >
      <div className="dash-grid">
        <div className="dash-area-readout">
          <CockpitGauges data={data} slug={slug} tab={tab} />
        </div>
        <div ref={mapSlotRef} className="dash-area-center space-y-4">
          {mapReady ? (
            <ErrorBoundary>
              <Suspense
                fallback={
                  <section aria-label="Map preview" className="console-panel">
                    <LoadingState label="Loading map preview…" />
                  </section>
                }
              >
                <MapPreview slug={slug} tab={tab} />
              </Suspense>
            </ErrorBoundary>
          ) : saveData ? (
            <section
              aria-label="Map preview"
              className="console-panel flex min-h-[240px] items-center justify-center p-6"
            >
              <div className="space-y-2 text-center">
                <p className="text-xs text-slate-400">Data Saver is enabled.</p>
                <button
                  type="button"
                  onClick={() => setMapReady(true)}
                  className="rounded border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-signal hover:border-signal/60 hover:bg-slate-800"
                >
                  Load live map
                </button>
              </div>
            </section>
          ) : (
            <section aria-label="Map preview" className="console-panel">
              <LoadingState label="Loading map preview…" />
            </section>
          )}
          <SystemPulseStrip data={data} slug={slug} tab={tab} />
        </div>
        <div className="dash-area-rail space-y-4">
          <BactiChecklistCard
            mode="dashboard"
            tenantSlug={slug}
            canOroClear={canOroClear}
            readOnly={readOnly}
          />
          {data.today_queue.length > 0 && <TodayQueuePanel items={data.today_queue} slug={slug} />}
          <LiveFeed activity={data.recent_activity} slug={slug} tab={tab} userId={userId} />
        </div>
      </div>
    </div>
  );
}

function TodayQueuePanel({ items, slug }: { items: DashboardQueueItem[]; slug: string }) {
  const encSlug = encodeURIComponent(slug);
  const visible = items.slice(0, 5);
  return (
    <section aria-label="Today's queue" className="console-panel">
      <header className="console-panel-header">
        <h2 className="section-label-strong">Today&apos;s queue</h2>
        <Link
          to={`/${encSlug}/work-orders?scope=active`}
          className="section-label tabular-nums hover:text-signal"
        >
          {items.length} {items.length === 1 ? "order" : "orders"} →
        </Link>
      </header>
      <ul className="divide-y divide-dashed divide-slate-800">
        {visible.map((item) => {
          const tone = WO_STATUS_TONE[item.status as WoStatus] ?? "neutral";
          return (
            <li key={item.wo_number}>
              <Link
                to={`/${encSlug}/work-orders/${encodeURIComponent(item.wo_number)}`}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm transition-colors hover:bg-slate-900/60"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-signal">{item.wo_number}</span>
                    <span
                      className={`font-mono text-[10px] uppercase tracking-wider ${PRIORITY_TEXT[item.priority] ?? "text-slate-400"}`}
                    >
                      {item.priority}
                    </span>
                    {item.is_overdue && (
                      <span className="font-mono text-[10px] uppercase tracking-wider text-rose-300">
                        overdue
                      </span>
                    )}
                  </div>
                  <p className="truncate text-[13px] text-slate-200">{item.title}</p>
                </div>
                <div className="flex items-center gap-2">
                  {item.asset_total > 0 && (
                    <span className="font-mono text-[11px] tabular-nums text-slate-400">
                      {item.asset_done}/{item.asset_total}
                    </span>
                  )}
                  <StatusPill tone={tone}>{item.status.replace(/_/g, " ")}</StatusPill>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
      {items.length > visible.length && (
        <div className="border-t border-dashed border-slate-800 px-4 py-2">
          <Link
            to={`/${encSlug}/work-orders?scope=active`}
            className="font-mono text-[11px] uppercase tracking-[0.14em] text-slate-400 hover:text-signal"
          >
            +{items.length - visible.length} more in work orders →
          </Link>
        </div>
      )}
    </section>
  );
}
