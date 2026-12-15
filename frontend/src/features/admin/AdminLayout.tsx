import { NavLink, Outlet, useParams } from "react-router-dom";
import { useAuth } from "../auth/useAuth";

const TABS = [
  { to: "users", label: "Users" },
  { to: "invitations", label: "Invitations" },
  { to: "crews", label: "Crews" },
  { to: "contractors", label: "Contractors" },
  { to: "service-areas", label: "Service areas" },
  { to: "wo-templates", label: "WO templates" },
  { to: "asset-classes", label: "Asset classes" },
  { to: "task-definitions", label: "Tasks" },
  { to: "tenant", label: "Tenant" },
  { to: "audit-log", label: "Audit log" },
];

export function AdminLayout() {
  const { user } = useAuth();
  const { slug } = useParams<{ slug: string }>();

  const isAdmin = user?.roles.some((r) => r.code === "admin") ?? false;

  if (!user) return null;
  if (!isAdmin) {
    return (
      <div className="p-4 sm:p-8 text-slate-200">
        <h1 className="text-2xl font-semibold">Admin</h1>
        <p className="mt-2 text-sm">
          You need the <code className="rounded bg-slate-800 px-1">admin</code> role to access this
          section.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4 p-4 sm:p-8">
      <header>
        <h1 className="text-2xl font-semibold text-slate-100">Admin</h1>
        <p className="text-sm text-slate-400">
          Users, crews, service areas, templates, catalog configuration, tenant settings, and audit
          logs.
        </p>
      </header>
      <nav
        aria-label="Admin sections"
        className="flex gap-2 overflow-x-auto border-b border-slate-800"
      >
        {TABS.map((t) => (
          <NavLink
            key={t.to}
            to={`/${encodeURIComponent(slug ?? "")}/admin/${t.to}`}
            end={t.to !== "task-definitions"}
            className={({ isActive }) =>
              `whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors ${
                isActive
                  ? "border-signal text-slate-100"
                  : "border-transparent text-slate-400 hover:border-slate-700 hover:text-slate-100"
              }`
            }
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}
