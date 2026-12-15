import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { PageHeader } from "../../components/PageHeader";
import { PaginationBar } from "../../components/PaginationBar";
import { Dash } from "../../components/Dash";
import { RowActions } from "../../components/RowActions";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { StatusPill } from "../../components/StatusPill";
import { SummaryBar } from "../../components/SummaryBar";
import { dismissToast, showToast } from "../../lib/toast";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { formatDateTime } from "../../lib/format";
import { translateApiError } from "../../lib/translateApiError";
import { BulkDispatchDialog } from "./BulkDispatchDialog";
import { IntakeDialog } from "./IntakeDialog";
import { useAuth } from "../auth/useAuth";
import {
  updateServiceRequest,
  type ServiceRequestListParams,
  type SrCategory,
  type SrDomain,
  type SrPriority,
  type SrStatus,
} from "./api";
import { useServiceRequests } from "./hooks";
import { SR_PRIORITY_TONE as PRIORITY_TONE, SR_STATUS_TONE as STATUS_TONE } from "./tones";

const STATUSES: SrStatus[] = ["new", "triaged", "dispatched", "closed", "duplicate"];
const PRIORITIES: SrPriority[] = ["low", "normal", "high", "emergency"];
const DOMAINS: SrDomain[] = ["water", "sewer", "storm"];
const CATEGORIES: SrCategory[] = [
  "low_pressure",
  "no_water",
  "sewer_backup",
  "flooding",
  "odour",
  "damaged_asset",
  "discoloured_water",
  "water_quality",
  "other",
];

/** SRs that need supervisor attention (the default scope). */
const ATTENTION_STATUSES: SrStatus[] = ["new", "triaged"];

export function ServiceRequestListPage() {
  const { slug } = useParams<{ slug: string }>();
  const encSlug = encodeURIComponent(slug ?? "");
  const [search, setSearch] = useSearchParams();
  const [intakeOpen, setIntakeOpen] = useState(false);
  const [pendingQ, setPendingQ] = useState(search.get("q") ?? "");
  const queryClient = useQueryClient();

  // Keep search input synced when URL changes (e.g. Clear filters or back/forward).
  useEffect(() => {
    setPendingQ(search.get("q") ?? "");
  }, [search]);

  // Default scope: "needs attention" - anything new or triaged.
  // Exception: when filtered by asset, show all history by default.
  const assetUidFilter = search.get("asset_uid") || undefined;
  const scope =
    (search.get("scope") as "attention" | "all") ?? (assetUidFilter ? "all" : "attention");
  const explicitStatus = (search.get("status") as SrStatus) || undefined;
  const priorityFilter = (search.get("priority") as SrPriority) || undefined;
  const sinceFilter = search.get("since") || undefined;

  const rawPage = Number.parseInt(search.get("page") ?? "1", 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

  const params: ServiceRequestListParams = {
    status: explicitStatus,
    status_in: !explicitStatus && scope === "attention" ? ATTENTION_STATUSES.join(",") : undefined,
    priority: priorityFilter,
    category: (search.get("category") as SrCategory) || undefined,
    domain: (search.get("domain") as SrDomain) || undefined,
    asset_uid: assetUidFilter,
    since: sinceFilter,
    q: search.get("q") || undefined,
    page,
    page_size: 50,
  };

  const query = useServiceRequests(params);

  const visibleItems = useMemo(() => query.data?.items ?? [], [query.data]);

  const summary = useMemo(() => {
    const items = query.data?.items ?? [];
    const newCount = items.filter((sr) => sr.status === "new").length;
    const triaged = items.filter((sr) => sr.status === "triaged").length;
    const high = items.filter(
      (sr) =>
        (sr.priority === "high" || sr.priority === "emergency") &&
        ATTENTION_STATUSES.includes(sr.status),
    ).length;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const newToday = items.filter((sr) => new Date(sr.reported_at) >= today).length;
    return { newCount, triaged, high, newToday };
  }, [query.data]);

  function setParam(key: string, value: string | null) {
    const next = new URLSearchParams(search);
    if (!value) next.delete(key);
    else next.set(key, value);
    if (key !== "page") next.set("page", "1");
    setSearch(next);
  }

  function clearFilters() {
    setSearch(new URLSearchParams());
    setPendingQ("");
  }

  type MutableSrStatus = "new" | "triaged" | "closed" | "duplicate";
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  type PendingDeferred = {
    timer: number;
    toastId: number;
    commit: () => void;
  };
  const pendingDeferredRef = useRef<Set<PendingDeferred>>(new Set());

  // On unmount, flush any un-cancelled deferred mutations so a user who clicks
  // "Close" and immediately navigates doesn't silently lose their edit, and
  // dismiss the undo toast cleanly.
  useEffect(() => {
    const entries = pendingDeferredRef.current;
    return () => {
      for (const entry of entries) {
        window.clearTimeout(entry.timer);
        dismissToast(entry.toastId);
        entry.commit();
      }
      entries.clear();
    };
  }, []);

  const update = useMutation<unknown, Error, { sr: string; status: MutableSrStatus }>({
    mutationFn: ({ sr, status }) => updateServiceRequest(sr, { status }),
    onSuccess: () => {
      setErrorMessage(null);
      queryClient.invalidateQueries({ queryKey: ["service-requests"] });
      queryClient.invalidateQueries({ queryKey: ["map-overlays"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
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

  function deferMutate(sr: string, status: MutableSrStatus, label: string) {
    let cancelled = false;
    const commit = () => {
      if (!cancelled) update.mutate({ sr, status });
    };
    const entry: PendingDeferred = {
      timer: 0,
      toastId: 0,
      commit,
    };
    entry.timer = window.setTimeout(() => {
      pendingDeferredRef.current.delete(entry);
      commit();
    }, 4000);
    entry.toastId = showToast({
      message: `${sr} ${label}.`,
      tone: "success",
      ttl: 4000,
      undo: () => {
        cancelled = true;
        window.clearTimeout(entry.timer);
        pendingDeferredRef.current.delete(entry);
      },
    });
    pendingDeferredRef.current.add(entry);
  }

  function deferBulk(srs: string[], status: MutableSrStatus, label: string) {
    if (srs.length === 0) return;
    let cancelled = false;
    const commit = () => {
      if (cancelled) return;
      for (const sr of srs) update.mutate({ sr, status });
    };
    const entry: PendingDeferred = {
      timer: 0,
      toastId: 0,
      commit,
    };
    entry.timer = window.setTimeout(() => {
      pendingDeferredRef.current.delete(entry);
      commit();
    }, 4000);
    entry.toastId = showToast({
      message: `${srs.length} request${srs.length === 1 ? "" : "s"} ${label}.`,
      tone: "success",
      ttl: 4000,
      undo: () => {
        cancelled = true;
        window.clearTimeout(entry.timer);
        pendingDeferredRef.current.delete(entry);
      },
    });
    pendingDeferredRef.current.add(entry);
    setSelected(new Set());
  }

  const { user } = useAuth();
  const canIntake = !!user?.roles.some((r) =>
    ["admin", "supervisor", "dispatcher", "tech"].includes(r.code),
  );
  const canDispatch = !!user?.roles.some((r) => r.code === "admin" || r.code === "supervisor");

  // Bulk-dispatch dialog. Only one phase of bulk action runs at a time
  // (the deferred-mutate triage actions and the dispatch dialog are
  // mutually exclusive - the dialog uses its own mutation, not deferBulk).
  const [bulkDispatchOpen, setBulkDispatchOpen] = useState(false);

  // Bulk-select state. Cleared on filter change so the operator doesn't
  // accidentally apply an action to rows they no longer see.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  useEffect(() => {
    setSelected(new Set());
  }, [params.status, params.category, params.domain, params.q, scope]);

  function toggleSelect(sr: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(sr)) next.delete(sr);
      else next.add(sr);
      return next;
    });
  }
  function toggleSelectAllVisible() {
    setSelected((prev) => {
      const allUids = visibleItems.map((s) => s.sr_number);
      const allSelected = allUids.every((u) => prev.has(u));
      if (allSelected) return new Set();
      return new Set(allUids);
    });
  }

  const hasFilters = !!(
    params.status ||
    params.category ||
    params.domain ||
    params.q ||
    priorityFilter ||
    sinceFilter ||
    assetUidFilter
  );

  const activeChips: { key: string; label: string; value: string; href?: string }[] = [];
  if (assetUidFilter) {
    activeChips.push({
      key: "asset_uid",
      label: "Asset",
      value: assetUidFilter,
      href: `/${encSlug}/assets/${encodeURIComponent(assetUidFilter)}`,
    });
  }
  if (priorityFilter) {
    activeChips.push({ key: "priority", label: "Priority", value: priorityFilter });
  }
  if (sinceFilter) {
    activeChips.push({
      key: "since",
      label: "Since",
      value: formatDateTime(sinceFilter) || sinceFilter,
    });
  }

  return (
    <div className="p-4 sm:p-8 space-y-4">
      <PageHeader
        eyebrow="Citizen intake"
        title="Service requests"
        trailing={
          canIntake ? <Button onClick={() => setIntakeOpen(true)}>New intake</Button> : undefined
        }
      />

      <SummaryBar>
        <SummaryBar.Stat
          label="New"
          value={summary.newCount}
          tone={summary.newCount > 0 ? "warning" : "muted"}
          to="?status=new"
        />
        <SummaryBar.Stat
          label="Awaiting dispatch"
          value={summary.triaged}
          tone={summary.triaged > 0 ? "default" : "muted"}
          to="?status=triaged"
        />
        <SummaryBar.Stat
          label="High / emergency"
          value={summary.high}
          tone={summary.high > 0 ? "danger" : "muted"}
          to={summary.high > 0 ? "?priority=emergency" : undefined}
        />
        <SummaryBar.Stat
          label="Reported today"
          value={summary.newToday}
          tone={summary.newToday > 0 ? "default" : "muted"}
          to={
            summary.newToday > 0
              ? `?since=${new Date(new Date().setHours(0, 0, 0, 0)).toISOString()}`
              : undefined
          }
        />
        <SummaryBar.Stat label="Total" value={query.data?.total ?? 0} tone="muted" />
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

      <div className="flex flex-wrap items-end gap-3 text-sm">
        <ScopeTabs
          scope={scope}
          onChange={(s) => setParam("scope", s === "attention" ? null : s)}
        />
        <label>
          <span className="block text-slate-300">Status</span>
          <select
            value={params.status ?? ""}
            onChange={(e) => setParam("status", e.target.value || null)}
            className="mt-1 rounded border border-slate-700 px-2 py-1"
          >
            <option value="">Any</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="block text-slate-300">Priority</span>
          <select
            value={priorityFilter ?? ""}
            onChange={(e) => setParam("priority", e.target.value || null)}
            className="mt-1 rounded border border-slate-700 px-2 py-1"
          >
            <option value="">Any</option>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="block text-slate-300">Domain</span>
          <select
            value={params.domain ?? ""}
            onChange={(e) => setParam("domain", e.target.value || null)}
            className="mt-1 rounded border border-slate-700 px-2 py-1"
          >
            <option value="">Any</option>
            {DOMAINS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="block text-slate-300">Category</span>
          <select
            value={params.category ?? ""}
            onChange={(e) => setParam("category", e.target.value || null)}
            className="mt-1 rounded border border-slate-700 px-2 py-1"
          >
            <option value="">Any</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c.replace("_", " ")}
              </option>
            ))}
          </select>
        </label>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setParam("q", pendingQ || null);
          }}
          className="flex-1 max-w-xs"
        >
          <label>
            <span className="block text-slate-300">Search</span>
            <input
              value={pendingQ}
              onChange={(e) => setPendingQ(e.target.value)}
              onBlur={() => setParam("q", pendingQ || null)}
              placeholder="Number, caller, address, description"
              className="mt-1 w-full rounded border border-slate-700 px-2 py-1"
            />
          </label>
        </form>
      </div>

      {/* Bulk action bar - only renders when there's a selection and user can triage/dispatch. */}
      {canDispatch && selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-signal/30 bg-signal/5 px-3 py-2 text-sm text-slate-100">
          <span className="font-medium">{selected.size} selected</span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => setBulkDispatchOpen(true)}
            className="rounded border border-signal/50 bg-signal/10 px-2 py-1 text-xs text-signal hover:border-signal hover:bg-signal/20"
            title="Create one work order per selected SR using shared defaults"
          >
            Dispatch {selected.size}
          </button>
          <button
            type="button"
            onClick={() => deferBulk([...selected], "triaged", "marked triaged")}
            className="rounded border border-slate-600 px-2 py-1 text-xs hover:border-slate-400"
          >
            Mark triaged
          </button>
          <button
            type="button"
            onClick={() => deferBulk([...selected], "duplicate", "marked as duplicate")}
            className="rounded border border-slate-600 px-2 py-1 text-xs hover:border-slate-400"
          >
            Mark duplicate
          </button>
          <button
            type="button"
            onClick={() => deferBulk([...selected], "closed", "closed")}
            className="rounded border border-rose-500/40 px-2 py-1 text-xs text-rose-200 hover:border-rose-400"
          >
            Close
          </button>
          <button
            type="button"
            onClick={() => setSelected(new Set())}
            className="text-xs text-slate-400 hover:text-slate-200"
          >
            Clear
          </button>
        </div>
      )}

      {query.isError && (
        <ErrorState message={translateApiError(query.error)} retry={() => query.refetch()} />
      )}

      <div className="overflow-x-auto rounded border border-slate-800 bg-slate-900">
        <table className="w-full text-sm">
          <thead className="bg-slate-800/50 text-left text-xs uppercase text-slate-400">
            <tr>
              {canDispatch && (
                <th scope="col" className="w-8 px-3 py-2">
                  <input
                    type="checkbox"
                    aria-label="Select all"
                    checked={
                      visibleItems.length > 0 &&
                      visibleItems.every((s) => selected.has(s.sr_number))
                    }
                    onChange={toggleSelectAllVisible}
                    className="h-4 w-4"
                  />
                </th>
              )}
              <th scope="col" className="px-3 py-2">
                Number
              </th>
              <th scope="col" className="px-3 py-2">
                Status
              </th>
              <th scope="col" className="px-3 py-2">
                Priority
              </th>
              <th scope="col" className="px-3 py-2">
                Category
              </th>
              <th scope="col" className="px-3 py-2">
                Domain
              </th>
              <th scope="col" className="px-3 py-2">
                Caller
              </th>
              <th scope="col" className="px-3 py-2">
                Address
              </th>
              <th scope="col" className="px-3 py-2">
                Reported
              </th>
              <th scope="col" className="px-3 py-2">
                WO
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {query.isLoading && (
              <tr>
                <td colSpan={canDispatch ? 11 : 10} className="p-0">
                  <LoadingState />
                </td>
              </tr>
            )}
            {visibleItems.map((sr) => {
              const urgent = sr.priority === "emergency" || sr.priority === "high";
              const encSr = encodeURIComponent(sr.sr_number);
              return (
                <tr
                  key={sr.sr_number}
                  className={`hover:bg-slate-800/40 ${urgent && sr.status !== "closed" ? "bg-rose-500/[0.03]" : ""}`}
                >
                  {canDispatch && (
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        aria-label={`Select ${sr.sr_number}`}
                        checked={selected.has(sr.sr_number)}
                        onChange={() => toggleSelect(sr.sr_number)}
                        className="h-4 w-4"
                      />
                    </td>
                  )}
                  <td className="px-3 py-2 font-medium">
                    <Link
                      to={`/${encSlug}/service-requests/${encSr}`}
                      className="text-slate-100 hover:underline"
                    >
                      {sr.sr_number}
                    </Link>
                  </td>
                  <td className="px-3 py-2">
                    <StatusPill tone={STATUS_TONE[sr.status]} dot>
                      {sr.status}
                    </StatusPill>
                  </td>
                  <td className="px-3 py-2">
                    <StatusPill
                      tone={PRIORITY_TONE[sr.priority]}
                      dot={sr.priority === "emergency" || sr.priority === "high"}
                    >
                      {sr.priority}
                    </StatusPill>
                  </td>
                  <td className="px-3 py-2 capitalize">{sr.category.replace(/_/g, " ")}</td>
                  <td className="px-3 py-2 capitalize">{sr.domain}</td>
                  <td className="px-3 py-2">{sr.caller_name ?? <Dash />}</td>
                  <td
                    className="px-3 py-2 max-w-xs truncate"
                    title={sr.reported_address ?? undefined}
                  >
                    {sr.reported_address ?? <Dash />}
                  </td>
                  <td className="px-3 py-2 text-slate-400">
                    {formatDateTime(sr.reported_at) || <Dash />}
                  </td>
                  <td className="px-3 py-2">
                    {sr.work_order_number ? (
                      <Link
                        to={`/${encSlug}/work-orders/${encodeURIComponent(sr.work_order_number)}`}
                        className="font-mono text-xs text-slate-200 hover:underline"
                      >
                        {sr.work_order_number}
                      </Link>
                    ) : (
                      <Dash />
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <RowActions label={`${sr.sr_number} actions`}>
                      <RowActions.Link to={`/${encSlug}/service-requests/${encSr}`}>
                        View details
                      </RowActions.Link>
                      {canDispatch &&
                        !["closed", "dispatched", "duplicate"].includes(sr.status) && (
                          <RowActions.Link to={`/${encSlug}/service-requests/${encSr}#dispatch`}>
                            Dispatch as WO…
                          </RowActions.Link>
                        )}
                      {canDispatch && sr.status === "new" && (
                        <>
                          <RowActions.Separator />
                          <RowActions.Action
                            onClick={() => deferMutate(sr.sr_number, "triaged", "marked triaged")}
                          >
                            Mark triaged
                          </RowActions.Action>
                        </>
                      )}
                      {canDispatch && !["closed", "duplicate"].includes(sr.status) && (
                        <>
                          <RowActions.Action
                            onClick={() =>
                              deferMutate(sr.sr_number, "duplicate", "marked as duplicate")
                            }
                          >
                            Mark as duplicate
                          </RowActions.Action>
                          <RowActions.Action
                            onClick={() => deferMutate(sr.sr_number, "closed", "closed")}
                          >
                            Close without dispatch
                          </RowActions.Action>
                        </>
                      )}
                      {sr.work_order_number && (
                        <>
                          <RowActions.Separator />
                          <RowActions.Link
                            to={`/${encSlug}/work-orders/${encodeURIComponent(sr.work_order_number)}`}
                          >
                            View linked WO
                          </RowActions.Link>
                        </>
                      )}
                    </RowActions>
                  </td>
                </tr>
              );
            })}
            {!query.isLoading && !query.isError && visibleItems.length === 0 && (
              <tr>
                <td colSpan={canDispatch ? 11 : 10} className="p-0">
                  <EmptyState
                    title={
                      scope === "attention" && !hasFilters
                        ? "Nothing needs attention right now."
                        : hasFilters
                          ? "No service requests match these filters."
                          : "No service requests yet."
                    }
                    hint={
                      scope === "attention"
                        ? "Switch to All to see triaged + dispatched + closed history."
                        : hasFilters
                          ? "Try widening the filters or clearing them."
                          : "Log a new intake to get started."
                    }
                    action={
                      scope === "attention" && !hasFilters ? (
                        <Button variant="ghost" size="sm" onClick={() => setParam("scope", "all")}>
                          Show all
                        </Button>
                      ) : hasFilters ? (
                        <Button variant="ghost" size="sm" onClick={clearFilters}>
                          Clear filters
                        </Button>
                      ) : canIntake ? (
                        <Button size="sm" onClick={() => setIntakeOpen(true)}>
                          New intake
                        </Button>
                      ) : undefined
                    }
                  />
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <PaginationBar
        page={params.page ?? 1}
        perPage={params.page_size ?? 50}
        total={query.data?.total ?? 0}
        onPageChange={(nextPage) => setParam("page", String(nextPage))}
        itemLabel="service requests"
      />

      {intakeOpen && <IntakeDialog onClose={() => setIntakeOpen(false)} />}

      {bulkDispatchOpen && (
        <BulkDispatchDialog
          srNumbers={[...selected]}
          onClose={() => setBulkDispatchOpen(false)}
          onComplete={(result) => {
            // Clear selection - dispatched rows have moved out of the
            // current scope ("attention") so they won't reappear in this
            // view; skipped rows are still relevant but the supervisor
            // saw the reasons in the dialog.
            if (result.dispatched.length > 0) {
              setSelected(new Set());
              showToast({
                message:
                  result.dispatched.length === 1
                    ? `Dispatched 1 service request.`
                    : `Dispatched ${result.dispatched.length} service requests.`,
                tone: "success",
                ttl: 4000,
              });
            }
          }}
        />
      )}

      {errorMessage && <Alert>{errorMessage}</Alert>}
    </div>
  );
}

function ScopeTabs({
  scope,
  onChange,
}: {
  scope: "attention" | "all";
  onChange: (s: "attention" | "all") => void;
}) {
  const keys = ["attention", "all"] as const;
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  function onKeyDown(e: React.KeyboardEvent, idx: number) {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % keys.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + keys.length) % keys.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = keys.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    onChange(keys[nextIdx]);
    tabRefs.current[nextIdx]?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label="Service request status filter"
      className="inline-flex rounded border border-slate-700 bg-slate-950/40 p-0.5"
    >
      {keys.map((k, idx) => (
        <button
          key={k}
          ref={(el) => {
            tabRefs.current[idx] = el;
          }}
          role="tab"
          tabIndex={scope === k ? 0 : -1}
          aria-selected={scope === k}
          type="button"
          onClick={() => onChange(k)}
          onKeyDown={(e) => onKeyDown(e, idx)}
          className={`rounded px-3 py-1 text-xs capitalize transition-colors ${
            scope === k ? "bg-signal/20 text-white" : "text-slate-400 hover:text-slate-100"
          }`}
        >
          {k === "attention" ? "Needs attention" : "All"}
        </button>
      ))}
    </div>
  );
}
