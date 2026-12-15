import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Panel } from "../../components/Panel";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import { formatDateTime } from "../../lib/format";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { type WorkOrderDetail, type WorkOrderLocateInfo, updateWorkOrderLocate } from "./api";

const PROVIDERS = ["Ontario One Call", "811", "Info-Excavation", "Other"];

function readLocate(attrs: Record<string, unknown> | undefined): WorkOrderLocateInfo {
  const raw = attrs?.locate;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      required: false,
      ticket_number: null,
      provider: null,
      status: "pending",
      requested_at: null,
      cleared_at: null,
      expires_at: null,
      notes: null,
    };
  }
  const obj = raw as Record<string, unknown>;
  const status =
    obj.status === "cleared" || obj.status === "expired" || obj.status === "pending"
      ? obj.status
      : "pending";
  return {
    required: Boolean(obj.required),
    ticket_number: typeof obj.ticket_number === "string" ? obj.ticket_number : null,
    provider: typeof obj.provider === "string" ? obj.provider : null,
    status,
    requested_at: typeof obj.requested_at === "string" ? obj.requested_at : null,
    cleared_at: typeof obj.cleared_at === "string" ? obj.cleared_at : null,
    expires_at: typeof obj.expires_at === "string" ? obj.expires_at : null,
    notes: typeof obj.notes === "string" ? obj.notes : null,
  };
}

function isExpired(expiresAt: string | null | undefined): boolean {
  if (!expiresAt) return false;
  const ts = Date.parse(expiresAt);
  return !Number.isNaN(ts) && ts < Date.now();
}

export function LocateClearancePanel({ wo, readOnly }: { wo: WorkOrderDetail; readOnly: boolean }) {
  const qc = useQueryClient();
  const locate = readLocate(wo.attrs);
  const [editing, setEditing] = useState(false);

  const [required, setRequired] = useState(locate.required);
  const [provider, setProvider] = useState(locate.provider ?? "Ontario One Call");
  const [ticketNumber, setTicketNumber] = useState(locate.ticket_number ?? "");
  const [status, setStatus] = useState<"pending" | "cleared" | "expired">(locate.status);
  const [expiresDate, setExpiresDate] = useState(
    locate.expires_at ? locate.expires_at.slice(0, 10) : "",
  );
  const [notes, setNotes] = useState(locate.notes ?? "");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const expiredByDate = locate.status === "cleared" && isExpired(locate.expires_at);
  const blocking = locate.required && (locate.status !== "cleared" || expiredByDate);

  const badge: { label: string; tone: PillTone } = !locate.required
    ? { label: "Not required", tone: "muted" }
    : expiredByDate || locate.status === "expired"
      ? { label: "Expired — dig blocked", tone: "danger" }
      : locate.status === "cleared"
        ? { label: "Cleared", tone: "success" }
        : { label: "Pending — dig blocked", tone: "warning" };

  const save = useMutation({
    mutationFn: () =>
      updateWorkOrderLocate(wo.wo_number, {
        required,
        provider: required ? provider : null,
        ticket_number: required ? ticketNumber.trim() || null : null,
        status: required ? status : "pending",
        expires_at: required && expiresDate ? `${expiresDate}T23:59:59Z` : null,
        notes: required ? notes.trim() || null : null,
      }),
    onSuccess: (updated) => {
      qc.setQueryData(["work-order", wo.wo_number], updated);
      qc.invalidateQueries({ queryKey: ["work-orders"] });
      setEditing(false);
      setErrorMessage(null);
      showToast({ tone: "success", message: "Locate clearance updated." });
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        showToast({ tone: "info", message: err.message });
        setEditing(false);
        return;
      }
      setErrorMessage(translateApiError(err));
    },
  });

  function openEdit() {
    setRequired(locate.required);
    setProvider(locate.provider ?? "Ontario One Call");
    setTicketNumber(locate.ticket_number ?? "");
    setStatus(locate.status);
    setExpiresDate(locate.expires_at ? locate.expires_at.slice(0, 10) : "");
    setNotes(locate.notes ?? "");
    setErrorMessage(null);
    setEditing(true);
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    save.mutate();
  }

  return (
    <Panel
      title="Utility Locates (811 / One Call)"
      trailing={
        <div className="flex items-center gap-2">
          <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
          {!readOnly && !editing && (
            <Button type="button" size="sm" variant="secondary" onClick={openEdit}>
              {locate.required ? "Update locate" : "Require locate"}
            </Button>
          )}
        </div>
      }
    >
      {blocking && !editing && (
        <div className="mb-3 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          Excavation gating active: this work order cannot transition to{" "}
          <span className="font-mono">in_progress</span> until utility locates are cleared and
          unexpired.
        </div>
      )}

      {!editing ? (
        locate.required ? (
          <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-slate-400">Provider</dt>
              <dd className="text-slate-100">{locate.provider ?? "811 / One Call"}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-400">Ticket #</dt>
              <dd className="font-mono text-slate-100">{locate.ticket_number ?? "Not logged"}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-400">Expires</dt>
              <dd className="text-slate-100">
                {locate.expires_at ? formatDateTime(locate.expires_at) : "—"}
              </dd>
            </div>
            {locate.notes && (
              <div className="sm:col-span-3">
                <dt className="text-xs text-slate-400">Clearance notes</dt>
                <dd className="text-xs text-slate-300">{locate.notes}</dd>
              </div>
            )}
          </dl>
        ) : (
          <p className="text-xs text-slate-400">
            No underground utility locate clearance required for this work order.
          </p>
        )
      ) : (
        <form onSubmit={handleSubmit} className="space-y-3 text-sm">
          <label className="flex items-center gap-2 text-slate-200">
            <input
              type="checkbox"
              checked={required}
              onChange={(e) => setRequired(e.target.checked)}
            />
            <span>Excavation requires 811 / One Call locate clearance before starting</span>
          </label>

          {required && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="text-xs text-slate-300">Locate provider</span>
                <select
                  value={provider}
                  onChange={(e) => setProvider(e.target.value)}
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
                >
                  {PROVIDERS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="text-xs text-slate-300">Locate ticket number</span>
                <input
                  type="text"
                  value={ticketNumber}
                  onChange={(e) => setTicketNumber(e.target.value)}
                  placeholder="e.g. ON1C-2026-00412"
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-sm text-slate-100"
                />
              </label>

              <label className="block">
                <span className="text-xs text-slate-300">Clearance status</span>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as "pending" | "cleared" | "expired")}
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
                >
                  <option value="pending">Pending (dig blocked)</option>
                  <option value="cleared">Cleared (OK to dig)</option>
                  <option value="expired">Expired (renewal required)</option>
                </select>
              </label>

              <label className="block">
                <span className="text-xs text-slate-300">Expiry date (optional)</span>
                <input
                  type="date"
                  value={expiresDate}
                  onChange={(e) => setExpiresDate(e.target.value)}
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
                />
              </label>

              <label className="block sm:col-span-2">
                <span className="text-xs text-slate-300">Notes</span>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Gas, hydro, telecom markings verified…"
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
                />
              </label>
            </div>
          )}

          {errorMessage && <Alert>{errorMessage}</Alert>}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Save locate status"}
            </Button>
          </div>
        </form>
      )}
    </Panel>
  );
}
