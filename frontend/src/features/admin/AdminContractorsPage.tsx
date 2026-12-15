import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Dash } from "../../components/Dash";
import { Modal } from "../../components/Modal";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { StatusPill } from "../../components/StatusPill";
import {
  CONTRACTOR_TRADES,
  type ContractorRead,
  createContractor,
  deleteContractor,
  formatTradeLabel,
  listContractors,
  updateContractor,
} from "../../lib/contractorsApi";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useDebouncedValue } from "../../lib/useDebouncedValue";
import { useAuth } from "../auth/useAuth";

export function AdminContractorsPage() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const hasRoles = Boolean(user?.roles && user.roles.length > 0);
  const canManage =
    !hasRoles || Boolean(user?.roles.some((r) => r.code === "admin" || r.code === "supervisor"));
  const canDelete = !hasRoles || Boolean(user?.roles.some((r) => r.code === "admin"));

  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 250);
  const [tradeFilter, setTradeFilter] = useState("");
  const [showInactive, setShowInactive] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<ContractorRead | null>(null);
  const [deleting, setDeleting] = useState<ContractorRead | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const searchId = useId();
  const tradeFilterId = useId();

  const contractorsQuery = useQuery({
    queryKey: [
      "admin",
      "contractors",
      {
        q: debouncedSearch.trim(),
        trade: tradeFilter,
        active: showInactive ? undefined : true,
      },
    ],
    queryFn: () =>
      listContractors({
        q: debouncedSearch.trim() || undefined,
        trade: tradeFilter || undefined,
        active: showInactive ? undefined : true,
      }),
    placeholderData: keepPreviousData,
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "contractors"] });
    void qc.invalidateQueries({ queryKey: ["contractors"] });
  };

  const toggleActive = useMutation({
    mutationFn: ({ id, is_active }: { id: number; is_active: boolean }) =>
      updateContractor(id, { is_active }),
    onSuccess: (saved) => {
      showToast({
        message: `Contractor "${saved.name}" ${saved.is_active ? "reactivated" : "deactivated"}.`,
        tone: "info",
      });
      refresh();
    },
    onError: (err) => showToast({ message: translateApiError(err), tone: "danger" }),
  });

  const remove = useMutation({
    mutationFn: (id: number) => deleteContractor(id),
    onSuccess: () => {
      showToast({
        message: deleting ? `Contractor "${deleting.name}" removed.` : "Contractor removed.",
        tone: "info",
      });
      setDeleting(null);
      setDeleteError(null);
      refresh();
    },
    onError: (err) => setDeleteError(translateApiError(err)),
  });

  const items = contractorsQuery.data?.items ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="section-label">External Vendors &amp; Restoration</p>
          <p className="mt-1 text-sm text-slate-300">
            Directory of local paving, hydrovac, CCTV/CIPP, excavation, and electrical contractors
            with standing POs. No contractor user seats required.
          </p>
        </div>
        {canManage && <Button onClick={() => setCreateOpen(true)}>+ Add contractor</Button>}
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-md border border-slate-800 bg-slate-900/60 p-3">
        <div className="min-w-[12rem] flex-1">
          <label htmlFor={searchId} className="section-label block">
            Search
          </label>
          <input
            id={searchId}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Name, contact, PO #, or contract ref…"
            className="input"
          />
        </div>

        <div className="w-full sm:w-52">
          <label htmlFor={tradeFilterId} className="section-label block">
            Trade
          </label>
          <select
            id={tradeFilterId}
            value={tradeFilter}
            onChange={(e) => setTradeFilter(e.target.value)}
            className="input"
          >
            <option value="">All trades</option>
            {CONTRACTOR_TRADES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>

        <label className="flex min-h-9 items-center gap-2 pb-1 text-xs text-slate-300">
          <input
            type="checkbox"
            checked={showInactive}
            onChange={(e) => setShowInactive(e.target.checked)}
          />
          Show inactive
        </label>
      </div>

      {contractorsQuery.isLoading && <LoadingState />}
      {contractorsQuery.isError && (
        <ErrorState
          message="Failed to load contractors."
          retry={() => contractorsQuery.refetch()}
        />
      )}

      {contractorsQuery.data && items.length === 0 && (
        <EmptyState
          title="No contractors found"
          hint={
            search || tradeFilter || !showInactive
              ? "Try clearing your filters or enabling inactive contractors."
              : "Add your first external contractor to track POs, work packets, and spring restorations."
          }
          action={
            canManage ? (
              <Button onClick={() => setCreateOpen(true)}>+ Add contractor</Button>
            ) : undefined
          }
        />
      )}

      {contractorsQuery.data && items.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-slate-800 bg-slate-900">
          <table className="w-full text-sm">
            <thead className="bg-slate-800/50 text-left text-xs uppercase text-slate-400">
              <tr>
                <th scope="col" className="px-3 py-2">
                  Contractor
                </th>
                <th scope="col" className="px-3 py-2">
                  Trade
                </th>
                <th scope="col" className="px-3 py-2">
                  Contact
                </th>
                <th scope="col" className="px-3 py-2">
                  Standing PO / Contract
                </th>
                <th scope="col" className="px-3 py-2">
                  Status
                </th>
                {canManage && (
                  <th scope="col" className="px-3 py-2 text-right">
                    Actions
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {items.map((c) => (
                <tr key={c.id} className="align-top hover:bg-slate-800/30">
                  <td className="px-3 py-2.5">
                    <div className="font-medium text-slate-100">{c.name}</div>
                    {c.notes && (
                      <p
                        className="mt-0.5 max-w-xs truncate text-xs text-slate-400"
                        title={c.notes}
                      >
                        {c.notes}
                      </p>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <StatusPill tone="neutral">{formatTradeLabel(c.trade)}</StatusPill>
                  </td>
                  <td className="px-3 py-2.5 text-slate-200">
                    {c.contact_name ? <div>{c.contact_name}</div> : <Dash />}
                    {(c.phone || c.email) && (
                      <div className="mt-0.5 space-y-0.5 text-xs text-slate-400">
                        {c.phone && <div className="font-mono">{c.phone}</div>}
                        {c.email && <div>{c.email}</div>}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="font-mono text-xs text-slate-100">
                      {c.active_po_number ?? <Dash />}
                    </div>
                    {c.contract_ref && (
                      <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                        {c.contract_ref}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <StatusPill tone={c.is_active ? "success" : "muted"} dot>
                      {c.is_active ? "Active" : "Inactive"}
                    </StatusPill>
                  </td>
                  {canManage && (
                    <td className="whitespace-nowrap px-3 py-2.5 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-1.5">
                        <Button size="sm" variant="ghost" onClick={() => setEditing(c)}>
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant={c.is_active ? "secondary" : "secondary"}
                          disabled={toggleActive.isPending}
                          onClick={() => toggleActive.mutate({ id: c.id, is_active: !c.is_active })}
                        >
                          {c.is_active ? "Deactivate" : "Reactivate"}
                        </Button>
                        {canDelete && (
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => {
                              setDeleteError(null);
                              setDeleting(c);
                            }}
                          >
                            Delete
                          </Button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {createOpen && (
        <ContractorFormModal
          onClose={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            refresh();
          }}
        />
      )}

      {editing && (
        <ContractorFormModal
          contractor={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title={`Remove "${deleting.name}"?`}
          message="This soft-deletes the contractor from active selection lists. Existing work orders and spend reports retain their historical reference."
          confirmLabel="Remove contractor"
          busy={remove.isPending}
          errorMessage={deleteError}
          onConfirm={() => remove.mutate(deleting.id)}
          onCancel={() => {
            setDeleting(null);
            setDeleteError(null);
          }}
        />
      )}
    </div>
  );
}

function ContractorFormModal({
  contractor,
  onClose,
  onSaved,
}: {
  contractor?: ContractorRead;
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEdit = Boolean(contractor);
  const [name, setName] = useState(contractor?.name ?? "");
  const [trade, setTrade] = useState(contractor?.trade ?? "paving");
  const [contactName, setContactName] = useState(contractor?.contact_name ?? "");
  const [phone, setPhone] = useState(contractor?.phone ?? "");
  const [email, setEmail] = useState(contractor?.email ?? "");
  const [activePo, setActivePo] = useState(contractor?.active_po_number ?? "");
  const [contractRef, setContractRef] = useState(contractor?.contract_ref ?? "");
  const [notes, setNotes] = useState(contractor?.notes ?? "");
  const [isActive, setIsActive] = useState(contractor?.is_active ?? true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const ids = {
    name: useId(),
    trade: useId(),
    contact: useId(),
    phone: useId(),
    email: useId(),
    po: useId(),
    contract: useId(),
    notes: useId(),
  };

  const mutation = useMutation({
    mutationFn: () => {
      const payload = {
        name: name.trim(),
        trade: trade.trim(),
        contact_name: contactName.trim() || null,
        phone: phone.trim() || null,
        email: email.trim() || null,
        active_po_number: activePo.trim() || null,
        contract_ref: contractRef.trim() || null,
        notes: notes.trim() || null,
        is_active: isActive,
      };
      if (contractor) {
        return updateContractor(contractor.id, payload);
      }
      return createContractor(payload);
    },
    onSuccess: (saved) => {
      showToast({
        message: `Contractor "${saved.name}" ${isEdit ? "updated" : "added"}.`,
        tone: "success",
      });
      onSaved();
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setErrorMessage("Contractor name is required.");
      return;
    }
    if (!trade.trim()) {
      setErrorMessage("Trade is required.");
      return;
    }
    setErrorMessage(null);
    mutation.mutate();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={isEdit ? `Edit contractor · ${contractor?.name}` : "Add contractor"}
      eyebrow="External Vendors"
      maxWidthClass="max-w-xl"
      dismissible={!mutation.isPending}
    >
      <form onSubmit={onSubmit} className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={ids.name} className="section-label block">
              Company name
            </label>
            <input
              id={ids.name}
              data-autofocus
              type="text"
              required
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Northern Paving Ltd."
              className="input"
            />
          </div>

          <div>
            <label htmlFor={ids.trade} className="section-label block">
              Trade
            </label>
            <select
              id={ids.trade}
              value={trade}
              onChange={(e) => setTrade(e.target.value)}
              className="input"
            >
              {CONTRACTOR_TRADES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
              {!CONTRACTOR_TRADES.some((t) => t.value === trade) && trade && (
                <option value={trade}>{formatTradeLabel(trade)}</option>
              )}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor={ids.contact} className="section-label block">
              Contact name
            </label>
            <input
              id={ids.contact}
              type="text"
              maxLength={160}
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              placeholder="Dispatch / Foreman"
              className="input"
            />
          </div>
          <div>
            <label htmlFor={ids.phone} className="section-label block">
              Phone
            </label>
            <input
              id={ids.phone}
              type="tel"
              maxLength={40}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="705-555-0140"
              className="input font-mono"
            />
          </div>
          <div>
            <label htmlFor={ids.email} className="section-label block">
              Email
            </label>
            <input
              id={ids.email}
              type="email"
              maxLength={320}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="dispatch@vendor.ca"
              className="input"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={ids.po} className="section-label block">
              Active PO number
            </label>
            <input
              id={ids.po}
              type="text"
              maxLength={64}
              value={activePo}
              onChange={(e) => setActivePo(e.target.value)}
              placeholder="e.g. PO-2026-0412"
              className="input font-mono"
            />
          </div>
          <div>
            <label htmlFor={ids.contract} className="section-label block">
              Contract reference
            </label>
            <input
              id={ids.contract}
              type="text"
              maxLength={128}
              value={contractRef}
              onChange={(e) => setContractRef(e.target.value)}
              placeholder="e.g. RFP-2026-PAVING"
              className="input font-mono"
            />
          </div>
        </div>

        <div>
          <label htmlFor={ids.notes} className="section-label block">
            Notes
          </label>
          <textarea
            id={ids.notes}
            rows={2}
            maxLength={4000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Dispatch hours, emergency rates, insurance expiry…"
            className="input"
          />
        </div>

        <label className="flex items-center gap-2 text-sm text-slate-200">
          <input
            type="checkbox"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
          />
          <span>Active contractor (available for work order assignment)</span>
        </label>

        {errorMessage && <Alert>{errorMessage}</Alert>}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={mutation.isPending}>
            {mutation.isPending ? "Saving…" : isEdit ? "Save changes" : "Add contractor"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
