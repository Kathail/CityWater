import { useMemo, useState } from "react";
import { usePersistedState } from "../../lib/persistedState";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Button } from "../../components/Button";
import { PageHeader } from "../../components/PageHeader";
import { ConditionBadge } from "../../components/ConditionBadge";
import { Dash } from "../../components/Dash";
import { RowActions } from "../../components/RowActions";
import { EmptyState, ErrorState } from "../../components/States";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import { SummaryBar } from "../../components/SummaryBar";
import { formatDate } from "../../lib/format";
import { translateApiError } from "../../lib/translateApiError";
import { useAuth } from "../auth/useAuth";
import { ExportButton } from "./ExportButton";
import { ImportDialog } from "./ImportDialog";
import { useAssetClasses, useAssets } from "./hooks";
import type { AssetListParams, AssetOut } from "./api";

const STATUSES = ["active", "abandoned", "removed", "proposed"] as const;

const STATUS_TONE: Record<AssetOut["status"], PillTone> = {
  active: "success",
  proposed: "info",
  abandoned: "muted",
  removed: "neutral",
};

type SortKey = "uid" | "class" | "status" | "condition" | "install" | "material";
type SortDir = "asc" | "desc";

export function AssetListPage() {
  const { slug } = useParams<{ slug: string }>();
  const encSlug = encodeURIComponent(slug ?? "");
  const [search, setSearch] = useSearchParams();
  const [pendingQ, setPendingQ] = useState(search.get("q") ?? "");
  const [importOpen, setImportOpen] = useState(false);
  const { user } = useAuth();
  const canWrite = !!user?.roles.some((r) =>
    ["admin", "supervisor", "dispatcher", "tech"].includes(r.code),
  );
  const canImport = !!user?.roles.some((r) => r.code === "admin" || r.code === "supervisor");
  // Persist the "show optional columns" toggle and the sort choice so
  // returning users see the same view they left.
  const [showOptional, setShowOptional] = usePersistedState("assets.showOptional", false);
  const [sort, setSort] = usePersistedState<{ key: SortKey; dir: SortDir }>("assets.sort", {
    key: "uid",
    dir: "asc",
  });

  const rawPage = Number.parseInt(search.get("page") ?? "1", 10);
  const rawPageSize = Number.parseInt(search.get("page_size") ?? "50", 10);
  const params: AssetListParams = {
    class: search.get("class") ?? undefined,
    status: (search.get("status") as AssetListParams["status"]) ?? undefined,
    q: search.get("q") ?? undefined,
    page: Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1,
    page_size: Number.isFinite(rawPageSize) && rawPageSize >= 1 ? rawPageSize : 50,
  };

  const classesQuery = useAssetClasses();
  const assetsQuery = useAssets(params);

  // Lookup map: class_code → human-readable name (so the table shows
  // "Hydrant" instead of "WAT_HYD"). Falls back to the code when the
  // class catalog hasn't loaded yet.
  const classNameByCode = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of classesQuery.data ?? []) map.set(c.code, c.name);
    return map;
  }, [classesQuery.data]);

  function setParam(key: string, value: string | null) {
    const next = new URLSearchParams(search);
    if (value === null || value === "") next.delete(key);
    else next.set(key, value);
    if (key !== "page") next.set("page", "1");
    setSearch(next);
  }

  function clearFilters() {
    setSearch(new URLSearchParams());
    setPendingQ("");
  }

  const hasFilters = !!(params.class || params.status || params.q);

  // Client-side sort within the current page. (Backend list endpoint
  // doesn't accept a sort parameter yet; once it does, swap this for
  // server-side sort by passing the key through `setParam("sort", ...)`.)
  const sortedItems = useMemo(() => {
    const items = assetsQuery.data?.items ?? [];
    const sorted = [...items];
    sorted.sort((a, b) => {
      const dir = sort.dir === "asc" ? 1 : -1;
      const cmp = compare(a, b, sort.key, classNameByCode);
      return cmp * dir;
    });
    return sorted;
  }, [assetsQuery.data, sort, classNameByCode]);

  function toggleSort(key: SortKey) {
    setSort((prev) =>
      prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" },
    );
  }

  // Summary stats - derived from the current page's items + the
  // total count from the API. With paginated data we can't show
  // "active" vs "all" accurately across pages without an API change;
  // surfacing the total + the visible active count is honest.
  const total = assetsQuery.data?.total ?? 0;
  const visibleActive = sortedItems.filter((a) => a.status === "active").length;
  const visibleClasses = new Set(sortedItems.map((a) => a.class_code)).size;

  return (
    <div className="p-4 sm:p-8 space-y-4">
      <PageHeader
        eyebrow="Inventory"
        title="Assets"
        trailing={
          <>
            {canImport && (
              <Button variant="ghost" onClick={() => setImportOpen(true)}>
                Import…
              </Button>
            )}
            <ExportButton />
          </>
        }
      />

      <SummaryBar>
        <SummaryBar.Stat label="Total" value={total} />
        <SummaryBar.Stat
          label="Active on this page"
          value={visibleActive}
          sub={`of ${sortedItems.length} shown`}
          tone="success"
          to="?status=active"
        />
        <SummaryBar.Stat label="Classes on page" value={visibleClasses} />
        <SummaryBar.Stat
          label="Class catalogue"
          value={classesQuery.data?.length ?? "—"}
          to={`/${encSlug}/admin/asset-classes`}
        />
      </SummaryBar>

      {importOpen && <ImportDialog onClose={() => setImportOpen(false)} />}

      <div className="flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="block text-xs text-slate-300">Class</span>
          <select
            value={params.class ?? ""}
            onChange={(e) => setParam("class", e.target.value || null)}
            className="mt-1 block rounded border border-slate-700 bg-slate-900 px-2 py-1 text-sm"
          >
            <option value="">All classes</option>
            {classesQuery.data?.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="block text-xs text-slate-300">Status</span>
          <select
            value={params.status ?? ""}
            onChange={(e) => setParam("status", e.target.value || null)}
            className="mt-1 block rounded border border-slate-700 bg-slate-900 px-2 py-1 text-sm"
          >
            <option value="">Any</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setParam("q", pendingQ || null);
          }}
          className="flex w-full items-end gap-2 sm:w-auto"
        >
          <label className="block flex-1 sm:flex-none">
            <span className="block text-xs text-slate-300">Search</span>
            <input
              value={pendingQ}
              onChange={(e) => setPendingQ(e.target.value)}
              placeholder="UID, material, manufacturer, model…"
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm sm:w-72"
            />
          </label>
          <Button type="submit" size="sm">
            Search
          </Button>
        </form>
        <label className="flex items-end gap-2 pb-1 text-sm">
          <input
            type="checkbox"
            checked={showOptional}
            onChange={(e) => setShowOptional(e.target.checked)}
          />
          <span className="text-slate-300">Show install date + material</span>
        </label>
      </div>

      {assetsQuery.isError && (
        <ErrorState
          message={translateApiError(assetsQuery.error)}
          retry={() => assetsQuery.refetch()}
        />
      )}

      <div className="overflow-x-auto rounded-md border border-slate-800 bg-slate-900">
        <table className="w-full text-sm">
          <thead className="bg-slate-800/50 text-slate-300">
            <tr>
              <SortHeader sort={sort} k="uid" onToggle={toggleSort}>
                UID
              </SortHeader>
              <SortHeader sort={sort} k="class" onToggle={toggleSort}>
                Class
              </SortHeader>
              <SortHeader sort={sort} k="status" onToggle={toggleSort}>
                Status
              </SortHeader>
              <SortHeader sort={sort} k="condition" onToggle={toggleSort}>
                Condition
              </SortHeader>
              {showOptional && (
                <>
                  <SortHeader sort={sort} k="install" onToggle={toggleSort}>
                    Install date
                  </SortHeader>
                  <SortHeader sort={sort} k="material" onToggle={toggleSort}>
                    Material
                  </SortHeader>
                </>
              )}
              <th scope="col" className="px-3 py-2 text-right">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {assetsQuery.isLoading && (
              <tr>
                <td colSpan={showOptional ? 7 : 5} className="px-3 py-6 text-slate-400 text-center">
                  Loading…
                </td>
              </tr>
            )}
            {sortedItems.length === 0 && !assetsQuery.isLoading && !assetsQuery.isError && (
              <tr>
                <td colSpan={showOptional ? 7 : 5} className="p-0">
                  <EmptyState
                    title={hasFilters ? "No assets match these filters." : "No assets yet."}
                    hint={
                      hasFilters
                        ? "Try widening the filters or clearing them."
                        : "Import a CSV/GeoJSON, or add a Point asset directly on the map."
                    }
                    action={
                      hasFilters ? (
                        <Button variant="ghost" size="sm" onClick={clearFilters}>
                          Clear filters
                        </Button>
                      ) : canImport ? (
                        <Button size="sm" onClick={() => setImportOpen(true)}>
                          Import assets
                        </Button>
                      ) : undefined
                    }
                  />
                </td>
              </tr>
            )}
            {sortedItems.map((a) => {
              const encUid = encodeURIComponent(a.asset_uid);
              return (
                <tr
                  key={a.asset_uid}
                  className="border-t border-slate-800 transition-colors hover:bg-slate-800/30"
                >
                  <td className="px-3 py-2 font-mono text-xs">
                    <Link to={`./${encUid}`} className="text-slate-100 hover:underline">
                      {a.asset_uid}
                    </Link>
                  </td>
                  <td className="px-3 py-2">
                    <div className="leading-tight">
                      <p className="text-slate-100">
                        {classNameByCode.get(a.class_code) ?? a.class_code}
                      </p>
                      <p className="font-mono text-[11px] text-slate-400">{a.class_code}</p>
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <StatusPill tone={STATUS_TONE[a.status]} dot>
                      {a.status}
                    </StatusPill>
                  </td>
                  <td className="px-3 py-2">
                    {a.condition === null ? <Dash /> : <ConditionBadge value={a.condition} />}
                  </td>
                  {showOptional && (
                    <>
                      <td className="px-3 py-2">
                        {a.install_date ? formatDate(a.install_date) : <Dash />}
                      </td>
                      <td className="px-3 py-2">{a.material ?? <Dash />}</td>
                    </>
                  )}
                  <td className="px-3 py-2 text-right">
                    <RowActions label={`${a.asset_uid} actions`}>
                      <RowActions.Link to={`./${encUid}`}>View details</RowActions.Link>
                      {canWrite && (
                        <>
                          <RowActions.Separator />
                          <RowActions.Link to={`/${encSlug}/work-orders?new=1&asset_uid=${encUid}`}>
                            Create work order
                          </RowActions.Link>
                          <RowActions.Link to={`/${encSlug}/inspections?new=1&asset_uid=${encUid}`}>
                            Create inspection
                          </RowActions.Link>
                        </>
                      )}
                      <RowActions.Separator />
                      <RowActions.Link to={`/${encSlug}/work-orders?asset_uid=${encUid}`}>
                        View work orders
                      </RowActions.Link>
                      <RowActions.Link to={`/${encSlug}/inspections?asset_uid=${encUid}`}>
                        View inspections
                      </RowActions.Link>
                      <RowActions.Link to={`/${encSlug}/map?focus=${encUid}`}>
                        Locate on map
                      </RowActions.Link>
                    </RowActions>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {assetsQuery.data && (
        <div className="flex items-center justify-between text-sm text-slate-300">
          <span>
            Page {assetsQuery.data.page} · {assetsQuery.data.total} total
          </span>
          <div className="flex gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setParam("page", String(Math.max(1, params.page! - 1)))}
              disabled={params.page! <= 1}
            >
              Prev
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setParam("page", String(params.page! + 1))}
              disabled={
                assetsQuery.data.page * assetsQuery.data.page_size >= assetsQuery.data.total
              }
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Sortable header cell - chevron indicates active sort + direction.          */
/* -------------------------------------------------------------------------- */

function SortHeader({
  k,
  sort,
  onToggle,
  children,
}: {
  k: SortKey;
  sort: { key: SortKey; dir: SortDir };
  onToggle: (k: SortKey) => void;
  children: string;
}) {
  const active = sort.key === k;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      className="px-3 py-2 text-left"
    >
      <button
        type="button"
        onClick={() => onToggle(k)}
        className={`inline-flex items-center gap-1 transition-colors ${
          active ? "text-slate-100" : "text-slate-300 hover:text-slate-100"
        }`}
      >
        {children}
        <span className="text-[10px] text-slate-400" aria-hidden="true">
          {active ? (sort.dir === "asc" ? "▲" : "▼") : "▾"}
        </span>
      </button>
    </th>
  );
}

function compare(a: AssetOut, b: AssetOut, key: SortKey, classNames: Map<string, string>): number {
  switch (key) {
    case "uid":
      return a.asset_uid.localeCompare(b.asset_uid);
    case "class": {
      const an = classNames.get(a.class_code) ?? a.class_code;
      const bn = classNames.get(b.class_code) ?? b.class_code;
      return an.localeCompare(bn);
    }
    case "status":
      return a.status.localeCompare(b.status);
    case "condition":
      return (a.condition ?? 99) - (b.condition ?? 99);
    case "install":
      return (a.install_date ?? "").localeCompare(b.install_date ?? "");
    case "material":
      return (a.material ?? "").localeCompare(b.material ?? "");
    default:
      return 0;
  }
}
