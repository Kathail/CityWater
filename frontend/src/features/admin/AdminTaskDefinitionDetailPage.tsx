import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ErrorState, LoadingState } from "../../components/States";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import { UnsavedChangesGuard } from "../../components/UnsavedChangesGuard";
import { evaluate, ExpressionError } from "../../lib/expr";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { ProcedureRunner } from "../tasks/ProcedureRunner";
import { TaskFormRenderer } from "../tasks/TaskFormRenderer";
import {
  type FormField,
  type Procedure,
  type ProcedureStep,
  type SmartComment,
  type TaskDefinitionRead,
  activateTaskDefinition,
  deleteTaskDefinition,
  forkTaskDefinition,
  getTaskDefinition,
  updateTaskDefinition,
} from "../tasks/api";

const STATUS_TONE: Record<string, PillTone> = {
  draft: "muted",
  active: "success",
  archived: "neutral",
};

const FIELD_TYPES: FormField["type"][] = [
  "text",
  "textarea",
  "number",
  "boolean",
  "choice",
  "multi_choice",
  "asset_pick",
  "datetime",
  "duration",
  "photo",
  "signature",
];

function slugifyId(input: string, fallback: string): string {
  const s = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return s || fallback;
}

function validateExpr(expr: string | undefined): string | null {
  const trimmed = (expr ?? "").trim();
  if (!trimmed) return null;
  try {
    evaluate(trimmed, {});
    return null;
  } catch (e) {
    if (e instanceof ExpressionError) return e.message;
    return "Invalid expression";
  }
}

interface DraftState {
  title: string;
  summary: string;
  default_domain: "water" | "sewer" | "storm" | "any" | "";
  default_category: string;
  default_priority: string;
  applies_to_classes_csv: string;
  form: FormField[];
  ppe_csv: string;
  preconditions_text: string;
  steps: ProcedureStep[];
  canned_comments: string[];
  smart_comments: SmartComment[];
}

function tdToDraft(td: TaskDefinitionRead): DraftState {
  return {
    title: td.title,
    summary: td.summary ?? "",
    default_domain: (td.default_domain as DraftState["default_domain"]) ?? "",
    default_category: td.default_category ?? "",
    default_priority: td.default_priority ?? "",
    applies_to_classes_csv: (td.applies_to_classes ?? []).join(", "),
    form: (td.form ?? []).map((f) => ({ ...f, choices: f.choices ? [...f.choices] : undefined })),
    ppe_csv: (td.procedure?.ppe ?? []).join(", "),
    preconditions_text: (td.procedure?.preconditions ?? []).join("\n"),
    steps: (td.procedure?.steps ?? []).map((s, i) => ({ ...s, n: i + 1 })),
    canned_comments: [...(td.canned_comments ?? [])],
    smart_comments: (td.smart_comments ?? []).map((sc) => ({ ...sc })),
  };
}

function draftToProcedure(draft: DraftState, base: Procedure | undefined): Procedure {
  const ppe = draft.ppe_csv
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const preconditions = draft.preconditions_text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const steps = draft.steps.map((s, idx) => ({
    ...s,
    n: idx + 1,
    detail: s.detail?.trim() || undefined,
    auto_complete_when: s.auto_complete_when?.trim() || undefined,
    comment_when_checked: s.comment_when_checked?.trim() || undefined,
  }));
  return {
    ...(base ?? {}),
    ppe,
    preconditions,
    steps,
  };
}

function moveItem<T>(arr: T[], from: number, delta: -1 | 1): T[] {
  const to = from + delta;
  if (to < 0 || to >= arr.length) return arr;
  const copy = [...arr];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}

export function AdminTaskDefinitionDetailPage() {
  const { slug, code } = useParams<{ slug: string; code: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const versionParam = searchParams.get("version");
  const versionNum = versionParam ? Number(versionParam) : undefined;
  const parsedVersion = versionNum && Number.isInteger(versionNum) ? versionNum : undefined;

  const query = useQuery<TaskDefinitionRead, Error>({
    queryKey: ["task-definitions", code, parsedVersion ?? "active"],
    queryFn: () => getTaskDefinition(code!, parsedVersion),
    enabled: !!code,
  });

  const td = query.data;
  const isDraft = td?.status === "draft";

  const [tab, setTab] = useState<"builder" | "preview">("builder");
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [previewData, setPreviewData] = useState<Record<string, unknown>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmActivate, setConfirmActivate] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (td) {
      setDraft(tdToDraft(td));
      setErrorMessage(null);
      setPreviewData({});
    }
  }, [td]);

  const baselineJson = useMemo(() => (td ? JSON.stringify(tdToDraft(td)) : ""), [td]);
  const dirty = isDraft && !!draft && JSON.stringify(draft) !== baselineJson;

  const previewTask = useMemo<TaskDefinitionRead | null>(() => {
    if (!td || !draft) return td ?? null;
    return {
      ...td,
      title: draft.title,
      summary: draft.summary || null,
      form: draft.form,
      procedure: draftToProcedure(draft, td.procedure),
      canned_comments: draft.canned_comments,
      smart_comments: draft.smart_comments,
    };
  }, [td, draft]);

  const saveDraft = useMutation({
    mutationFn: () => {
      if (!td || !draft) throw new Error("No draft loaded");
      const applies = draft.applies_to_classes_csv
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const cleanForm = draft.form.map((f, idx) => ({
        ...f,
        id: slugifyId(f.id || f.label, `field_${idx + 1}`),
        label: f.label.trim() || `Field ${idx + 1}`,
        show_if: f.show_if?.trim() || undefined,
        help: f.help?.trim() || undefined,
        unit: f.unit?.trim() || undefined,
        asset_class: f.asset_class?.trim() || undefined,
      }));
      return updateTaskDefinition(td.id, {
        title: draft.title.trim(),
        summary: draft.summary.trim() || null,
        default_domain: draft.default_domain || null,
        default_category: draft.default_category.trim() || null,
        default_priority: draft.default_priority.trim() || null,
        applies_to_classes: applies,
        form: cleanForm,
        procedure: draftToProcedure(draft, td.procedure),
        canned_comments: draft.canned_comments.map((c) => c.trim()).filter(Boolean),
        smart_comments: draft.smart_comments
          .filter((sc) => sc.text.trim())
          .map((sc, i) => ({
            id: sc.id.trim() || `smart_${i + 1}`,
            condition: sc.condition?.trim() || undefined,
            text: sc.text.trim(),
          })),
      });
    },
    onSuccess: (updated) => {
      qc.invalidateQueries({ queryKey: ["task-definitions"] });
      setDraft(tdToDraft(updated));
      setErrorMessage(null);
      showToast({ message: `Saved draft v${updated.version}.`, tone: "success" });
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  const fork = useMutation({
    mutationFn: () => {
      if (!td) throw new Error("No task definition");
      return forkTaskDefinition(td.code);
    },
    onSuccess: (forked) => {
      qc.invalidateQueries({ queryKey: ["task-definitions"] });
      showToast({ message: `Forked draft v${forked.version}.`, tone: "success" });
      setSearchParams({ version: String(forked.version) });
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  const activate = useMutation({
    mutationFn: async () => {
      if (!td) throw new Error("No task definition");
      if (dirty) {
        await saveDraft.mutateAsync();
      }
      return activateTaskDefinition(td.id);
    },
    onSuccess: (activated) => {
      setConfirmActivate(false);
      qc.invalidateQueries({ queryKey: ["task-definitions"] });
      showToast({ message: `Activated ${activated.code} v${activated.version}.`, tone: "success" });
    },
    onError: (err) => {
      setConfirmActivate(false);
      setErrorMessage(translateApiError(err));
    },
  });

  const remove = useMutation({
    mutationFn: () => {
      if (!td) throw new Error("No task definition");
      return deleteTaskDefinition(td.id);
    },
    onSuccess: () => {
      setConfirmDelete(false);
      qc.invalidateQueries({ queryKey: ["task-definitions"] });
      showToast({ message: "Draft deleted.", tone: "info" });
      navigate(`/${encodeURIComponent(slug ?? "")}/admin/task-definitions`);
    },
    onError: (err) => {
      setConfirmDelete(false);
      setErrorMessage(translateApiError(err));
    },
  });

  if (query.isLoading) return <LoadingState />;
  if (query.isError) {
    return (
      <ErrorState
        message={translateApiError(query.error)}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }
  if (!td || !draft) return null;

  function handleSaveClick() {
    if (!draft) return;
    if (!draft.title.trim()) {
      setErrorMessage("Title is required.");
      return;
    }
    for (const f of draft.form) {
      const exprErr = validateExpr(f.show_if);
      if (exprErr) {
        setErrorMessage(`Field "${f.label || f.id}" show_if expression error: ${exprErr}`);
        return;
      }
    }
    for (const s of draft.steps) {
      const exprErr = validateExpr(s.auto_complete_when);
      if (exprErr) {
        setErrorMessage(`Step "${s.title}" auto_complete_when error: ${exprErr}`);
        return;
      }
    }
    setErrorMessage(null);
    saveDraft.mutate();
  }

  return (
    <div className="space-y-4">
      <UnsavedChangesGuard
        dirty={dirty}
        title="Discard draft edits?"
        message="You have unsaved edits to this task definition draft. Leave and lose them?"
      />

      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-dashed border-slate-800 pb-4">
        <div>
          <Link
            to={`/${encodeURIComponent(slug ?? "")}/admin/task-definitions`}
            className="text-xs font-mono uppercase tracking-wider text-slate-400 hover:text-signal hover:underline"
          >
            ← Back to task definitions
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-semibold text-slate-100">{td.title}</h2>
            <StatusPill tone={STATUS_TONE[td.status] ?? "muted"}>{td.status}</StatusPill>
          </div>
          <p className="mt-0.5 font-mono text-xs text-slate-400">
            {td.code} · v{td.version} · produces {td.produces}
            {td.default_domain ? ` · ${td.default_domain}` : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded border border-slate-800 bg-slate-950 p-0.5">
            <Button
              type="button"
              size="sm"
              variant={tab === "builder" ? "secondary" : "ghost"}
              aria-pressed={tab === "builder"}
              onClick={() => setTab("builder")}
            >
              {isDraft ? "Visual Builder" : "Definition"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={tab === "preview" ? "secondary" : "ghost"}
              aria-pressed={tab === "preview"}
              onClick={() => setTab("preview")}
            >
              Live Preview
            </Button>
          </div>

          {td.status === "active" && (
            <Button type="button" onClick={() => fork.mutate()} disabled={fork.isPending}>
              {fork.isPending ? "Forking…" : "Fork new draft"}
            </Button>
          )}

          {isDraft && (
            <>
              <Button
                type="button"
                variant="secondary"
                onClick={handleSaveClick}
                disabled={saveDraft.isPending || !dirty}
              >
                {saveDraft.isPending ? "Saving…" : "Save draft"}
              </Button>
              <Button
                type="button"
                onClick={() => setConfirmActivate(true)}
                disabled={activate.isPending}
              >
                Activate v{td.version}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setConfirmDelete(true)}
                disabled={remove.isPending}
              >
                Delete
              </Button>
            </>
          )}
        </div>
      </div>

      {!isDraft && (
        <p className="rounded border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs text-slate-300">
          {td.status === "active"
            ? "Active task versions are immutable so historical work orders remain auditable. Click “Fork new draft” to make visual edits."
            : "This version is archived and read-only."}
        </p>
      )}

      {errorMessage && <Alert>{errorMessage}</Alert>}

      {tab === "preview" && previewTask ? (
        <div className="space-y-4">
          <div className="rounded-md border border-slate-800 bg-slate-900 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="section-label">Interactive Form Preview</h3>
              <Button type="button" size="sm" variant="ghost" onClick={() => setPreviewData({})}>
                Reset test answers
              </Button>
            </div>
            {previewTask.form.length === 0 ? (
              <p className="text-sm text-slate-400">Add form fields in the builder to preview.</p>
            ) : (
              <TaskFormRenderer task={previewTask} value={previewData} onChange={setPreviewData} />
            )}
          </div>
          <ProcedureRunner task={previewTask} taskData={previewData} onChange={setPreviewData} />
        </div>
      ) : !isDraft ? (
        <div className="space-y-4">
          {td.summary && <p className="text-sm text-slate-300">{td.summary}</p>}
          <section className="rounded-md border border-slate-800 bg-slate-900 p-4 space-y-2">
            <h3 className="section-label">Form fields ({td.form.length})</h3>
            {td.form.length === 0 ? (
              <p className="text-sm text-slate-400">No form fields defined.</p>
            ) : (
              <ul className="divide-y divide-slate-800 text-sm">
                {td.form.map((field) => (
                  <li
                    key={field.id}
                    className="flex flex-wrap items-baseline justify-between gap-2 py-2"
                  >
                    <div>
                      <span className="font-medium text-slate-100">{field.label}</span>
                      <span className="ml-2 font-mono text-xs text-slate-400">{field.id}</span>
                      {field.show_if && (
                        <span className="ml-2 font-mono text-xs text-signal">
                          if {field.show_if}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-xs text-slate-400">
                      {field.type}
                      {field.required_for_complete ? " · required" : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {td.procedure?.steps && td.procedure.steps.length > 0 && (
            <section className="rounded-md border border-slate-800 bg-slate-900 p-4 space-y-2">
              <h3 className="section-label">Procedure steps ({td.procedure.steps.length})</h3>
              <ol className="space-y-2 text-sm text-slate-200">
                {td.procedure.steps.map((step) => (
                  <li key={step.n} className="rounded border border-slate-800 bg-slate-950/60 p-3">
                    <p className="font-medium text-slate-100">
                      {step.n}. {step.title}
                    </p>
                    {step.detail && <p className="mt-1 text-xs text-slate-400">{step.detail}</p>}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {/* Metadata */}
          <section className="rounded-md border border-slate-800 bg-slate-900 p-4 space-y-3">
            <h3 className="section-label">Metadata</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-sm">
                <span className="text-xs text-slate-300">Title</span>
                <input
                  type="text"
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
                />
              </label>
              <label className="block text-sm">
                <span className="text-xs text-slate-300">Applies to asset classes (CSV)</span>
                <input
                  type="text"
                  value={draft.applies_to_classes_csv}
                  onChange={(e) => setDraft({ ...draft, applies_to_classes_csv: e.target.value })}
                  placeholder="WAT_HYD, WAT_VLV"
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-sm text-slate-100"
                />
              </label>
              <label className="block text-sm sm:col-span-2">
                <span className="text-xs text-slate-300">Summary</span>
                <textarea
                  rows={2}
                  value={draft.summary}
                  onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
                />
              </label>
              <label className="block text-sm">
                <span className="text-xs text-slate-300">Domain</span>
                <select
                  value={draft.default_domain}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      default_domain: e.target.value as DraftState["default_domain"],
                    })
                  }
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
                >
                  <option value="">None</option>
                  <option value="water">Water</option>
                  <option value="sewer">Sewer</option>
                  <option value="storm">Storm</option>
                  <option value="any">Any</option>
                </select>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="block text-sm">
                  <span className="text-xs text-slate-300">Default category</span>
                  <input
                    type="text"
                    value={draft.default_category}
                    onChange={(e) => setDraft({ ...draft, default_category: e.target.value })}
                    className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
                  />
                </label>
                <label className="block text-sm">
                  <span className="text-xs text-slate-300">Default priority</span>
                  <select
                    value={draft.default_priority}
                    onChange={(e) => setDraft({ ...draft, default_priority: e.target.value })}
                    className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
                  >
                    <option value="">None</option>
                    <option value="low">Low</option>
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                    <option value="emergency">Emergency</option>
                  </select>
                </label>
              </div>
            </div>
          </section>

          {/* Form Field Builder */}
          <section className="rounded-md border border-slate-800 bg-slate-900 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="section-label">Form Fields ({draft.form.length})</h3>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  setDraft({
                    ...draft,
                    form: [
                      ...draft.form,
                      {
                        id: `field_${draft.form.length + 1}`,
                        type: "text",
                        label: `Field ${draft.form.length + 1}`,
                        required_for_complete: false,
                      },
                    ],
                  })
                }
              >
                + Add field
              </Button>
            </div>

            {draft.form.length === 0 ? (
              <p className="text-sm text-slate-400">
                No form fields yet. Click “+ Add field” to build the operator checklist form.
              </p>
            ) : (
              <div className="space-y-3">
                {draft.form.map((field, idx) => {
                  const showIfErr = validateExpr(field.show_if);
                  const updateField = (patch: Partial<FormField>) =>
                    setDraft({
                      ...draft,
                      form: draft.form.map((f, i) => (i === idx ? { ...f, ...patch } : f)),
                    });
                  return (
                    <div
                      key={idx}
                      className="rounded border border-slate-800 bg-slate-950/60 p-3 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-xs text-slate-400">
                          #{idx + 1} · {field.id}
                        </span>
                        <div className="flex items-center gap-1">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label={`Move field ${idx + 1} up`}
                            disabled={idx === 0}
                            onClick={() =>
                              setDraft({ ...draft, form: moveItem(draft.form, idx, -1) })
                            }
                          >
                            ↑
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label={`Move field ${idx + 1} down`}
                            disabled={idx === draft.form.length - 1}
                            onClick={() =>
                              setDraft({ ...draft, form: moveItem(draft.form, idx, 1) })
                            }
                          >
                            ↓
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label={`Remove field ${idx + 1}`}
                            onClick={() =>
                              setDraft({
                                ...draft,
                                form: draft.form.filter((_, i) => i !== idx),
                              })
                            }
                          >
                            Remove
                          </Button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                        <label className="sm:col-span-4 block text-xs">
                          <span className="text-slate-400">Label</span>
                          <input
                            type="text"
                            value={field.label}
                            onChange={(e) => updateField({ label: e.target.value })}
                            className="mt-0.5 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                          />
                        </label>
                        <label className="sm:col-span-3 block text-xs">
                          <span className="text-slate-400">Field ID</span>
                          <input
                            type="text"
                            value={field.id}
                            onChange={(e) => updateField({ id: e.target.value })}
                            className="mt-0.5 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                          />
                        </label>
                        <label className="sm:col-span-3 block text-xs">
                          <span className="text-slate-400">Type</span>
                          <select
                            value={field.type}
                            onChange={(e) => {
                              const nextType = e.target.value as FormField["type"];
                              updateField({
                                type: nextType,
                                choices:
                                  nextType === "choice" || nextType === "multi_choice"
                                    ? (field.choices ?? [{ value: "opt_1", label: "Option 1" }])
                                    : undefined,
                              });
                            }}
                            className="mt-0.5 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                          >
                            {FIELD_TYPES.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="sm:col-span-2 flex items-end gap-1.5 pb-1 text-xs text-slate-300">
                          <input
                            type="checkbox"
                            checked={!!field.required_for_complete}
                            onChange={(e) =>
                              updateField({ required_for_complete: e.target.checked })
                            }
                          />
                          Required
                        </label>
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <label className="block text-xs">
                          <span className="text-slate-400">Help text</span>
                          <input
                            type="text"
                            value={field.help ?? ""}
                            onChange={(e) => updateField({ help: e.target.value })}
                            placeholder="Operator hint…"
                            className="mt-0.5 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                          />
                        </label>
                        <label className="block text-xs">
                          <span className="text-slate-400">show_if expression</span>
                          <input
                            type="text"
                            value={field.show_if ?? ""}
                            onChange={(e) => updateField({ show_if: e.target.value })}
                            placeholder="e.g. leak_found == true"
                            className="mt-0.5 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                          />
                          {showIfErr && (
                            <span className="mt-0.5 block text-xs text-rose-400">{showIfErr}</span>
                          )}
                        </label>
                      </div>

                      {field.type === "number" && (
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                          <label className="block text-xs">
                            <span className="text-slate-400">Unit</span>
                            <input
                              type="text"
                              value={field.unit ?? ""}
                              onChange={(e) => updateField({ unit: e.target.value })}
                              placeholder="psi / kPa"
                              className="mt-0.5 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                            />
                          </label>
                          <label className="block text-xs">
                            <span className="text-slate-400">Min</span>
                            <input
                              type="number"
                              value={field.min ?? ""}
                              onChange={(e) =>
                                updateField({
                                  min: e.target.value === "" ? undefined : Number(e.target.value),
                                })
                              }
                              className="mt-0.5 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                            />
                          </label>
                          <label className="block text-xs">
                            <span className="text-slate-400">Max</span>
                            <input
                              type="number"
                              value={field.max ?? ""}
                              onChange={(e) =>
                                updateField({
                                  max: e.target.value === "" ? undefined : Number(e.target.value),
                                })
                              }
                              className="mt-0.5 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                            />
                          </label>
                          <label className="block text-xs">
                            <span className="text-slate-400">Step</span>
                            <input
                              type="number"
                              value={field.step ?? ""}
                              onChange={(e) =>
                                updateField({
                                  step: e.target.value === "" ? undefined : Number(e.target.value),
                                })
                              }
                              className="mt-0.5 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                            />
                          </label>
                        </div>
                      )}

                      {(field.type === "choice" || field.type === "multi_choice") && (
                        <div className="space-y-1.5 pt-1">
                          <div className="flex items-center justify-between">
                            <span className="text-xs text-slate-400">Choices</span>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                updateField({
                                  choices: [
                                    ...(field.choices ?? []),
                                    {
                                      value: `opt_${(field.choices?.length ?? 0) + 1}`,
                                      label: `Option ${(field.choices?.length ?? 0) + 1}`,
                                    },
                                  ],
                                })
                              }
                            >
                              + Choice
                            </Button>
                          </div>
                          {(field.choices ?? []).map((ch, cIdx) => (
                            <div key={cIdx} className="flex items-center gap-2">
                              <input
                                type="text"
                                aria-label={`Choice value ${cIdx + 1}`}
                                value={ch.value}
                                onChange={(e) =>
                                  updateField({
                                    choices: (field.choices ?? []).map((c, i) =>
                                      i === cIdx ? { ...c, value: e.target.value } : c,
                                    ),
                                  })
                                }
                                placeholder="value"
                                className="w-1/3 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                              />
                              <input
                                type="text"
                                aria-label={`Choice label ${cIdx + 1}`}
                                value={ch.label}
                                onChange={(e) =>
                                  updateField({
                                    choices: (field.choices ?? []).map((c, i) =>
                                      i === cIdx ? { ...c, label: e.target.value } : c,
                                    ),
                                  })
                                }
                                placeholder="Display label"
                                className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                              />
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                aria-label={`Remove choice ${ch.label || cIdx + 1}`}
                                onClick={() =>
                                  updateField({
                                    choices: (field.choices ?? []).filter((_, i) => i !== cIdx),
                                  })
                                }
                              >
                                <svg
                                  aria-hidden="true"
                                  xmlns="http://www.w3.org/2000/svg"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2.25"
                                  strokeLinecap="round"
                                  className="h-3.5 w-3.5"
                                >
                                  <line x1="6" y1="6" x2="18" y2="18" />
                                  <line x1="18" y1="6" x2="6" y2="18" />
                                </svg>
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Procedure & Checklist Builder */}
          <section className="rounded-md border border-slate-800 bg-slate-900 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="section-label">Procedure & SOP Checklist ({draft.steps.length})</h3>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  setDraft({
                    ...draft,
                    steps: [
                      ...draft.steps,
                      {
                        n: draft.steps.length + 1,
                        title: `Step ${draft.steps.length + 1}`,
                      },
                    ],
                  })
                }
              >
                + Add step
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-xs">
                <span className="text-slate-300">Required PPE (comma-separated)</span>
                <input
                  type="text"
                  value={draft.ppe_csv}
                  onChange={(e) => setDraft({ ...draft, ppe_csv: e.target.value })}
                  placeholder="High-vis vest, steel-toe boots, gloves"
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                />
              </label>
              <label className="block text-xs">
                <span className="text-slate-300">Preconditions (one per line)</span>
                <textarea
                  rows={2}
                  value={draft.preconditions_text}
                  onChange={(e) => setDraft({ ...draft, preconditions_text: e.target.value })}
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                />
              </label>
            </div>

            {draft.steps.length > 0 && (
              <div className="space-y-2">
                {draft.steps.map((step, idx) => {
                  const autoErr = validateExpr(step.auto_complete_when);
                  const updateStep = (patch: Partial<ProcedureStep>) =>
                    setDraft({
                      ...draft,
                      steps: draft.steps.map((s, i) => (i === idx ? { ...s, ...patch } : s)),
                    });
                  return (
                    <div
                      key={idx}
                      className="rounded border border-slate-800 bg-slate-950/60 p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs text-slate-400">Step {idx + 1}</span>
                        <div className="flex items-center gap-1">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label={`Move step ${idx + 1} up`}
                            disabled={idx === 0}
                            onClick={() =>
                              setDraft({ ...draft, steps: moveItem(draft.steps, idx, -1) })
                            }
                          >
                            ↑
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label={`Move step ${idx + 1} down`}
                            disabled={idx === draft.steps.length - 1}
                            onClick={() =>
                              setDraft({ ...draft, steps: moveItem(draft.steps, idx, 1) })
                            }
                          >
                            ↓
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              setDraft({
                                ...draft,
                                steps: draft.steps.filter((_, i) => i !== idx),
                              })
                            }
                          >
                            Remove
                          </Button>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <label className="block text-xs">
                          <span className="text-slate-400">Step title</span>
                          <input
                            type="text"
                            value={step.title}
                            onChange={(e) => updateStep({ title: e.target.value })}
                            className="mt-0.5 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                          />
                        </label>
                        <label className="block text-xs">
                          <span className="text-slate-400">auto_complete_when expression</span>
                          <input
                            type="text"
                            value={step.auto_complete_when ?? ""}
                            onChange={(e) => updateStep({ auto_complete_when: e.target.value })}
                            placeholder="e.g. static_psi > 0"
                            className="mt-0.5 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                          />
                          {autoErr && (
                            <span className="mt-0.5 block text-xs text-rose-400">{autoErr}</span>
                          )}
                        </label>
                        <label className="block text-xs">
                          <span className="text-slate-400">Detail / instructions</span>
                          <input
                            type="text"
                            value={step.detail ?? ""}
                            onChange={(e) => updateStep({ detail: e.target.value })}
                            className="mt-0.5 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                          />
                        </label>
                        <label className="block text-xs">
                          <span className="text-slate-400">Comment template when checked</span>
                          <input
                            type="text"
                            value={step.comment_when_checked ?? ""}
                            onChange={(e) => updateStep({ comment_when_checked: e.target.value })}
                            placeholder="e.g. Recorded {static_psi} psi static."
                            className="mt-0.5 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                          />
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Canned & Smart Comments */}
          <section className="rounded-md border border-slate-800 bg-slate-900 p-4 space-y-3">
            <h3 className="section-label">Canned & Smart Comments</h3>
            <label className="block text-xs">
              <span className="text-slate-300">Canned comments (one per line)</span>
              <textarea
                rows={3}
                value={draft.canned_comments.join("\n")}
                onChange={(e) =>
                  setDraft({ ...draft, canned_comments: e.target.value.split("\n") })
                }
                placeholder="No issues found.&#10;Follow-up repair scheduled."
                className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
              />
            </label>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-300">
                  Smart comments ({draft.smart_comments.length})
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      smart_comments: [
                        ...draft.smart_comments,
                        {
                          id: `smart_${draft.smart_comments.length + 1}`,
                          condition: "",
                          text: "",
                        },
                      ],
                    })
                  }
                >
                  + Add smart comment
                </Button>
              </div>
              {draft.smart_comments.map((sc, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-1 gap-2 rounded border border-slate-800 bg-slate-950/60 p-2 sm:grid-cols-12"
                >
                  <input
                    type="text"
                    aria-label={`Smart comment condition ${idx + 1}`}
                    value={sc.condition ?? ""}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        smart_comments: draft.smart_comments.map((item, i) =>
                          i === idx ? { ...item, condition: e.target.value } : item,
                        ),
                      })
                    }
                    placeholder="Condition (optional)"
                    className="sm:col-span-4 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                  />
                  <input
                    type="text"
                    aria-label={`Smart comment text ${idx + 1}`}
                    value={sc.text}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        smart_comments: draft.smart_comments.map((item, i) =>
                          i === idx ? { ...item, text: e.target.value } : item,
                        ),
                      })
                    }
                    placeholder="Template text with {field_id}…"
                    className="sm:col-span-7 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                  />
                  <div className="sm:col-span-1 flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove smart comment template ${idx + 1}`}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          smart_comments: draft.smart_comments.filter((_, i) => i !== idx),
                        })
                      }
                    >
                      <svg
                        aria-hidden="true"
                        xmlns="http://www.w3.org/2000/svg"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.25"
                        strokeLinecap="round"
                        className="h-3.5 w-3.5"
                      >
                        <line x1="6" y1="6" x2="18" y2="18" />
                        <line x1="18" y1="6" x2="6" y2="18" />
                      </svg>
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {confirmActivate && (
        <ConfirmDialog
          title={`Activate ${td.code} v${td.version}?`}
          message="Activating this draft will archive the previous active version and immediately apply these fields and steps to new tasks."
          confirmLabel="Activate"
          busy={activate.isPending}
          onCancel={() => setConfirmActivate(false)}
          onConfirm={() => activate.mutate()}
        />
      )}

      {confirmDelete && (
        <ConfirmDialog
          title={`Delete draft ${td.code} v${td.version}?`}
          message="This draft will be soft-deleted and removed from the task catalog."
          confirmLabel="Delete draft"
          confirmVariant="danger"
          busy={remove.isPending}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => remove.mutate()}
        />
      )}
    </div>
  );
}
