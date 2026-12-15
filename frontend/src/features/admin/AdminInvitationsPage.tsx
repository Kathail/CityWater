import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ErrorState, LoadingState } from "../../components/States";
import { StatusPill as SharedStatusPill, type PillTone } from "../../components/StatusPill";
import { formatDateTime } from "../../lib/format";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import {
  type InvitationCreateInput,
  type InvitationCreateResponse,
  type InvitationRead,
  createInvitation,
  listInvitations,
  revokeInvitation,
} from "./api";

const ROLE_OPTIONS = [
  { code: "admin", label: "Administrator" },
  { code: "supervisor", label: "Supervisor" },
  { code: "tech", label: "Field tech" },
  { code: "intake", label: "Service intake" },
  { code: "readonly", label: "Read only" },
];

const inputClass =
  "mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-sm text-slate-100";

export function AdminInvitationsPage() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["admin", "invitations"],
    queryFn: listInvitations,
  });

  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [roles, setRoles] = useState<string[]>(["tech"]);
  const [days, setDays] = useState(7);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [created, setCreated] = useState<InvitationCreateResponse | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<InvitationRead | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const create = useMutation<InvitationCreateResponse, Error, InvitationCreateInput>({
    mutationFn: createInvitation,
    onSuccess: (resp) => {
      setCreated(resp);
      setEmail("");
      setFullName("");
      qc.invalidateQueries({ queryKey: ["admin", "invitations"] });
    },
    onError: (e) => setErrorMessage(translateApiError(e)),
  });

  const revoke = useMutation<InvitationRead, Error, number>({
    mutationFn: revokeInvitation,
    onSuccess: (inv) => {
      setRevokeTarget(null);
      setRevokeError(null);
      showToast({ message: `Revoked invitation for ${inv.email}.`, tone: "info" });
      qc.invalidateQueries({ queryKey: ["admin", "invitations"] });
    },
    onError: (e) => {
      const msg = translateApiError(e);
      setRevokeError(msg);
      showToast({ message: msg, tone: "danger" });
    },
  });

  function toggleRole(code: string) {
    setRoles((r) => (r.includes(code) ? r.filter((x) => x !== code) : [...r, code]));
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    create.mutate({
      email,
      full_name: fullName || undefined,
      role_codes: roles,
      expires_in_days: days,
    });
  }

  return (
    <div className="space-y-6">
      <section className="rounded-md border border-slate-800 bg-slate-900 p-4">
        <h2 className="text-lg font-medium text-slate-100">Invite a user</h2>
        <form onSubmit={onSubmit} className="mt-3 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          <label>
            Email
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={inputClass}
            />
          </label>
          <label>
            Full name (optional)
            <input
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className={inputClass}
            />
          </label>
          <div className="sm:col-span-2">
            <span className="text-slate-200">Roles</span>
            <div className="mt-1 flex flex-wrap gap-3">
              {ROLE_OPTIONS.map((r) => (
                <label key={r.code} className="flex items-center gap-1 text-xs">
                  <input
                    type="checkbox"
                    checked={roles.includes(r.code)}
                    onChange={() => toggleRole(r.code)}
                  />
                  {r.label}
                </label>
              ))}
            </div>
          </div>
          <label>
            Expires in (days)
            <input
              type="number"
              min={1}
              max={30}
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className={inputClass}
            />
          </label>
          <div className="flex justify-end sm:col-span-2">
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? "Inviting…" : "Send invitation"}
            </Button>
          </div>
        </form>
        {errorMessage && (
          <div className="mt-3">
            <Alert>{errorMessage}</Alert>
          </div>
        )}
        {created && (
          <div className="mt-4 rounded border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm">
            <p className="font-medium text-emerald-300">
              Invitation created for {created.invitation.email}.
            </p>
            <p className="mt-1 text-xs text-emerald-300">Send this link — it's only shown once:</p>
            <code className="mt-1 block break-all rounded bg-slate-950 p-2 text-xs text-slate-200">
              {created.accept_url}
            </code>
          </div>
        )}
      </section>

      {query.isLoading && <LoadingState />}
      {query.isError && (
        <ErrorState
          message="Failed to load invitations."
          retry={() => {
            void query.refetch();
          }}
        />
      )}

      {query.data && (
        <section className="overflow-x-auto rounded-md border border-slate-800 bg-slate-900">
          <table className="w-full text-sm">
            <thead className="bg-slate-800/50 text-left text-xs uppercase text-slate-400">
              <tr>
                <th scope="col" className="px-3 py-2">
                  Email
                </th>
                <th scope="col" className="px-3 py-2">
                  Roles
                </th>
                <th scope="col" className="px-3 py-2">
                  Status
                </th>
                <th scope="col" className="px-3 py-2">
                  Expires
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {query.data.items.map((inv) => (
                <tr key={inv.id}>
                  <td className="px-3 py-2">
                    <div>{inv.email}</div>
                    {inv.full_name && <div className="text-xs text-slate-400">{inv.full_name}</div>}
                  </td>
                  <td className="px-3 py-2">
                    {inv.role_codes.length === 0 ? (
                      <span className="text-xs text-slate-400">none</span>
                    ) : (
                      inv.role_codes.join(", ")
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <StatusPill inv={inv} />
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-400">
                    {formatDateTime(inv.expires_at)}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {inv.accepted_at === null && inv.revoked_at === null && (
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        onClick={() => {
                          setRevokeError(null);
                          setRevokeTarget(inv);
                        }}
                        disabled={revoke.isPending}
                      >
                        Revoke
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {query.data.items.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-6 text-center text-sm text-slate-400">
                    No invitations yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      )}

      {revokeTarget && (
        <ConfirmDialog
          title={`Revoke invitation for ${revokeTarget.email}?`}
          message="The invitation link will immediately stop working. You can send a fresh invitation later if needed."
          confirmLabel="Revoke invitation"
          errorMessage={revokeError}
          busy={revoke.isPending}
          onConfirm={() => revoke.mutate(revokeTarget.id)}
          onCancel={() => {
            setRevokeTarget(null);
            setRevokeError(null);
          }}
        />
      )}
    </div>
  );
}

function StatusPill({ inv }: { inv: InvitationRead }) {
  let tone: PillTone = "info";
  let label = "pending";
  if (inv.accepted_at) {
    tone = "success";
    label = "accepted";
  } else if (inv.revoked_at) {
    tone = "muted";
    label = "revoked";
  } else if (new Date(inv.expires_at) < new Date()) {
    tone = "warning";
    label = "expired";
  }
  return (
    <SharedStatusPill tone={tone} dot>
      {label}
    </SharedStatusPill>
  );
}
