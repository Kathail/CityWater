import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Modal } from "../../components/Modal";
import { ErrorState, LoadingState } from "../../components/States";
import { StatusPill } from "../../components/StatusPill";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import {
  type UserRead,
  createUser,
  deactivateUser,
  listUsers,
  reactivateUser,
  updateUser,
  updateUserRoles,
} from "./api";

const ROLE_OPTIONS = [
  { code: "admin", label: "Administrator" },
  { code: "supervisor", label: "Supervisor" },
  { code: "tech", label: "Field tech" },
  { code: "intake", label: "Service intake" },
  { code: "readonly", label: "Read only" },
];

export function AdminUsersPage() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ["admin", "users"], queryFn: listUsers });
  const [createOpen, setCreateOpen] = useState(false);

  const refreshUsers = () => {
    qc.invalidateQueries({ queryKey: ["admin", "users"] });
    qc.invalidateQueries({ queryKey: ["users"] });
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button onClick={() => setCreateOpen(true)}>+ Create user</Button>
      </div>
      {query.isLoading && <LoadingState />}
      {query.isError && (
        <ErrorState message="Failed to load users." retry={() => query.refetch()} />
      )}
      {query.data && (
        <div className="overflow-x-auto rounded-md border border-slate-800 bg-slate-900">
          <table className="w-full text-sm">
            <thead className="bg-slate-800/50 text-left text-xs uppercase text-slate-400">
              <tr>
                <th scope="col" className="px-3 py-2">
                  Name
                </th>
                <th scope="col" className="px-3 py-2">
                  Email
                </th>
                <th scope="col" className="px-3 py-2">
                  Emp #
                </th>
                <th scope="col" className="px-3 py-2">
                  Roles
                </th>
                <th scope="col" className="px-3 py-2">
                  Active
                </th>
                <th scope="col" className="px-3 py-2">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {query.data.items.map((u) => (
                <UserRow key={u.user_uid} user={u} onChanged={refreshUsers} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {createOpen && (
        <CreateUserDialog
          onClose={() => setCreateOpen(false)}
          onCreated={() => {
            setCreateOpen(false);
            refreshUsers();
          }}
        />
      )}
    </div>
  );
}

function UserRow({ user, onChanged }: { user: UserRead; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>(user.roles.map((r) => r.code));
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const saveRoles = useMutation<UserRead, Error>({
    mutationFn: () => updateUserRoles(user.user_uid, selected),
    onSuccess: () => {
      setEditing(false);
      onChanged();
    },
    onError: (e) => setErrorMessage(translateApiError(e)),
  });

  const deactivate = useMutation<UserRead, Error>({
    mutationFn: () => deactivateUser(user.user_uid),
    onSuccess: () => {
      setDeactivateOpen(false);
      onChanged();
    },
    onError: (e) => setDeactivateError(translateApiError(e)),
  });

  const reactivate = useMutation<UserRead, Error>({
    mutationFn: () => reactivateUser(user.user_uid),
    onSuccess: () => {
      setErrorMessage(null);
      onChanged();
    },
    onError: (e) => setErrorMessage(translateApiError(e)),
  });

  function toggle(code: string) {
    setSelected((s) => (s.includes(code) ? s.filter((x) => x !== code) : [...s, code]));
  }

  return (
    <>
      <tr className="align-top">
        <td className="px-3 py-2">
          <div className="text-slate-100">{user.full_name}</div>
          {user.title && <div className="text-xs text-slate-400">{user.title}</div>}
        </td>
        <td className="px-3 py-2 text-slate-300">{user.email}</td>
        <td className="px-3 py-2 font-mono text-xs text-slate-300">
          {user.employee_number ?? <span className="text-slate-400">—</span>}
        </td>
        <td className="px-3 py-2">
          {editing ? (
            <div className="flex flex-wrap gap-2">
              {ROLE_OPTIONS.map((r) => (
                <label key={r.code} className="flex items-center gap-1 text-xs">
                  <input
                    type="checkbox"
                    checked={selected.includes(r.code)}
                    onChange={() => toggle(r.code)}
                  />
                  {r.label}
                </label>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap gap-1">
              {user.roles.map((r) => (
                <StatusPill key={r.code} tone="muted">
                  {r.code}
                </StatusPill>
              ))}
              {user.roles.length === 0 && <span className="text-xs text-slate-400">none</span>}
            </div>
          )}
          {errorMessage && (
            <div className="mt-2">
              <Alert>{errorMessage}</Alert>
            </div>
          )}
        </td>
        <td className="px-3 py-2">
          {user.is_active ? (
            <StatusPill tone="success" dot>
              active
            </StatusPill>
          ) : (
            <StatusPill tone="muted">inactive</StatusPill>
          )}
        </td>
        <td className="px-3 py-2">
          {editing ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => saveRoles.mutate()} disabled={saveRoles.isPending}>
                Save
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setSelected(user.roles.map((r) => r.code));
                  setEditing(false);
                  setErrorMessage(null);
                }}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditProfileOpen(true)}>
                Edit
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
                Roles
              </Button>
              {user.is_active ? (
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    setDeactivateError(null);
                    setDeactivateOpen(true);
                  }}
                  disabled={deactivate.isPending}
                >
                  Deactivate
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setErrorMessage(null);
                    reactivate.mutate();
                  }}
                  disabled={reactivate.isPending}
                >
                  {reactivate.isPending ? "Reactivating…" : "Reactivate"}
                </Button>
              )}
            </div>
          )}
        </td>
      </tr>
      {editProfileOpen && (
        <EditUserDialog
          user={user}
          onClose={() => setEditProfileOpen(false)}
          onSaved={() => {
            setEditProfileOpen(false);
            onChanged();
          }}
        />
      )}
      {deactivateOpen && (
        <ConfirmDialog
          title={`Deactivate ${user.email}?`}
          message="They will lose access immediately. You can reactivate them later from the same page."
          confirmLabel="Deactivate user"
          errorMessage={deactivateError}
          busy={deactivate.isPending}
          onConfirm={() => deactivate.mutate()}
          onCancel={() => setDeactivateOpen(false)}
        />
      )}
    </>
  );
}

function EditUserDialog({
  user,
  onClose,
  onSaved,
}: {
  user: UserRead;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [fullName, setFullName] = useState(user.full_name);
  const [employeeNumber, setEmployeeNumber] = useState(user.employee_number ?? "");
  const [title, setTitle] = useState(user.title ?? "");
  const [phone, setPhone] = useState(user.phone ?? "");
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () =>
      updateUser(user.user_uid, {
        full_name: fullName.trim(),
        employee_number: employeeNumber.trim() || null,
        title: title.trim() || null,
        phone: phone.trim() || null,
      }),
    onSuccess: () => {
      showToast({ tone: "success", message: `Updated ${fullName.trim()}.` });
      onSaved();
    },
    onError: (err) => setErrMsg(translateApiError(err)),
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!fullName.trim()) return;
    setErrMsg(null);
    save.mutate();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit ${user.full_name}`}
      eyebrow={user.email}
      dismissible={!save.isPending}
    >
      <form onSubmit={onSubmit} className="space-y-3">
        <label className="block text-sm">
          <span className="text-slate-200">Full name</span>
          <input
            data-autofocus
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="input"
          />
        </label>
        <label className="block text-sm">
          <span className="text-slate-200">Employee #</span>
          <input
            value={employeeNumber}
            onChange={(e) => setEmployeeNumber(e.target.value)}
            maxLength={32}
            placeholder="e.g. 1437"
            className="input font-mono"
          />
        </label>
        <label className="block text-sm">
          <span className="text-slate-200">Title</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={64}
            placeholder="e.g. Field Tech II"
            className="input"
          />
        </label>
        <label className="block text-sm">
          <span className="text-slate-200">Phone</span>
          <input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            maxLength={32}
            className="input"
          />
        </label>
        {errMsg && <Alert>{errMsg}</Alert>}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!fullName.trim() || save.isPending}>
            {save.isPending ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function CreateUserDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [employeeNumber, setEmployeeNumber] = useState("");
  const [title, setTitle] = useState("");
  const [phone, setPhone] = useState("");
  const [roles, setRoles] = useState<string[]>(["tech"]);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      createUser({
        email: email.trim(),
        full_name: fullName.trim(),
        password,
        employee_number: employeeNumber.trim() || null,
        title: title.trim() || null,
        phone: phone.trim() || null,
        role_codes: roles,
      }),
    onSuccess: (u) => {
      showToast({ tone: "success", message: `Created user ${u.full_name}.` });
      onCreated();
    },
    onError: (err) => setErrMsg(translateApiError(err)),
  });

  function toggleRole(code: string) {
    setRoles((r) => (r.includes(code) ? r.filter((x) => x !== code) : [...r, code]));
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErrMsg(null);
    if (password.length < 12) {
      setErrMsg("Password must be at least 12 characters.");
      return;
    }
    create.mutate();
  }

  return (
    <Modal open onClose={onClose} title="Create user" dismissible={!create.isPending}>
      <form onSubmit={onSubmit} className="space-y-3">
        <label className="block text-sm">
          <span className="text-slate-200">Email</span>
          <input
            data-autofocus
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="input"
          />
        </label>
        <label className="block text-sm">
          <span className="text-slate-200">Full name</span>
          <input
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="input"
          />
        </label>
        <label className="block text-sm">
          <span className="text-slate-200">Initial password (min 12 chars)</span>
          <input
            type="password"
            required
            minLength={12}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="input"
          />
        </label>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="text-slate-200">Employee #</span>
            <input
              value={employeeNumber}
              onChange={(e) => setEmployeeNumber(e.target.value)}
              maxLength={32}
              className="input font-mono"
            />
          </label>
          <label className="block text-sm">
            <span className="text-slate-200">Phone</span>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              maxLength={32}
              className="input"
            />
          </label>
        </div>
        <label className="block text-sm">
          <span className="text-slate-200">Title</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={64}
            className="input"
          />
        </label>
        <div>
          <span className="text-sm text-slate-200">Roles</span>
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
        {errMsg && <Alert>{errMsg}</Alert>}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!email || !fullName || !password || create.isPending}>
            {create.isPending ? "Creating…" : "Create user"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
