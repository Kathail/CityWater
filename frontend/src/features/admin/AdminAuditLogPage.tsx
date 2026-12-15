import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState, type FormEvent } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { PaginationBar } from "../../components/PaginationBar";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { type PillTone, StatusPill } from "../../components/StatusPill";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useDebouncedValue } from "../../lib/useDebouncedValue";
import {
  type AuditCleanupResponse,
  type AuditLogEntry,
  cleanupAuditLog,
  listAuditLog,
} from "./api";

const PAGE_SIZE = 50;

const ENTITY_TYPES = [
  "",
  "Asset",
  "WorkOrder",
  "ServiceRequest",
  "Inspection",
  "User",
  "Crew",
  "ServiceArea",
  "WoTemplate",
  "Schedule",
  "Tenant",
  "Invitation",
  "TaskDefinition",
  "AuditLog",
];

function toneForAction(action: string): PillTone {
  const lower = action.toLowerCase();
  if (lower.includes("delete") || lower.includes("revoke") || lower.includes("cleanup")) {
    return "danger";
  }
  if (lower.includes("create") || lower.includes("insert") || lower.includes("approve")) {
    return "success";
  }
  if (lower.includes("update") || lower.includes("transition") || lower.includes("reopen")) {
    return "info";
  }
  if (lower.includes("fail") || lower.includes("denied")) {
    return "warning";
  }
  return "neutral";
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function AdminAuditLogPage() {
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [entityType, setEntityType] = useState("");
  const [action, setAction] = useState("");
  const debouncedQ = useDebouncedValue(q, 250);
  const debouncedAction = useDebouncedValue(action, 250);
  const [sinceDate, setSinceDate] = useState("");
  const [untilDate, setUntilDate] = useState("");
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [cleanupOpen, setCleanupOpen] = useState(false);

  const sinceIso = sinceDate ? `${sinceDate}T00:00:00Z` : undefined;
  const untilIso = untilDate ? `${untilDate}T23:59:59Z` : undefined;

  const query = useQuery({
    queryKey: [
      "admin",
      "audit-log",
      { page, q: debouncedQ, entityType, action: debouncedAction, sinceIso, untilIso },
    ],
    queryFn: () =>
      listAuditLog({
        page,
        page_size: PAGE_SIZE,
        q: debouncedQ.trim() || undefined,
        entity_type: entityType || undefined,
        action: debouncedAction.trim() || undefined,
        since: sinceIso,
        until: untilIso,
      }),
    placeholderData: keepPreviousData,
  });

  const hasFilters = Boolean(q.trim() || entityType || action.trim() || sinceDate || untilDate);

  function resetFilters() {
    setQ("");
    setEntityType("");
    setAction("");
    setSinceDate("");
    setUntilDate("");
    setPage(1);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="section-label">Compliance &amp; Security</p>
          <p className="mt-1 text-sm text-slate-300">
            Immutable record of tenant mutations, status transitions, and administrative actions.
          </p>
        </div>
        <Button variant="secondary" onClick={() => setCleanupOpen(true)}>
          Retention cleanup…
        </Button>
      </div>

      <section
        aria-label="Audit log filters"
        className="grid gap-3 rounded-md border border-slate-800 bg-slate-900/60 p-3 sm:grid-cols-2 lg:grid-cols-6"
      >
        <div className="lg:col-span-2">
          <label htmlFor="audit-q" className="section-label block">
            Search
          </label>
          <input
            id="audit-q"
            type="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Entity ID, actor, action…"
            className="input"
          />
        </div>
        <div>
          <label htmlFor="audit-entity" className="section-label block">
            Entity type
          </label>
          <select
            id="audit-entity"
            value={entityType}
            onChange={(e) => {
              setEntityType(e.target.value);
              setPage(1);
            }}
            className="input"
          >
            {ENTITY_TYPES.map((t) => (
              <option key={t || "__all"} value={t}>
                {t || "All types"}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="audit-action" className="section-label block">
            Action
          </label>
          <input
            id="audit-action"
            type="text"
            value={action}
            onChange={(e) => {
              setAction(e.target.value);
              setPage(1);
            }}
            placeholder="e.g. create, update"
            className="input"
          />
        </div>
        <div>
          <label htmlFor="audit-since" className="section-label block">
            From (UTC)
          </label>
          <input
            id="audit-since"
            type="date"
            value={sinceDate}
            onChange={(e) => {
              setSinceDate(e.target.value);
              setPage(1);
            }}
            className="input"
          />
        </div>
        <div>
          <label htmlFor="audit-until" className="section-label block">
            To (UTC)
          </label>
          <input
            id="audit-until"
            type="date"
            value={untilDate}
            onChange={(e) => {
              setUntilDate(e.target.value);
              setPage(1);
            }}
            className="input"
          />
        </div>
        {hasFilters && (
          <div className="flex items-end sm:col-span-2 lg:col-span-6">
            <Button variant="ghost" size="sm" onClick={resetFilters}>
              Clear filters
            </Button>
          </div>
        )}
      </section>

      {query.isLoading && <LoadingState />}
      {query.isError && (
        <ErrorState message="Failed to load audit log." retry={() => query.refetch()} />
      )}
      {query.data && query.data.items.length === 0 && (
        <EmptyState
          title="No audit events found"
          hint={
            hasFilters
              ? "Try broadening or clearing your active filter criteria."
              : "Audit events will appear here as activity occurs in this tenant."
          }
        />
      )}
      {query.data && query.data.items.length > 0 && (
        <div className="space-y-3">
          <div className="overflow-x-auto rounded-md border border-slate-800 bg-slate-900">
            <table className="w-full text-sm">
              <thead className="bg-slate-800/50 text-left text-xs uppercase text-slate-400">
                <tr>
                  <th scope="col" className="px-3 py-2">
                    Timestamp
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Actor
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Action
                  </th>
                  <th scope="col" className="px-3 py-2">
                    Entity
                  </th>
                  <th scope="col" className="px-3 py-2">
                    IP
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Details
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {query.data.items.map((entry) => {
                  const expanded = expandedId === entry.id;
                  const hasDiff = entry.before !== null || entry.after !== null;
                  return (
                    <Fragment key={entry.id}>
                      <tr className="align-top hover:bg-slate-800/30">
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-slate-300">
                          {formatTimestamp(entry.occurred_at)}
                        </td>
                        <td className="px-3 py-2">
                          {entry.user_full_name ? (
                            <div>
                              <div className="text-slate-100">{entry.user_full_name}</div>
                              {entry.user_uid && (
                                <div className="font-mono text-[11px] text-slate-400">
                                  {entry.user_uid}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="font-mono text-xs text-slate-400">System</span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <StatusPill tone={toneForAction(entry.action)}>{entry.action}</StatusPill>
                        </td>
                        <td className="px-3 py-2">
                          <span className="text-slate-200">{entry.entity_type}</span>{" "}
                          <span className="font-mono text-xs text-signal">{entry.entity_id}</span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-slate-400">
                          {entry.ip ?? "—"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right">
                          {hasDiff || entry.user_agent ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-expanded={expanded}
                              onClick={() => setExpandedId(expanded ? null : entry.id)}
                            >
                              {expanded ? "Hide" : "Inspect"}
                            </Button>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                      {expanded && (
                        <tr className="bg-slate-950/70">
                          <td colSpan={6} className="px-4 py-3">
                            <AuditDiffPanel entry={entry} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={query.data.page}
            perPage={query.data.page_size}
            total={query.data.total}
            onPageChange={setPage}
            itemLabel="events"
          />
        </div>
      )}

      <RetentionCleanupModal
        open={cleanupOpen}
        onClose={() => setCleanupOpen(false)}
        onDone={() => {
          setCleanupOpen(false);
          qc.invalidateQueries({ queryKey: ["admin", "audit-log"] });
        }}
      />
    </div>
  );
}

function AuditDiffPanel({ entry }: { entry: AuditLogEntry }) {
  return (
    <div className="space-y-3">
      {entry.user_agent && (
        <p className="text-xs text-slate-400">
          <span className="section-label mr-2">User agent</span>
          <span className="font-mono break-all text-slate-300">{entry.user_agent}</span>
        </p>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <p className="section-label mb-1">Before</p>
          <pre className="max-h-64 overflow-auto rounded border border-slate-800 bg-slate-900 p-2.5 font-mono text-xs text-slate-200">
            {entry.before ? JSON.stringify(entry.before, null, 2) : "—"}
          </pre>
        </div>
        <div>
          <p className="section-label mb-1">After</p>
          <pre className="max-h-64 overflow-auto rounded border border-slate-800 bg-slate-900 p-2.5 font-mono text-xs text-slate-200">
            {entry.after ? JSON.stringify(entry.after, null, 2) : "—"}
          </pre>
        </div>
      </div>
    </div>
  );
}

function RetentionCleanupModal({
  open,
  onClose,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [days, setDays] = useState("2555");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const mutation = useMutation<AuditCleanupResponse, Error, number>({
    mutationFn: cleanupAuditLog,
    onSuccess: (res) => {
      showToast({
        message: `Retention cleanup complete: ${res.deleted} audit event${res.deleted === 1 ? "" : "s"} purged.`,
        tone: "success",
      });
      setErrorMessage(null);
      onDone();
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const parsed = Number.parseInt(days, 10);
    if (!Number.isFinite(parsed) || parsed < 30) {
      setErrorMessage("Retention window must be at least 30 days.");
      return;
    }
    setErrorMessage(null);
    mutation.mutate(parsed);
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Audit retention cleanup"
      eyebrow="Destructive · Tenant-scoped"
      dismissible={!mutation.isPending}
    >
      <form onSubmit={onSubmit} className="space-y-4">
        <p className="text-sm text-slate-300">
          Permanently remove audit records for this tenant older than the specified retention window
          (default 2,555 days / ~7 years; minimum 30 days). The cleanup itself is recorded as an
          audit event.
        </p>
        <div>
          <label htmlFor="audit-retention-days" className="section-label block">
            Older than (days)
          </label>
          <input
            id="audit-retention-days"
            type="number"
            min={30}
            step={1}
            required
            value={days}
            onChange={(e) => setDays(e.target.value)}
            className="input font-mono"
          />
        </div>
        {errorMessage && <Alert>{errorMessage}</Alert>}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" disabled={mutation.isPending}>
            {mutation.isPending ? "Purging…" : "Purge old events"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
