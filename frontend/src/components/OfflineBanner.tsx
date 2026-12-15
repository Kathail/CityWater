import { useEffect, useState } from "react";
import {
  getNetworkReachable,
  probeConnectivity,
  reportNetworkSuccess,
  subscribeNetworkStatus,
} from "../lib/offline/networkStatus";
import { type QueueListener, drainQueue, queueCounts, subscribeQueue } from "../lib/offline/queue";
import { Button } from "./Button";

interface Props {
  onOpenConflicts: () => void;
}

export function OfflineBanner({ onOpenConflicts }: Props) {
  // Start from verified reachability (default true) rather than blindly trusting
  // `navigator.onLine`, which frequently reports false positives on Linux/VPN/proxy
  // browsers even when `/healthz` and `/api/v1/*` succeed.
  const [online, setOnline] = useState<boolean>(getNetworkReachable);
  const [counts, setCounts] = useState({ queued: 0, conflict: 0, failed: 0 });
  const [draining, setDraining] = useState(false);

  useEffect(() => {
    const unsubNetwork = subscribeNetworkStatus(setOnline);
    const onBrowserOnline = () => {
      reportNetworkSuccess();
    };
    const onBrowserOffline = () => {
      // Confirm real loss of backend reachability before displaying the offline banner.
      void probeConnectivity();
    };

    window.addEventListener("online", onBrowserOnline);
    window.addEventListener("offline", onBrowserOffline);

    // If the browser claims to be offline at mount, verify against `/healthz`
    // so genuine offline boots still surface the banner while healthy sessions
    // never flash a false red OFFLINE indicator.
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      void probeConnectivity();
    }

    void queueCounts().then(setCounts);
    const listener: QueueListener = (c) => setCounts(c);
    const unsubQueue = subscribeQueue(listener);
    return () => {
      window.removeEventListener("online", onBrowserOnline);
      window.removeEventListener("offline", onBrowserOffline);
      unsubNetwork();
      unsubQueue();
    };
  }, []);

  const total = counts.queued + counts.conflict + counts.failed;
  const visible = !online || total > 0;

  async function syncNow() {
    setDraining(true);
    try {
      await drainQueue();
      setCounts(await queueCounts());
    } finally {
      setDraining(false);
    }
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={
        visible
          ? `flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-4 py-2 text-sm ${
              online
                ? "border-amber-500/20 bg-amber-500/5 text-amber-200"
                : "border-rose-500/20 bg-rose-500/5 text-rose-200"
            }`
          : "sr-only"
      }
    >
      {visible && (
        <>
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className={`inline-block h-2 w-2 shrink-0 animate-pulse rounded-full ${
                online ? "bg-amber-400" : "bg-rose-400"
              }`}
            />
            <span className="font-mono text-[11px] uppercase tracking-[0.22em]">
              {online ? "Pending sync" : "Offline"}
              {counts.queued > 0 && ` · ${counts.queued} queued`}
              {counts.conflict > 0 &&
                ` · ${counts.conflict} conflict${counts.conflict === 1 ? "" : "s"}`}
              {counts.failed > 0 && ` · ${counts.failed} failed`}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {counts.conflict + counts.failed > 0 && (
              <Button type="button" size="sm" variant="ghost" onClick={onOpenConflicts}>
                Review
              </Button>
            )}
            {online && counts.queued > 0 && (
              <Button
                type="button"
                size="sm"
                variant="primary"
                onClick={syncNow}
                disabled={draining}
              >
                {draining ? "Syncing…" : "Sync now"}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
