import { useEffect, useState } from "react";
import { type QueueListener, drainQueue, queueCounts, subscribeQueue } from "../lib/offline/queue";
import { Button } from "./Button";

interface Props {
  onOpenConflicts: () => void;
}

export function OfflineBanner({ onOpenConflicts }: Props) {
  const [online, setOnline] = useState<boolean>(
    typeof navigator === "undefined" ? true : navigator.onLine,
  );
  const [counts, setCounts] = useState({ queued: 0, conflict: 0, failed: 0 });
  const [draining, setDraining] = useState(false);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    void queueCounts().then(setCounts);
    const listener: QueueListener = (c) => setCounts(c);
    const unsub = subscribeQueue(listener);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
      unsub();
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
