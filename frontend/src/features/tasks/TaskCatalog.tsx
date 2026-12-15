import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { ErrorState, LoadingState } from "../../components/States";
import { StatusPill as SharedStatusPill, type PillTone } from "../../components/StatusPill";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import {
  type Produces,
  type TaskListResponse,
  type TaskStatus,
  createTaskDefinition,
  listTaskDefinitions,
} from "./api";

export function TaskCatalog() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<TaskStatus | "">("");
  const [searchQuery, setSearchQuery] = useState("");
  const [showCreate, setShowCreate] = useState(false);

  const [newCode, setNewCode] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newSummary, setNewSummary] = useState("");
  const [newProduces, setNewProduces] = useState<Produces>("work_order");
  const [newDomain, setNewDomain] = useState<"water" | "sewer" | "storm" | "any">("water");
  const [newCategory, setNewCategory] = useState("inspection");
  const [newPriority, setNewPriority] = useState("normal");
  const [createError, setCreateError] = useState<string | null>(null);

  const query = useQuery<TaskListResponse, Error>({
    queryKey: ["task-definitions", statusFilter, searchQuery],
    queryFn: () =>
      listTaskDefinitions({
        status: statusFilter || undefined,
        q: searchQuery.trim() || undefined,
      }),
  });

  const create = useMutation({
    mutationFn: () =>
      createTaskDefinition({
        code: newCode
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, "_"),
        title: newTitle.trim(),
        summary: newSummary.trim() || null,
        produces: newProduces,
        default_domain: newDomain,
        default_category: newCategory.trim() || null,
        default_priority: newPriority || null,
      }),
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ["task-definitions"] });
      setShowCreate(false);
      showToast({ message: `Draft ${created.code} v${created.version} created.`, tone: "success" });
      navigate(
        `/${encodeURIComponent(slug ?? "")}/admin/task-definitions/${encodeURIComponent(created.code)}?version=${created.version}`,
      );
    },
    onError: (err) => setCreateError(translateApiError(err)),
  });

  function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!newCode.trim() || !newTitle.trim()) {
      setCreateError("Code and title are required.");
      return;
    }
    setCreateError(null);
    create.mutate();
  }

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-slate-100">Task definitions</h2>
          <p className="mt-1 text-sm text-slate-400">
            Versioned field forms, SOP checklists, and smart comments. Fork any active task into a
            draft to edit visually, preview live, and activate.
          </p>
        </div>
        <Button
          type="button"
          onClick={() => {
            setCreateError(null);
            setShowCreate(true);
          }}
        >
          + New task definition
        </Button>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label="Search task definitions"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Filter by code or title…"
          className="rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 placeholder-slate-400"
        />
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as TaskStatus | "")}
          className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-sm text-slate-100"
        >
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="draft">Draft</option>
          <option value="archived">Archived</option>
        </select>
      </div>

      {query.isLoading && <LoadingState />}
      {query.isError && (
        <ErrorState message="Failed to load task definitions." retry={() => query.refetch()} />
      )}

      {query.data && (
        <div className="surface overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-950/40 text-left text-xs uppercase text-slate-400">
              <tr>
                <th scope="col" className="px-3 py-2">
                  Code
                </th>
                <th scope="col" className="px-3 py-2">
                  Title
                </th>
                <th scope="col" className="px-3 py-2">
                  Produces
                </th>
                <th scope="col" className="px-3 py-2">
                  Domain
                </th>
                <th scope="col" className="px-3 py-2">
                  Version
                </th>
                <th scope="col" className="px-3 py-2">
                  Status
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {query.data.items.map((td) => (
                <tr key={td.id} className="hover:bg-slate-800/40">
                  <td className="px-3 py-2 font-mono text-xs text-slate-300">
                    <Link
                      to={`/${encodeURIComponent(slug ?? "")}/admin/task-definitions/${encodeURIComponent(td.code)}?version=${td.version}`}
                      className="text-signal hover:underline"
                    >
                      {td.code}
                    </Link>
                  </td>
                  <td className="px-3 py-2 text-slate-100">{td.title}</td>
                  <td className="px-3 py-2 text-slate-300">{td.produces}</td>
                  <td className="px-3 py-2 text-slate-300">{td.default_domain ?? "—"}</td>
                  <td className="px-3 py-2 text-slate-400">v{td.version}</td>
                  <td className="px-3 py-2">
                    <StatusPill status={td.status} />
                  </td>
                </tr>
              ))}
              {query.data.items.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-sm text-slate-400">
                    No task definitions match the current filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        title="New task definition (draft)"
        dismissible={!create.isPending}
      >
        <form onSubmit={handleCreate} className="space-y-3">
          <label className="block text-sm">
            <span className="text-xs text-slate-300">Task code</span>
            <input
              type="text"
              required
              value={newCode}
              onChange={(e) => setNewCode(e.target.value)}
              placeholder="e.g. water.valve_audit"
              className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-sm text-slate-100"
            />
          </label>
          <label className="block text-sm">
            <span className="text-xs text-slate-300">Title</span>
            <input
              type="text"
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Valve Chamber Audit"
              className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
            />
          </label>
          <label className="block text-sm">
            <span className="text-xs text-slate-300">Summary (optional)</span>
            <textarea
              rows={2}
              value={newSummary}
              onChange={(e) => setNewSummary(e.target.value)}
              className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm">
              <span className="text-xs text-slate-300">Produces</span>
              <select
                value={newProduces}
                onChange={(e) => setNewProduces(e.target.value as Produces)}
                className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
              >
                <option value="work_order">Work Order</option>
                <option value="inspection">Inspection</option>
                <option value="service_request">Service Request</option>
              </select>
            </label>
            <label className="block text-sm">
              <span className="text-xs text-slate-300">Domain</span>
              <select
                value={newDomain}
                onChange={(e) =>
                  setNewDomain(e.target.value as "water" | "sewer" | "storm" | "any")
                }
                className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
              >
                <option value="water">Water</option>
                <option value="sewer">Sewer</option>
                <option value="storm">Storm</option>
                <option value="any">Any</option>
              </select>
            </label>
            <label className="block text-sm">
              <span className="text-xs text-slate-300">Default category</span>
              <input
                type="text"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
              />
            </label>
            <label className="block text-sm">
              <span className="text-xs text-slate-300">Default priority</span>
              <select
                value={newPriority}
                onChange={(e) => setNewPriority(e.target.value)}
                className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
              >
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="emergency">Emergency</option>
              </select>
            </label>
          </div>
          {createError && <Alert>{createError}</Alert>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setShowCreate(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? "Creating…" : "Create draft"}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

const TASK_STATUS_TONE: Record<string, PillTone> = {
  draft: "muted",
  active: "success",
  archived: "neutral",
};

function StatusPill({ status }: { status: string }) {
  return <SharedStatusPill tone={TASK_STATUS_TONE[status] ?? "muted"}>{status}</SharedStatusPill>;
}
