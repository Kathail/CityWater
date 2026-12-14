import { useEffect, useState } from "react";
import { formatDateTime } from "../lib/format";
import {
  type QueuedMutation,
  discardMutation,
  listMutations,
  retryMutation,
} from "../lib/offline";
import { Button } from "./Button";
import { Modal } from "./Modal";
import { StatusPill, type PillTone } from "./StatusPill";

const QUEUE_STATUS_TONE: Record<string, PillTone> = {
  conflict: "danger",
  failed: "warning",
  queued: "info",
};

interface Props {
  onClose: () => void;
}

export function ConflictDrawer({ onClose }: Props) {
  const [items, setItems] = useState<QueuedMutation[]>([]);
  const [busyId, setBusyId] = useState<number | null>(null);

  async function refresh() {
    const all = await listMutations();
    setItems(
      all.filter((m) => m.status === "conflict" || m.status === "failed" || m.status === "queued"),
    );
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function discard(id: number) {
    setBusyId(id);
    try {
      await discardMutation(id);
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function retry(id: number) {
    setBusyId(id);
    try {
      await retryMutation(id);
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      variant="drawer"
      title="Sync conflicts"
      eyebrow="Offline queue"
      maxWidthClass="max-w-md"
      zIndexClass="z-40"
    >
      <ul className="flex-1 divide-y divide-slate-800 overflow-y-auto">
        {items.length === 0 && (
          <li className="p-6 text-center text-sm text-slate-400">
            Nothing pending. You're caught up.
          </li>
        )}
        {items.map((m) => (
          <li key={m.id} className="space-y-2 p-4 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-mono text-xs text-slate-300">
                {m.method} {m.url}
              </span>
              <StatusPill tone={QUEUE_STATUS_TONE[m.status] ?? "neutral"}>{m.status}</StatusPill>
            </div>
            <p className="text-xs text-slate-400">
              Enqueued {formatDateTime(new Date(m.enqueuedAt).toISOString())} · attempts:{" "}
              {m.attempts}
            </p>
            {m.errorStatus && (
              <p className="text-xs text-rose-300">
                Server returned {m.errorStatus}
                {m.errorMessage ? `: ${m.errorMessage}` : ""}
              </p>
            )}
            <div className="flex gap-2">
              {m.id !== undefined && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => void retry(m.id!)}
                    disabled={busyId === m.id}
                  >
                    Retry
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    onClick={() => void discard(m.id!)}
                    disabled={busyId === m.id}
                  >
                    Discard
                  </Button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
