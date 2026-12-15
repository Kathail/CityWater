import { useId, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { ApiError, isOfflineQueuedError } from "../../lib/apiClient";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { listUsers, lookupUserByEmployeeNumber, type UserRead } from "../admin/api";
import { updateWorkOrder } from "./api";

/**
 * Crew-floor assignment widget. Renders the current assignee inline and
 * lets a supervisor type the operator's employee number to (re)assign
 * the WO without scrolling a 200-row dropdown.
 *
 * Lookup is exact-match against `User.employee_number`; if the typed
 * code resolves to zero or multiple users we surface the issue inline
 * rather than guessing - the dispatcher repeats the radio call instead
 * of mis-assigning a callout.
 *
 * Permission: admin/supervisor only. Hidden for tech (the field crew
 * receives assignments; they don't hand them out).
 */

interface Props {
  woNumber: string;
  assignedTo: number | null;
  assigneeFullName: string | null;
  assigneeEmployeeNumber: string | null;
  canAssign: boolean;
}

export function AssignByEmployeeNumber({
  woNumber,
  assignedTo,
  assigneeFullName,
  assigneeEmployeeNumber,
  canAssign,
}: Props) {
  const queryClient = useQueryClient();
  const listId = useId();
  const [pending, setPending] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const usersQuery = useQuery({
    queryKey: ["users"],
    queryFn: listUsers,
    enabled: canAssign,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const activeUsers: UserRead[] = (usersQuery.data?.items ?? []).filter((u) => u.is_active);

  const update = useMutation({
    mutationFn: (assigned_to: number | null) =>
      updateWorkOrder(woNumber, { assigned_to: assigned_to ?? null }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["work-order", woNumber] });
      queryClient.invalidateQueries({ queryKey: ["work-orders"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["operator-load"] });
      queryClient.invalidateQueries({ queryKey: ["daily-assignments"] });
      setPending("");
      setErrorMessage(null);
    },
    onError: (e: Error) => {
      if (isOfflineQueuedError(e)) {
        showToast({ tone: "info", message: e.message });
        setPending("");
        setErrorMessage(null);
        return;
      }
      setErrorMessage(translateApiError(e));
    },
  });

  function formatOption(u: UserRead): string {
    return u.employee_number ? `${u.full_name} (#${u.employee_number})` : u.full_name;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const raw = pending.trim();
    if (!raw) return;
    setErrorMessage(null);

    // 1. Check loaded tenant users by formatted option, full_name, or employee_number.
    const normalized = raw.replace(/^#/, "").toLowerCase();
    const localMatches = activeUsers.filter(
      (u) =>
        formatOption(u).toLowerCase() === raw.toLowerCase() ||
        u.full_name.toLowerCase() === raw.toLowerCase() ||
        (u.employee_number && u.employee_number.toLowerCase() === normalized),
    );
    if (localMatches.length === 1) {
      update.mutate(localMatches[0].id);
      return;
    }
    if (localMatches.length > 1) {
      setErrorMessage(`"${raw}" matches multiple operators. Pick by employee number.`);
      return;
    }

    // 2. Fallback to exact employee_number server lookup (works even if listUsers isn't permitted).
    const code = raw.replace(/^#/, "");
    setBusy(true);
    try {
      const resp = await lookupUserByEmployeeNumber(code);
      if (resp.items.length === 0) {
        setErrorMessage(`No operator matching "${raw}".`);
        return;
      }
      if (resp.items.length > 1) {
        setErrorMessage(`Employee number ${code} matches multiple users.`);
        return;
      }
      const target = resp.items[0];
      if (!target.is_active) {
        setErrorMessage(`Operator ${target.full_name} (${code}) is inactive.`);
        return;
      }
      update.mutate(target.id);
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : (e as Error).message;
      setErrorMessage(msg);
    } finally {
      setBusy(false);
    }
  }

  if (!canAssign && assignedTo === null) return null;

  return (
    <section className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="section-label-strong">Assignee</h2>
        {assignedTo !== null ? (
          <div className="flex flex-wrap items-baseline gap-2 text-sm">
            <span className="text-slate-100">{assigneeFullName ?? "(unknown)"}</span>
            {assigneeEmployeeNumber && (
              <span className="font-mono text-[11px] uppercase tracking-wider text-slate-400">
                · #{assigneeEmployeeNumber}
              </span>
            )}
            {canAssign && (
              <button
                type="button"
                onClick={() => update.mutate(null)}
                disabled={update.isPending}
                className="ml-2 rounded border border-slate-700 px-2 py-0.5 text-[11px] uppercase tracking-wider text-slate-400 hover:border-slate-500 hover:text-slate-200"
              >
                Unassign
              </button>
            )}
          </div>
        ) : (
          <span className="text-sm text-slate-400">Unassigned</span>
        )}
        {canAssign && (
          <form onSubmit={onSubmit} className="ml-auto flex flex-wrap items-center gap-2">
            <label className="block">
              <span className="sr-only">Assign operator by name or employee number</span>
              <input
                list={activeUsers.length > 0 ? listId : undefined}
                value={pending}
                onChange={(e) => setPending(e.target.value)}
                placeholder="Name or #employee…"
                className="w-48 rounded border border-slate-700 bg-slate-950/40 px-2 py-1 text-sm"
              />
              {activeUsers.length > 0 && (
                <datalist id={listId}>
                  {activeUsers.map((u) => (
                    <option key={u.id} value={formatOption(u)} />
                  ))}
                </datalist>
              )}
            </label>
            <Button
              type="submit"
              size="sm"
              variant="ghost"
              disabled={!pending.trim() || busy || update.isPending}
            >
              {busy || update.isPending ? "Assigning…" : "Assign"}
            </Button>
          </form>
        )}
      </div>
      {errorMessage && <Alert className="mt-2">{errorMessage}</Alert>}
    </section>
  );
}
