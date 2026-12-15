import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { DetailHeader } from "../../components/DetailHeader";
import { Modal } from "../../components/Modal";
import { ErrorState, LoadingState } from "../../components/States";
import { UnsavedChangesGuard } from "../../components/UnsavedChangesGuard";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { formatDateTime } from "../../lib/format";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useDebouncedTaskDataSave } from "../../lib/useDebouncedTaskDataSave";
import { useAuth } from "../auth/useAuth";
import { ActivityTimeline } from "../activity/ActivityTimeline";
import { LinkedItems } from "../links/LinkedItems";
import { AreaChips } from "../tasks/AreaChips";
import { ProcedureRunner } from "../tasks/ProcedureRunner";
import { getTaskDefinition, type TaskDefinitionRead } from "../tasks/api";
import { TaskFormRenderer } from "../tasks/TaskFormRenderer";
import { DispatchDialog } from "./DispatchDialog";
import {
  updateServiceRequest,
  type ServiceRequestRead,
  type SrCategory,
  type SrClosureReason,
  type SrDomain,
  type SrPriority,
} from "./api";
import { SR_DETAIL_KEY, useServiceRequest, useUpdateServiceRequest } from "./hooks";

const CLOSURE_REASONS: SrClosureReason[] = [
  "resolved",
  "duplicate",
  "no_action",
  "false_alarm",
  "deferred",
];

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
const DOMAINS: SrDomain[] = ["water", "sewer", "storm"];
const PRIORITIES: SrPriority[] = ["low", "normal", "high", "emergency"];

export function ServiceRequestDetailPage() {
  const { slug, sr } = useParams<{ slug: string; sr: string }>();
  const encSlug = encodeURIComponent(slug ?? "");
  const navigate = useNavigate();
  const location = useLocation();
  const query = useServiceRequest(sr);
  const update = useUpdateServiceRequest(sr ?? "");
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  const [closeReason, setCloseReason] = useState<SrClosureReason>("resolved");
  const [closeNotes, setCloseNotes] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { user } = useAuth();
  const isAdmin = !!user?.roles.some((r) => r.code === "admin");
  const canTriage = !!user?.roles.some((r) => r.code === "admin" || r.code === "supervisor");

  // Honor `#dispatch` deep-link from the SR list's RowActions menu.
  useEffect(() => {
    if (
      canTriage &&
      location.hash === "#dispatch" &&
      query.data &&
      !["closed", "duplicate", "dispatched"].includes(query.data.status)
    ) {
      setDispatchOpen(true);
      navigate(`${location.pathname}${location.search}`, { replace: true });
    }
  }, [canTriage, location.hash, location.pathname, location.search, navigate, query.data]);

  const taskCode = query.data?.task_definition_code ?? null;
  const taskQuery = useQuery<TaskDefinitionRead, Error>({
    queryKey: ["task-definition", taskCode],
    queryFn: () => getTaskDefinition(taskCode!),
    enabled: !!taskCode,
  });

  const {
    handleTaskChange,
    status: taskSaveStatus,
    savedAt,
    errorMessage: taskErrorMessage,
    isDirty: taskDirty,
  } = useDebouncedTaskDataSave<ServiceRequestRead>({
    queryKey: [SR_DETAIL_KEY, sr],
    save: (task_data) => updateServiceRequest(sr ?? "", { task_data }),
    invalidateKeys: [["service-requests"]],
  });

  if (query.isLoading) return <LoadingState />;
  if (query.isError) return <ErrorState message="Failed to load." retry={() => query.refetch()} />;
  if (!query.data) return null;

  const data = query.data;
  const taskData = data.task_data;
  const isTerminal = ["closed", "duplicate"].includes(data.status);
  const taskReadOnly = !canTriage || isTerminal;

  async function transition(status: "triaged" | "closed" | "new") {
    setErrorMessage(null);
    try {
      if (status === "closed") {
        await update.mutateAsync({
          status: "closed",
          closure_reason: closeReason,
          closure_notes: closeNotes || null,
        });
        setCloseOpen(false);
      } else if (status === "new") {
        await update.mutateAsync({
          status: "new",
          closure_reason: null,
          closure_notes: null,
        });
      } else {
        await update.mutateAsync({ status });
      }
    } catch (err) {
      if (isOfflineQueuedError(err)) {
        setCloseOpen(false);
        showToast({ tone: "info", message: err.message });
        return;
      }
      setErrorMessage(translateApiError(err));
    }
  }

  return (
    <div className="p-4 sm:p-8 space-y-6">
      <UnsavedChangesGuard
        dirty={taskDirty || update.isPending}
        title="Leave with unsaved service-request edits?"
        message="Your last edit hasn't synced to the server yet. Leave anyway and lose it?"
      />
      <DetailHeader
        backTo={`/${encSlug}/service-requests`}
        backLabel="Back to service requests"
        title={data.sr_number}
        subtitle={
          <>
            {data.category} · {data.domain} · <span className="font-medium">{data.status}</span> ·
            priority {data.priority}
          </>
        }
        meta={
          <AreaChips areas={data.areas} domain={taskQuery.data?.default_domain ?? data.domain} />
        }
        trailing={
          <div className="flex flex-wrap items-center gap-2">
            {canTriage && !isTerminal && (
              <Button variant="ghost" onClick={() => setEditOpen(true)}>
                Edit triage
              </Button>
            )}
            {canTriage && data.status === "new" && (
              <Button
                variant="ghost"
                onClick={() => transition("triaged")}
                disabled={update.isPending}
              >
                Mark triaged
              </Button>
            )}
            {canTriage && !["closed", "duplicate", "dispatched"].includes(data.status) && (
              <Button onClick={() => setDispatchOpen(true)}>Dispatch as work order</Button>
            )}
            {canTriage && !isTerminal && (
              <Button variant="ghost" onClick={() => setCloseOpen(true)}>
                Close
              </Button>
            )}
            {isTerminal && isAdmin && (
              <Button
                variant="ghost"
                onClick={() => transition("new")}
                disabled={update.isPending}
                title="Re-open this service request — admin only. Clears closure metadata."
              >
                ↻ Re-open
              </Button>
            )}
          </div>
        }
      />

      {errorMessage && <Alert>{errorMessage}</Alert>}

      <section className="grid grid-cols-1 gap-6 sm:grid-cols-2">
        <div className="space-y-3">
          <h2 className="text-sm font-semibold uppercase text-slate-400">Caller</h2>
          <Field label="Name" value={data.caller_name} />
          <Field label="Phone" value={data.caller_phone} />
          <Field label="Email" value={data.caller_email} />
          <Field label="Reported" value={formatDateTime(data.reported_at)} />
        </div>
        <div className="space-y-3">
          <h2 className="text-sm font-semibold uppercase text-slate-400">Location</h2>
          <Field label="Address" value={data.reported_address} />
          {data.location && (
            <p className="text-sm text-slate-200">
              {data.location.coordinates[0].toFixed(5)}, {data.location.coordinates[1].toFixed(5)}
            </p>
          )}
          {data.asset_uid && (
            <p className="text-sm">
              <span className="text-slate-400">Asset: </span>
              <Link
                to={`/${encSlug}/assets/${encodeURIComponent(data.asset_uid)}`}
                className="font-mono text-slate-100 hover:text-cyan-200 hover:underline"
              >
                {data.asset_uid}
              </Link>
            </p>
          )}
          {data.work_order_number && (
            <p className="text-sm">
              <span className="text-slate-400">Linked WO: </span>
              <Link
                to={`/${encSlug}/work-orders/${encodeURIComponent(data.work_order_number)}`}
                className="text-slate-100 hover:underline"
              >
                {data.work_order_number}
              </Link>
            </p>
          )}
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold uppercase text-slate-400">Description</h2>
        <p className="whitespace-pre-line text-sm text-slate-100">
          {data.description ?? <span className="text-slate-400">none</span>}
        </p>
      </section>

      {data.closure_reason && (
        <section className="space-y-2 rounded border border-slate-800 bg-slate-800/50 p-4">
          <h2 className="text-sm font-semibold uppercase text-slate-400">Closure</h2>
          <p className="text-sm text-slate-100">
            <span className="font-medium">{data.closure_reason}</span>
            {data.closed_at && (
              <span className="text-slate-400">
                {" — "}
                {formatDateTime(data.closed_at)}
              </span>
            )}
          </p>
          {data.closure_notes && (
            <p className="whitespace-pre-line text-sm text-slate-200">{data.closure_notes}</p>
          )}
        </section>
      )}

      {taskQuery.data && (
        <section className="rounded-md border border-slate-800 bg-slate-900 p-4">
          <h2 className="section-label-strong mb-2">Task</h2>
          <div className="flex items-baseline justify-between gap-3">
            <div>
              <p className="text-base text-slate-100">{taskQuery.data.title}</p>
              {taskQuery.data.summary && (
                <p className="mt-1 text-xs text-slate-400">{taskQuery.data.summary}</p>
              )}
            </div>
            <Link
              to={`/${encSlug}/admin/task-definitions`}
              className="font-mono text-xs text-slate-400 hover:text-cyan-100 hover:underline"
            >
              {taskQuery.data.code} · v{taskQuery.data.version}
            </Link>
          </div>
          {taskQuery.data.form.length > 0 && (
            <div className="mt-4">
              <TaskFormRenderer
                task={taskQuery.data}
                value={taskData}
                onChange={taskReadOnly ? () => {} : handleTaskChange}
                readOnly={taskReadOnly}
              />
            </div>
          )}

          {(taskQuery.data.procedure?.steps?.length ?? 0) > 0 && (
            <div className={`mt-4 ${taskReadOnly ? "pointer-events-none opacity-80" : ""}`}>
              <ProcedureRunner
                task={taskQuery.data}
                taskData={taskData}
                onChange={taskReadOnly ? () => {} : handleTaskChange}
              />
            </div>
          )}

          <div className="mt-2 text-xs text-slate-400">
            {taskSaveStatus === "saving" && <span>Saving…</span>}
            {taskSaveStatus === "saved" && savedAt && (
              <span>Saved {savedAt.toLocaleTimeString()}</span>
            )}
            {taskSaveStatus === "queued" && (
              <span className="text-signal">Saved offline — will sync when reconnected.</span>
            )}
          </div>
          {taskErrorMessage && (
            <div className="mt-2">
              <Alert>Save failed: {taskErrorMessage}</Alert>
            </div>
          )}
        </section>
      )}

      <LinkedItems entityType="service_request" entityId={data.id} />
      <ActivityTimeline
        entityType="service_request"
        entityId={data.id}
        task={taskQuery.data}
        taskData={taskData}
      />

      {editOpen && <EditTriageDialog sr={data} onClose={() => setEditOpen(false)} />}

      {dispatchOpen && (
        <DispatchDialog
          srNumber={data.sr_number}
          defaultPriority={data.priority}
          srDescription={data.description}
          srCategory={data.category}
          srAssetUid={data.asset_uid}
          onClose={() => setDispatchOpen(false)}
          onDispatched={(wo) => {
            setDispatchOpen(false);
            navigate(`/${encSlug}/work-orders/${encodeURIComponent(wo)}`);
          }}
        />
      )}

      {closeOpen && (
        <Modal
          open
          onClose={() => setCloseOpen(false)}
          title="Close service request"
          maxWidthClass="max-w-md"
          dismissible={!update.isPending}
        >
          <div className="space-y-3">
            <label className="block text-sm">
              <span className="text-slate-200">Reason</span>
              <select
                value={closeReason}
                onChange={(e) => setCloseReason(e.target.value as SrClosureReason)}
                className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
              >
                {CLOSURE_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm">
              <span className="text-slate-200">Notes</span>
              <textarea
                rows={3}
                value={closeNotes}
                onChange={(e) => setCloseNotes(e.target.value)}
                className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
              />
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={() => setCloseOpen(false)}>
                Cancel
              </Button>
              <Button onClick={() => transition("closed")} disabled={update.isPending}>
                Close SR
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function EditTriageDialog({ sr, onClose }: { sr: ServiceRequestRead; onClose: () => void }) {
  const update = useUpdateServiceRequest(sr.sr_number);
  const [form, setForm] = useState({
    category: sr.category,
    domain: sr.domain,
    priority: sr.priority,
    reported_address: sr.reported_address ?? "",
    description: sr.description ?? "",
  });
  const [errMsg, setErrMsg] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrMsg(null);
    try {
      await update.mutateAsync({
        category: form.category,
        domain: form.domain,
        priority: form.priority,
        reported_address: form.reported_address.trim() || null,
        description: form.description.trim() || null,
      });
      showToast({ tone: "success", message: "Service request updated." });
      onClose();
    } catch (err) {
      if (isOfflineQueuedError(err)) {
        showToast({ tone: "info", message: err.message });
        onClose();
        return;
      }
      setErrMsg(translateApiError(err));
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit ${sr.sr_number}`}
      eyebrow="Triage details"
      dismissible={!update.isPending}
    >
      <form onSubmit={onSubmit} className="space-y-3">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <label className="block text-sm">
            <span className="text-slate-200">Category</span>
            <select
              data-autofocus
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value as SrCategory })}
              className="input"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="text-slate-200">Domain</span>
            <select
              value={form.domain}
              onChange={(e) => setForm({ ...form, domain: e.target.value as SrDomain })}
              className="input"
            >
              {DOMAINS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="text-slate-200">Priority</span>
            <select
              value={form.priority}
              onChange={(e) => setForm({ ...form, priority: e.target.value as SrPriority })}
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
        <label className="block text-sm">
          <span className="text-slate-200">Reported address</span>
          <input
            value={form.reported_address}
            onChange={(e) => setForm({ ...form, reported_address: e.target.value })}
            className="input"
          />
        </label>
        <label className="block text-sm">
          <span className="text-slate-200">Description</span>
          <textarea
            rows={3}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            className="input"
          />
        </label>
        {errMsg && <Alert>{errMsg}</Alert>}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={update.isPending}>
            {update.isPending ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function Field({ label, value }: { label: string; value: string | null }) {
  return (
    <p className="text-sm">
      <span className="block text-xs uppercase text-slate-400">{label}</span>
      {value ?? <span className="text-slate-400">—</span>}
    </p>
  );
}
