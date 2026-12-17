import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { StatusPill } from "../../components/StatusPill";
import {
  bagHydrant,
  type HydrantBagResponse,
  type HydrantBagStatus,
  unbagHydrant,
} from "../../lib/oroApi";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";

interface Props {
  assetUid: string;
  bagged: boolean;
  bagStatus?: HydrantBagStatus | null;
  canEdit: boolean;
  onUpdated: (res: HydrantBagResponse) => void;
}

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return "Not recorded";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export function HydrantBagControl({ assetUid, bagged, bagStatus, canEdit, onUpdated }: Props) {
  const [showDetails, setShowDetails] = useState(false);
  const [reason, setReason] = useState("");
  const [fireContact, setFireContact] = useState("");
  const [fireRef, setFireRef] = useState("");
  const [error, setError] = useState<string | null>(null);

  const reasonId = useId();
  const contactId = useId();
  const refId = useId();

  const bagMutation = useMutation({
    mutationFn: () => {
      const nowIso = new Date().toISOString();
      return bagHydrant(assetUid, {
        reason: reason.trim() || "Out of service",
        fire_dept_notified: true,
        fire_dept_notified_at: nowIso,
        fire_dept_contact: fireContact.trim() || undefined,
        fire_dept_reference: fireRef.trim() || undefined,
      });
    },
    onSuccess: (res) => {
      setError(null);
      setShowDetails(false);
      setReason("");
      onUpdated(res);
      showToast({
        tone: "warning",
        message: `${assetUid} bagged out of service (Fire Dept notified).`,
        action: {
          label: "Undo",
          onClick: () => {
            void unbagHydrant(assetUid, {
              fire_dept_notified: true,
              fire_dept_return_notified_at: new Date().toISOString(),
              notes: "Undo hydrant bagging",
            })
              .then((reverted) => {
                onUpdated(reverted);
                showToast({
                  tone: "info",
                  message: `${assetUid} returned to service.`,
                });
              })
              .catch((err) => showToast({ tone: "danger", message: translateApiError(err) }));
          },
        },
      });
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        setError(null);
        setShowDetails(false);
        showToast({
          tone: "info",
          message: `${assetUid} status update saved offline: will sync when you reconnect.`,
        });
        return;
      }
      setError(translateApiError(err));
    },
  });

  const unbagMutation = useMutation({
    mutationFn: () =>
      unbagHydrant(assetUid, {
        fire_dept_notified: true,
        fire_dept_return_notified_at: new Date().toISOString(),
        fire_dept_contact: fireContact.trim() || undefined,
        fire_dept_reference: fireRef.trim() || undefined,
      }),
    onSuccess: (res) => {
      setError(null);
      setShowDetails(false);
      onUpdated(res);
      const prevReason = bagStatus?.reason || "Out of service";
      showToast({
        tone: "success",
        message: `${assetUid} returned to service (Fire Dept return logged).`,
        action: {
          label: "Undo",
          onClick: () => {
            void bagHydrant(assetUid, {
              reason: prevReason,
              fire_dept_notified: true,
              fire_dept_notified_at: new Date().toISOString(),
              notes: "Undo return to service",
            })
              .then((reverted) => {
                onUpdated(reverted);
                showToast({
                  tone: "info",
                  message: `${assetUid} re-bagged out of service.`,
                });
              })
              .catch((err) => showToast({ tone: "danger", message: translateApiError(err) }));
          },
        },
      });
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        setError(null);
        setShowDetails(false);
        showToast({
          tone: "info",
          message: `${assetUid} status update saved offline: will sync when you reconnect.`,
        });
        return;
      }
      setError(translateApiError(err));
    },
  });

  const busy = bagMutation.isPending || unbagMutation.isPending;

  return (
    <section
      aria-label="Hydrant out-of-service bagging control"
      className="space-y-2 rounded border border-slate-800 bg-slate-950/60 p-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="section-label">Hydrant Service</span>
        <StatusPill tone={bagged ? "danger" : "success"}>
          {bagged ? "Bagged · Out of Service" : "In Service"}
        </StatusPill>
      </div>

      {bagged && bagStatus && (
        <dl className="space-y-1 text-xs">
          {bagStatus.reason && (
            <div className="flex justify-between gap-2">
              <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                Reason
              </dt>
              <dd className="truncate text-right text-slate-200">{bagStatus.reason}</dd>
            </div>
          )}
          <div className="flex justify-between gap-2">
            <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
              Fire Dept Notified
            </dt>
            <dd className="font-mono text-[11px] text-amber-200">
              {formatTimestamp(bagStatus.fire_dept_notified_at)}
            </dd>
          </div>
          {bagStatus.fire_dept_reference && (
            <div className="flex justify-between gap-2">
              <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                FD Ref
              </dt>
              <dd className="font-mono text-[11px] text-slate-200">
                {bagStatus.fire_dept_reference}
              </dd>
            </div>
          )}
        </dl>
      )}

      {!bagged && bagStatus?.fire_dept_return_notified_at && (
        <p className="font-mono text-[10px] text-slate-400">
          Last Fire Dept return notice: {formatTimestamp(bagStatus.fire_dept_return_notified_at)}
        </p>
      )}

      {canEdit && (
        <div className="space-y-2 pt-1">
          {showDetails && (
            <div className="space-y-2 rounded border border-slate-800 bg-slate-900/70 p-2">
              {!bagged && (
                <div>
                  <label
                    htmlFor={reasonId}
                    className="block font-mono text-[10px] uppercase tracking-wider text-slate-400"
                  >
                    Reason
                  </label>
                  <input
                    id={reasonId}
                    type="text"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g. Frozen barrel, broken stem, main break"
                    className="input mt-0.5 text-xs"
                  />
                </div>
              )}
              <div className="grid grid-cols-2 gap-1.5">
                <div>
                  <label
                    htmlFor={contactId}
                    className="block font-mono text-[10px] uppercase tracking-wider text-slate-400"
                  >
                    FD Contact
                  </label>
                  <input
                    id={contactId}
                    type="text"
                    value={fireContact}
                    onChange={(e) => setFireContact(e.target.value)}
                    placeholder="Timmins Dispatch"
                    className="input mt-0.5 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor={refId}
                    className="block font-mono text-[10px] uppercase tracking-wider text-slate-400"
                  >
                    FD Reference
                  </label>
                  <input
                    id={refId}
                    type="text"
                    value={fireRef}
                    onChange={(e) => setFireRef(e.target.value)}
                    placeholder="Incident / Log #"
                    className="input mt-0.5 font-mono text-xs"
                  />
                </div>
              </div>
            </div>
          )}

          {error && <Alert>{error}</Alert>}

          <div className="flex items-center gap-1.5">
            {bagged ? (
              <Button
                size="sm"
                variant="secondary"
                className="flex-1"
                disabled={busy}
                onClick={() => unbagMutation.mutate()}
              >
                {unbagMutation.isPending ? "Returning…" : "Return to Service"}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="danger"
                className="flex-1"
                disabled={busy}
                onClick={() => bagMutation.mutate()}
              >
                {bagMutation.isPending ? "Bagging…" : "Bag Out of Service"}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={showDetails}
              onClick={() => setShowDetails((v) => !v)}
            >
              {showDetails ? "Hide" : "FD Info"}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
