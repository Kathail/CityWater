import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { StatusPill } from "../../components/StatusPill";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import {
  type CrewRead,
  type UserRead,
  createCrew,
  listAdminCrews,
  listUsers,
  replaceCrewMembers,
  updateCrew,
} from "./api";

export function AdminCrewsPage() {
  const qc = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [editingCrew, setEditingCrew] = useState<CrewRead | null>(null);
  const [rosterCrew, setRosterCrew] = useState<CrewRead | null>(null);
  const [showInactive, setShowInactive] = useState(true);

  const crewsQuery = useQuery({
    queryKey: ["admin", "crews", { includeInactive: showInactive }],
    queryFn: () => listAdminCrews(showInactive),
  });

  const usersQuery = useQuery({
    queryKey: ["admin", "users"],
    queryFn: listUsers,
  });

  const activeUsers = useMemo(
    () => (usersQuery.data?.items ?? []).filter((u) => u.is_active),
    [usersQuery.data],
  );

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["admin", "crews"] });
    qc.invalidateQueries({ queryKey: ["crews"] });
  };

  const toggleActive = useMutation({
    mutationFn: ({ id, is_active }: { id: number; is_active: boolean }) =>
      updateCrew(id, { is_active }),
    onSuccess: (crew) => {
      showToast({
        message: `Crew "${crew.name}" ${crew.is_active ? "reactivated" : "deactivated"}.`,
        tone: "info",
      });
      refresh();
    },
    onError: (err) => showToast({ message: translateApiError(err), tone: "danger" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="section-label">Operations Roster</p>
          <p className="mt-1 text-sm text-slate-300">
            Organize field technicians into dispatchable crews with designated crew leads.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
            />
            Show inactive
          </label>
          <Button onClick={() => setCreateOpen(true)}>+ Create crew</Button>
        </div>
      </div>

      {crewsQuery.isLoading && <LoadingState />}
      {crewsQuery.isError && (
        <ErrorState message="Failed to load crews." retry={() => crewsQuery.refetch()} />
      )}
      {crewsQuery.data && crewsQuery.data.length === 0 && (
        <EmptyState
          title="No crews yet"
          hint="Create your first field crew to assign work orders and track rosters."
          action={<Button onClick={() => setCreateOpen(true)}>+ Create crew</Button>}
        />
      )}
      {crewsQuery.data && crewsQuery.data.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-slate-800 bg-slate-900">
          <table className="w-full text-sm">
            <thead className="bg-slate-800/50 text-left text-xs uppercase text-slate-400">
              <tr>
                <th scope="col" className="px-3 py-2">
                  Crew
                </th>
                <th scope="col" className="px-3 py-2">
                  Lead
                </th>
                <th scope="col" className="px-3 py-2">
                  Members
                </th>
                <th scope="col" className="px-3 py-2">
                  Status
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {crewsQuery.data.map((crew) => (
                <tr key={crew.id} className="align-top hover:bg-slate-800/30">
                  <td className="px-3 py-2.5 font-medium text-slate-100">{crew.name}</td>
                  <td className="px-3 py-2.5 text-slate-300">
                    {crew.lead_user_name ?? <span className="text-slate-400">Unassigned</span>}
                  </td>
                  <td className="px-3 py-2.5">
                    {crew.members.length === 0 ? (
                      <span className="text-xs text-slate-400">No members</span>
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {crew.members.map((m) => (
                          <span
                            key={m.id}
                            className="inline-flex items-center rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-200"
                          >
                            {m.full_name}
                            {m.employee_number && (
                              <span className="ml-1 font-mono text-[10px] text-slate-400">
                                #{m.employee_number}
                              </span>
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <StatusPill tone={crew.is_active ? "success" : "muted"} dot>
                      {crew.is_active ? "Active" : "Inactive"}
                    </StatusPill>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right">
                    <div className="inline-flex flex-wrap justify-end gap-1.5">
                      <Button size="sm" variant="secondary" onClick={() => setRosterCrew(crew)}>
                        Members ({crew.members.length})
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditingCrew(crew)}>
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        variant={crew.is_active ? "danger" : "secondary"}
                        disabled={toggleActive.isPending}
                        onClick={() =>
                          toggleActive.mutate({ id: crew.id, is_active: !crew.is_active })
                        }
                      >
                        {crew.is_active ? "Deactivate" : "Reactivate"}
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
        <CrewFormModal
          users={activeUsers}
          onClose={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            refresh();
          }}
        />
      )}

      {editingCrew && (
        <CrewFormModal
          crew={editingCrew}
          users={activeUsers}
          onClose={() => setEditingCrew(null)}
          onSaved={() => {
            setEditingCrew(null);
            refresh();
          }}
        />
      )}

      {rosterCrew && (
        <CrewMembersModal
          crew={rosterCrew}
          users={usersQuery.data?.items ?? []}
          onClose={() => setRosterCrew(null)}
          onSaved={() => {
            setRosterCrew(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function CrewFormModal({
  crew,
  users,
  onClose,
  onSaved,
}: {
  crew?: CrewRead;
  users: UserRead[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEdit = Boolean(crew);
  const [name, setName] = useState(crew?.name ?? "");
  const [leadUserId, setLeadUserId] = useState<string>(
    crew?.lead_user_id ? String(crew.lead_user_id) : "",
  );
  const [selectedMembers, setSelectedMembers] = useState<number[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () => {
      const leadId = leadUserId ? Number.parseInt(leadUserId, 10) : null;
      if (crew) {
        return updateCrew(crew.id, { name: name.trim(), lead_user_id: leadId });
      }
      return createCrew({
        name: name.trim(),
        lead_user_id: leadId,
        member_user_ids: selectedMembers,
      });
    },
    onSuccess: (saved) => {
      showToast({
        message: `Crew "${saved.name}" ${isEdit ? "updated" : "created"}.`,
        tone: "success",
      });
      onSaved();
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  function toggleMember(uid: number) {
    setSelectedMembers((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid],
    );
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setErrorMessage("Crew name is required.");
      return;
    }
    setErrorMessage(null);
    mutation.mutate();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={isEdit ? `Edit crew · ${crew?.name}` : "Create crew"}
      eyebrow="Operations Roster"
      dismissible={!mutation.isPending}
    >
      <form onSubmit={onSubmit} className="space-y-4">
        <div>
          <label htmlFor="crew-name" className="section-label block">
            Crew name
          </label>
          <input
            id="crew-name"
            data-autofocus
            type="text"
            required
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Water Distribution A"
            className="input"
          />
        </div>

        <div>
          <label htmlFor="crew-lead" className="section-label block">
            Crew lead (optional)
          </label>
          <select
            id="crew-lead"
            value={leadUserId}
            onChange={(e) => setLeadUserId(e.target.value)}
            className="input"
          >
            <option value="">Unassigned</option>
            {users.map((u) => (
              <option key={u.id} value={String(u.id)}>
                {u.full_name}
                {u.employee_number ? ` (#${u.employee_number})` : ""}
              </option>
            ))}
          </select>
        </div>

        {!isEdit && users.length > 0 && (
          <fieldset className="space-y-1.5">
            <legend className="section-label">Initial members (optional)</legend>
            <div className="max-h-44 space-y-1 overflow-y-auto rounded border border-slate-800 bg-slate-950/60 p-2">
              {users.map((u) => (
                <label
                  key={u.id}
                  className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm text-slate-200 hover:bg-slate-800/60"
                >
                  <input
                    type="checkbox"
                    checked={selectedMembers.includes(u.id)}
                    onChange={() => toggleMember(u.id)}
                  />
                  <span className="flex-1 truncate">{u.full_name}</span>
                  {u.employee_number && (
                    <span className="font-mono text-xs text-slate-400">#{u.employee_number}</span>
                  )}
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {errorMessage && <Alert>{errorMessage}</Alert>}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={mutation.isPending}>
            {mutation.isPending ? "Saving…" : isEdit ? "Save changes" : "Create crew"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function CrewMembersModal({
  crew,
  users,
  onClose,
  onSaved,
}: {
  crew: CrewRead;
  users: UserRead[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [selected, setSelected] = useState<Set<number>>(
    () => new Set(crew.members.map((m) => m.id)),
  );
  const [filter, setFilter] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const visibleUsers = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return users.filter((u) => {
      if (!u.is_active && !selected.has(u.id)) return false;
      if (!q) return true;
      return (
        u.full_name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.employee_number ?? "").toLowerCase().includes(q)
      );
    });
  }, [users, filter, selected]);

  const mutation = useMutation({
    mutationFn: () => replaceCrewMembers(crew.id, Array.from(selected)),
    onSuccess: (updated) => {
      showToast({
        message: `Updated roster for "${updated.name}" (${updated.members.length} members).`,
        tone: "success",
      });
      onSaved();
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  function toggle(id: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Members · ${crew.name}`}
      eyebrow="Crew roster"
      dismissible={!mutation.isPending}
    >
      <div className="space-y-3">
        <div>
          <label htmlFor="crew-member-filter" className="section-label block">
            Filter users
          </label>
          <input
            id="crew-member-filter"
            data-autofocus
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Name, email, or employee #…"
            className="input"
          />
        </div>

        <p className="font-mono text-xs text-slate-400">{selected.size} selected</p>

        <div className="max-h-64 space-y-1 overflow-y-auto rounded border border-slate-800 bg-slate-950/60 p-2">
          {visibleUsers.length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-400">No matching users.</p>
          ) : (
            visibleUsers.map((u) => (
              <label
                key={u.id}
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm text-slate-200 hover:bg-slate-800/60"
              >
                <input type="checkbox" checked={selected.has(u.id)} onChange={() => toggle(u.id)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{u.full_name}</span>
                  <span className="block truncate text-xs text-slate-400">{u.email}</span>
                </span>
                {u.employee_number && (
                  <span className="font-mono text-xs text-slate-400">#{u.employee_number}</span>
                )}
              </label>
            ))
          )}
        </div>

        {errorMessage && <Alert>{errorMessage}</Alert>}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={mutation.isPending}
            onClick={() => {
              setErrorMessage(null);
              mutation.mutate();
            }}
          >
            {mutation.isPending ? "Saving…" : "Save roster"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
