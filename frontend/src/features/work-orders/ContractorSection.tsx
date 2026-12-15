import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Dash } from "../../components/Dash";
import { Modal } from "../../components/Modal";
import { Panel } from "../../components/Panel";
import { StatusPill } from "../../components/StatusPill";
import { isOfflineQueuedError } from "../../lib/apiClient";
import {
  contractorPacketPdfUrl,
  formatTradeLabel,
  listContractors,
  signOffWorkOrderContractor,
  spawnRestorationWorkOrder,
  updateWorkOrderContracting,
  type ContractorRead,
  type WorkOrderWithContracting,
} from "../../lib/contractorsApi";
import { formatDateTime } from "../../lib/format";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";

interface Props {
  wo: WorkOrderWithContracting;
  slug: string | undefined;
  /** Admin/supervisor on a mutable (non-closed) WO. */
  canManage: boolean;
  /** Admin/supervisor on a non-cancelled WO (restoration can be spawned after break closeout). */
  canSpawnRestoration: boolean;
}

const SURFACE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "asphalt", label: "Asphalt" },
  { value: "concrete_curb", label: "Concrete Curb" },
  { value: "sidewalk", label: "Sidewalk" },
  { value: "topsoil_sod", label: "Topsoil & Sod" },
  { value: "gravel", label: "Gravel Shoulder" },
];

function formatMoney(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (Number.isNaN(n)) return value;
  return `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function ContractorSection({ wo, slug, canManage, canSpawnRestoration }: Props) {
  const qc = useQueryClient();
  const encSlug = encodeURIComponent(slug ?? "");

  const hasSavedContractor = wo.contractor_id !== null && wo.contractor_id !== undefined;
  const [mode, setMode] = useState<"internal" | "contractor">(
    hasSavedContractor ? "contractor" : "internal",
  );
  const [contractorId, setContractorId] = useState<string>(
    hasSavedContractor ? String(wo.contractor_id) : "",
  );
  const [poNumber, setPoNumber] = useState(wo.po_number ?? "");
  const [quotedCost, setQuotedCost] = useState(wo.quoted_cost ?? "");
  const [invoicedCost, setInvoicedCost] = useState(wo.invoiced_cost ?? "");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [signOffOpen, setSignOffOpen] = useState(false);
  const [signOffInvoice, setSignOffInvoice] = useState(wo.invoiced_cost ?? wo.quoted_cost ?? "");
  const [signOffNote, setSignOffNote] = useState("");
  const [signOffError, setSignOffError] = useState<string | null>(null);

  const [restorationOpen, setRestorationOpen] = useState(false);
  const [spawnedWo, setSpawnedWo] = useState<WorkOrderWithContracting | null>(null);

  const ids = {
    contractor: useId(),
    po: useId(),
    quoted: useId(),
    invoiced: useId(),
    signOffInvoice: useId(),
    signOffNote: useId(),
  };

  useEffect(() => {
    const saved = wo.contractor_id !== null && wo.contractor_id !== undefined;
    setMode(saved ? "contractor" : "internal");
    setContractorId(saved ? String(wo.contractor_id) : "");
    setPoNumber(wo.po_number ?? "");
    setQuotedCost(wo.quoted_cost ?? "");
    setInvoicedCost(wo.invoiced_cost ?? "");
    setSignOffInvoice(wo.invoiced_cost ?? wo.quoted_cost ?? "");
  }, [wo.wo_number, wo.contractor_id, wo.po_number, wo.quoted_cost, wo.invoiced_cost]);

  const contractorsQuery = useQuery({
    queryKey: ["contractors", { active: true }],
    queryFn: () => listContractors({ active: true }),
    enabled: canManage || canSpawnRestoration,
    staleTime: 2 * 60 * 1000,
  });

  const contractors = contractorsQuery.data?.items ?? [];

  const saveContracting = useMutation({
    mutationFn: (payload: {
      contractor_id: number | null;
      po_number?: string | null;
      quoted_cost?: string | null;
      invoiced_cost?: string | null;
    }) => updateWorkOrderContracting(wo.wo_number, payload),
    onSuccess: (updated) => {
      qc.setQueryData(["work-order", wo.wo_number], updated);
      void qc.invalidateQueries({ queryKey: ["work-orders"] });
      void qc.invalidateQueries({ queryKey: ["reports"] });
      setErrorMessage(null);
      showToast({
        tone: "success",
        message:
          updated.contractor_id !== null && updated.contractor_id !== undefined
            ? "Contractor assignment updated."
            : "Switched work order back to Internal Crew.",
      });
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        showToast({ tone: "info", message: err.message });
        return;
      }
      setErrorMessage(translateApiError(err));
    },
  });

  const signOff = useMutation({
    mutationFn: () =>
      signOffWorkOrderContractor(wo.wo_number, {
        invoiced_cost: signOffInvoice.trim() ? signOffInvoice.trim() : null,
        note: signOffNote.trim() || null,
      }),
    onSuccess: (updated) => {
      qc.setQueryData(["work-order", wo.wo_number], updated);
      void qc.invalidateQueries({ queryKey: ["work-orders"] });
      void qc.invalidateQueries({ queryKey: ["reports"] });
      setSignOffOpen(false);
      setSignOffError(null);
      showToast({ tone: "success", message: "Contractor work signed off." });
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        showToast({ tone: "info", message: err.message });
        setSignOffOpen(false);
        return;
      }
      setSignOffError(translateApiError(err));
    },
  });

  function handleSelectContractor(nextId: string) {
    setContractorId(nextId);
    if (!poNumber.trim() && nextId) {
      const picked = contractors.find((c) => String(c.id) === nextId);
      if (picked?.active_po_number) {
        setPoNumber(picked.active_po_number);
      }
    }
  }

  function handleSaveContractor(e: FormEvent) {
    e.preventDefault();
    if (!contractorId) {
      setErrorMessage("Select a contractor before saving.");
      return;
    }
    setErrorMessage(null);
    saveContracting.mutate({
      contractor_id: Number.parseInt(contractorId, 10),
      po_number: poNumber.trim() || null,
      quoted_cost: quotedCost.trim() || null,
      invoiced_cost: invoicedCost.trim() || null,
    });
  }

  function handleSwitchToInternal() {
    setMode("internal");
    setErrorMessage(null);
    if (hasSavedContractor && canManage) {
      saveContracting.mutate({
        contractor_id: null,
        po_number: null,
        quoted_cost: null,
        invoiced_cost: null,
      });
    }
  }

  const showRestorationAction =
    canSpawnRestoration &&
    (wo.category === "main_break" || wo.category === "repair" || wo.status === "completed");
  const isClosedBreak = wo.category === "main_break" && wo.status === "completed";

  return (
    <Panel
      title="Execution & Contracting"
      trailing={
        <div className="flex flex-wrap items-center gap-2">
          {hasSavedContractor ? (
            <StatusPill tone="info" dot>
              Contracted
            </StatusPill>
          ) : (
            <StatusPill tone="neutral">Internal Crew</StatusPill>
          )}
          {wo.contractor_signed_off_at && (
            <StatusPill tone="success" dot>
              Signed off
            </StatusPill>
          )}
          {hasSavedContractor && (
            <a
              href={contractorPacketPdfUrl(wo.wo_number)}
              download
              className="btn-ghost btn-sm"
              aria-label={`Download contractor work packet PDF for ${wo.wo_number}`}
            >
              Contractor Packet PDF
            </a>
          )}
          {showRestorationAction && (
            <Button
              type="button"
              size="sm"
              variant={isClosedBreak ? "primary" : "secondary"}
              onClick={() => setRestorationOpen(true)}
            >
              Spawn Restoration WO
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        {canManage && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="group"
              aria-label="Execution mode"
              className="inline-flex rounded border border-slate-800 bg-slate-950/60 p-0.5"
            >
              <button
                type="button"
                aria-pressed={mode === "internal"}
                disabled={saveContracting.isPending}
                onClick={handleSwitchToInternal}
                className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  mode === "internal"
                    ? "bg-signal/15 text-signal ring-1 ring-signal/40"
                    : "text-slate-300 hover:text-slate-100"
                }`}
              >
                Internal Crew
              </button>
              <button
                type="button"
                aria-pressed={mode === "contractor"}
                disabled={saveContracting.isPending}
                onClick={() => {
                  setErrorMessage(null);
                  setMode("contractor");
                }}
                className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  mode === "contractor"
                    ? "bg-signal/15 text-signal ring-1 ring-signal/40"
                    : "text-slate-300 hover:text-slate-100"
                }`}
              >
                Contractor
              </button>
            </div>
            {mode === "internal" && (
              <p className="text-xs text-slate-400">
                Executed by municipal crew. Switch to Contractor to attach a vendor, PO, and spend.
              </p>
            )}
          </div>
        )}

        {mode === "contractor" && canManage && (
          <form onSubmit={handleSaveContractor} className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor={ids.contractor} className="section-label block">
                  Contractor
                </label>
                <select
                  id={ids.contractor}
                  value={contractorId}
                  onChange={(e) => handleSelectContractor(e.target.value)}
                  className="input"
                >
                  <option value="">Select contractor…</option>
                  {contractors.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      {c.name} ({formatTradeLabel(c.trade)})
                    </option>
                  ))}
                  {hasSavedContractor &&
                    !contractors.some((c) => c.id === wo.contractor_id) &&
                    wo.contractor_name && (
                      <option value={String(wo.contractor_id)}>{wo.contractor_name}</option>
                    )}
                </select>
              </div>

              <div>
                <label htmlFor={ids.po} className="section-label block">
                  PO number
                </label>
                <input
                  id={ids.po}
                  type="text"
                  maxLength={64}
                  value={poNumber}
                  onChange={(e) => setPoNumber(e.target.value)}
                  placeholder="e.g. PO-2026-0412"
                  className="input font-mono"
                />
              </div>

              <div>
                <label htmlFor={ids.quoted} className="section-label block">
                  Quoted cost ($)
                </label>
                <input
                  id={ids.quoted}
                  type="number"
                  min="0"
                  step="0.01"
                  value={quotedCost}
                  onChange={(e) => setQuotedCost(e.target.value)}
                  placeholder="0.00"
                  className="input font-mono"
                />
              </div>

              <div>
                <label htmlFor={ids.invoiced} className="section-label block">
                  Invoiced cost ($)
                </label>
                <input
                  id={ids.invoiced}
                  type="number"
                  min="0"
                  step="0.01"
                  value={invoicedCost}
                  onChange={(e) => setInvoicedCost(e.target.value)}
                  placeholder="0.00"
                  className="input font-mono"
                />
              </div>
            </div>

            {errorMessage && <Alert>{errorMessage}</Alert>}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-slate-800 pt-3">
              <div className="flex flex-wrap items-center gap-2">
                {hasSavedContractor && !wo.contractor_signed_off_at && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setSignOffError(null);
                      setSignOffInvoice(invoicedCost || quotedCost || "");
                      setSignOffOpen(true);
                    }}
                  >
                    Sign Off Contractor Work
                  </Button>
                )}
                {wo.contractor_signed_off_at && (
                  <span className="font-mono text-xs text-emerald-200">
                    Signed off {formatDateTime(wo.contractor_signed_off_at)}
                  </span>
                )}
              </div>
              <Button type="submit" size="sm" disabled={saveContracting.isPending}>
                {saveContracting.isPending ? "Saving…" : "Save contractor details"}
              </Button>
            </div>
          </form>
        )}

        {!canManage && hasSavedContractor && (
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-4">
            <div>
              <dt className="section-label">Contractor</dt>
              <dd className="mt-0.5 text-slate-100">
                {wo.contractor_name ?? `#${wo.contractor_id}`}
              </dd>
            </div>
            <div>
              <dt className="section-label">PO number</dt>
              <dd className="mt-0.5 font-mono text-slate-200">{wo.po_number ?? <Dash />}</dd>
            </div>
            <div>
              <dt className="section-label">Quoted</dt>
              <dd className="mt-0.5 font-mono text-slate-200">
                {formatMoney(wo.quoted_cost) ?? <Dash />}
              </dd>
            </div>
            <div>
              <dt className="section-label">Invoiced</dt>
              <dd className="mt-0.5 font-mono text-slate-200">
                {formatMoney(wo.invoiced_cost) ?? <Dash />}
              </dd>
            </div>
            {wo.contractor_signed_off_at && (
              <div className="sm:col-span-4">
                <dt className="section-label">Supervisor sign-off</dt>
                <dd className="mt-0.5 font-mono text-xs text-emerald-200">
                  Signed off {formatDateTime(wo.contractor_signed_off_at)}
                </dd>
              </div>
            )}
          </dl>
        )}

        {!canManage && !hasSavedContractor && (
          <p className="text-xs text-slate-400">Assigned to internal municipal crew.</p>
        )}

        {isClosedBreak && !spawnedWo && canSpawnRestoration && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-signal/30 bg-signal/5 px-3 py-2 text-xs text-slate-200">
            <span>
              Watermain break closed — schedule spring asphalt, curb, or sod restoration in one
              click.
            </span>
            <Button
              type="button"
              size="sm"
              variant="primary"
              onClick={() => setRestorationOpen(true)}
            >
              Spawn Restoration WO
            </Button>
          </div>
        )}

        {spawnedWo && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
            <span>
              Spawned restoration work order{" "}
              <span className="font-mono font-semibold">{spawnedWo.wo_number}</span> —{" "}
              {spawnedWo.title}
            </span>
            <Link
              to={`/${encSlug}/work-orders/${encodeURIComponent(spawnedWo.wo_number)}`}
              className="font-mono text-xs text-signal hover:underline"
            >
              Open {spawnedWo.wo_number} →
            </Link>
          </div>
        )}
      </div>

      {signOffOpen && (
        <Modal
          open
          onClose={() => setSignOffOpen(false)}
          title={`Sign off contractor · ${wo.wo_number}`}
          eyebrow="Supervisor sign-off"
          dismissible={!signOff.isPending}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setSignOffError(null);
              signOff.mutate();
            }}
            className="space-y-3"
          >
            <p className="text-sm text-slate-300">
              Confirm contracted work for{" "}
              <span className="font-medium text-slate-100">
                {wo.contractor_name ?? `Contractor #${wo.contractor_id}`}
              </span>{" "}
              is complete and verified for payment.
            </p>
            <div>
              <label htmlFor={ids.signOffInvoice} className="section-label block">
                Final invoiced cost ($)
              </label>
              <input
                id={ids.signOffInvoice}
                data-autofocus
                type="number"
                min="0"
                step="0.01"
                value={signOffInvoice}
                onChange={(e) => setSignOffInvoice(e.target.value)}
                placeholder="0.00"
                className="input font-mono"
              />
            </div>
            <div>
              <label htmlFor={ids.signOffNote} className="section-label block">
                Verification note (optional)
              </label>
              <textarea
                id={ids.signOffNote}
                rows={2}
                maxLength={500}
                value={signOffNote}
                onChange={(e) => setSignOffNote(e.target.value)}
                placeholder="Compaction, grade, and curb alignment inspected…"
                className="input"
              />
            </div>
            {signOffError && <Alert>{signOffError}</Alert>}
            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setSignOffOpen(false)}
                disabled={signOff.isPending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={signOff.isPending}>
                {signOff.isPending ? "Signing off…" : "Confirm sign-off"}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {restorationOpen && (
        <SpawnRestorationModal
          wo={wo}
          contractors={contractors}
          onClose={() => setRestorationOpen(false)}
          onSpawned={(created) => {
            setSpawnedWo(created);
            setRestorationOpen(false);
            void qc.invalidateQueries({ queryKey: ["work-orders"] });
            void qc.invalidateQueries({ queryKey: ["links"] });
          }}
        />
      )}
    </Panel>
  );
}

function SpawnRestorationModal({
  wo,
  contractors,
  onClose,
  onSpawned,
}: {
  wo: WorkOrderWithContracting;
  contractors: ContractorRead[];
  onClose: () => void;
  onSpawned: (created: WorkOrderWithContracting) => void;
}) {
  const [surfaceType, setSurfaceType] = useState("asphalt");
  const [dimensions, setDimensions] = useState("");
  const [contractorId, setContractorId] = useState("");
  const [poNumber, setPoNumber] = useState("");
  const [quotedCost, setQuotedCost] = useState("");
  const [scheduledDate, setScheduledDate] = useState("");
  const [notes, setNotes] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const ids = {
    dimensions: useId(),
    contractor: useId(),
    po: useId(),
    quoted: useId(),
    scheduled: useId(),
    notes: useId(),
  };

  const spawn = useMutation({
    mutationFn: () =>
      spawnRestorationWorkOrder(wo.wo_number, {
        surface_type: surfaceType,
        dimensions: dimensions.trim() || null,
        contractor_id: contractorId ? Number.parseInt(contractorId, 10) : null,
        po_number: poNumber.trim() || null,
        quoted_cost: quotedCost.trim() || null,
        scheduled_for: scheduledDate ? `${scheduledDate}T08:00:00Z` : null,
        notes: notes.trim() || null,
      }),
    onSuccess: (created) => {
      showToast({
        tone: "success",
        message: `Spawned restoration WO ${created.wo_number}.`,
      });
      onSpawned(created);
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  function handleContractorPick(nextId: string) {
    setContractorId(nextId);
    if (!poNumber.trim() && nextId) {
      const match = contractors.find((c) => String(c.id) === nextId);
      if (match?.active_po_number) setPoNumber(match.active_po_number);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Spawn Restoration WO · ${wo.wo_number}`}
      eyebrow="Spring Restoration"
      maxWidthClass="max-w-xl"
      dismissible={!spawn.isPending}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setErrorMessage(null);
          spawn.mutate();
        }}
        className="space-y-3"
      >
        <fieldset className="space-y-1.5">
          <legend className="section-label">Surface type</legend>
          <div className="flex flex-wrap gap-2">
            {SURFACE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={surfaceType === opt.value}
                onClick={() => setSurfaceType(opt.value)}
                className={`min-h-9 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  surfaceType === opt.value
                    ? "bg-signal/15 text-signal ring-1 ring-signal/40"
                    : "bg-slate-950/60 text-slate-300 ring-1 ring-slate-700 hover:bg-slate-800"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </fieldset>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={ids.dimensions} className="section-label block">
              Excavation cut size
            </label>
            <input
              id={ids.dimensions}
              data-autofocus
              type="text"
              maxLength={120}
              value={dimensions}
              onChange={(e) => setDimensions(e.target.value)}
              placeholder="e.g. 3m × 4m full-depth cut"
              className="input"
            />
          </div>

          <div>
            <label htmlFor={ids.scheduled} className="section-label block">
              Target restoration date
            </label>
            <input
              id={ids.scheduled}
              type="date"
              value={scheduledDate}
              onChange={(e) => setScheduledDate(e.target.value)}
              className="input"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label htmlFor={ids.contractor} className="section-label block">
              Paving / restoration contractor (optional)
            </label>
            <select
              id={ids.contractor}
              value={contractorId}
              onChange={(e) => handleContractorPick(e.target.value)}
              className="input"
            >
              <option value="">Assign later</option>
              {contractors.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name} ({formatTradeLabel(c.trade)})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={ids.po} className="section-label block">
              PO number
            </label>
            <input
              id={ids.po}
              type="text"
              maxLength={64}
              value={poNumber}
              onChange={(e) => setPoNumber(e.target.value)}
              placeholder="PO-2026-…"
              className="input font-mono"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={ids.quoted} className="section-label block">
              Quoted cost ($)
            </label>
            <input
              id={ids.quoted}
              type="number"
              min="0"
              step="0.01"
              value={quotedCost}
              onChange={(e) => setQuotedCost(e.target.value)}
              placeholder="0.00"
              className="input font-mono"
            />
          </div>
          <div>
            <label htmlFor={ids.notes} className="section-label block">
              Restoration notes
            </label>
            <input
              id={ids.notes}
              type="text"
              maxLength={2000}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Cold patch installed; pave in May…"
              className="input"
            />
          </div>
        </div>

        {errorMessage && <Alert>{errorMessage}</Alert>}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={spawn.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={spawn.isPending}>
            {spawn.isPending ? "Creating…" : "Create Restoration WO"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
