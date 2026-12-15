import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Dash } from "../../components/Dash";
import { DetailHeader } from "../../components/DetailHeader";
import { Modal } from "../../components/Modal";
import { ErrorState, LoadingState } from "../../components/States";
import { StatusPill } from "../../components/StatusPill";
import { UnsavedChangesGuard } from "../../components/UnsavedChangesGuard";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { formatDateTime } from "../../lib/format";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useDebouncedTaskDataSave } from "../../lib/useDebouncedTaskDataSave";
import { ActivityTimeline } from "../activity/ActivityTimeline";
import { LinkedItems } from "../links/LinkedItems";
import { ProcedureRunner } from "../tasks/ProcedureRunner";
import { getTaskDefinition, type TaskDefinitionRead } from "../tasks/api";
import { TaskFormRenderer } from "../tasks/TaskFormRenderer";
import { useAuth } from "../auth/useAuth";
import { getTenantUnits, type UnitSystem } from "../../lib/units";
import { transitionInspection, updateInspection, type InspectionRead } from "./api";
import { useInspection, useUpdateInspection } from "./hooks";
import { PipeDefectDiagram } from "./PipeDefectDiagram";

export function InspectionDetailPage() {
  const { slug, n } = useParams<{ slug: string; n: string }>();
  const encSlug = encodeURIComponent(slug ?? "");
  const { user, tenant } = useAuth();
  const units = getTenantUnits(tenant?.settings);
  const insQuery = useInspection(n);
  const queryClient = useQueryClient();

  const isAdmin = !!user?.roles.some((r) => r.code === "admin");
  const isSupervisor = !!user?.roles.some((r) => r.code === "supervisor");
  const canSignOff = isAdmin || isSupervisor;
  const canWrite = !!user?.roles.some((r) =>
    ["admin", "supervisor", "dispatcher", "tech"].includes(r.code),
  );

  const [editOpen, setEditOpen] = useState(false);
  const [transitionError, setTransitionError] = useState<string | null>(null);
  const transition = useMutation({
    mutationFn: ({ to }: { to: "submitted" | "approved" }) => transitionInspection(n ?? "", to),
    onSuccess: (updated) => {
      setTransitionError(null);
      queryClient.setQueryData(["inspection", n], updated);
      queryClient.invalidateQueries({ queryKey: ["inspections"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (e: Error) => {
      if (isOfflineQueuedError(e)) {
        setTransitionError(null);
        showToast({ tone: "info", message: e.message });
        return;
      }
      setTransitionError(translateApiError(e));
    },
  });

  const taskCode = insQuery.data?.task_definition_code ?? null;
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
  } = useDebouncedTaskDataSave<InspectionRead>({
    queryKey: ["inspection", n],
    save: (task_data) => updateInspection(n ?? "", { task_data }),
    invalidateKeys: [["inspections"]],
  });

  if (insQuery.isLoading) return <LoadingState />;
  if (insQuery.error)
    return <ErrorState message={insQuery.error.message} retry={() => insQuery.refetch()} />;
  const ins = insQuery.data!;
  const taskData = ins.task_data;
  const canEdit = canWrite && ins.status === "submitted";

  return (
    <div className="p-4 sm:p-8 max-w-3xl space-y-6">
      <UnsavedChangesGuard
        dirty={taskDirty}
        title="Leave with unsaved inspection edits?"
        message="Your last edit hasn't synced to the server yet. Leave anyway and lose it?"
      />
      <DetailHeader
        backTo={`/${encSlug}/inspections`}
        backLabel="Back to inspections"
        title={ins.inspection_number}
        subtitle={
          <>
            {ins.kind.replace(/_/g, " ")} · performed {formatDateTime(ins.performed_at)}
            {ins.asset_uid && (
              <>
                {" · "}
                <Link
                  to={`/${encSlug}/assets/${encodeURIComponent(ins.asset_uid)}`}
                  className="font-mono text-slate-200 hover:text-cyan-200 hover:underline"
                >
                  {ins.asset_uid}
                </Link>
              </>
            )}
            {ins.work_order_number && (
              <>
                {" · "}
                <Link
                  to={`/${encSlug}/work-orders/${encodeURIComponent(ins.work_order_number)}`}
                  className="font-mono text-slate-200 hover:text-cyan-200 hover:underline"
                >
                  {ins.work_order_number}
                </Link>
              </>
            )}
          </>
        }
        trailing={
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={ins.status === "approved" ? "success" : "info"} dot>
              {ins.status}
            </StatusPill>
            {canEdit && (
              <Button variant="ghost" onClick={() => setEditOpen(true)}>
                Edit
              </Button>
            )}
            {canSignOff && ins.status === "submitted" && (
              <Button
                variant="ghost"
                onClick={() => transition.mutate({ to: "approved" })}
                disabled={transition.isPending}
                title="Lock this inspection — only admins can reopen after"
              >
                ✓ Approve
              </Button>
            )}
            {isAdmin && ins.status === "approved" && (
              <Button
                variant="ghost"
                onClick={() => transition.mutate({ to: "submitted" })}
                disabled={transition.isPending}
                title="Admin only — reopens the inspection so corrections can land"
              >
                ↻ Reopen
              </Button>
            )}
            {ins.pass !== null && (
              <StatusPill tone={ins.pass ? "success" : "danger"} dot>
                {ins.pass ? "Pass" : "Fail"}
              </StatusPill>
            )}
            {ins.kind === "cctv" && (
              <a
                href={`/api/v1/inspections/${encodeURIComponent(ins.inspection_number)}/pacp.xml`}
                download
                className="btn-secondary text-xs"
              >
                Export PACP XML
              </a>
            )}
            {canWrite && ins.asset_uid && (
              <Link
                to={
                  `/${encSlug}/work-orders?new=1` +
                  `&asset_uid=${encodeURIComponent(ins.asset_uid)}` +
                  `&category=${ins.pass === false ? "repair" : "inspection"}` +
                  (ins.pass === false ? "&priority=high" : "") +
                  `&title=${encodeURIComponent(
                    `Follow-up on ${ins.inspection_number} (${ins.kind.replace(/_/g, " ")})`,
                  )}`
                }
                className="btn-ghost"
              >
                {ins.pass === false ? "Create follow-up WO" : "Create work order"}
              </Link>
            )}
          </div>
        }
      />

      {transitionError && <Alert>{transitionError}</Alert>}
      {editOpen && <EditInspectionDialog ins={ins} onClose={() => setEditOpen(false)} />}

      <section className="rounded-md border border-slate-800 bg-slate-900 p-4">
        <h2 className="section-label-strong mb-2">Summary</h2>
        <dl className="grid grid-cols-2 gap-y-1 text-sm">
          <dt className="text-slate-400">Overall condition</dt>
          <dd>{ins.overall_condition ?? <Dash />}</dd>
          <dt className="text-slate-400">Pass</dt>
          <dd>{ins.pass === null ? <Dash /> : ins.pass ? "Pass" : "Fail"}</dd>
        </dl>
        {ins.notes && (
          <p className="mt-3 text-sm text-slate-200 whitespace-pre-wrap">{ins.notes}</p>
        )}
      </section>

      {ins.kind === "cctv" ? (
        <CctvLayout data={ins.data} units={units} />
      ) : (
        <section className="rounded-md border border-slate-800 bg-slate-900 p-4">
          <h2 className="section-label-strong mb-2">{ins.kind.replace(/_/g, " ")} data</h2>
          <dl className="grid grid-cols-2 gap-y-1 text-sm">
            {Object.entries(ins.data).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-slate-400 font-mono text-xs">{k}</dt>
                <dd className="text-slate-100">{formatValue(v)}</dd>
              </div>
            ))}
          </dl>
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
                onChange={canEdit ? handleTaskChange : () => {}}
                readOnly={!canEdit}
              />
            </div>
          )}
          {(taskQuery.data.procedure?.steps?.length ?? 0) > 0 && (
            <div className={`mt-4 ${!canEdit ? "pointer-events-none opacity-80" : ""}`}>
              <ProcedureRunner
                task={taskQuery.data}
                taskData={taskData}
                onChange={canEdit ? handleTaskChange : () => {}}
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

      <LinkedItems entityType="inspection" entityId={ins.id} />
      <ActivityTimeline
        entityType="inspection"
        entityId={ins.id}
        task={taskQuery.data}
        taskData={taskData}
      />
    </div>
  );
}

function EditInspectionDialog({ ins, onClose }: { ins: InspectionRead; onClose: () => void }) {
  const update = useUpdateInspection(ins.inspection_number);
  const [overallCondition, setOverallCondition] = useState(
    ins.overall_condition !== null ? String(ins.overall_condition) : "",
  );
  const [pass, setPass] = useState<"" | "true" | "false">(
    ins.pass === null ? "" : ins.pass ? "true" : "false",
  );
  const [notes, setNotes] = useState(ins.notes ?? "");
  const [errMsg, setErrMsg] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrMsg(null);
    try {
      await update.mutateAsync({
        overall_condition: overallCondition ? Number(overallCondition) : null,
        pass: pass === "" ? null : pass === "true",
        notes: notes.trim() || null,
      });
      showToast({ tone: "success", message: "Inspection updated." });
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
      title={`Edit ${ins.inspection_number}`}
      eyebrow="Inspection summary"
      dismissible={!update.isPending}
    >
      <form onSubmit={onSubmit} className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="text-slate-200">Overall condition (1–5)</span>
            <input
              data-autofocus
              type="number"
              min={1}
              max={5}
              value={overallCondition}
              onChange={(e) => setOverallCondition(e.target.value)}
              className="input"
            />
          </label>
          <label className="block text-sm">
            <span className="text-slate-200">Pass / Fail</span>
            <select
              value={pass}
              onChange={(e) => setPass(e.target.value as "" | "true" | "false")}
              className="input"
            >
              <option value="">—</option>
              <option value="true">Pass</option>
              <option value="false">Fail</option>
            </select>
          </label>
        </div>
        <label className="block text-sm">
          <span className="text-slate-200">Notes</span>
          <textarea
            rows={4}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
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

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (Array.isArray(v)) return v.length === 0 ? "—" : v.join(", ");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

interface CctvObservation {
  distance_m: string | number;
  code: string;
  remarks?: string;
  clock_from?: number;
  clock_to?: number;
  joint?: boolean;
  continuous?: boolean;
  severity?: number;
}

function CctvLayout({ data, units }: { data: Record<string, unknown>; units: UnitSystem }) {
  const obs = (data.observations as CctvObservation[] | undefined) ?? [];
  const ratings = data.ratings as
    | {
        structural_qr?: number;
        om_qr?: number;
        structural_total?: number;
        om_total?: number;
      }
    | undefined;
  const sorted = [...obs].sort((a, b) => Number(a.distance_m) - Number(b.distance_m));
  return (
    <>
      <section className="rounded-md border border-slate-800 bg-slate-900 p-4">
        <h2 className="section-label-strong mb-2">Survey</h2>
        <dl className="grid grid-cols-3 gap-y-1 text-sm">
          <dt className="text-slate-400">Standard</dt>
          <dd className="col-span-2">
            {String(data.standard ?? "PACP")} {String(data.version ?? "")}
          </dd>
          <dt className="text-slate-400">Direction</dt>
          <dd className="col-span-2">{String(data.direction ?? "—")}</dd>
          <dt className="text-slate-400">Upstream MH</dt>
          <dd className="col-span-2 font-mono">{String(data.upstream_mh ?? "—")}</dd>
          <dt className="text-slate-400">Downstream MH</dt>
          <dd className="col-span-2 font-mono">{String(data.downstream_mh ?? "—")}</dd>
          <dt className="text-slate-400">Length surveyed</dt>
          <dd className="col-span-2">{String(data.length_surveyed_m ?? "—")} m</dd>
        </dl>
        {ratings && (
          <dl className="grid grid-cols-2 gap-y-1 text-sm mt-3 pt-3 border-t border-dashed border-slate-800 sm:grid-cols-4">
            <dt className="text-slate-400">Structural QR</dt>
            <dd>{ratings.structural_qr ?? "—"}</dd>
            <dt className="text-slate-400">O&amp;M QR</dt>
            <dd>{ratings.om_qr ?? "—"}</dd>
          </dl>
        )}
      </section>
      <section className="rounded-md border border-slate-800 bg-slate-900 p-4 space-y-4">
        <h2 className="section-label-strong">Observations ({sorted.length})</h2>
        {sorted.length === 0 && <p className="text-sm text-slate-400">None</p>}
        {sorted.length > 0 && (
          <>
            <PipeDefectDiagram
              observations={sorted}
              lengthSurveyedM={data.length_surveyed_m as string | number | null | undefined}
              lengthTotalM={data.length_total_m as string | number | null | undefined}
              upstreamMh={typeof data.upstream_mh === "string" ? data.upstream_mh : null}
              downstreamMh={typeof data.downstream_mh === "string" ? data.downstream_mh : null}
              units={units}
            />
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-slate-300 text-left">
                  <tr>
                    <th scope="col" className="px-2 py-1">
                      Distance
                    </th>
                    <th scope="col" className="px-2 py-1">
                      Code
                    </th>
                    <th scope="col" className="px-2 py-1">
                      Clock
                    </th>
                    <th scope="col" className="px-2 py-1">
                      Flags
                    </th>
                    <th scope="col" className="px-2 py-1">
                      Remarks
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((o, i) => (
                    <tr key={i} className="border-t border-dashed border-slate-800">
                      <td className="px-2 py-1 font-mono text-xs">{String(o.distance_m)} m</td>
                      <td className="px-2 py-1 font-mono">{o.code}</td>
                      <td className="px-2 py-1 text-xs text-slate-400">
                        {o.clock_from && o.clock_to ? `${o.clock_from}→${o.clock_to}` : "—"}
                      </td>
                      <td className="px-2 py-1 text-xs text-slate-400">
                        {[o.joint && "J", o.continuous && "C"].filter(Boolean).join(" ") || "—"}
                      </td>
                      <td className="px-2 py-1 text-slate-200">{o.remarks ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </>
  );
}
