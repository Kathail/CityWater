import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { ApiError } from "../../lib/apiClient";
import { clearSessionCaches, setActiveSessionOwner } from "../../lib/offline";
import { translateApiError } from "../../lib/translateApiError";
import { Alert } from "../../components/Alert";
import { Logo } from "../../components/Logo";
import { login } from "./api";
import { ME_QUERY_KEY } from "./useAuth";

/**
 * Auto-login landing page for the public "Try the demo" CTA.
 *
 * Posts the sandbox demo credentials with an AbortController timeout so
 * React StrictMode double-mounts and manual retries cancel cleanly without
 * stalling, then navigates into the demo tenant on success.
 */

const DEMO_LOGIN = {
  tenant_slug: "demo",
  email: "admin@demo.citywater.io",
  password: "DemoPassword123!",
};

type Step = "starting" | "posting" | "navigating" | "done";

type Phase =
  | { kind: "loading"; step: Step }
  | { kind: "stalled"; step: Step }
  | { kind: "error"; message: string }
  | { kind: "done" };

const STALL_MS = 8_000;
const TIMEOUT_MS = 12_000;

const STEP_LABEL: Record<Step, string> = {
  starting: "Initialising…",
  posting: "Authenticating…",
  navigating: "Loading your dashboard…",
  done: "Ready.",
};

export function DemoLoginPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<Phase>({ kind: "loading", step: "starting" });
  const [retryToken, setRetryToken] = useState(0);

  // Watchdog: if loading hasn't progressed in STALL_MS, switch to a
  // "stalled" phase that exposes manual recovery.
  useEffect(() => {
    if (phase.kind !== "loading") return;
    const t = window.setTimeout(() => {
      setPhase((p) => (p.kind === "loading" ? { kind: "stalled", step: p.step } : p));
    }, STALL_MS);
    return () => window.clearTimeout(t);
  }, [phase]);

  useEffect(() => {
    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, TIMEOUT_MS);

    (async () => {
      try {
        setPhase({ kind: "loading", step: "posting" });
        const data = await login(DEMO_LOGIN, controller.signal);
        if (controller.signal.aborted) return;

        setPhase({ kind: "loading", step: "navigating" });
        await clearSessionCaches();
        if (controller.signal.aborted) return;

        queryClient.clear();
        setActiveSessionOwner({ tenantSlug: data.tenant.slug, userId: data.user.id });
        queryClient.setQueryData(ME_QUERY_KEY, data);
        navigate(`/${encodeURIComponent(data.tenant.slug)}/`, { replace: true });
        setPhase({ kind: "done" });
      } catch (err) {
        if (controller.signal.aborted && !timedOut) return;
        const message = timedOut
          ? "Login request timed out. Please try again."
          : err instanceof ApiError && err.code === "bad_credentials"
            ? "The demo workspace is temporarily unavailable. Please try again later."
            : translateApiError(err);
        setPhase({ kind: "error", message });
      } finally {
        window.clearTimeout(timeoutId);
      }
    })();

    return () => {
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [navigate, queryClient, retryToken]);

  function retry() {
    setPhase({ kind: "loading", step: "starting" });
    setRetryToken((n) => n + 1);
  }

  // Force-reset the service worker + caches and reload — last-resort
  // recovery for visitors stuck on a stale SW.
  async function hardReset() {
    try {
      await clearSessionCaches();
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
    } catch {
      // Best-effort cleanup before reload.
    } finally {
      window.location.replace("/try-demo");
    }
  }

  const isLoading = phase.kind === "loading" || phase.kind === "stalled";
  const isStalled = phase.kind === "stalled";

  return (
    <main className="relative flex min-h-screen items-center justify-center bg-slate-950 px-4 py-12 text-slate-100">
      <div aria-hidden className="dot-grid-bg" />
      <div className="relative z-10 w-full max-w-md console-panel space-y-6 p-6 text-center sm:p-8">
        <div className="flex flex-col items-center gap-3 border-b border-dashed border-slate-800 pb-4">
          <Logo size={48} />
          <div>
            <p className="section-label-signal">CityWater · Demo</p>
            <h1 className="mt-1 text-xl font-semibold tracking-tight text-slate-100">
              {phase.kind === "error" ? "Couldn't load the demo" : "Loading the demo…"}
            </h1>
          </div>
        </div>

        {isLoading && (
          <div className="space-y-4">
            <p className="text-sm text-slate-400">
              Signing you into a sandbox tenant pre-loaded with 12 months of simulated work.
            </p>
            <div className="flex items-center justify-center gap-3">
              <div
                role="status"
                aria-label="Loading"
                className="h-6 w-6 animate-spin rounded-full border-2 border-slate-700 border-t-emerald-400"
              />
              <span className="text-xs uppercase tracking-wider text-slate-400">
                {STEP_LABEL[phase.step]}
              </span>
            </div>
            {isStalled && (
              <div className="space-y-3 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-left text-xs text-amber-100">
                <p>
                  This is taking longer than expected. The page may be running an outdated cached
                  version. Try:
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    onClick={retry}
                    className="flex-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 font-medium text-emerald-100 hover:bg-emerald-500/20"
                  >
                    Try again
                  </button>
                  <button
                    type="button"
                    onClick={() => void hardReset()}
                    className="flex-1 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 font-medium text-amber-100 hover:bg-amber-500/20"
                  >
                    Reset cache & reload
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {phase.kind === "error" && (
          <div className="space-y-3 text-left">
            <Alert>{phase.message}</Alert>
            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={retry}
                className="flex-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-sm font-medium text-emerald-100 transition-colors hover:border-emerald-400 hover:bg-emerald-500/20"
              >
                Try again
              </button>
              <Link
                to="/login"
                className="flex-1 rounded-md border border-slate-700 bg-slate-800/40 px-4 py-2 text-center text-sm font-medium text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-800"
              >
                Sign in instead
              </Link>
            </div>
          </div>
        )}

        <p className="text-xs text-slate-400">
          Questions?{" "}
          <a
            href="mailto:contact@citywater.ca"
            className="text-signal hover:text-cyan-100 hover:underline"
          >
            contact@citywater.ca
          </a>
        </p>
      </div>
    </main>
  );
}
