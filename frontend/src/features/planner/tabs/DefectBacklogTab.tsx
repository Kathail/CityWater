import { useId, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { Modal } from "../../../components/Modal";
import { Panel } from "../../../components/Panel";
import { EmptyState, ErrorState, LoadingState } from "../../../components/States";
import { StatusPill } from "../../../components/StatusPill";
import { formatDate } from "../../../lib/format";
import {
  BACKLOG_SOURCE_LABELS,
  PLANNER_ASSET_CLASSES,
  convertBacklogToWorkOrder,
  createBacklogItem,
  listBacklog,
  syncFieldDefects,
  updateBacklogItem,
  type BacklogItemRead,
  type BacklogSeverity,
  type BacklogSourceType,
  type BacklogStatus,
} from "../../../lib/plannerApi";
import { showToast } from "../../../lib/toast";
import { translateApiError } from "../../../lib/translateApiError";
import { useDebouncedValue } from "../../../lib/useDebouncedValue";
import {
  SafeAssetLink,
  SafeWoLink,
  agingTone,
  backlogStatusTone,
  severityTone,
} from "../plannerShared";

export function DefectBacklogTab({
  canManage,
  tenantSlug,
}: {
  canManage: boolean;
  tenantSlug?: string;
}) {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<BacklogStatus | "all">("all");
  const [sourceFilter, setSourceFilter] = useState<BacklogSourceType | "all">("all");
  const [severityFilter, setSeverityFilter] = useState<BacklogSeverity | "all">("all");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 250);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [convertingId, setConvertingId] = useState<number | null>(null);

  // Defer modal state
  const [deferTarget, setDeferTarget] = useState<BacklogItemRead | null>(null);
  const [deferUntil, setDeferUntil] = useState("");
  const [deferReason, setDeferReason] = useState("");
  const [deferError, setDeferError] = useState<string | null>(null);

  // Manual create modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newAssetUid, setNewAssetUid] = useState("");
  const [newClassCode, setNewClassCode] = useState("WAT_VLV");
  const [newSource, setNewSource] = useState<BacklogSourceType>("seized_valve");
  const [newSeverity, setNewSeverity] = useState<BacklogSeverity>("high");
  const [newHours, setNewHours] = useState("2");
  const [newDesc, setNewDesc] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);

  const statusId = useId();
  const sourceId = useId();
  const sevId = useId();
  const searchId = useId();

  const backlogQuery = useQuery({
    queryKey: [
      "planner",
      "backlog",
      { statusFilter, sourceFilter, severityFilter, search: debouncedSearch },
    ],
    queryFn: () =>
      listBacklog({
        status: statusFilter,
        source_type: sourceFilter,
        severity: severityFilter,
        q: debouncedSearch,
      }),
    placeholderData: keepPreviousData,
  });

  const syncMut = useMutation({
    mutationFn: syncFieldDefects,
    onSuccess: (res) => {
      setActionError(null);
      const msg = `Synced ${res.synced_count} field defect(s) (${res.created_count} new, ${res.updated_count} updated).`;
      setSyncNotice(msg);
      showToast({ tone: "success", message: msg });
      void queryClient.invalidateQueries({ queryKey: ["planner", "backlog"] });
    },
    onError: (err) => setActionError(translateApiError(err)),
  });

  const deferMut = useMutation({
    mutationFn: ({ id, until, reason }: { id: number; until: string; reason: string }) =>
      updateBacklogItem(id, {
        status: "deferred",
        deferred_until: until,
        deferral_reason: reason,
      }),
    onSuccess: () => {
      setDeferTarget(null);
      setDeferError(null);
      showToast({ tone: "info", message: "Backlog item deferred." });
      void queryClient.invalidateQueries({ queryKey: ["planner", "backlog"] });
      void queryClient.invalidateQueries({ queryKey: ["planner", "forecast"] });
    },
    onError: (err) => setDeferError(translateApiError(err)),
  });

  const convertMut = useMutation({
    mutationFn: (itemId: number) => convertBacklogToWorkOrder(itemId),
    onMutate: (itemId) => {
      setConvertingId(itemId);
      setActionError(null);
    },
    onSuccess: (res) => {
      setConvertingId(null);
      const msg = `Converted defect to work order ${res.wo_number}.`;
      setSyncNotice(msg);
      showToast({ tone: "success", message: msg });
      void queryClient.invalidateQueries({ queryKey: ["planner", "backlog"] });
      void queryClient.invalidateQueries({ queryKey: ["planner", "forecast"] });
    },
    onError: (err) => {
      setConvertingId(null);
      setActionError(translateApiError(err));
    },
  });

  const createMut = useMutation({
    mutationFn: createBacklogItem,
    onSuccess: (created) => {
      setCreateOpen(false);
      setCreateError(null);
      setNewTitle("");
      setNewAssetUid("");
      setNewDesc("");
      showToast({ tone: "success", message: `Added "${created.title}" to planner backlog.` });
      void queryClient.invalidateQueries({ queryKey: ["planner", "backlog"] });
    },
    onError: (err) => setCreateError(translateApiError(err)),
  });

  const openDeferModal = (item: BacklogItemRead) => {
    setDeferTarget(item);
    setDeferUntil(item.deferred_until ? item.deferred_until.slice(0, 10) : "");
    setDeferReason(item.deferral_reason ?? "");
    setDeferError(null);
  };

  const handleDeferSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!deferTarget) return;
    if (!deferUntil) {
      setDeferError("Choose a deferral date.");
      return;
    }
    if (!deferReason.trim()) {
      setDeferError("Provide a deferral reason for the audit trail.");
      return;
    }
    deferMut.mutate({ id: deferTarget.id, until: deferUntil, reason: deferReason.trim() });
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (!newTitle.trim()) {
      setCreateError("Defect title is required.");
      return;
    }
    const hrs = Number(newHours);
    createMut.mutate({
      title: newTitle.trim(),
      asset_uid: newAssetUid.trim() || null,
      class_code: newClassCode || null,
      source_type: newSource,
      severity: newSeverity,
      estimated_hours: Number.isFinite(hrs) && hrs > 0 ? hrs : null,
      description: newDesc.trim() || null,
    });
  };

  if (backlogQuery.isLoading && !backlogQuery.data) {
    return <LoadingState label="Loading defect backlog…" />;
  }
  if (backlogQuery.isError && !backlogQuery.data) {
    return (
      <ErrorState
        message={translateApiError(backlogQuery.error)}
        retry={() => {
          void backlogQuery.refetch();
        }}
      />
    );
  }

  const items = backlogQuery.data?.items ?? [];

  return (
    <div className="space-y-4">
      {syncNotice && <Alert variant="success">{syncNotice}</Alert>}
      {actionError && <Alert variant="error">{actionError}</Alert>}

      <Panel
        title="Closed-loop defect & deferral backlog"
        trailing={
          canManage ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => setCreateOpen(true)}>
                + Add Defect
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={syncMut.isPending}
                onClick={() => syncMut.mutate()}
              >
                {syncMut.isPending ? "Syncing…" : "Sync Field Defects"}
              </Button>
            </div>
          ) : undefined
        }
      >
        <div className="mb-4 grid gap-3 border-b border-dashed border-slate-800 pb-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor={statusId} className="section-label">
              Status
            </label>
            <select
              id={statusId}
              className="input"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as BacklogStatus | "all")}
            >
              <option value="all">All statuses</option>
              <option value="open">Open</option>
              <option value="deferred">Deferred</option>
              <option value="converted">Converted to WO</option>
              <option value="closed">Closed</option>
            </select>
          </div>

          <div>
            <label htmlFor={sourceId} className="section-label">
              Source
            </label>
            <select
              id={sourceId}
              className="input"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value as BacklogSourceType | "all")}
            >
              <option value="all">All sources</option>
              {(Object.keys(BACKLOG_SOURCE_LABELS) as BacklogSourceType[]).map((key) => (
                <option key={key} value={key}>
                  {BACKLOG_SOURCE_LABELS[key]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={sevId} className="section-label">
              Severity
            </label>
            <select
              id={sevId}
              className="input"
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value as BacklogSeverity | "all")}
            >
              <option value="all">All severities</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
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
              placeholder="Asset UID, defect title…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {items.length === 0 ? (
          <EmptyState
            title="No defect backlog items found"
            hint="Run Sync Field Defects to pull seized valves, frozen services, PACP defects, and deferred PMs."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-dashed border-slate-800 text-slate-400">
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Defect & Asset
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Source
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Severity
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Aging
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Est. Hrs
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Status
                  </th>
                  {canManage && (
                    <th className="py-2 font-mono text-[11px] uppercase tracking-wider">Actions</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-dashed divide-slate-800/80">
                {items.map((item) => {
                  const canAction = item.status === "open" || item.status === "deferred";
                  return (
                    <tr key={item.id} className="hover:bg-slate-900/50">
                      <td className="py-2.5 pr-3">
                        <p className="font-medium text-slate-100">{item.title}</p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2">
                          {item.asset_uid && (
                            <SafeAssetLink slug={tenantSlug} assetUid={item.asset_uid} />
                          )}
                          {item.class_code && (
                            <span className="font-mono text-[11px] text-slate-400">
                              {item.class_code}
                            </span>
                          )}
                        </div>
                        {item.description && (
                          <p className="mt-0.5 text-xs text-slate-400">{item.description}</p>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-300">
                        {BACKLOG_SOURCE_LABELS[item.source_type]}
                      </td>
                      <td className="py-2.5 pr-3">
                        <StatusPill tone={severityTone(item.severity)}>{item.severity}</StatusPill>
                      </td>
                      <td className="py-2.5 pr-3">
                        <StatusPill tone={agingTone(item.aging_days)}>
                          <span className="font-mono">{item.aging_days}d</span>
                        </StatusPill>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-300">
                        {item.estimated_hours !== null ? `${item.estimated_hours}h` : "—"}
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="flex flex-col items-start gap-1">
                          <StatusPill tone={backlogStatusTone(item.status)} dot>
                            {item.status}
                          </StatusPill>
                          {item.status === "deferred" && item.deferred_until && (
                            <span className="font-mono text-[11px] text-amber-200">
                              Until {formatDate(item.deferred_until)}
                            </span>
                          )}
                          {item.deferral_reason && (
                            <span className="text-xs text-slate-400">{item.deferral_reason}</span>
                          )}
                          {item.converted_wo_number && (
                            <SafeWoLink slug={tenantSlug} woNumber={item.converted_wo_number} />
                          )}
                        </div>
                      </td>
                      {canManage && (
                        <td className="py-2.5">
                          {canAction ? (
                            <div className="flex flex-wrap gap-1.5">
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => openDeferModal(item)}
                              >
                                Defer
                              </Button>
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={convertingId === item.id}
                                onClick={() => convertMut.mutate(item.id)}
                              >
                                {convertingId === item.id ? "Converting…" : "Convert to WO"}
                              </Button>
                            </div>
                          ) : (
                            <span className="font-mono text-xs text-slate-400">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* Defer Modal */}
      <Modal
        open={deferTarget !== null}
        onClose={() => setDeferTarget(null)}
        eyebrow="Defect deferral"
        title={deferTarget ? `Defer: ${deferTarget.title}` : "Defer defect"}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleDeferSubmit} className="space-y-3">
          {deferError && <Alert variant="error">{deferError}</Alert>}

          <div>
            <label htmlFor="defer-until-input" className="section-label">
              Defer until date
            </label>
            <input
              id="defer-until-input"
              data-autofocus
              type="date"
              required
              className="input font-mono"
              value={deferUntil}
              onChange={(e) => setDeferUntil(e.target.value)}
            />
          </div>

          <div>
            <label htmlFor="defer-reason-input" className="section-label">
              Deferral reason
            </label>
            <textarea
              id="defer-reason-input"
              rows={3}
              required
              className="input"
              placeholder="e.g. Awaiting spring frost thaw and road restoration permit."
              value={deferReason}
              onChange={(e) => setDeferReason(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setDeferTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={deferMut.isPending}>
              {deferMut.isPending ? "Saving…" : "Confirm deferral"}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Manual Defect Create Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        eyebrow="Defect backlog"
        title="Add backlog defect"
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleCreateSubmit} className="space-y-3">
          {createError && <Alert variant="error">{createError}</Alert>}

          <div>
            <label htmlFor="new-defect-title" className="section-label">
              Defect title
            </label>
            <input
              id="new-defect-title"
              data-autofocus
              type="text"
              required
              className="input"
              placeholder="e.g. Seized 200mm gate valve nut at Cedar & 3rd"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="new-defect-asset" className="section-label">
                Asset UID
              </label>
              <input
                id="new-defect-asset"
                type="text"
                className="input font-mono"
                placeholder="e.g. VLV-0042"
                value={newAssetUid}
                onChange={(e) => setNewAssetUid(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="new-defect-class" className="section-label">
                Asset class
              </label>
              <select
                id="new-defect-class"
                className="input"
                value={newClassCode}
                onChange={(e) => setNewClassCode(e.target.value)}
              >
                {PLANNER_ASSET_CLASSES.map((ac) => (
                  <option key={ac.code} value={ac.code}>
                    {ac.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="new-defect-source" className="section-label">
                Source type
              </label>
              <select
                id="new-defect-source"
                className="input"
                value={newSource}
                onChange={(e) => setNewSource(e.target.value as BacklogSourceType)}
              >
                {(Object.keys(BACKLOG_SOURCE_LABELS) as BacklogSourceType[]).map((key) => (
                  <option key={key} value={key}>
                    {BACKLOG_SOURCE_LABELS[key]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="new-defect-severity" className="section-label">
                Severity
              </label>
              <select
                id="new-defect-severity"
                className="input"
                value={newSeverity}
                onChange={(e) => setNewSeverity(e.target.value as BacklogSeverity)}
              >
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>

            <div>
              <label htmlFor="new-defect-hours" className="section-label">
                Est. hours
              </label>
              <input
                id="new-defect-hours"
                type="number"
                min={0.5}
                step="0.5"
                className="input font-mono"
                value={newHours}
                onChange={(e) => setNewHours(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label htmlFor="new-defect-desc" className="section-label">
              Notes
            </label>
            <textarea
              id="new-defect-desc"
              rows={2}
              className="input"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={createMut.isPending}>
              {createMut.isPending ? "Adding…" : "Add to backlog"}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// ============================================================================
// Tab 5: 90-Day Forecast & Deferred-PM Aging
// ============================================================================
