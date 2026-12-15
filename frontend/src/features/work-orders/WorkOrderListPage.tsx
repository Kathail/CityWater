import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Dash } from "../../components/Dash";
import { PageHeader } from "../../components/PageHeader";
import { PaginationBar } from "../../components/PaginationBar";
import { RowActions } from "../../components/RowActions";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { StatusPill } from "../../components/StatusPill";
import { SummaryBar } from "../../components/SummaryBar";
import { formatDate, formatRelative } from "../../lib/format";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useAuth } from "../auth/useAuth";
import { BulkWorkOrderDialog } from "./BulkWorkOrderDialog";
import { CreateWorkOrderDialog } from "./CreateWorkOrderDialog";
import { KanbanBoard } from "./KanbanBoard";
import {
  transitionWorkOrder,
  type WoCategory,
  type WoPriority,
  type WoStatus,
  type WoType,
  type WorkOrderListParams,
} from "./api";
import { useWorkOrders } from "./hooks";
import {
  canTransition,
  WO_PRIORITY_TONE as PRIORITY_TONE,
  WO_STATUS_TONE as STATUS_TONE,
} from "./tones";

const STATUSES: WoStatus[] = [
  "draft",
  "open",
  "assigned",
  "in_progress",
  "on_hold",
  "completed",
  "cancelled",
];

/** Statuses that count as "active" for the default filter - anything
 *  that's not done. Drives the Active/All tab. */
const ACTIVE_STATUSES: WoStatus[] = ["open", "assigned", "in_progress", "on_hold"];

/** sessionStorage key the WO detail page reads to build a referrer-
 * preserving "← Back to work orders" link. Saved on every render of
 * the list page so coming back from a detail returns to the same
 * scope/status/q the user was viewing. */
const WO_LIST_REFERRER_KEY = "wo-list-referrer";

export function WorkOrderListPage() {
  const [search, setSearch] = useSearchParams();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedWos, setSelectedWos] = useState<Set<string>>(() => new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const { slug } = useParams<{ slug: string }>();
  const encSlug = encodeURIComponent(slug ?? "");
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canWrite = !!user?.roles.some((r) =>
    ["admin", "supervisor", "dispatcher", "tech"].includes(r.code),
  );
  const canBulkEdit = !!user?.roles.some((r) => ["admin", "supervisor"].includes(r.code));

  // Stash the current URL+query so the detail page's back link can
  // restore the operator's filters. Cheap to write on every render.
  useEffect(() => {
    if (!slug) return;
    const qs = search.toString();
    sessionStorage.setItem(WO_LIST_REFERRER_KEY, `/${slug}/work-orders${qs ? `?${qs}` : ""}`);
  }, [slug, search]);

  // Deep-link prefill: another page can navigate here with
  // ?new=1&asset_uid=HYD-00001&title=Inspect+hydrant... and we'll
  // auto-open the create dialog with those defaults. The query
  // params are stripped on dialog close so a refresh doesn't reopen.
  const newDefaults = useMemo(() => {
    if (search.get("new") !== "1") return null;
    return {
      asset_uid: search.get("asset_uid") || undefined,
      title: search.get("title") || undefined,
      category: (search.get("category") as WoCategory) || undefined,
      priority: (search.get("priority") as WoPriority) || undefined,
      type: (search.get("type") as WoType) || undefined,
      description: search.get("description") || undefined,
    };
  }, [search]);

  useEffect(() => {
    if (newDefaults && !createOpen) setCreateOpen(true);
  }, [newDefaults, createOpen]);

  function handleCloseCreate() {
    setCreateOpen(false);
    if (newDefaults) {
      const next = new URLSearchParams(search);
      ["new", "asset_uid", "title", "category", "priority", "type", "description"].forEach((k) =>
        next.delete(k),
      );
      setSearch(next, { replace: true });
    }
  }

  const view = search.get("view") === "kanban" ? "kanban" : "list";
  // Default to Active so supervisors see today's work, not history.
  const scope = (search.get("scope") as "active" | "all" | "mine") ?? "active";
  const overdueOnly = search.get("overdue") === "1";
  const staleOnly = search.get("stale") === "1";
  const categoryFilter = (search.get("category") as WoCategory) || undefined;
  const completedOnFilter = search.get("completed_on") || undefined;

  const explicitStatus = (search.get("status") as WoStatus) || undefined;
  const statusIn =
    !explicitStatus && scope === "active"
      ? (view === "kanban" ? (["draft", ...ACTIVE_STATUSES] as WoStatus[]) : ACTIVE_STATUSES).join(
          ",",
        )
      : undefined;

  const filterAssetUid =
    search.get("new") === "1" ? undefined : search.get("asset_uid") || undefined;

  const [assetUidInput, setAssetUidInput] = useState(filterAssetUid ?? "");
  const [searchInput, setSearchInput] = useState(search.get("q") ?? "");
  useEffect(() => {
    setAssetUidInput(filterAssetUid ?? "");
  }, [filterAssetUid]);
  useEffect(() => {
    setSearchInput(search.get("q") ?? "");
  }, [search]);

  const rawPage = Number.parseInt(search.get("page") ?? "1", 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

  const params: WorkOrderListParams = {
    status: explicitStatus,
    status_in: statusIn,
    overdue: overdueOnly ? "1" : undefined,
    category: categoryFilter,
    stale: staleOnly ? "1" : undefined,
    completed_on: completedOnFilter,
    assigned_to: scope === "mine" ? "me" : search.get("assigned_to") || undefined,
    asset_uid: filterAssetUid,
    q: search.get("q") || undefined,
    page,
    page_size: view === "kanban" ? 200 : 50,
  };
  const woQuery = useWorkOrders(params);

  const visibleItems = useMemo(() => woQuery.data?.items ?? [], [woQuery.data]);
  const visibleWoNumbers = useMemo(() => visibleItems.map((w) => w.wo_number), [visibleItems]);
  const allVisibleSelected =
    visibleWoNumbers.length > 0 && visibleWoNumbers.every((n) => selectedWos.has(n));

  function toggleSelectWo(woNumber: string) {
    setSelectedWos((prev) => {
      const next = new Set(prev);
      if (next.has(woNumber)) next.delete(woNumber);
      else next.add(woNumber);
      return next;
    });
  }

  function toggleSelectAll() {
    setSelectedWos((prev) => {
      if (allVisibleSelected) {
        const next = new Set(prev);
        for (const n of visibleWoNumbers) next.delete(n);
        return next;
      }
      return new Set([...prev, ...visibleWoNumbers]);
    });
  }

  const summary = useMemo(() => {
    const items = woQuery.data?.items ?? [];
    return {
      active: items.filter((w) => ACTIVE_STATUSES.includes(w.status)).length,
    };
  }, [woQuery.data]);

  function setParam(key: string, value: string | null) {
    const next = new URLSearchParams(search);
    if (!value) next.delete(key);
    else next.set(key, value);
    if (key !== "page") next.set("page", "1");
    setSearch(next);
  }

  const hasFilters = !!(
    params.status ||
    params.q ||
    params.category ||
    params.stale ||
    params.completed_on ||
    params.overdue ||
    params.asset_uid ||
    (scope !== "active" && scope !== "all")
  );

  // Quick-transition mutation - used by the row-actions menu so a
  // supervisor can mark a WO complete or in-progress without
  // navigating into the detail page.
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const transition = useMutation<unknown, Error, { wo: string; to: WoStatus }>({
    mutationFn: ({ wo, to }) => transitionWorkOrder(wo, to),
    onSuccess: (_data, vars) => {
      setErrorMessage(null);
      queryClient.invalidateQueries({ queryKey: ["work-order", vars.wo] });
      queryClient.invalidateQueries({ queryKey: ["work-orders"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["map-overlays"] });
      queryClient.invalidateQueries({ queryKey: ["operator-load"] });
    },
    onError: (e) => {
      if (isOfflineQueuedError(e)) {
        setErrorMessage(null);
        showToast({ tone: "info", message: e.message });
        return;
      }
      setErrorMessage(translateApiError(e));
    },
  });

  const activeChips: { key: string; label: string; value: string; href?: string }[] = [];
  if (filterAssetUid) {
    activeChips.push({
      key: "asset_uid",
      label: "Asset",
      value: filterAssetUid,
      href: `/${encSlug}/assets/${encodeURIComponent(filterAssetUid)}`,
    });
  }
  if (categoryFilter) {
    activeChips.push({
      key: "category",
      label: "Category",
      value: categoryFilter.replace(/_/g, " "),
    });
  }
  if (overdueOnly) {
    activeChips.push({ key: "overdue", label: "Filter", value: "Overdue" });
  }
  if (staleOnly) {
    activeChips.push({ key: "stale", label: "Filter", value: "Stale 30d+" });
  }
  if (completedOnFilter) {
    activeChips.push({ key: "completed_on", label: "Completed on", value: completedOnFilter });
  }

  return (
    <div className="p-4 sm:p-8 space-y-4">
      <PageHeader
        eyebrow="Operations"
        title="Work orders"
        trailing={
          <>
            <ViewToggle
              current={view}
              onChange={(v) => setParam("view", v === "list" ? null : v)}
            />
            {canWrite && <Button onClick={() => setCreateOpen(true)}>New work order</Button>}
          </>
        }
      />

      <SummaryBar>
        <SummaryBar.Stat
          label="Active"
          value={summary.active}
          tone="default"
          to="?scope=active"
          active={scope === "active" && !overdueOnly}
        />
        <SummaryBar.Stat label="On this page" value={visibleItems.length} tone="muted" />
        <SummaryBar.Stat label="Total in dataset" value={woQuery.data?.total ?? 0} tone="muted" />
      </SummaryBar>

      {activeChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded border border-signal/30 bg-signal/5 px-3 py-2 text-xs">
          {activeChips.map((chip) => (
            <span
              key={chip.key}
              className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-2 py-0.5"
            >
              <span className="section-label">{chip.label}:</span>
              {chip.href ? (
                <Link
                  to={chip.href}
                  className="font-mono text-slate-100 hover:text-cyan-200 hover:underline"
                >
                  {chip.value}
                </Link>
              ) : (
                <span className="font-mono text-slate-100">{chip.value}</span>
              )}
              <button
                type="button"
                aria-label={`Clear ${chip.label} filter`}
                onClick={() => setParam(chip.key, null)}
                className="field-target ml-1 inline-flex items-center justify-center rounded p-1 text-slate-400 hover:text-slate-100"
              >
                <svg
                  aria-hidden="true"
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.25"
                  strokeLinecap="round"
                  className="h-3 w-3"
                >
                  <line x1="6" y1="6" x2="18" y2="18" />
                  <line x1="18" y1="6" x2="6" y2="18" />
                </svg>
              </button>
            </span>
          ))}
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => {
              const next = new URLSearchParams(search);
              for (const chip of activeChips) next.delete(chip.key);
              next.set("page", "1");
              setSearch(next);
            }}
            className="rounded border border-slate-700 px-2 py-0.5 text-[11px] uppercase tracking-wider text-slate-400 hover:border-slate-500 hover:text-slate-200"
          >
            Clear all
          </button>
        </div>
      )}

      {createOpen && (
        <CreateWorkOrderDialog onClose={handleCloseCreate} defaults={newDefaults ?? undefined} />
      )}

      {errorMessage && <Alert>{errorMessage}</Alert>}

      {/* Scope tabs & filter bar stay visible in both List and Kanban views. */}
      <ScopeTabs scope={scope} onChange={(s) => setParam("scope", s === "active" ? null : s)} />

      <div className="flex flex-wrap items-end gap-3">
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
                {s.replace("_", " ")}
              </option>
            ))}
          </select>
        </label>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setParam("asset_uid", assetUidInput.trim() || null);
          }}
          className="block"
        >
          <label className="block">
            <span className="block text-xs text-slate-300">Asset UID</span>
            <input
              name="asset_uid_input"
              value={assetUidInput}
              onChange={(e) => setAssetUidInput(e.target.value)}
              onBlur={() => setParam("asset_uid", assetUidInput.trim() || null)}
              placeholder="e.g. HYD-00001"
              className="mt-1 block w-44 rounded border border-slate-700 px-2 py-1 text-sm"
            />
          </label>
        </form>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setParam("q", searchInput.trim() || null);
          }}
          className="block w-full sm:w-auto"
        >
          <label className="block">
            <span className="block text-xs text-slate-300">Search</span>
            <input
              name="q"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onBlur={() => setParam("q", searchInput.trim() || null)}
              placeholder="WO number, title, asset…"
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm sm:w-72"
            />
          </label>
        </form>
      </div>

      {view === "list" && (
        <>
          {canBulkEdit && selectedWos.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-signal/30 bg-signal/5 px-3 py-2 text-sm text-slate-100">
              <span className="font-mono text-xs font-medium text-signal">
                {selectedWos.size} selected
              </span>
              <span className="flex-1" />
              <Button size="sm" onClick={() => setBulkOpen(true)}>
                Bulk edit ({selectedWos.size})
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setSelectedWos(new Set())}>
                Clear
              </Button>
            </div>
          )}

          {woQuery.isError && (
            <ErrorState
              message={translateApiError(woQuery.error)}
              retry={() => woQuery.refetch()}
            />
          )}

          <div className="overflow-x-auto rounded-md border border-slate-800 bg-slate-900">
            <table className="w-full text-sm">
              <thead className="bg-slate-800/50 text-slate-300">
                <tr>
                  {canBulkEdit && (
                    <th scope="col" className="w-9 px-3 py-2 text-left">
                      <input
                        type="checkbox"
                        aria-label="Select all visible work orders"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAll}
                      />
                    </th>
                  )}
                  <th scope="col" className="px-3 py-2 text-left">
                    Number
                  </th>
                  <th scope="col" className="px-3 py-2 text-left">
                    Title
                  </th>
                  <th scope="col" className="px-3 py-2 text-left">
                    Status
                  </th>
                  <th scope="col" className="px-3 py-2 text-left">
                    Priority
                  </th>
                  <th scope="col" className="px-3 py-2 text-left">
                    Assignee
                  </th>
                  <th scope="col" className="px-3 py-2 text-left">
                    Asset
                  </th>
                  <th scope="col" className="px-3 py-2 text-left">
                    Due
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {woQuery.isLoading && (
                  <tr>
                    <td
                      colSpan={canBulkEdit ? 9 : 8}
                      className="px-3 py-6 text-center text-slate-400"
                    >
                      Loading…
                    </td>
                  </tr>
                )}
                {visibleItems.length === 0 && !woQuery.isLoading && !woQuery.isError && (
                  <tr>
                    <td colSpan={canBulkEdit ? 9 : 8} className="p-0">
                      <EmptyState
                        title={
                          scope === "active"
                            ? "No active work orders."
                            : hasFilters
                              ? "No work orders match these filters."
                              : "No work orders yet."
                        }
                        hint={
                          scope === "active"
                            ? "Switch to All to see completed/cancelled history, or create a new WO."
                            : hasFilters
                              ? "Try widening filters or switching scope to All."
                              : "Create one from a service request or directly here."
                        }
                        action={
                          hasFilters || scope === "active" ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setParam("scope", "all")}
                            >
                              Show all
                            </Button>
                          ) : canWrite ? (
                            <Button size="sm" onClick={() => setCreateOpen(true)}>
                              New work order
                            </Button>
                          ) : undefined
                        }
                      />
                    </td>
                  </tr>
                )}
                {(() => {
                  const nowIso = new Date().toISOString();
                  return visibleItems.map((w) => {
                    const overdue =
                      !!w.due_by && w.due_by < nowIso && ACTIVE_STATUSES.includes(w.status);
                    return (
                      <tr
                        key={w.wo_number}
                        className={`border-t border-slate-800 transition-colors hover:bg-slate-800/30 ${
                          overdue ? "bg-rose-500/5" : ""
                        }`}
                      >
                        {canBulkEdit && (
                          <td className="px-3 py-2">
                            <input
                              type="checkbox"
                              aria-label={`Select ${w.wo_number}`}
                              checked={selectedWos.has(w.wo_number)}
                              onChange={() => toggleSelectWo(w.wo_number)}
                            />
                          </td>
                        )}
                        <td className="px-3 py-2 font-mono text-xs">
                          <Link
                            to={`./${encodeURIComponent(w.wo_number)}`}
                            className="text-slate-100 hover:underline"
                          >
                            {w.wo_number}
                          </Link>
                        </td>
                        <td className="px-3 py-2 text-slate-100">{w.title}</td>
                        <td className="px-3 py-2">
                          <StatusPill tone={STATUS_TONE[w.status]} dot>
                            {w.status.replace("_", " ")}
                          </StatusPill>
                        </td>
                        <td className="px-3 py-2">
                          <StatusPill
                            tone={PRIORITY_TONE[w.priority]}
                            dot={w.priority === "emergency" || w.priority === "high"}
                          >
                            {w.priority}
                          </StatusPill>
                        </td>
                        <td className="px-3 py-2 text-xs text-slate-300">
                          {w.assigned_to_name ?? <Dash />}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs">
                          {w.asset_uid ? (
                            <Link
                              to={`/${encSlug}/assets/${encodeURIComponent(w.asset_uid)}`}
                              className="text-slate-200 hover:text-cyan-200 hover:underline"
                            >
                              {w.asset_uid}
                            </Link>
                          ) : (
                            <Dash />
                          )}
                        </td>
                        <td className="px-3 py-2">
                          {w.due_by ? <DueCell iso={w.due_by} overdue={overdue} /> : <Dash />}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <RowActions label={`${w.wo_number} actions`}>
                            <RowActions.Link to={`./${encodeURIComponent(w.wo_number)}`}>
                              View details
                            </RowActions.Link>
                            {w.asset_uid && (
                              <RowActions.Link
                                to={`/${encSlug}/assets/${encodeURIComponent(w.asset_uid)}`}
                              >
                                View asset
                              </RowActions.Link>
                            )}
                            {canWrite && (
                              <>
                                <RowActions.Separator />
                                {canTransition(w.status, "assigned") && (
                                  <RowActions.Action
                                    onClick={() =>
                                      transition.mutate({ wo: w.wo_number, to: "assigned" })
                                    }
                                  >
                                    Assign (advance)
                                  </RowActions.Action>
                                )}
                                {canTransition(w.status, "in_progress") && (
                                  <RowActions.Action
                                    onClick={() =>
                                      transition.mutate({ wo: w.wo_number, to: "in_progress" })
                                    }
                                  >
                                    Mark in progress
                                  </RowActions.Action>
                                )}
                                {canTransition(w.status, "completed") && (
                                  <RowActions.Action
                                    onClick={() =>
                                      transition.mutate({ wo: w.wo_number, to: "completed" })
                                    }
                                  >
                                    Mark complete
                                  </RowActions.Action>
                                )}
                                {canTransition(w.status, "on_hold") && (
                                  <RowActions.Action
                                    onClick={() =>
                                      transition.mutate({ wo: w.wo_number, to: "on_hold" })
                                    }
                                  >
                                    Put on hold
                                  </RowActions.Action>
                                )}
                              </>
                            )}
                          </RowActions>
                        </td>
                      </tr>
                    );
                  });
                })()}
              </tbody>
            </table>
          </div>

          <PaginationBar
            page={params.page ?? 1}
            perPage={params.page_size ?? 50}
            total={woQuery.data?.total ?? 0}
            onPageChange={(nextPage) => setParam("page", String(nextPage))}
            itemLabel="work orders"
          />
        </>
      )}

      {view === "kanban" && (
        <>
          {woQuery.isError && (
            <ErrorState
              message={translateApiError(woQuery.error)}
              retry={() => woQuery.refetch()}
            />
          )}
          {woQuery.isLoading && <LoadingState label="Loading board…" />}
          {!woQuery.isLoading && !woQuery.isError && (
            <KanbanBoard items={woQuery.data?.items ?? []} slug={slug ?? ""} />
          )}
        </>
      )}
      {bulkOpen && selectedWos.size > 0 && (
        <BulkWorkOrderDialog
          woNumbers={Array.from(selectedWos)}
          onClose={() => setBulkOpen(false)}
          onDone={() => {
            setBulkOpen(false);
            setSelectedWos(new Set());
            queryClient.invalidateQueries({ queryKey: ["work-orders"] });
            queryClient.invalidateQueries({ queryKey: ["dashboard"] });
          }}
        />
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Due-date cell - relative time + absolute date for unambiguous reading.     */
/* -------------------------------------------------------------------------- */

function DueCell({ iso, overdue }: { iso: string; overdue: boolean }) {
  const date = new Date(iso);
  const ms = date.getTime() - Date.now();
  const days = Math.round(ms / 86_400_000);
  // "Today" / "Tomorrow" / "in 3d" / "1d overdue" - short and scannable.
  let chip: string;
  if (overdue) {
    const overdueDays = Math.abs(days);
    chip = overdueDays === 0 ? "Due today" : `${overdueDays}d overdue`;
  } else if (days === 0) {
    chip = "Due today";
  } else if (days === 1) {
    chip = "Tomorrow";
  } else if (days <= 7) {
    chip = `in ${days}d`;
  } else {
    chip = formatRelative(iso);
  }
  return (
    <div className="leading-tight">
      <p className={`text-xs ${overdue ? "text-rose-300 font-medium" : "text-slate-200"}`}>
        {chip}
      </p>
      <p className="text-[11px] text-slate-400">{formatDate(iso)}</p>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Active / All / Mine scope tabs.                                            */
/* -------------------------------------------------------------------------- */

function ScopeTabs({
  scope,
  onChange,
}: {
  scope: "active" | "all" | "mine";
  onChange: (s: "active" | "all" | "mine") => void;
}) {
  const tabs: { key: "active" | "all" | "mine"; label: string }[] = [
    { key: "active", label: "Active" },
    { key: "mine", label: "Mine" },
    { key: "all", label: "All" },
  ];
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  function onKeyDown(e: React.KeyboardEvent, idx: number) {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = tabs.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    onChange(tabs[nextIdx].key);
    tabRefs.current[nextIdx]?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label="Work order status filter"
      className="inline-flex rounded border border-slate-700 bg-slate-950/40 p-0.5"
    >
      {tabs.map((t, idx) => (
        <button
          key={t.key}
          ref={(el) => {
            tabRefs.current[idx] = el;
          }}
          role="tab"
          tabIndex={scope === t.key ? 0 : -1}
          aria-selected={scope === t.key}
          type="button"
          onClick={() => onChange(t.key)}
          onKeyDown={(e) => onKeyDown(e, idx)}
          className={`rounded px-3 py-1 text-xs transition-colors ${
            scope === t.key ? "bg-signal/20 text-white" : "text-slate-400 hover:text-slate-100"
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* List vs Kanban view toggle.                                                */
/* -------------------------------------------------------------------------- */

function ViewToggle({
  current,
  onChange,
}: {
  current: "list" | "kanban";
  onChange: (v: "list" | "kanban") => void;
}) {
  return (
    <div
      role="group"
      aria-label="Work order view"
      className="inline-flex rounded border border-slate-700 bg-slate-950/40 p-0.5"
    >
      <button
        type="button"
        aria-pressed={current === "list"}
        onClick={() => onChange("list")}
        className={`rounded px-2.5 py-1 text-xs transition-colors ${
          current === "list" ? "bg-signal/20 text-white" : "text-slate-400 hover:text-slate-100"
        }`}
      >
        List
      </button>
      <button
        type="button"
        aria-pressed={current === "kanban"}
        onClick={() => onChange("kanban")}
        className={`rounded px-2.5 py-1 text-xs transition-colors ${
          current === "kanban" ? "bg-signal/20 text-white" : "text-slate-400 hover:text-slate-100"
        }`}
      >
        Kanban
      </button>
    </div>
  );
}
