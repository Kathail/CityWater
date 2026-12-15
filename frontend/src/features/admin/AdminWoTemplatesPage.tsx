import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Modal } from "../../components/Modal";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { type PillTone, StatusPill } from "../../components/StatusPill";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import {
  type AssetClassRead,
  type WoCategory,
  type WoPriority,
  type WoTemplateRead,
  type WoTemplateTaskItem,
  createWoTemplate,
  deleteWoTemplate,
  listAssetClasses,
  listWoTemplates,
  updateWoTemplate,
} from "./api";

const CATEGORIES: { value: WoCategory; label: string }[] = [
  { value: "main_break", label: "Main break" },
  { value: "flushing", label: "Flushing" },
  { value: "valve_exercise", label: "Valve exercise" },
  { value: "cleaning", label: "Cleaning" },
  { value: "inspection", label: "Inspection" },
  { value: "investigation", label: "Investigation" },
  { value: "repair", label: "Repair" },
  { value: "install", label: "Install" },
  { value: "other", label: "Other" },
];

const PRIORITIES: { value: WoPriority; label: string }[] = [
  { value: "low", label: "Low" },
  { value: "normal", label: "Normal" },
  { value: "high", label: "High" },
  { value: "emergency", label: "Emergency" },
];

function toneForPriority(p: WoPriority): PillTone {
  switch (p) {
    case "emergency":
      return "danger";
    case "high":
      return "warning";
    case "normal":
      return "info";
    default:
      return "neutral";
  }
}

export function AdminWoTemplatesPage() {
  const qc = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<WoTemplateRead | null>(null);
  const [deleting, setDeleting] = useState<WoTemplateRead | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const templatesQuery = useQuery({
    queryKey: ["admin", "wo-templates"],
    queryFn: listWoTemplates,
  });

  const classesQuery = useQuery({
    queryKey: ["asset-classes"],
    queryFn: listAssetClasses,
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["admin", "wo-templates"] });
    qc.invalidateQueries({ queryKey: ["wo-templates"] });
  };

  const removeMutation = useMutation({
    mutationFn: (id: number) => deleteWoTemplate(id),
    onSuccess: () => {
      showToast({ message: `Template "${deleting?.name ?? ""}" deleted.`, tone: "info" });
      setDeleting(null);
      setDeleteError(null);
      refresh();
    },
    onError: (err) => setDeleteError(translateApiError(err)),
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="section-label">Standard Operating Blueprints</p>
          <p className="mt-1 text-sm text-slate-300">
            Reusable work order checklists, defaults, and instructions for quick-create and PM
            schedules.
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)}>+ Create template</Button>
      </div>

      {templatesQuery.isLoading && <LoadingState />}
      {templatesQuery.isError && (
        <ErrorState
          message="Failed to load work order templates."
          retry={() => templatesQuery.refetch()}
        />
      )}
      {templatesQuery.data && templatesQuery.data.length === 0 && (
        <EmptyState
          title="No work order templates"
          hint="Create reusable checklists so supervisors can dispatch standardized work orders in one click."
          action={<Button onClick={() => setCreateOpen(true)}>+ Create template</Button>}
        />
      )}
      {templatesQuery.data && templatesQuery.data.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-slate-800 bg-slate-900">
          <table className="w-full text-sm">
            <thead className="bg-slate-800/50 text-left text-xs uppercase text-slate-400">
              <tr>
                <th scope="col" className="px-3 py-2">
                  Template
                </th>
                <th scope="col" className="px-3 py-2">
                  Category
                </th>
                <th scope="col" className="px-3 py-2">
                  Priority
                </th>
                <th scope="col" className="px-3 py-2">
                  Asset classes
                </th>
                <th scope="col" className="px-3 py-2">
                  Tasks
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {templatesQuery.data.map((tpl) => (
                <tr key={tpl.id} className="align-top hover:bg-slate-800/30">
                  <td className="px-3 py-2.5">
                    <div className="font-medium text-slate-100">{tpl.name}</div>
                    {tpl.instructions && (
                      <div className="mt-0.5 line-clamp-2 max-w-md text-xs text-slate-400">
                        {tpl.instructions}
                      </div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-slate-300">
                    {tpl.category.replace(/_/g, " ")}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5">
                    <StatusPill tone={toneForPriority(tpl.default_priority)}>
                      {tpl.default_priority}
                    </StatusPill>
                  </td>
                  <td className="px-3 py-2.5">
                    {tpl.applies_to_classes.length === 0 ? (
                      <span className="text-xs text-slate-400">Any</span>
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {tpl.applies_to_classes.map((code) => (
                          <span
                            key={code}
                            className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-200"
                          >
                            {code}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs text-slate-300">
                    {tpl.task_template.length} step{tpl.task_template.length === 1 ? "" : "s"}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right">
                    <div className="inline-flex gap-1.5">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(tpl)}>
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleting(tpl);
                        }}
                      >
                        Delete
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {createOpen && (
        <WoTemplateFormModal
          assetClasses={classesQuery.data ?? []}
          onClose={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            refresh();
          }}
        />
      )}

      {editing && (
        <WoTemplateFormModal
          template={editing}
          assetClasses={classesQuery.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title={`Delete template "${deleting.name}"?`}
          message="Existing work orders created from this template are preserved, but this blueprint will no longer be available for new work orders."
          confirmLabel="Delete template"
          confirmVariant="danger"
          busy={removeMutation.isPending}
          errorMessage={deleteError}
          onConfirm={() => removeMutation.mutate(deleting.id)}
          onCancel={() => {
            setDeleting(null);
            setDeleteError(null);
          }}
        />
      )}
    </div>
  );
}

function WoTemplateFormModal({
  template,
  assetClasses,
  onClose,
  onSaved,
}: {
  template?: WoTemplateRead;
  assetClasses: AssetClassRead[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEdit = Boolean(template);
  const [name, setName] = useState(template?.name ?? "");
  const [category, setCategory] = useState<WoCategory>(template?.category ?? "flushing");
  const [priority, setPriority] = useState<WoPriority>(template?.default_priority ?? "normal");
  const [appliesTo, setAppliesTo] = useState<string[]>(template?.applies_to_classes ?? []);
  const [instructions, setInstructions] = useState(template?.instructions ?? "");
  const [tasks, setTasks] = useState<WoTemplateTaskItem[]>(
    template?.task_template?.length
      ? template.task_template.map((t, i) => ({
          title: String(t.title ?? ""),
          description: t.description ?? "",
          sequence: i + 1,
        }))
      : [{ title: "", description: "", sequence: 1 }],
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () => {
      const cleanedTasks = tasks
        .map((t) => ({
          title: t.title.trim(),
          description: t.description?.trim() || null,
        }))
        .filter((t) => t.title.length > 0)
        .map((t, idx) => ({ ...t, sequence: idx + 1 }));

      const payload = {
        name: name.trim(),
        category,
        default_priority: priority,
        applies_to_classes: appliesTo,
        task_template: cleanedTasks,
        instructions: instructions.trim() || null,
      };
      if (template) {
        return updateWoTemplate(template.id, payload);
      }
      return createWoTemplate(payload);
    },
    onSuccess: (saved) => {
      showToast({
        message: `Template "${saved.name}" ${isEdit ? "updated" : "created"}.`,
        tone: "success",
      });
      onSaved();
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  function toggleClass(code: string) {
    setAppliesTo((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
  }

  function updateTask(index: number, patch: Partial<WoTemplateTaskItem>) {
    setTasks((prev) => prev.map((t, i) => (i === index ? { ...t, ...patch } : t)));
  }

  function moveTask(index: number, dir: -1 | 1) {
    setTasks((prev) => {
      const target = index + dir;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  }

  function removeTask(index: number) {
    setTasks((prev) => prev.filter((_, i) => i !== index));
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setErrorMessage("Template name is required.");
      return;
    }
    setErrorMessage(null);
    mutation.mutate();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={isEdit ? `Edit template · ${template?.name}` : "Create work order template"}
      eyebrow="WO Blueprint"
      maxWidthClass="max-w-2xl"
      dismissible={!mutation.isPending}
    >
      <form onSubmit={onSubmit} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label htmlFor="tpl-name" className="section-label block">
              Template name
            </label>
            <input
              id="tpl-name"
              data-autofocus
              type="text"
              required
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Unidirectional Hydrant Flushing"
              className="input"
            />
          </div>
          <div>
            <label htmlFor="tpl-category" className="section-label block">
              Category
            </label>
            <select
              id="tpl-category"
              value={category}
              onChange={(e) => setCategory(e.target.value as WoCategory)}
              className="input"
            >
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="tpl-priority" className="section-label block">
              Default priority
            </label>
            <select
              id="tpl-priority"
              value={priority}
              onChange={(e) => setPriority(e.target.value as WoPriority)}
              className="input"
            >
              {PRIORITIES.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {assetClasses.length > 0 && (
          <fieldset className="space-y-1.5">
            <legend className="section-label">Applies to asset classes (optional)</legend>
            <div className="flex flex-wrap gap-2 rounded border border-slate-800 bg-slate-950/60 p-2.5">
              {assetClasses
                .filter((c) => c.is_active)
                .map((c) => (
                  <label
                    key={c.code}
                    className="flex cursor-pointer items-center gap-1.5 rounded border border-slate-800 bg-slate-900 px-2 py-1 text-xs text-slate-200 hover:border-slate-700"
                  >
                    <input
                      type="checkbox"
                      checked={appliesTo.includes(c.code)}
                      onChange={() => toggleClass(c.code)}
                    />
                    <span className="font-mono text-signal">{c.code}</span>
                    <span className="text-slate-300">{c.name}</span>
                  </label>
                ))}
            </div>
          </fieldset>
        )}

        <div>
          <label htmlFor="tpl-instructions" className="section-label block">
            Operator instructions (optional)
          </label>
          <textarea
            id="tpl-instructions"
            rows={3}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="Safety notes, required PPE, or SOP guidance…"
            className="input"
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="section-label">Checklist tasks</span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() =>
                setTasks((prev) => [
                  ...prev,
                  { title: "", description: "", sequence: prev.length + 1 },
                ])
              }
            >
              + Add step
            </Button>
          </div>
          {tasks.length === 0 ? (
            <p className="rounded border border-dashed border-slate-800 p-3 text-center text-xs text-slate-400">
              No checklist steps configured.
            </p>
          ) : (
            <div className="space-y-2">
              {tasks.map((task, idx) => (
                <div
                  key={idx}
                  className="rounded border border-slate-800 bg-slate-950/60 p-2.5 space-y-2"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-slate-400">#{idx + 1}</span>
                    <label htmlFor={`tpl-task-title-${idx}`} className="sr-only">
                      Task {idx + 1} title
                    </label>
                    <input
                      id={`tpl-task-title-${idx}`}
                      type="text"
                      value={task.title}
                      onChange={(e) => updateTask(idx, { title: e.target.value })}
                      placeholder="Step title…"
                      className="input mt-0 flex-1"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Move step ${idx + 1} up`}
                      disabled={idx === 0}
                      onClick={() => moveTask(idx, -1)}
                    >
                      ↑
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Move step ${idx + 1} down`}
                      disabled={idx === tasks.length - 1}
                      onClick={() => moveTask(idx, 1)}
                    >
                      ↓
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="danger"
                      aria-label={`Remove step ${idx + 1}`}
                      onClick={() => removeTask(idx)}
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
                  <div>
                    <label htmlFor={`tpl-task-desc-${idx}`} className="sr-only">
                      Task {idx + 1} description
                    </label>
                    <input
                      id={`tpl-task-desc-${idx}`}
                      type="text"
                      value={task.description ?? ""}
                      onChange={(e) => updateTask(idx, { description: e.target.value })}
                      placeholder="Optional step instructions…"
                      className="input mt-0 text-xs"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {errorMessage && <Alert>{errorMessage}</Alert>}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={mutation.isPending}>
            {mutation.isPending ? "Saving…" : isEdit ? "Save changes" : "Create template"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
