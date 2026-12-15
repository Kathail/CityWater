import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import type { TenantOut, UserOut } from "../features/auth/api";
import { reportNetworkSuccess } from "../lib/offline/networkStatus";

/**
 * Operations-console footer. Three zones in a single hairline-topped
 * row:
 *
 *   ┌──────────────────────────────────────────────────────────────────┐
 *   │ user · tenant · role     · privacy · terms ·  © 2026 CityWater   │
 *   │                                              env · sha · ●health │
 *   └──────────────────────────────────────────────────────────────────┘
 *
 * Mounted by TenantShell so every authenticated route gets it. The
 * health pulse polls `/healthz` every 30s and changes colour when the
 * backend stops responding — gives the operator a constant ambient
 * "is the system OK" signal without a dedicated page.
 */

interface Props {
  user: UserOut;
  tenant: TenantOut;
  fieldMode?: boolean;
}

interface Healthz {
  db: "ok" | "error";
  version: string;
  environment: string;
}

export function AppFooter({ user, tenant, fieldMode = false }: Props) {
  const health = useHealthz();
  const year = new Date().getFullYear();
  const role = user.roles[0]?.code ?? "user";

  return (
    <footer
      role="contentinfo"
      className={`border-t border-dashed border-slate-800 bg-slate-950/60 px-4 py-2 ${
        fieldMode ? "field-main-pad print:pb-2" : ""
      }`}
    >
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-baseline justify-between gap-x-6 gap-y-1 font-mono text-[11px] uppercase tracking-[0.18em]">
        {/* Left — operator context. */}
        <div className="flex items-baseline gap-2 text-slate-400">
          <span className="text-slate-200">{user.full_name}</span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span>/{tenant.slug}</span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span>{role}</span>
        </div>

        {/* Center — legal. Marketing site footer mirrors this. */}
        <div className="flex items-baseline gap-3 text-slate-400">
          <a
            href="https://citywater.ca/privacy"
            className="hover:text-signal"
            rel="noreferrer noopener"
            target="_blank"
          >
            Privacy
          </a>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <a
            href="https://citywater.ca/terms"
            className="hover:text-signal"
            rel="noreferrer noopener"
            target="_blank"
          >
            Terms
          </a>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span>© {year} CityWater</span>
        </div>

        {/* Right — build metadata + health pulse. */}
        <div className="flex items-baseline gap-2 text-slate-400">
          {health && (
            <>
              <span>{health.environment}</span>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span className="text-slate-300">{health.version}</span>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
            </>
          )}
          <HealthPulse status={health?.db ?? "loading"} />
        </div>
      </div>
    </footer>
  );
}

function HealthPulse({ status }: { status: "ok" | "error" | "loading" }) {
  const tone =
    status === "ok"
      ? "bg-signal text-signal"
      : status === "error"
        ? "bg-rose-500 text-rose-300"
        : "bg-slate-400 text-slate-400";
  const label = status === "ok" ? "Healthy" : status === "error" ? "Down" : "Probing";
  return (
    <span className="flex items-baseline gap-1.5">
      <span
        aria-hidden
        className={`inline-block h-1.5 w-1.5 animate-pulse-soft rounded-full ${tone.split(" ")[0]}`}
      />
      <span className={tone.split(" ")[1]}>{label}</span>
    </span>
  );
}

/**
 * Lightweight `/healthz` poller via TanStack Query. Polls every 30s only
 * while the tab is foregrounded (`refetchIntervalInBackground: false`) so
 * idle background tabs generate zero health traffic. Preserves last-known
 * build metadata and flips `db` to `"error"` if the backend stops responding.
 */
function useHealthz(): Healthz | null {
  const lastKnownRef = useRef<Healthz | null>(null);
  const query = useQuery<Healthz | null>({
    queryKey: ["healthz"],
    queryFn: async () => {
      try {
        // Same-origin via the SPA proxy. No credentials needed for /healthz.
        const r = await fetch("/healthz", { credentials: "omit" });
        reportNetworkSuccess();
        if (!r.ok) {
          return lastKnownRef.current ? { ...lastKnownRef.current, db: "error" } : null;
        }
        const j = (await r.json()) as Healthz;
        lastKnownRef.current = j;
        return j;
      } catch {
        return lastKnownRef.current ? { ...lastKnownRef.current, db: "error" } : null;
      }
    },
    staleTime: 25_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    retry: false,
  });
  return query.data ?? null;
}
