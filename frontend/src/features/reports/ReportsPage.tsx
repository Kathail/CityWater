import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { PageHeader } from "../../components/PageHeader";
import { ErrorState, LoadingState } from "../../components/States";
import { formatRelative } from "../../lib/format";
import { downloadUrl } from "./api";
import type { ReportCatalogEntry } from "./api";
import { useReportCatalog } from "./hooks";
import { useReportFavorites, useReportLastRun } from "./usage";

/**
 * Reports hub. Groups the catalog by topic so the page reads as a
 * library — Asset, Operations, Inspections — instead of a flat list
 * of five cards. Each card carries an icon, an honest description of
 * what the report answers, and direct download links so a supervisor
 * doesn't have to drill in just to grab the CSV.
 *
 * Two pinned sections ride above the topical groups when populated:
 *
 *   ★ Favorites      — reports the user has starred
 *   ⏱ Recently used  — last 5 reports they ran (any format)
 *
 * Both of those preferences live in localStorage (see ./usage.ts);
 * future server-side preference storage is a straight swap.
 *
 * Grouping is derived from the report `slug` — no backend change.
 */

interface Group {
  id: string;
  label: string;
  description: string;
  iconKey: ReportIconKey;
  matchSlugs: string[];
}

const GROUPS: Group[] = [
  {
    id: "assets",
    label: "Asset reports",
    description: "Inventory health, age, and risk profile.",
    iconKey: "asset",
    matchSlugs: ["age-distribution", "condition-criticality-matrix"],
  },
  {
    id: "operations",
    label: "Operations",
    description: "What the crews have been working on, and how fast.",
    iconKey: "ops",
    matchSlugs: ["wo-summary", "break-history"],
  },
  {
    id: "inspections",
    label: "Inspections",
    description: "Pass / fail trends and PACP capital rehabilitation rankings.",
    iconKey: "ins",
    matchSlugs: ["inspection-summary", "pacp-rehab"],
  },
];

const FALLBACK_GROUP: Group = {
  id: "other",
  label: "Other reports",
  description: "Reports that don't fit one of the above categories.",
  iconKey: "ops",
  matchSlugs: [],
};

function iconFor(slug: string): ReportIconKey {
  return (GROUPS.find((g) => g.matchSlugs.includes(slug)) ?? FALLBACK_GROUP).iconKey;
}

export function ReportsPage() {
  const { slug } = useParams<{ slug: string }>();
  const [filter, setFilter] = useState("");
  const query = useReportCatalog();
  const favs = useReportFavorites(slug);
  const runs = useReportLastRun(slug);

  const filtered = useMemo(() => {
    if (!query.data) return [];
    return query.data.filter(
      (r) =>
        !filter ||
        r.title.toLowerCase().includes(filter.toLowerCase()) ||
        r.description.toLowerCase().includes(filter.toLowerCase()),
    );
  }, [query.data, filter]);

  // Favorites + recently-used pinned sections.
  const favoriteReports = filtered.filter((r) => favs.isFavorite(r.slug));
  const recentReports = useMemo(() => {
    return filtered
      .filter((r) => runs.lastRun[r.slug])
      .sort((a, b) => (runs.lastRun[b.slug] ?? "").localeCompare(runs.lastRun[a.slug] ?? ""))
      .slice(0, 5);
  }, [filtered, runs.lastRun]);

  const grouped = useMemo(() => {
    const byGroup = new Map<string, { group: Group; reports: ReportCatalogEntry[] }>();
    for (const r of filtered) {
      const g = GROUPS.find((g) => g.matchSlugs.includes(r.slug)) ?? FALLBACK_GROUP;
      const bucket = byGroup.get(g.id) ?? { group: g, reports: [] };
      bucket.reports.push(r);
      byGroup.set(g.id, bucket);
    }
    return [...byGroup.values()];
  }, [filtered]);

  const sharedCardProps = {
    slug: slug ?? "",
    favs,
    runs,
  };

  return (
    <div className="p-4 sm:p-8 space-y-6">
      <PageHeader
        eyebrow="Analysis"
        title="Reports"
        caption="Canned reports across assets, work orders, and inspections. Run in-browser, or download as CSV / PDF."
        trailing={
          <input
            type="search"
            aria-label="Search reports"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter reports…"
            className="w-full rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 placeholder:text-slate-400 sm:w-64"
          />
        }
      />

      {query.isLoading && <LoadingState />}
      {query.isError && (
        <ErrorState message="Failed to load report catalog." retry={() => query.refetch()} />
      )}

      {grouped.length === 0 && query.data && (
        <p className="text-sm text-slate-400">No reports match "{filter}".</p>
      )}

      {favoriteReports.length > 0 && (
        <PinnedSection
          label="Favorites"
          icon="★"
          accent="text-amber-300"
          description="Reports you've starred for one-click access."
        >
          {favoriteReports.map((r) => (
            <ReportCard key={r.slug} report={r} iconKey={iconFor(r.slug)} {...sharedCardProps} />
          ))}
        </PinnedSection>
      )}

      {recentReports.length > 0 && (
        <PinnedSection
          label="Recently used"
          icon="⏱"
          accent="text-cyan-100"
          description="Reports you've opened from this device."
        >
          {recentReports.map((r) => (
            <ReportCard key={r.slug} report={r} iconKey={iconFor(r.slug)} {...sharedCardProps} />
          ))}
        </PinnedSection>
      )}

      {grouped.map(({ group, reports }) => (
        <section key={group.id} className="space-y-3">
          <header>
            <h2 className="text-sm font-medium uppercase tracking-wide text-slate-300">
              {group.label}
            </h2>
            <p className="text-xs text-slate-400">{group.description}</p>
          </header>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {reports.map((r) => (
              <ReportCard key={r.slug} report={r} iconKey={group.iconKey} {...sharedCardProps} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Pinned section — Favorites / Recently used header treatment.               */
/* -------------------------------------------------------------------------- */

function PinnedSection({
  label,
  icon,
  accent,
  description,
  children,
}: {
  label: string;
  icon: string;
  accent: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <header className="flex flex-wrap items-baseline gap-2">
        <span aria-hidden="true" className={`text-base ${accent}`}>
          {icon}
        </span>
        <h2 className="text-sm font-medium uppercase tracking-wide text-slate-200">{label}</h2>
        <p className="text-xs text-slate-400">— {description}</p>
      </header>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">{children}</div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Report card.                                                                */
/* -------------------------------------------------------------------------- */

interface ReportCardProps {
  report: ReportCatalogEntry;
  slug: string;
  iconKey: ReportIconKey;
  favs: ReturnType<typeof useReportFavorites>;
  runs: ReturnType<typeof useReportLastRun>;
}

function ReportCard({ report, slug, iconKey, favs, runs }: ReportCardProps) {
  const lastRun = runs.lastRun[report.slug];
  const isFav = favs.isFavorite(report.slug);

  return (
    <article className="group flex flex-col rounded-md border border-slate-800 bg-slate-900 p-4 transition-colors hover:border-slate-700">
      <header className="flex items-start gap-3">
        <ReportIcon kind={iconKey} />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h3 className="text-base font-medium text-slate-100">{report.title}</h3>
            <button
              type="button"
              onClick={() => favs.toggle(report.slug)}
              aria-pressed={isFav}
              aria-label={isFav ? "Unfavorite this report" : "Favorite this report"}
              className={`shrink-0 text-base leading-none transition-colors ${
                isFav
                  ? "text-amber-400 hover:text-amber-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
              title={isFav ? "Remove from favorites" : "Add to favorites"}
            >
              {isFav ? "★" : "☆"}
            </button>
          </div>
          <p className="mt-1 text-sm leading-snug text-slate-400">{report.description}</p>
        </div>
      </header>

      {report.filters.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1">
          {report.filters.map((f) => (
            <span
              key={f.name}
              className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-slate-400"
              title={`Filter: ${f.type}`}
            >
              {f.name}
            </span>
          ))}
        </div>
      )}

      <footer className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3">
        <div className="flex flex-wrap items-center gap-3">
          <Link
            to={`/${encodeURIComponent(slug)}/reports/${encodeURIComponent(report.slug)}`}
            onClick={() => runs.markRun(report.slug)}
            className="btn-primary py-1.5"
          >
            Run report
          </Link>
          {lastRun && (
            <span className="text-[11px] text-slate-400" title={new Date(lastRun).toLocaleString()}>
              Last run {formatRelative(lastRun)}
            </span>
          )}
        </div>
        <div className="flex gap-2 text-xs">
          <a
            href={downloadUrl(report.slug, "csv", {})}
            download
            aria-label={`Download ${report.title} as CSV`}
            onClick={() => runs.markRun(report.slug)}
            className="text-slate-300 underline-offset-2 hover:text-slate-100 hover:underline"
          >
            CSV
          </a>
          <a
            href={downloadUrl(report.slug, "pdf", {})}
            download
            aria-label={`Download ${report.title} as PDF`}
            onClick={() => runs.markRun(report.slug)}
            className="text-slate-300 underline-offset-2 hover:text-slate-100 hover:underline"
          >
            PDF
          </a>
        </div>
      </footer>
    </article>
  );
}

/* -------------------------------------------------------------------------- */
/* Tiny inline SVG icons — keeps the component self-contained, no asset deps.  */
/* -------------------------------------------------------------------------- */

type ReportIconKey = "asset" | "ops" | "ins";

function ReportIcon({ kind }: { kind: ReportIconKey }) {
  const props = {
    asset: { color: "text-cyan-100", path: "M3 7l9-4 9 4-9 4-9-4zM3 12l9 4 9-4M3 17l9 4 9-4" },
    ops: { color: "text-amber-300", path: "M4 6h16M4 12h16M4 18h10" },
    ins: { color: "text-slate-400", path: "M9 12l2 2 4-4M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z" },
  }[kind];
  return (
    <span
      aria-hidden="true"
      className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-800/60 ${props.color}`}
    >
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        <path d={props.path} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}
