import { useId, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { Modal } from "../../../components/Modal";
import { Panel } from "../../../components/Panel";
import { EmptyState, ErrorState, LoadingState } from "../../../components/States";
import { StatusPill } from "../../../components/StatusPill";
import {
  CONDITION_OPERATORS,
  PLANNER_ASSET_CLASSES,
  PM_WORK_KINDS,
  REGULATORY_FRAMEWORKS,
  buildConditionJson,
  createPmRule,
  deletePmRule,
  formatConditionChips,
  listPmRules,
  parseConditionInputValue,
  parseConditionJson,
  updatePmRule,
  type ConditionOperator,
  type PmRuleRead,
} from "../../../lib/plannerApi";
import { showToast } from "../../../lib/toast";
import { translateApiError } from "../../../lib/translateApiError";

interface ConditionRowDraft {
  id: string;
  field: string;
  op: ConditionOperator;
  rawValue: string;
}

interface PmRuleFormState {
  name: string;
  class_code: string;
  work_kind: string;
  regulatory_framework: string;
  interval_days: string;
  estimated_hours: string;
  priority_order: string;
  is_active: boolean;
  notes: string;
  clauses: ConditionRowDraft[];
}

function emptyPmRuleForm(): PmRuleFormState {
  return {
    name: "",
    class_code: "WAT_MAIN",
    work_kind: "flushing",
    regulatory_framework: "MECP",
    interval_days: "180",
    estimated_hours: "1.5",
    priority_order: "10",
    is_active: true,
    notes: "",
    clauses: [{ id: "c-1", field: "dead_end", op: "=", rawValue: "true" }],
  };
}

function ruleToFormState(rule: PmRuleRead): PmRuleFormState {
  const parsed = parseConditionJson(rule.condition_json);
  return {
    name: rule.name,
    class_code: rule.class_code,
    work_kind: rule.work_kind || "pm",
    regulatory_framework: rule.regulatory_framework ?? "",
    interval_days: String(rule.interval_days),
    estimated_hours: String(rule.estimated_hours),
    priority_order: String(rule.priority_order),
    is_active: rule.is_active,
    notes: rule.notes ?? "",
    clauses:
      parsed.length > 0
        ? parsed.map((c, idx) => ({
            id: `c-${idx + 1}`,
            field: c.field,
            op: c.op,
            rawValue: Array.isArray(c.value) ? c.value.join(", ") : String(c.value),
          }))
        : [{ id: "c-1", field: "", op: "=", rawValue: "" }],
  };
}

export function PmRulesTab({ canManage }: { canManage: boolean }) {
  const queryClient = useQueryClient();
  const [classFilter, setClassFilter] = useState("all");
  const [fwFilter, setFwFilter] = useState("all");
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<PmRuleRead | null>(null);
  const [form, setForm] = useState<PmRuleFormState>(emptyPmRuleForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PmRuleRead | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const classFilterId = useId();
  const fwFilterId = useId();

  const rulesQuery = useQuery({
    queryKey: ["planner", "pm-rules", { classFilter, fwFilter }],
    queryFn: () =>
      listPmRules({
        class_code: classFilter,
        framework: fwFilter,
      }),
  });

  const createMut = useMutation({
    mutationFn: createPmRule,
    onSuccess: (created) => {
      setModalOpen(false);
      setFormError(null);
      showToast({ tone: "success", message: `Created PM rule "${created.name}".` });
      void queryClient.invalidateQueries({ queryKey: ["planner", "pm-rules"] });
      void queryClient.invalidateQueries({ queryKey: ["planner", "compliance"] });
    },
    onError: (err) => setFormError(translateApiError(err)),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, input }: { id: number; input: Parameters<typeof updatePmRule>[1] }) =>
      updatePmRule(id, input),
    onSuccess: (updated) => {
      setModalOpen(false);
      setEditingRule(null);
      setFormError(null);
      showToast({ tone: "success", message: `Updated PM rule "${updated.name}".` });
      void queryClient.invalidateQueries({ queryKey: ["planner", "pm-rules"] });
      void queryClient.invalidateQueries({ queryKey: ["planner", "compliance"] });
    },
    onError: (err) => setFormError(translateApiError(err)),
  });

  const deleteMut = useMutation({
    mutationFn: deletePmRule,
    onSuccess: () => {
      const name = deleteTarget?.name ?? "PM rule";
      setDeleteTarget(null);
      setDeleteError(null);
      showToast({ tone: "info", message: `Deleted "${name}".` });
      void queryClient.invalidateQueries({ queryKey: ["planner", "pm-rules"] });
      void queryClient.invalidateQueries({ queryKey: ["planner", "compliance"] });
    },
    onError: (err) => setDeleteError(translateApiError(err)),
  });

  const openCreateModal = () => {
    setEditingRule(null);
    setForm(emptyPmRuleForm());
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (rule: PmRuleRead) => {
    setEditingRule(rule);
    setForm(ruleToFormState(rule));
    setFormError(null);
    setModalOpen(true);
  };

  const compiledConditionJson = useMemo(() => {
    const clauses = form.clauses
      .filter((c) => c.field.trim() !== "")
      .map((c) => ({
        field: c.field.trim(),
        op: c.op,
        value: parseConditionInputValue(c.rawValue, c.op),
      }));
    return buildConditionJson(clauses);
  }, [form.clauses]);

  const handleSaveRule = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedName = form.name.trim();
    const interval = Number(form.interval_days);
    const estHours = Number(form.estimated_hours);
    const prio = Number(form.priority_order);

    if (!trimmedName) {
      setFormError("Rule name is required.");
      return;
    }
    if (!Number.isFinite(interval) || interval < 1) {
      setFormError("Interval must be at least 1 day.");
      return;
    }
    if (!Number.isFinite(estHours) || estHours < 0) {
      setFormError("Estimated hours must be 0 or greater.");
      return;
    }

    const payload = {
      name: trimmedName,
      class_code: form.class_code,
      work_kind: form.work_kind,
      condition_json: compiledConditionJson,
      interval_days: Math.round(interval),
      regulatory_framework: form.regulatory_framework || null,
      estimated_hours: estHours,
      priority_order: Number.isFinite(prio) ? Math.round(prio) : 10,
      is_active: form.is_active,
      notes: form.notes.trim() || null,
    };

    if (editingRule) {
      updateMut.mutate({ id: editingRule.id, input: payload });
    } else {
      createMut.mutate(payload);
    }
  };

  const applyPreset = (preset: "dead_end" | "critical_valve" | "fog_sewer") => {
    if (preset === "dead_end") {
      setForm({
        name: "Dead-end watermain semi-annual flush",
        class_code: "WAT_MAIN",
        work_kind: "flushing",
        regulatory_framework: "MECP",
        interval_days: "180",
        estimated_hours: "1.5",
        priority_order: "5",
        is_active: true,
        notes: "Semi-annual dead-end flushing per MECP water quality guidelines.",
        clauses: [{ id: "p-1", field: "dead_end", op: "=", rawValue: "true" }],
      });
    } else if (preset === "critical_valve") {
      setForm({
        name: "Transmission valve ≥300mm annual exercise",
        class_code: "WAT_VLV",
        work_kind: "valve_exercise",
        regulatory_framework: "AWWA",
        interval_days: "365",
        estimated_hours: "1",
        priority_order: "10",
        is_active: true,
        notes: "AWWA M44 critical isolation valve exercising.",
        clauses: [{ id: "p-1", field: "diameter_mm", op: ">=", rawValue: "300" }],
      });
    } else {
      setForm({
        name: "High-FOG sanitary main quarterly jetting",
        class_code: "SAN_MAIN",
        work_kind: "jetting",
        regulatory_framework: "Internal SOP",
        interval_days: "90",
        estimated_hours: "2.5",
        priority_order: "5",
        is_active: true,
        notes: "Quarterly hotspot jetting for grease-prone sanitary segments.",
        clauses: [{ id: "p-1", field: "fog_hotspot", op: "=", rawValue: "true" }],
      });
    }
  };

  if (rulesQuery.isLoading) return <LoadingState label="Loading conditional PM rules…" />;
  if (rulesQuery.isError) {
    return (
      <ErrorState
        message={translateApiError(rulesQuery.error)}
        retry={() => {
          void rulesQuery.refetch();
        }}
      />
    );
  }

  const rules = rulesQuery.data?.items ?? [];

  return (
    <div className="space-y-4">
      <Panel
        title="Conditional JSONB PM rules"
        trailing={
          canManage ? (
            <Button variant="primary" size="sm" onClick={openCreateModal}>
              + New PM Rule
            </Button>
          ) : undefined
        }
      >
        <div className="mb-4 grid gap-3 border-b border-dashed border-slate-800 pb-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor={classFilterId} className="section-label">
              Asset class
            </label>
            <select
              id={classFilterId}
              className="input"
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
            >
              <option value="all">All classes</option>
              {PLANNER_ASSET_CLASSES.map((ac) => (
                <option key={ac.code} value={ac.code}>
                  {ac.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={fwFilterId} className="section-label">
              Framework
            </label>
            <select
              id={fwFilterId}
              className="input"
              value={fwFilter}
              onChange={(e) => setFwFilter(e.target.value)}
            >
              <option value="all">All frameworks</option>
              {REGULATORY_FRAMEWORKS.map((fw) => (
                <option key={fw.value} value={fw.value}>
                  {fw.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {rules.length === 0 ? (
          <EmptyState
            title="No conditional PM rules configured"
            hint="Create per-class JSONB attribute rules to override default PM intervals."
            action={
              canManage ? (
                <Button variant="primary" size="sm" onClick={openCreateModal}>
                  + New PM Rule
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-dashed border-slate-800 text-slate-400">
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">Rule</th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Class
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Attribute Conditions (JSONB)
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Interval
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Est. Hrs
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Framework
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
                {rules.map((rule) => {
                  const chips = formatConditionChips(rule.condition_json);
                  return (
                    <tr key={rule.id} className="hover:bg-slate-900/50">
                      <td className="py-2.5 pr-3">
                        <p className="font-medium text-slate-100">{rule.name}</p>
                        {rule.notes && <p className="text-xs text-slate-400">{rule.notes}</p>}
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-signal">
                        {rule.class_code}
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="flex flex-wrap gap-1">
                          {chips.length === 0 ? (
                            <span className="font-mono text-xs text-slate-400">
                              All assets in class
                            </span>
                          ) : (
                            chips.map((chip) => (
                              <span
                                key={chip}
                                className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-xs text-slate-200"
                              >
                                {chip}
                              </span>
                            ))
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-100">
                        {rule.interval_days}d
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-300">
                        {rule.estimated_hours}h
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-300">
                        {rule.regulatory_framework ?? "—"}
                      </td>
                      <td className="py-2.5 pr-3">
                        <StatusPill tone={rule.is_active ? "success" : "muted"} dot>
                          {rule.is_active ? "Active" : "Paused"}
                        </StatusPill>
                      </td>
                      {canManage && (
                        <td className="py-2.5">
                          <div className="flex flex-wrap gap-1.5">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => openEditModal(rule)}
                            >
                              Edit
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={updateMut.isPending}
                              onClick={() =>
                                updateMut.mutate({
                                  id: rule.id,
                                  input: { is_active: !rule.is_active },
                                })
                              }
                            >
                              {rule.is_active ? "Pause" : "Activate"}
                            </Button>
                            <Button
                              variant="danger"
                              size="sm"
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTarget(rule);
                              }}
                            >
                              Delete
                            </Button>
                          </div>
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

      {/* Create / Edit Rule Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        eyebrow="Conditional PM engine"
        title={editingRule ? "Edit PM rule" : "New PM rule"}
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={handleSaveRule} className="space-y-3">
          {!editingRule && (
            <div className="flex flex-wrap items-center gap-2 border-b border-dashed border-slate-800 pb-3">
              <span className="section-label">Presets:</span>
              <Button variant="ghost" size="sm" onClick={() => applyPreset("dead_end")}>
                Dead-end main (180d)
              </Button>
              <Button variant="ghost" size="sm" onClick={() => applyPreset("critical_valve")}>
                Valve ≥300mm (365d)
              </Button>
              <Button variant="ghost" size="sm" onClick={() => applyPreset("fog_sewer")}>
                High-FOG sewer (90d)
              </Button>
            </div>
          )}

          {formError && <Alert variant="error">{formError}</Alert>}

          <div>
            <label htmlFor="pm-rule-name" className="section-label">
              Rule name
            </label>
            <input
              id="pm-rule-name"
              data-autofocus
              type="text"
              required
              className="input"
              placeholder="e.g. Dead-end watermain flushing"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="pm-rule-class" className="section-label">
                Asset class
              </label>
              <select
                id="pm-rule-class"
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
              <label htmlFor="pm-rule-framework" className="section-label">
                Regulatory framework
              </label>
              <select
                id="pm-rule-framework"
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
              <label htmlFor="pm-rule-kind" className="section-label">
                Work kind
              </label>
              <select
                id="pm-rule-kind"
                className="input"
                value={form.work_kind}
                onChange={(e) => setForm((f) => ({ ...f, work_kind: e.target.value }))}
              >
                {PM_WORK_KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="pm-rule-interval" className="section-label">
                Interval (days)
              </label>
              <input
                id="pm-rule-interval"
                type="number"
                min={1}
                required
                className="input font-mono"
                value={form.interval_days}
                onChange={(e) => setForm((f) => ({ ...f, interval_days: e.target.value }))}
              />
            </div>

            <div>
              <label htmlFor="pm-rule-hours" className="section-label">
                Estimated hours
              </label>
              <input
                id="pm-rule-hours"
                type="number"
                min={0}
                step="0.25"
                required
                className="input font-mono"
                value={form.estimated_hours}
                onChange={(e) => setForm((f) => ({ ...f, estimated_hours: e.target.value }))}
              />
            </div>

            <div>
              <label htmlFor="pm-rule-priority" className="section-label">
                Precedence order
              </label>
              <input
                id="pm-rule-priority"
                type="number"
                min={1}
                className="input font-mono"
                value={form.priority_order}
                onChange={(e) => setForm((f) => ({ ...f, priority_order: e.target.value }))}
              />
            </div>
          </div>

          {/* JSONB Attribute Condition Builder */}
          <div className="rounded-md border border-slate-800 bg-slate-950/60 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="section-label-strong">JSONB attribute conditions</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  setForm((f) => ({
                    ...f,
                    clauses: [
                      ...f.clauses,
                      {
                        id: `c-${Date.now()}-${f.clauses.length}`,
                        field: "",
                        op: "=",
                        rawValue: "",
                      },
                    ],
                  }))
                }
              >
                + Add condition
              </Button>
            </div>

            {form.clauses.map((clause, index) => (
              <div key={clause.id} className="grid gap-2 sm:grid-cols-[1fr_92px_1fr_auto]">
                <div>
                  <label htmlFor={`cond-field-${clause.id}`} className="sr-only">
                    Condition {index + 1} attribute key
                  </label>
                  <input
                    id={`cond-field-${clause.id}`}
                    type="text"
                    className="input font-mono text-xs"
                    placeholder="Attribute (e.g. dead_end)"
                    value={clause.field}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        clauses: f.clauses.map((c) =>
                          c.id === clause.id ? { ...c, field: e.target.value } : c,
                        ),
                      }))
                    }
                  />
                </div>

                <div>
                  <label htmlFor={`cond-op-${clause.id}`} className="sr-only">
                    Condition {index + 1} operator
                  </label>
                  <select
                    id={`cond-op-${clause.id}`}
                    className="input font-mono text-xs"
                    value={clause.op}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        clauses: f.clauses.map((c) =>
                          c.id === clause.id
                            ? { ...c, op: e.target.value as ConditionOperator }
                            : c,
                        ),
                      }))
                    }
                  >
                    {CONDITION_OPERATORS.map((op) => (
                      <option key={op} value={op}>
                        {op}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor={`cond-val-${clause.id}`} className="sr-only">
                    Condition {index + 1} value
                  </label>
                  <input
                    id={`cond-val-${clause.id}`}
                    type="text"
                    className="input font-mono text-xs"
                    placeholder="Value (e.g. true, 300, CI)"
                    value={clause.rawValue}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        clauses: f.clauses.map((c) =>
                          c.id === clause.id ? { ...c, rawValue: e.target.value } : c,
                        ),
                      }))
                    }
                  />
                </div>

                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove condition ${index + 1}`}
                  disabled={form.clauses.length <= 1}
                  onClick={() =>
                    setForm((f) => ({
                      ...f,
                      clauses: f.clauses.filter((c) => c.id !== clause.id),
                    }))
                  }
                >
                  Remove
                </Button>
              </div>
            ))}

            <div className="border-t border-dashed border-slate-800 pt-2">
              <p className="section-label">Compiled JSONB predicate</p>
              <pre className="mt-1 overflow-x-auto rounded border border-slate-800 bg-slate-950 p-2 font-mono text-xs text-slate-300">
                {JSON.stringify(compiledConditionJson)}
              </pre>
            </div>
          </div>

          <div>
            <label htmlFor="pm-rule-notes" className="section-label">
              Notes
            </label>
            <textarea
              id="pm-rule-notes"
              rows={2}
              className="input"
              placeholder="Optional regulatory citation or crew SOP guidance…"
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
            />
          </div>

          <label className="flex items-center gap-2 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={form.is_active}
              onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.checked }))}
            />
            Rule is active and evaluated in compliance calculations
          </label>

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
                : editingRule
                  ? "Save rule"
                  : "Create rule"}
            </Button>
          </div>
        </form>
      </Modal>

      {deleteTarget && (
        <ConfirmDialog
          title="Delete PM rule"
          message={
            <p>
              Remove conditional rule{" "}
              <span className="font-semibold text-slate-100">{deleteTarget.name}</span>? Assets will
              fall back to base class intervals.
            </p>
          }
          confirmLabel="Delete rule"
          busy={deleteMut.isPending}
          errorMessage={deleteError}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => deleteMut.mutate(deleteTarget.id)}
        />
      )}
    </div>
  );
}

// ============================================================================
// Tab 3: Spatial Route Clusters
// ============================================================================

