import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { Modal } from "../../../components/Modal";
import { Panel } from "../../../components/Panel";
import { EmptyState, ErrorState, LoadingState } from "../../../components/States";
import { StatusPill } from "../../../components/StatusPill";
import {
  PLANNER_ASSET_CLASSES,
  PROGRAM_TYPE_LABELS,
  REGULATORY_FRAMEWORKS,
  createInspectionProgram,
  deleteInspectionProgram,
  formatCurrency,
  listInspectionPrograms,
  updateInspectionProgram,
  type InspectionProgramRead,
  type ProgramStatus,
  type ProgramType,
} from "../../../lib/plannerApi";
import { showToast } from "../../../lib/toast";
import { translateApiError } from "../../../lib/translateApiError";
import {
  programStatusTone,
} from "../plannerShared";

interface ProgramFormState {
  name: string;
  program_type: ProgramType;
  class_code: string;
  regulatory_framework: string;
  cycle_years: string;
  start_year: string;
  end_year: string;
  annual_budget: string;
  total_target_assets: string;
  inspected_in_cycle: string;
  status: ProgramStatus;
  notes: string;
}

function emptyProgramForm(): ProgramFormState {
  const year = new Date().getFullYear();
  return {
    name: "",
    program_type: "pacp_cctv",
    class_code: "SAN_MAIN",
    regulatory_framework: "O. Reg. 588/17",
    cycle_years: "5",
    start_year: String(year),
    end_year: String(year + 4),
    annual_budget: "180000",
    total_target_assets: "250",
    inspected_in_cycle: "0",
    status: "active",
    notes: "",
  };
}

function programToForm(prog: InspectionProgramRead): ProgramFormState {
  return {
    name: prog.name,
    program_type: prog.program_type,
    class_code: prog.class_code,
    regulatory_framework: prog.regulatory_framework ?? "",
    cycle_years: String(prog.cycle_years),
    start_year: String(prog.start_year),
    end_year: String(prog.end_year),
    annual_budget: prog.annual_budget !== null ? String(prog.annual_budget) : "",
    total_target_assets: String(prog.total_target_assets),
    inspected_in_cycle: String(prog.inspected_in_cycle),
    status: prog.status,
    notes: prog.notes ?? "",
  };
}

export function ProgramsTab({ canManage }: { canManage: boolean }) {
  const queryClient = useQueryClient();
  const [typeFilter, setTypeFilter] = useState<ProgramType | "all">("all");
  const [statusFilter, setStatusFilter] = useState<ProgramStatus | "all">("all");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<InspectionProgramRead | null>(null);
  const [form, setForm] = useState<ProgramFormState>(emptyProgramForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<InspectionProgramRead | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const typeId = useId();
  const statusId = useId();

  const programsQuery = useQuery({
    queryKey: ["planner", "programs", { typeFilter, statusFilter }],
    queryFn: () =>
      listInspectionPrograms({
        program_type: typeFilter,
        status: statusFilter,
      }),
  });

  const createMut = useMutation({
    mutationFn: createInspectionProgram,
    onSuccess: (created) => {
      setModalOpen(false);
      setFormError(null);
      showToast({ tone: "success", message: `Created program "${created.name}".` });
      void queryClient.invalidateQueries({ queryKey: ["planner", "programs"] });
    },
    onError: (err) => setFormError(translateApiError(err)),
  });

  const updateMut = useMutation({
    mutationFn: ({
      id,
      input,
    }: {
      id: number;
      input: Parameters<typeof updateInspectionProgram>[1];
    }) => updateInspectionProgram(id, input),
    onSuccess: (updated) => {
      setModalOpen(false);
      setEditing(null);
      setFormError(null);
      showToast({ tone: "success", message: `Updated program "${updated.name}".` });
      void queryClient.invalidateQueries({ queryKey: ["planner", "programs"] });
    },
    onError: (err) => setFormError(translateApiError(err)),
  });

  const deleteMut = useMutation({
    mutationFn: deleteInspectionProgram,
    onSuccess: () => {
      const name = deleteTarget?.name ?? "program";
      setDeleteTarget(null);
      setDeleteError(null);
      showToast({ tone: "info", message: `Deleted "${name}".` });
      void queryClient.invalidateQueries({ queryKey: ["planner", "programs"] });
    },
    onError: (err) => setDeleteError(translateApiError(err)),
  });

  const openCreate = () => {
    setEditing(null);
    setForm(emptyProgramForm());
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (prog: InspectionProgramRead) => {
    setEditing(prog);
    setForm(programToForm(prog));
    setFormError(null);
    setModalOpen(true);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!form.name.trim()) {
      setFormError("Program name is required.");
      return;
    }
    const cycleYears = Number(form.cycle_years);
    const startYear = Number(form.start_year);
    const endYear = Number(form.end_year);
    const targetAssets = Number(form.total_target_assets);
    const inspected = Number(form.inspected_in_cycle);
    const budget = form.annual_budget.trim() === "" ? null : Number(form.annual_budget);

    if (!Number.isFinite(cycleYears) || cycleYears < 1) {
      setFormError("Cycle length must be at least 1 year.");
      return;
    }
    if (!Number.isFinite(startYear) || !Number.isFinite(endYear) || endYear < startYear) {
      setFormError("End year must be greater than or equal to start year.");
      return;
    }
    if (!Number.isFinite(targetAssets) || targetAssets < 1) {
      setFormError("Target assets count must be at least 1.");
      return;
    }

    const payload = {
      name: form.name.trim(),
      program_type: form.program_type,
      class_code: form.class_code,
      regulatory_framework: form.regulatory_framework || null,
      cycle_years: Math.round(cycleYears),
      start_year: Math.round(startYear),
      end_year: Math.round(endYear),
      annual_budget: budget !== null && Number.isFinite(budget) ? budget : null,
      total_target_assets: Math.round(targetAssets),
      inspected_in_cycle: Number.isFinite(inspected) && inspected >= 0 ? Math.round(inspected) : 0,
      status: form.status,
      notes: form.notes.trim() || null,
    };

    if (editing) {
      updateMut.mutate({ id: editing.id, input: payload });
    } else {
      createMut.mutate(payload);
    }
  };

  if (programsQuery.isLoading) return <LoadingState label="Loading multi-year programs…" />;
  if (programsQuery.isError) {
    return (
      <ErrorState
        message={translateApiError(programsQuery.error)}
        retry={() => {
          void programsQuery.refetch();
        }}
      />
    );
  }

  const programs = programsQuery.data?.items ?? [];

  return (
    <div className="space-y-4">
      <Panel
        title="Multi-year inspection & condition cycles"
        trailing={
          canManage ? (
            <Button variant="primary" size="sm" onClick={openCreate}>
              + New Program
            </Button>
          ) : undefined
        }
      >
        <div className="mb-4 grid gap-3 border-b border-dashed border-slate-800 pb-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor={typeId} className="section-label">
              Program type
            </label>
            <select
              id={typeId}
              className="input"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as ProgramType | "all")}
            >
              <option value="all">All program types</option>
              {(Object.keys(PROGRAM_TYPE_LABELS) as ProgramType[]).map((key) => (
                <option key={key} value={key}>
                  {PROGRAM_TYPE_LABELS[key]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={statusId} className="section-label">
              Status
            </label>
            <select
              id={statusId}
              className="input"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as ProgramStatus | "all")}
            >
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="planned">Planned</option>
              <option value="paused">Paused</option>
              <option value="completed">Completed</option>
            </select>
          </div>
        </div>

        {programs.length === 0 ? (
          <EmptyState
            title="No multi-year inspection programs yet"
            hint="Track 5-year PACP CCTV cycles, manhole condition assessments, and capital asset management targets."
            action={
              canManage ? (
                <Button variant="primary" size="sm" onClick={openCreate}>
                  + New Program
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {programs.map((prog) => {
              const pct =
                prog.total_target_assets > 0
                  ? Math.min(
                      100,
                      Math.round((prog.inspected_in_cycle / prog.total_target_assets) * 100),
                    )
                  : 0;
              const barColor =
                pct >= 100 ? "bg-emerald-400" : pct >= 50 ? "bg-signal" : "bg-amber-400";

              return (
                <article
                  key={prog.id}
                  className="rounded-md border border-slate-800 bg-slate-900/60 p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[11px] uppercase tracking-wider text-signal">
                          {PROGRAM_TYPE_LABELS[prog.program_type]}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          {prog.class_code}
                        </span>
                      </div>
                      <h3 className="mt-0.5 text-base font-semibold text-slate-100">{prog.name}</h3>
                    </div>
                    <StatusPill tone={programStatusTone(prog.status)} dot>
                      {prog.status}
                    </StatusPill>
                  </div>

                  <dl className="grid grid-cols-3 gap-2 border-y border-dashed border-slate-800 py-2.5">
                    <div>
                      <dt className="section-label">Cycle</dt>
                      <dd className="mt-0.5 font-mono text-xs text-slate-200">
                        {prog.start_year}–{prog.end_year} ({prog.cycle_years}yr)
                      </dd>
                    </div>
                    <div>
                      <dt className="section-label">Annual Budget</dt>
                      <dd className="mt-0.5 font-mono text-xs text-slate-200">
                        {formatCurrency(prog.annual_budget)}
                      </dd>
                    </div>
                    <div>
                      <dt className="section-label">Framework</dt>
                      <dd className="mt-0.5 font-mono text-xs text-slate-200">
                        {prog.regulatory_framework ?? "—"}
                      </dd>
                    </div>
                  </dl>

                  {/* Live cycle progress bar */}
                  <div className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="section-label">Cycle progress</span>
                      <span className="font-mono text-xs text-slate-200">
                        {prog.inspected_in_cycle} / {prog.total_target_assets} ({pct}%)
                      </span>
                    </div>
                    <div
                      role="progressbar"
                      aria-label={`${prog.name} progress`}
                      aria-valuenow={pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="h-2 w-full overflow-hidden rounded bg-slate-800"
                    >
                      <div className={`h-full ${barColor}`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>

                  {prog.notes && <p className="text-xs text-slate-400">{prog.notes}</p>}

                  {canManage && (
                    <div className="flex justify-end gap-2 pt-1">
                      <Button variant="secondary" size="sm" onClick={() => openEdit(prog)}>
                        Edit
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(prog);
                        }}
                      >
                        Delete
                      </Button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </Panel>

      {/* Create / Edit Program Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        eyebrow="Multi-year program"
        title={editing ? "Edit inspection program" : "New inspection program"}
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleSave} className="space-y-3">
          {formError && <Alert variant="error">{formError}</Alert>}

          <div>
            <label htmlFor="prog-name" className="section-label">
              Program name
            </label>
            <input
              id="prog-name"
              data-autofocus
              type="text"
              required
              className="input"
              placeholder="e.g. 5-Year Sanitary PACP CCTV Cycle"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="prog-type" className="section-label">
                Program type
              </label>
              <select
                id="prog-type"
                className="input"
                value={form.program_type}
                onChange={(e) =>
                  setForm((f) => ({ ...f, program_type: e.target.value as ProgramType }))
                }
              >
                {(Object.keys(PROGRAM_TYPE_LABELS) as ProgramType[]).map((key) => (
                  <option key={key} value={key}>
                    {PROGRAM_TYPE_LABELS[key]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="prog-class" className="section-label">
                Asset class
              </label>
              <select
                id="prog-class"
                className="input"
                value={form.class_code}
                onChange={(e) => setForm((f) => ({ ...f, class_code: e.target.value }))}
              >
                {PLANNER_ASSET_CLASSES.map((ac) => (
                  <option key={ac.code} value={ac.code}>
                    {ac.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="prog-status" className="section-label">
                Status
              </label>
              <select
                id="prog-status"
                className="input"
                value={form.status}
                onChange={(e) =>
                  setForm((f) => ({ ...f, status: e.target.value as ProgramStatus }))
                }
              >
                <option value="active">Active</option>
                <option value="planned">Planned</option>
                <option value="paused">Paused</option>
                <option value="completed">Completed</option>
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="prog-start" className="section-label">
                Start year
              </label>
              <input
                id="prog-start"
                type="number"
                required
                className="input font-mono"
                value={form.start_year}
                onChange={(e) => setForm((f) => ({ ...f, start_year: e.target.value }))}
              />
            </div>
            <div>
              <label htmlFor="prog-end" className="section-label">
                End year
              </label>
              <input
                id="prog-end"
                type="number"
                required
                className="input font-mono"
                value={form.end_year}
                onChange={(e) => setForm((f) => ({ ...f, end_year: e.target.value }))}
              />
            </div>
            <div>
              <label htmlFor="prog-cycle" className="section-label">
                Cycle (years)
              </label>
              <input
                id="prog-cycle"
                type="number"
                min={1}
                required
                className="input font-mono"
                value={form.cycle_years}
                onChange={(e) => setForm((f) => ({ ...f, cycle_years: e.target.value }))}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="prog-target" className="section-label">
                Target assets
              </label>
              <input
                id="prog-target"
                type="number"
                min={1}
                required
                className="input font-mono"
                value={form.total_target_assets}
                onChange={(e) => setForm((f) => ({ ...f, total_target_assets: e.target.value }))}
              />
            </div>
            <div>
              <label htmlFor="prog-inspected" className="section-label">
                Inspected in cycle
              </label>
              <input
                id="prog-inspected"
                type="number"
                min={0}
                required
                className="input font-mono"
                value={form.inspected_in_cycle}
                onChange={(e) => setForm((f) => ({ ...f, inspected_in_cycle: e.target.value }))}
              />
            </div>
            <div>
              <label htmlFor="prog-budget" className="section-label">
                Annual budget ($)
              </label>
              <input
                id="prog-budget"
                type="number"
                min={0}
                step={1000}
                className="input font-mono"
                value={form.annual_budget}
                onChange={(e) => setForm((f) => ({ ...f, annual_budget: e.target.value }))}
              />
            </div>
          </div>

          <div>
            <label htmlFor="prog-framework" className="section-label">
              Regulatory framework
            </label>
            <select
              id="prog-framework"
              className="input"
              value={form.regulatory_framework}
              onChange={(e) => setForm((f) => ({ ...f, regulatory_framework: e.target.value }))}
            >
              <option value="">None / General</option>
              {REGULATORY_FRAMEWORKS.map((fw) => (
                <option key={fw.value} value={fw.value}>
                  {fw.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="prog-notes" className="section-label">
              Scope & notes
            </label>
            <textarea
              id="prog-notes"
              rows={2}
              className="input"
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-dashed border-slate-800 pt-3">
            <Button variant="ghost" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={createMut.isPending || updateMut.isPending}
            >
              {createMut.isPending || updateMut.isPending
                ? "Saving…"
                : editing
                  ? "Save program"
                  : "Create program"}
            </Button>
          </div>
        </form>
      </Modal>

      {deleteTarget && (
        <ConfirmDialog
          title="Delete inspection program"
          message={
            <p>
              Delete multi-year program{" "}
              <span className="font-semibold text-slate-100">{deleteTarget.name}</span>? Existing
              completed inspections will remain untouched.
            </p>
          }
          confirmLabel="Delete program"
          busy={deleteMut.isPending}
          errorMessage={deleteError}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => deleteMut.mutate(deleteTarget.id)}
        />
      )}
    </div>
  );
}
