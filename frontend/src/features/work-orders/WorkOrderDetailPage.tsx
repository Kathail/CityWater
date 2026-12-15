import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Dash } from "../../components/Dash";
import { Modal } from "../../components/Modal";
import { ErrorState, LoadingState } from "../../components/States";
import { StatusPill as SharedStatusPill } from "../../components/StatusPill";
import { UnsavedChangesGuard } from "../../components/UnsavedChangesGuard";
import { ApiError, isOfflineQueuedError } from "../../lib/apiClient";
import { formatDateTime } from "../../lib/format";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useDebouncedTaskDataSave } from "../../lib/useDebouncedTaskDataSave";
import type { WorkOrderWithContracting } from "../../lib/contractorsApi";
import { inferIncidentKind } from "../../lib/incidentReportsApi";
import { ActivityTimeline } from "../activity/ActivityTimeline";
import { QuickCloseoutBar, useFieldMode } from "../field";
import { LinkedItems } from "../links/LinkedItems";
import { BactiChecklistCard } from "../scada";
import { AreaChips } from "../tasks/AreaChips";
import { ProcedureRunner } from "../tasks/ProcedureRunner";
import { getTaskDefinition, type TaskDefinitionRead } from "../tasks/api";
import { TaskFormRenderer } from "../tasks/TaskFormRenderer";
import { ContractorSection } from "./ContractorSection";
import { DoorHangerPrintSheet } from "./DoorHangerPrintSheet";
import { IncidentReportDrawer } from "./IncidentReportDrawer";
import { LocateClearancePanel } from "./LocateClearancePanel";
import { LocateRequestModal } from "./LocateRequestModal";
import { RouteSection } from "./RouteSection";
import {
  addTask,
  deleteAttachment,
  getAttachmentDownloadUrl,
  logMaterial,
  logTime,
  transitionWorkOrder,
  updateTask,
  updateWorkOrder,
  uploadAttachment,
  type Attachment,
  type WoCategory,
  type WoPriority,
  type WoStatus,
  type WorkOrderDetail,
} from "./api";
import { useWorkOrder } from "./hooks";
import { isReopen, WO_STATUS_TONE, WO_TRANSITIONS as TRANSITIONS } from "./tones";
import { AssignByEmployeeNumber } from "./AssignByEmployeeNumber";
import { useAuth } from "../auth/useAuth";

const CATEGORIES: WoCategory[] = [
  "main_break",
  "flushing",
  "valve_exercise",
  "cleaning",
  "inspection",
  "investigation",
  "repair",
  "install",
  "other",
];
const PRIORITIES: WoPriority[] = ["low", "normal", "high", "emergency"];

/** Single-letter hotkey per destination status. Letters are stable so
 * a returning operator's muscle memory works across WOs. Avoid
 * collisions with each from-state's transition set in `tones.ts`. */
const WO_HOTKEY: Record<WoStatus, string> = {
  draft: "d",
  open: "o",
  assigned: "a",
  in_progress: "i",
  on_hold: "h",
  completed: "c",
  cancelled: "x",
};

export function WorkOrderDetailPage() {
  const { slug, wo: woNumber } = useParams<{ slug: string; wo: string }>();
  const encSlug = encodeURIComponent(slug ?? "");
  const queryClient = useQueryClient();
  const woQuery = useWorkOrder(woNumber);
  const { user } = useAuth();
  const { fieldMode } = useFieldMode();
  const isAdmin = !!user?.roles.some((r) => r.code === "admin");
  const isSupervisor = !!user?.roles.some((r) => r.code === "supervisor");
  const canWrite = !!user?.roles.some((r) =>
    ["admin", "supervisor", "dispatcher", "tech"].includes(r.code),
  );

  // Per-stop entries the operator just ticked complete in this session.
  const [pendingAssetRefs, setPendingAssetRefs] = useState<
    { asset_uid: string; comment: string | null }[]
  >([]);
  const recordCompletedAsset = useCallback(
    (asset_uid: string, comment: string | null) =>
      setPendingAssetRefs((prev) =>
        prev.some((p) => p.asset_uid === asset_uid) ? prev : [...prev, { asset_uid, comment }],
      ),
    [],
  );
  const clearPendingAssetRefs = useCallback(() => setPendingAssetRefs([]), []);

  const [transitionError, setTransitionError] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [locateOverrideOpen, setLocateOverrideOpen] = useState(false);
  const [locateBlockReason, setLocateBlockReason] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState("");
  const [overrideError, setOverrideError] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [locateRequestOpen, setLocateRequestOpen] = useState(false);
  const [incidentDrawerOpen, setIncidentDrawerOpen] = useState(false);
  const [doorHangerOpen, setDoorHangerOpen] = useState(false);
  const [closeoutReportPrompt, setCloseoutReportPrompt] = useState(false);

  type TransitionVars = {
    to: WoStatus;
    opts?: { emergency_locate_override?: boolean; override_reason?: string };
  };

  const transition = useMutation({
    mutationFn: ({ to, opts }: TransitionVars) =>
      transitionWorkOrder(woNumber!, to, undefined, opts),
    onSuccess: (next) => {
      setTransitionError(null);
      setConfirmCancel(false);
      setLocateOverrideOpen(false);
      setLocateBlockReason(null);
      setOverrideReason("");
      setOverrideError(null);
      queryClient.setQueryData(["work-order", woNumber], next);
      queryClient.invalidateQueries({ queryKey: ["work-orders"] });
      queryClient.invalidateQueries({ queryKey: ["map-overlays"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["operator-load"] });
      if (
        next.status === "completed" &&
        (next.category === "main_break" ||
          next.category === "cleaning" ||
          next.category === "repair")
      ) {
        setCloseoutReportPrompt(true);
      }
    },
    onError: (err: Error, vars) => {
      if (isOfflineQueuedError(err)) {
        setTransitionError(null);
        setConfirmCancel(false);
        setLocateOverrideOpen(false);
        showToast({ tone: "info", message: err.message });
        return;
      }
      const isLocateBlocked =
        err instanceof ApiError &&
        err.status === 409 &&
        (err.code === "locate_clearance_required" ||
          err.code === "locate_required" ||
          err.code === "locate_expired");
      if (
        isLocateBlocked &&
        (isAdmin || isSupervisor) &&
        vars.to === "in_progress" &&
        !vars.opts?.emergency_locate_override
      ) {
        setLocateBlockReason(err.message);
        setOverrideReason("");
        setOverrideError(null);
        setTransitionError(null);
        setLocateOverrideOpen(true);
        return;
      }
      const msg = translateApiError(err);
      if (vars.opts?.emergency_locate_override) {
        setOverrideError(msg);
        return;
      }
      setTransitionError(msg);
      showToast({ tone: "danger", message: msg });
    },
  });

  const transitionMutate = transition.mutate;
  const transitionPendingRef = useRef(transition.isPending);
  transitionPendingRef.current = transition.isPending;

  function requestTransition(to: WoStatus) {
    if (to === "cancelled") {
      setTransitionError(null);
      setConfirmCancel(true);
      return;
    }
    transitionMutate({ to });
  }

  const woStatus = woQuery.data?.status;

  // Alt+Shift+<key> hotkeys for status transitions (WCAG 2.1.4 requires
  // modifier keys for single-character shortcuts). Skips editable fields,
  // open dialogs, in-flight transitions, readonly users, and non-admin reopens;
  // opens confirmation dialog before cancelling.
  useEffect(() => {
    if (!canWrite || !woStatus) return;
    function isEditableTarget(t: EventTarget | null): boolean {
      if (!(t instanceof HTMLElement)) return false;
      const tag = t.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      if (t.isContentEditable) return true;
      return false;
    }
    function onKey(e: KeyboardEvent) {
      if (!e.altKey || !e.shiftKey || e.metaKey || e.ctrlKey) return;
      if (isEditableTarget(e.target)) return;
      if (document.querySelector('[role="dialog"],[role="alertdialog"]')) return;
      if (transitionPendingRef.current) return;
      const allowed = TRANSITIONS[woStatus!];
      const target = allowed.find((s) => WO_HOTKEY[s] === e.key.toLowerCase());
      if (!target) return;
      if (isReopen(woStatus!, target) && !isAdmin) return;
      e.preventDefault();
      if (target === "cancelled") {
        setTransitionError(null);
        setConfirmCancel(true);
      } else {
        transitionMutate({ to: target });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [woStatus, transitionMutate, isAdmin, canWrite]);

  const taskCode = woQuery.data?.task_definition_code ?? null;
  const taskQuery = useQuery<TaskDefinitionRead, Error>({
    queryKey: ["task-definition", taskCode],
    queryFn: () => getTaskDefinition(taskCode!),
    enabled: !!taskCode,
    staleTime: 5 * 60_000,
  });

  const woTasks = woQuery.data?.tasks;
  const checkedSteps = useMemo(
    () => (woTasks ?? []).filter((t) => t.is_complete).map((t) => t.title),
    [woTasks],
  );

  if (woQuery.isLoading) return <LoadingState />;
  if (woQuery.error)
    return <ErrorState message={woQuery.error.message} retry={() => woQuery.refetch()} />;
  const wo = woQuery.data!;
  const isLocked = wo.status === "completed" || wo.status === "cancelled";
  const readOnly = !canWrite || isLocked;

  const rawReferrer = sessionStorage.getItem("wo-list-referrer");
  const backHref =
    slug && rawReferrer && rawReferrer.startsWith(`/${slug}/work-orders`)
      ? rawReferrer
      : `/${encSlug}/work-orders`;

  return (
    <div className="p-4 sm:p-8 space-y-6 max-w-4xl">
      <header className="space-y-1">
        <Link to={backHref} className="text-sm text-slate-400 hover:underline">
          ← Back to work orders
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-slate-100">{wo.wo_number}</h1>
            <p className="mt-1 text-base text-slate-200">{wo.title}</p>
            <p className="mt-1 text-xs text-slate-400">
              {wo.type} · {wo.category} · {wo.priority}
              {isLocked && ` · ${wo.status} (read-only)`}
            </p>
            <AreaChips areas={wo.areas} domain={taskQuery.data?.default_domain} className="mt-2" />
          </div>
          <div className="flex flex-col items-start gap-2 sm:items-end">
            <div className="flex items-center gap-2">
              {!readOnly && (
                <Button variant="ghost" size="sm" onClick={() => setEditOpen(true)}>
                  Edit details
                </Button>
              )}
              <StatusPill status={wo.status} />
            </div>
            {canWrite && (
              <div className="flex flex-wrap justify-start gap-1 sm:justify-end">
                {TRANSITIONS[wo.status].map((to) => {
                  const hotkey = WO_HOTKEY[to];
                  const reopen = isReopen(wo.status, to);
                  if (reopen && !isAdmin) return null;
                  return (
                    <Button
                      key={to}
                      variant="ghost"
                      size="sm"
                      onClick={() => requestTransition(to)}
                      disabled={transition.isPending}
                      aria-label={
                        reopen
                          ? `Re-open work order (admin)`
                          : `Transition to ${to.replace("_", " ")} (shortcut Alt+Shift+${hotkey?.toUpperCase()})`
                      }
                      title={
                        reopen
                          ? "Re-open this work order (admin only). Clears completed_at."
                          : hotkey
                            ? `Shortcut: Alt+Shift+${hotkey.toUpperCase()}`
                            : undefined
                      }
                    >
                      {reopen ? "↻ re-open" : `→ ${to.replace("_", " ")}`}
                      {!fieldMode && !reopen && hotkey && (
                        <kbd className="ml-1.5 hidden rounded bg-slate-800 px-1 text-[10px] font-mono text-slate-400 lg:inline">
                          Alt+Shift+{hotkey.toUpperCase()}
                        </kbd>
                      )}
                    </Button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        {transitionError && !confirmCancel && (
          <div className="pt-2">
            <Alert>{transitionError}</Alert>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-dashed border-slate-800">
          <span className="section-label mr-1">Field Packets</span>
          <Button
            type="button"
            size="sm"
            variant={
              wo.status === "completed" &&
              (wo.category === "main_break" || wo.category === "cleaning")
                ? "primary"
                : "secondary"
            }
            onClick={() => setIncidentDrawerOpen(true)}
          >
            {inferIncidentKind(wo) === "sewer_backup"
              ? "Post-Incident Sewer Report"
              : "Post-Incident Break Report"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => setLocateRequestOpen(true)}
          >
            Generate Locate Request
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setDoorHangerOpen(true)}>
            Door-Hanger Truck Sheet
          </Button>
        </div>
      </header>

      {closeoutReportPrompt && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-signal/40 bg-signal/10 px-4 py-3 text-sm text-slate-100">
          <div>
            <p className="font-medium">Work order closed: ready for post-incident review</p>
            <p className="text-xs text-slate-300">
              Review auto-populated MECP/sewer fields and export the finalized PDF in one tap.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setCloseoutReportPrompt(false)}
            >
              Dismiss
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              onClick={() => {
                setCloseoutReportPrompt(false);
                setIncidentDrawerOpen(true);
              }}
            >
              Review &amp; Finalize Report
            </Button>
          </div>
        </div>
      )}

      {editOpen && <EditWorkOrderDialog wo={wo} onClose={() => setEditOpen(false)} />}
      {locateRequestOpen && (
        <LocateRequestModal
          wo={wo}
          open={locateRequestOpen}
          onClose={() => setLocateRequestOpen(false)}
          readOnly={readOnly}
        />
      )}
      {incidentDrawerOpen && (
        <IncidentReportDrawer
          wo={wo}
          slug={slug}
          open={incidentDrawerOpen}
          onClose={() => setIncidentDrawerOpen(false)}
          readOnly={!canWrite}
        />
      )}
      {doorHangerOpen && (
        <DoorHangerPrintSheet
          wo={wo}
          open={doorHangerOpen}
          onClose={() => setDoorHangerOpen(false)}
        />
      )}

      {confirmCancel && (
        <ConfirmDialog
          title={`Cancel ${wo.wo_number}?`}
          message="This moves the work order to cancelled. Only an admin can re-open it afterwards."
          confirmLabel="Cancel work order"
          errorMessage={transitionError}
          busy={transition.isPending}
          onConfirm={() => transitionMutate({ to: "cancelled" })}
          onCancel={() => {
            setConfirmCancel(false);
            setTransitionError(null);
          }}
        />
      )}

      {locateOverrideOpen && (
        <Modal
          open
          role="alertdialog"
          title="811 Emergency Locate Override"
          dismissible={!transition.isPending}
          onClose={() => {
            setLocateOverrideOpen(false);
            setOverrideError(null);
          }}
        >
          <div className="space-y-3 text-sm text-slate-200">
            <Alert variant="warning">
              {locateBlockReason ||
                "Excavation locate clearance is pending or expired on this work order."}
            </Alert>
            <p className="text-xs text-slate-300">
              Supervisor or admin emergency overrides allow immediate excavation start for active
              emergencies (e.g., undermining roadway or loss of fire flow). Your justification is
              permanently recorded in the audit log.
            </p>
            <div>
              <label htmlFor="wo-locate-override-reason" className="section-label block">
                Emergency override reason
              </label>
              <textarea
                id="wo-locate-override-reason"
                rows={3}
                required
                data-autofocus
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="e.g. Active watermain break undermining roadway; hydrovac daylighting in use."
                className="input mt-1 w-full"
              />
            </div>
            {overrideError && <Alert>{overrideError}</Alert>}
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                disabled={transition.isPending}
                onClick={() => {
                  setLocateOverrideOpen(false);
                  setOverrideError(null);
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                disabled={transition.isPending || !overrideReason.trim()}
                onClick={() => {
                  if (!overrideReason.trim()) {
                    setOverrideError("Provide an emergency justification before overriding.");
                    return;
                  }
                  setOverrideError(null);
                  transitionMutate({
                    to: "in_progress",
                    opts: {
                      emergency_locate_override: true,
                      override_reason: overrideReason.trim(),
                    },
                  });
                }}
              >
                {transition.isPending ? "Starting work…" : "Override & Start Work"}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {fieldMode &&
        (() => {
          const activeStop = wo.assets.find((a) => !a.completed_at) ?? wo.assets[0];
          const targetAssetUid = activeStop?.asset_uid ?? wo.asset_uid;
          return (
            <QuickCloseoutBar
              woNumber={wo.wo_number}
              woCategory={wo.category}
              assetUid={targetAssetUid}
              assetClassCode={activeStop?.class_code ?? null}
              address={activeStop?.address_cached ?? null}
              checkedSteps={checkedSteps}
              taskData={wo.task_data}
              readOnly={readOnly}
              userUid={user?.user_uid}
            />
          );
        })()}

      <AssignByEmployeeNumber
        woNumber={wo.wo_number}
        assignedTo={wo.assigned_to}
        assigneeFullName={wo.assignee_full_name}
        assigneeEmployeeNumber={wo.assignee_employee_number}
        canAssign={(isAdmin || isSupervisor) && !isLocked}
      />

      {(wo.category === "main_break" ||
        wo.category === "flushing" ||
        /^(WAT|WMAIN|HYD|VLV|SVC|MTR)-/i.test(wo.asset_uid ?? "")) && (
        <BactiChecklistCard
          mode="work-order"
          woNumber={wo.wo_number}
          assetUid={wo.asset_uid ?? undefined}
          breakRepairedAt={wo.completed_at ?? undefined}
          tenantSlug={slug}
          canOroClear={isAdmin || isSupervisor}
          readOnly={!canWrite || isLocked}
        />
      )}

      <ContractorSection
        wo={wo as WorkOrderWithContracting}
        slug={slug}
        canManage={(isAdmin || isSupervisor) && !isLocked}
        canSpawnRestoration={(isAdmin || isSupervisor) && wo.status !== "cancelled"}
      />

      <Section title="Details">
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
          <dt className="text-slate-400">Asset</dt>
          <dd>
            {wo.asset_uid ? (
              <Link
                to={`/${encSlug}/assets/${encodeURIComponent(wo.asset_uid)}`}
                className="font-mono text-xs hover:underline"
              >
                {wo.asset_uid}
              </Link>
            ) : (
              <Dash />
            )}
          </dd>
          <dt className="text-slate-400">Scheduled</dt>
          <dd>{formatDateTime(wo.scheduled_for) || <Dash />}</dd>
          <dt className="text-slate-400">Due</dt>
          <dd>{formatDateTime(wo.due_by) || <Dash />}</dd>
          <dt className="text-slate-400">Started</dt>
          <dd>{formatDateTime(wo.started_at) || <Dash />}</dd>
          <dt className="text-slate-400">Completed</dt>
          <dd>{formatDateTime(wo.completed_at) || <Dash />}</dd>
        </dl>
        {wo.description && (
          <p className="mt-3 text-sm text-slate-200 whitespace-pre-wrap">{wo.description}</p>
        )}
        {wo.resolution && (
          <div className="mt-3 border-t border-dashed border-slate-800 pt-2">
            <p className="section-label">Resolution</p>
            <p className="mt-1 text-sm text-slate-200 whitespace-pre-wrap">{wo.resolution}</p>
          </div>
        )}
      </Section>

      {taskQuery.data && (
        <TaskSection task={taskQuery.data} wo={wo} slug={slug} readOnly={readOnly} />
      )}

      <LocateClearancePanel wo={wo} readOnly={readOnly} />

      <RouteSection
        wo={wo}
        slug={slug}
        task={taskQuery.data}
        readOnly={readOnly}
        onAssetCompleted={recordCompletedAsset}
      />

      <TasksSection wo={wo} readOnly={readOnly} />
      {!fieldMode &&
        (() => {
          const activeStop = wo.assets.find((a) => !a.completed_at) ?? wo.assets[0];
          const targetAssetUid = activeStop?.asset_uid ?? wo.asset_uid;
          return (
            <QuickCloseoutBar
              woNumber={wo.wo_number}
              woCategory={wo.category}
              assetUid={targetAssetUid}
              assetClassCode={activeStop?.class_code ?? null}
              address={activeStop?.address_cached ?? null}
              checkedSteps={checkedSteps}
              taskData={wo.task_data}
              readOnly={readOnly}
              userUid={user?.user_uid}
            />
          );
        })()}
      <TimeSection wo={wo} readOnly={readOnly} />
      <MaterialsSection wo={wo} readOnly={readOnly} />
      <AttachmentsSection wo={wo} slug={slug} readOnly={readOnly} />
      <LinkedItems entityType="work_order" entityId={wo.id} />
      <ActivityTimeline
        entityType="work_order"
        entityId={wo.id}
        task={taskQuery.data}
        taskData={wo.task_data}
        pendingAssetRefs={pendingAssetRefs}
        onClearPendingAssetRefs={clearPendingAssetRefs}
      />
    </div>
  );
}

function EditWorkOrderDialog({ wo, onClose }: { wo: WorkOrderDetail; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    title: wo.title,
    description: wo.description ?? "",
    priority: wo.priority,
    category: wo.category,
    due_by: wo.due_by ? toLocalInput(new Date(wo.due_by)) : "",
    scheduled_for: wo.scheduled_for ? toLocalInput(new Date(wo.scheduled_for)) : "",
    resolution: wo.resolution ?? "",
  });
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () =>
      updateWorkOrder(wo.wo_number, {
        title: form.title.trim(),
        description: form.description.trim() || null,
        priority: form.priority,
        category: form.category,
        due_by: form.due_by ? new Date(form.due_by).toISOString() : null,
        scheduled_for: form.scheduled_for ? new Date(form.scheduled_for).toISOString() : null,
        resolution: form.resolution.trim() || null,
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(["work-order", wo.wo_number], updated);
      queryClient.invalidateQueries({ queryKey: ["work-orders"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["map-overlays"] });
      queryClient.invalidateQueries({ queryKey: ["operator-load"] });
      showToast({ tone: "success", message: "Work order updated." });
      onClose();
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        showToast({ tone: "info", message: err.message });
        onClose();
        return;
      }
      setErrorMessage(translateApiError(err));
    },
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit ${wo.wo_number}`}
      eyebrow="Work order details"
      dismissible={!save.isPending}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!form.title.trim()) return;
          setErrorMessage(null);
          save.mutate();
        }}
        className="space-y-3"
      >
        <label className="block">
          <span className="text-xs text-slate-300">Title</span>
          <input
            data-autofocus
            required
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            className="input"
          />
        </label>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs text-slate-300">Category</span>
            <select
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value as WoCategory })}
              className="input"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-xs text-slate-300">Priority</span>
            <select
              value={form.priority}
              onChange={(e) => setForm({ ...form, priority: e.target.value as WoPriority })}
              className="input"
            >
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs text-slate-300">Scheduled for</span>
            <input
              type="datetime-local"
              value={form.scheduled_for}
              onChange={(e) => setForm({ ...form, scheduled_for: e.target.value })}
              className="input"
            />
          </label>
          <label className="block">
            <span className="text-xs text-slate-300">Due by</span>
            <input
              type="datetime-local"
              value={form.due_by}
              onChange={(e) => setForm({ ...form, due_by: e.target.value })}
              className="input"
            />
          </label>
        </div>
        <label className="block">
          <span className="text-xs text-slate-300">Description</span>
          <textarea
            rows={3}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            className="input"
          />
        </label>
        <label className="block">
          <span className="text-xs text-slate-300">Resolution</span>
          <textarea
            rows={2}
            value={form.resolution}
            onChange={(e) => setForm({ ...form, resolution: e.target.value })}
            className="input"
          />
        </label>
        {errorMessage && <Alert>{errorMessage}</Alert>}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!form.title.trim() || save.isPending}>
            {save.isPending ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-md border border-slate-800 bg-slate-900 p-4">
      <h2 className="section-label-strong mb-2">{title}</h2>
      {children}
    </section>
  );
}

/**
 * Renders the task definition's form + procedure runner. State flows
 * top-down from the React Query cache: every change writes the new
 * task_data to the cache (via `queryClient.setQueryData`) so the chips
 * + checklist react instantly, and a debounced PATCH persists to the
 * server. There is intentionally no local state copy of task_data —
 * that pattern was creating sync bugs where local state and the cache
 * could diverge.
 */
function TaskSection({
  task,
  wo,
  slug,
  readOnly,
}: {
  task: TaskDefinitionRead;
  wo: WorkOrderDetail;
  slug: string | undefined;
  readOnly: boolean;
}) {
  const { handleTaskChange, status, savedAt, errorMessage, isDirty } =
    useDebouncedTaskDataSave<WorkOrderDetail>({
      queryKey: ["work-order", wo.wo_number],
      save: (task_data) => updateWorkOrder(wo.wo_number, { task_data }),
    });

  return (
    <Section title="Task">
      <UnsavedChangesGuard
        dirty={isDirty}
        title="Leave with unsaved task edits?"
        message="Your last task edit hasn't synced to the server yet. Leave anyway and lose it?"
      />
      <div className="flex items-baseline justify-between gap-3">
        <div>
          <p className="text-base text-slate-100">{task.title}</p>
          {task.summary && <p className="mt-1 text-xs text-slate-400">{task.summary}</p>}
        </div>
        <Link
          to={`/${encodeURIComponent(slug ?? "")}/admin/task-definitions`}
          className="font-mono text-xs text-slate-400 hover:text-cyan-100 hover:underline"
        >
          {task.code} · v{task.version}
        </Link>
      </div>

      {task.form.length > 0 && (
        <div className="mt-4">
          <TaskFormRenderer
            task={task}
            value={wo.task_data}
            onChange={readOnly ? () => {} : handleTaskChange}
            readOnly={readOnly}
          />
        </div>
      )}

      {(task.procedure?.steps?.length ?? 0) > 0 && (
        <div className={`mt-4 ${readOnly ? "pointer-events-none opacity-80" : ""}`}>
          <ProcedureRunner
            task={task}
            taskData={wo.task_data}
            onChange={readOnly ? () => {} : handleTaskChange}
          />
        </div>
      )}

      <div className="mt-2 flex items-center gap-2 text-xs text-slate-400">
        {status === "saving" && <span>Saving…</span>}
        {status === "saved" && savedAt && <span>Saved {savedAt.toLocaleTimeString()}</span>}
        {status === "queued" && (
          <span className="text-signal">Saved offline: will sync when reconnected.</span>
        )}
      </div>
      {errorMessage && (
        <div className="mt-2">
          <Alert>Save failed: {errorMessage}</Alert>
        </div>
      )}
    </Section>
  );
}

function StatusPill({ status }: { status: WoStatus }) {
  return (
    <SharedStatusPill tone={WO_STATUS_TONE[status]} dot>
      {status.replace("_", " ")}
    </SharedStatusPill>
  );
}

function TasksSection({ wo, readOnly }: { wo: WorkOrderDetail; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const [newTitle, setNewTitle] = useState("");
  const [taskError, setTaskError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => addTask(wo.wo_number, newTitle),
    onSuccess: () => {
      setNewTitle("");
      setTaskError(null);
      queryClient.invalidateQueries({ queryKey: ["work-order", wo.wo_number] });
    },
    onError: (err: Error) => {
      if (isOfflineQueuedError(err)) {
        setNewTitle("");
        setTaskError(null);
        showToast({ tone: "info", message: err.message });
        return;
      }
      const msg = translateApiError(err);
      setTaskError(msg);
      showToast({ tone: "danger", message: msg });
    },
  });
  const toggle = useMutation({
    mutationFn: (t: { id: number; complete: boolean }) =>
      updateTask(wo.wo_number, t.id, { is_complete: t.complete }),
    onSuccess: () => {
      setTaskError(null);
      queryClient.invalidateQueries({ queryKey: ["work-order", wo.wo_number] });
    },
    onError: (err: Error) => {
      if (isOfflineQueuedError(err)) {
        setTaskError(null);
        showToast({ tone: "info", message: err.message });
        return;
      }
      const msg = translateApiError(err);
      setTaskError(msg);
      showToast({ tone: "danger", message: msg });
    },
  });

  return (
    <Section title="Sub-tasks">
      {wo.tasks.length === 0 && readOnly && <p className="text-sm text-slate-400">No sub-tasks.</p>}
      <ul className="space-y-1">
        {wo.tasks.map((t) => (
          <li key={t.id} className="text-sm">
            <label
              className={`inline-flex items-center gap-2 ${readOnly ? "cursor-default" : "cursor-pointer"}`}
            >
              <input
                type="checkbox"
                checked={t.is_complete}
                disabled={readOnly}
                onChange={(e) => toggle.mutate({ id: t.id, complete: e.target.checked })}
              />
              <span className={t.is_complete ? "line-through text-slate-400" : ""}>{t.title}</span>
            </label>
          </li>
        ))}
      </ul>
      {!readOnly && (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (newTitle.trim()) add.mutate();
          }}
          className="mt-3 flex gap-2"
        >
          <input
            aria-label="New sub-task"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="Add a task…"
            className="flex-1 rounded border border-slate-700 px-2 py-1 text-sm"
          />
          <Button type="submit" size="sm" disabled={!newTitle.trim() || add.isPending}>
            Add
          </Button>
        </form>
      )}
      {taskError && <Alert className="mt-2">{taskError}</Alert>}
    </Section>
  );
}

/** Tablet-first time-log composer. */
function TimeSection({ wo, readOnly }: { wo: WorkOrderDetail; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const [day, setDay] = useState<"today" | "yesterday">("today");
  const [durationMins, setDurationMins] = useState<number>(0);
  const [manualMode, setManualMode] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");

  const [timeError, setTimeError] = useState<string | null>(null);

  const log = useMutation({
    mutationFn: (range: { started_at: string; ended_at: string }) => logTime(wo.wo_number, range),
    onSuccess: () => {
      setStart("");
      setEnd("");
      setDurationMins(0);
      setTimeError(null);
      queryClient.invalidateQueries({ queryKey: ["work-order", wo.wo_number] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (err: Error) => {
      if (isOfflineQueuedError(err)) {
        setStart("");
        setEnd("");
        setDurationMins(0);
        setTimeError(null);
        showToast({ tone: "info", message: err.message });
        return;
      }
      const msg = translateApiError(err);
      setTimeError(msg);
      showToast({ tone: "danger", message: msg });
    },
  });

  function quickLog() {
    if (durationMins <= 0) return;
    const ended = new Date();
    if (day === "yesterday") {
      ended.setDate(ended.getDate() - 1);
      ended.setHours(16, 0, 0, 0);
    }
    const started = new Date(ended.getTime() - durationMins * 60 * 1000);
    log.mutate({
      started_at: started.toISOString(),
      ended_at: ended.toISOString(),
    });
  }

  function manualLog(e: React.FormEvent) {
    e.preventDefault();
    if (!start || !end) return;
    log.mutate({
      started_at: new Date(start).toISOString(),
      ended_at: new Date(end).toISOString(),
    });
  }

  const totalHours = wo.time_logs
    .reduce((acc, t) => acc + Number(t.hours_decimal || 0), 0)
    .toFixed(2);

  return (
    <Section title={`Time (${totalHours} h)`}>
      {wo.time_logs.length === 0 && readOnly && (
        <p className="text-sm text-slate-400">No time logged.</p>
      )}
      {wo.time_logs.length > 0 && (
        <ul className="text-sm space-y-1 mb-3">
          {wo.time_logs.map((t) => (
            <li key={t.id} className="text-slate-200">
              {formatDateTime(t.started_at)} → {formatDateTime(t.ended_at)}
              <span className="text-slate-400 ml-2">{t.hours_decimal} h</span>
            </li>
          ))}
        </ul>
      )}

      {!readOnly &&
        (!manualMode ? (
          <div className="space-y-3">
            <div>
              <p className="text-xs uppercase tracking-wider text-slate-400 mb-2">Day</p>
              <div className="flex gap-2">
                {(["today", "yesterday"] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={day === d}
                    onClick={() => setDay(d)}
                    className={`min-h-11 rounded-full px-4 py-2 text-sm capitalize transition-colors ${
                      day === d
                        ? "bg-signal/15 text-cyan-100 ring-1 ring-signal/40"
                        : "bg-slate-900 text-slate-300 ring-1 ring-slate-700 hover:bg-slate-800"
                    }`}
                  >
                    {d}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-baseline justify-between mb-2">
                <p className="text-xs uppercase tracking-wider text-slate-400">Duration</p>
                <p className="text-sm tabular-nums text-cyan-100">{formatDuration(durationMins)}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {[15, 30, 60, 120, 240, 480].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setDurationMins((d) => d + m)}
                    className="min-h-11 rounded-full bg-slate-900 px-4 py-2 text-sm text-slate-200 ring-1 ring-slate-700 transition-colors hover:bg-slate-800 hover:ring-signal/40 active:bg-signal/15 active:ring-signal/40"
                  >
                    +{m < 60 ? `${m}m` : `${m / 60}h`}
                  </button>
                ))}
                {durationMins > 0 && (
                  <button
                    type="button"
                    onClick={() => setDurationMins(0)}
                    className="min-h-11 rounded-full px-3 py-2 text-xs text-slate-400 hover:text-rose-300"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() => setManualMode(true)}
                className="text-xs text-slate-400 hover:text-cyan-100 hover:underline"
              >
                Manual range…
              </button>
              <Button
                type="button"
                onClick={quickLog}
                disabled={log.isPending || durationMins <= 0}
                className="min-h-11 px-5 py-2"
              >
                {log.isPending
                  ? "Logging…"
                  : durationMins <= 0
                    ? "Tap a chip to add time"
                    : `Log ${formatDuration(durationMins)} ${day}`}
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={manualLog} className="space-y-3">
            <div className="flex flex-wrap gap-3">
              <label className="block flex-1 min-w-48">
                <span className="text-xs text-slate-300">Start</span>
                <input
                  type="datetime-local"
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                />
              </label>
              <label className="block flex-1 min-w-48">
                <span className="text-xs text-slate-300">End</span>
                <input
                  type="datetime-local"
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
                />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  {
                    label: "Now",
                    fn: () => {
                      setEnd(toLocalInput(new Date()));
                    },
                  },
                  {
                    label: "Started 1 h ago",
                    fn: () => setStart(toLocalInput(new Date(Date.now() - 60 * 60_000))),
                  },
                  {
                    label: "Started 30 m ago",
                    fn: () => setStart(toLocalInput(new Date(Date.now() - 30 * 60_000))),
                  },
                ] as const
              ).map((c) => (
                <button
                  key={c.label}
                  type="button"
                  onClick={c.fn}
                  className="min-h-11 rounded-full border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                >
                  {c.label}
                </button>
              ))}
            </div>
            <div className="flex justify-between">
              <button
                type="button"
                onClick={() => setManualMode(false)}
                className="text-xs text-slate-400 hover:text-cyan-100 hover:underline"
              >
                ← Quick log
              </button>
              <Button
                type="submit"
                disabled={!start || !end || log.isPending}
                className="min-h-11 px-5 py-2"
              >
                {log.isPending ? "Logging…" : "Log time"}
              </Button>
            </div>
          </form>
        ))}
      {timeError && <Alert className="mt-2">{timeError}</Alert>}
    </Section>
  );
}

function formatDuration(mins: number): string {
  if (mins <= 0) return "0m";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function toLocalInput(d: Date): string {
  // datetime-local needs YYYY-MM-DDTHH:MM in *local* time, not ISO.
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}

function MaterialsSection({ wo, readOnly }: { wo: WorkOrderDetail; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ description: "", quantity: "", unit_cost: "" });
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const log = useMutation({
    mutationFn: () =>
      logMaterial(wo.wo_number, {
        description: form.description,
        quantity: form.quantity,
        unit_cost: form.unit_cost || undefined,
      }),
    onSuccess: () => {
      setForm({ description: "", quantity: "", unit_cost: "" });
      setErrorMessage(null);
      queryClient.invalidateQueries({ queryKey: ["work-order", wo.wo_number] });
    },
    onError: (err: Error) => {
      if (isOfflineQueuedError(err)) {
        setForm({ description: "", quantity: "", unit_cost: "" });
        setErrorMessage(null);
        showToast({ tone: "info", message: err.message });
        return;
      }
      const msg = translateApiError(err);
      setErrorMessage(msg);
      showToast({ tone: "danger", message: msg });
    },
  });

  return (
    <Section title={`Materials${wo.materials_total ? ` ($${wo.materials_total})` : ""}`}>
      {wo.materials.length === 0 && readOnly && (
        <p className="text-sm text-slate-400">No materials logged.</p>
      )}
      {wo.materials.length > 0 && (
        <ul className="text-sm space-y-1 mb-3">
          {wo.materials.map((m) => (
            <li key={m.id} className="text-slate-200 flex justify-between">
              <span>
                {m.quantity} × {m.description}
                {m.unit_cost && <span className="ml-2 text-slate-400">@ ${m.unit_cost}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (form.description && form.quantity) log.mutate();
          }}
          className="flex flex-wrap gap-2 items-end"
        >
          <label className="block flex-1 min-w-48">
            <span className="text-xs text-slate-300">Description</span>
            <input
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-xs text-slate-300">Qty</span>
            <input
              type="number"
              step="0.1"
              value={form.quantity}
              onChange={(e) => setForm({ ...form, quantity: e.target.value })}
              className="mt-1 block w-20 rounded border border-slate-700 px-2 py-1 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-xs text-slate-300">Unit cost</span>
            <input
              type="number"
              step="0.01"
              value={form.unit_cost}
              onChange={(e) => setForm({ ...form, unit_cost: e.target.value })}
              className="mt-1 block w-24 rounded border border-slate-700 px-2 py-1 text-sm"
            />
          </label>
          <Button
            type="submit"
            size="sm"
            disabled={!form.description || !form.quantity || log.isPending}
          >
            Add
          </Button>
        </form>
      )}
      {errorMessage && <Alert className="mt-2">{errorMessage}</Alert>}
    </Section>
  );
}

function AttachmentsSection({
  wo,
  slug,
  readOnly,
}: {
  wo: WorkOrderDetail;
  slug: string | undefined;
  readOnly: boolean;
}) {
  const queryClient = useQueryClient();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Attachment | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: (f: File) =>
      uploadAttachment(wo.wo_number, f, f.type.startsWith("image/") ? "photo" : "doc"),
    onSuccess: () => {
      setErrorMessage(null);
      queryClient.invalidateQueries({ queryKey: ["work-order", wo.wo_number] });
    },
    onError: (err: Error) => {
      if (isOfflineQueuedError(err)) {
        setErrorMessage(null);
        showToast({
          tone: "info",
          message: "Attachment queued offline: will upload when you reconnect.",
        });
        return;
      }
      const msg = translateApiError(err);
      setErrorMessage(msg);
      showToast({ tone: "danger", message: msg });
    },
  });

  const remove = useMutation({
    mutationFn: (attId: number) => deleteAttachment(wo.wo_number, attId),
    onSuccess: () => {
      setDeleteTarget(null);
      setDeleteError(null);
      queryClient.invalidateQueries({ queryKey: ["work-order", wo.wo_number] });
      showToast({ tone: "success", message: "Attachment deleted." });
    },
    onError: (err: Error) => {
      if (isOfflineQueuedError(err)) {
        setDeleteTarget(null);
        showToast({ tone: "info", message: err.message });
        return;
      }
      setDeleteError(translateApiError(err));
    },
  });

  async function handleDownload(att: Attachment) {
    setErrorMessage(null);
    setDownloadingId(att.id);
    try {
      const { url } = await getAttachmentDownloadUrl(wo.wo_number, att.id);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (err) {
      const msg = translateApiError(err);
      setErrorMessage(msg);
      showToast({ tone: "danger", message: msg });
    } finally {
      setDownloadingId(null);
    }
  }

  const encSlug = encodeURIComponent(slug ?? "");

  return (
    <Section title="Attachments">
      {wo.attachments.length === 0 && readOnly && (
        <p className="text-sm text-slate-400">No attachments.</p>
      )}
      {wo.attachments.length > 0 && (
        <ul className="mb-3 space-y-2 text-sm">
          {wo.attachments.map((a) => {
            const coords = a.geo?.coordinates ?? a.location?.coordinates ?? null;
            return (
              <li
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/40 px-3 py-2 text-slate-200"
              >
                <div className="min-w-0 flex-1">
                  <span className="font-mono text-xs uppercase text-slate-400">{a.kind}</span>{" "}
                  <span className="break-all">{a.original_filename}</span>{" "}
                  <span className="text-xs text-slate-400">
                    ({(a.size_bytes / 1024).toFixed(1)} KB)
                  </span>
                  {coords && (
                    <Link
                      to={`/${encSlug}/map?ll=${coords[0].toFixed(5)},${coords[1].toFixed(5)}&z=17`}
                      className="ml-2 inline-flex items-center rounded border border-signal/30 bg-signal/10 px-1.5 py-0.5 font-mono text-[10px] text-signal hover:bg-signal/20"
                      title="View photo GPS location on map"
                    >
                      GPS {coords[1].toFixed(4)}, {coords[0].toFixed(4)}
                    </Link>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={downloadingId === a.id}
                    onClick={() => handleDownload(a)}
                  >
                    {downloadingId === a.id ? "Opening…" : "View / Download"}
                  </Button>
                  {!readOnly && (
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(a);
                      }}
                    >
                      Delete
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {!readOnly && (
        <label className="block">
          <span className="sr-only">Upload attachment</span>
          <input
            type="file"
            aria-label="Upload attachment"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) upload.mutate(f);
              e.target.value = "";
            }}
            className="text-sm"
          />
        </label>
      )}
      {upload.isPending && <p className="mt-2 text-xs text-slate-400">Uploading…</p>}
      {errorMessage && <Alert className="mt-2">{errorMessage}</Alert>}
      {deleteTarget && (
        <ConfirmDialog
          title={`Delete ${deleteTarget.original_filename}?`}
          message="This permanently deletes the attachment from this work order."
          confirmLabel="Delete attachment"
          errorMessage={deleteError}
          busy={remove.isPending}
          onConfirm={() => remove.mutate(deleteTarget.id)}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </Section>
  );
}
