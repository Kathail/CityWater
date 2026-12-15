import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { apiJson, isOfflineQueuedError } from "../../lib/apiClient";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import {
  type WoPriority,
  type WoStatus,
  type WorkOrderBulkActionInput,
  type WorkOrderBulkResponse,
  bulkUpdateWorkOrders,
} from "./api";

interface SimpleUser {
  id: number;
  full_name: string;
  employee_number: string | null;
  is_active: boolean;
}

interface SimpleCrew {
  id: number;
  name: string;
}

const PRIORITIES: { value: WoPriority; label: string }[] = [
  { value: "emergency", label: "Emergency" },
  { value: "high", label: "High" },
  { value: "normal", label: "Normal" },
  { value: "low", label: "Low" },
];

const STATUSES: { value: WoStatus; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "assigned", label: "Assigned" },
  { value: "in_progress", label: "In progress" },
  { value: "on_hold", label: "On hold" },
  { value: "completed", label: "Completed" },
  { value: "cancelled", label: "Cancelled" },
];

export function BulkWorkOrderDialog({
  woNumbers,
  onClose,
  onDone,
}: {
  woNumbers: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [assigneeChoice, setAssigneeChoice] = useState<string>("__unchanged__");
  const [crewChoice, setCrewChoice] = useState<string>("__unchanged__");
  const [priorityChoice, setPriorityChoice] = useState<string>("__unchanged__");
  const [statusChoice, setStatusChoice] = useState<string>("__unchanged__");
  const [note, setNote] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const usersQuery = useQuery({
    queryKey: ["users", "bulk-wo"],
    queryFn: () => apiJson<{ items: SimpleUser[] }>("/api/v1/users?page_size=200"),
  });

  const crewsQuery = useQuery({
    queryKey: ["crews"],
    queryFn: () => apiJson<SimpleCrew[]>("/api/v1/crews"),
  });

  const activeUsers = (usersQuery.data?.items ?? []).filter((u) => u.is_active);
  const crews = crewsQuery.data ?? [];

  const mutation = useMutation<WorkOrderBulkResponse, Error, WorkOrderBulkActionInput>({
    mutationFn: bulkUpdateWorkOrders,
    onSuccess: (res) => {
      if (res.failed === 0) {
        showToast({
          tone: "success",
          message: `Updated ${res.updated} work order${res.updated === 1 ? "" : "s"}.`,
        });
      } else {
        const firstErr = res.results.find((r) => !r.ok);
        showToast({
          tone: "info",
          message: `Updated ${res.updated}, skipped ${res.failed}${firstErr?.error ? ` (${firstErr.wo_number}: ${firstErr.error})` : ""}.`,
        });
      }
      onDone();
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        showToast({ tone: "info", message: err.message });
        onDone();
        return;
      }
      setErrorMessage(translateApiError(err));
    },
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const payload: WorkOrderBulkActionInput = { wo_numbers: woNumbers };
    let hasChange = false;

    if (assigneeChoice !== "__unchanged__") {
      payload.assigned_to =
        assigneeChoice === "__unassign__" ? null : Number.parseInt(assigneeChoice, 10);
      hasChange = true;
    }
    if (crewChoice !== "__unchanged__") {
      payload.crew_id = crewChoice === "__clear__" ? null : Number.parseInt(crewChoice, 10);
      hasChange = true;
    }
    if (priorityChoice !== "__unchanged__") {
      payload.priority = priorityChoice as WoPriority;
      hasChange = true;
    }
    if (statusChoice !== "__unchanged__") {
      payload.transition_to = statusChoice as WoStatus;
      hasChange = true;
    }
    if (note.trim()) {
      payload.note = note.trim();
    }

    if (!hasChange) {
      setErrorMessage("Select at least one field to update.");
      return;
    }
    setErrorMessage(null);
    mutation.mutate(payload);
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Bulk update (${woNumbers.length} work order${woNumbers.length === 1 ? "" : "s"})`}
      eyebrow="Dispatch action"
      dismissible={!mutation.isPending}
    >
      <form onSubmit={onSubmit} className="space-y-4">
        <p className="text-xs text-slate-400">
          Leave any field set to &ldquo;No change&rdquo; to keep existing values on each work order.
          Closed work orders or invalid transitions are safely skipped per row.
        </p>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="bulk-wo-assignee" className="section-label block">
              Assignee
            </label>
            <select
              id="bulk-wo-assignee"
              data-autofocus
              value={assigneeChoice}
              onChange={(e) => setAssigneeChoice(e.target.value)}
              className="input"
            >
              <option value="__unchanged__">No change</option>
              <option value="__unassign__">Unassign</option>
              {activeUsers.map((u) => (
                <option key={u.id} value={String(u.id)}>
                  {u.full_name}
                  {u.employee_number ? ` (#${u.employee_number})` : ""}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="bulk-wo-crew" className="section-label block">
              Crew
            </label>
            <select
              id="bulk-wo-crew"
              value={crewChoice}
              onChange={(e) => setCrewChoice(e.target.value)}
              className="input"
            >
              <option value="__unchanged__">No change</option>
              <option value="__clear__">Clear crew</option>
              {crews.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="bulk-wo-priority" className="section-label block">
              Priority
            </label>
            <select
              id="bulk-wo-priority"
              value={priorityChoice}
              onChange={(e) => setPriorityChoice(e.target.value)}
              className="input"
            >
              <option value="__unchanged__">No change</option>
              {PRIORITIES.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="bulk-wo-status" className="section-label block">
              Transition status
            </label>
            <select
              id="bulk-wo-status"
              value={statusChoice}
              onChange={(e) => setStatusChoice(e.target.value)}
              className="input"
            >
              <option value="__unchanged__">No change</option>
              {STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {statusChoice !== "__unchanged__" && (
          <div>
            <label htmlFor="bulk-wo-note" className="section-label block">
              Transition note (optional)
            </label>
            <input
              id="bulk-wo-note"
              type="text"
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Reason for bulk transition…"
              className="input"
            />
          </div>
        )}

        {errorMessage && <Alert>{errorMessage}</Alert>}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={mutation.isPending}>
            {mutation.isPending ? "Updating…" : `Apply to ${woNumbers.length}`}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
