import { useEffect, useState } from "react";
import { formatDateTime } from "../lib/format";
import {
  type QueuedMutation,
  discardMutation,
  listMutations,
  retryMutation,
  subscribeQueue,
} from "../lib/offline";
import { Button } from "./Button";
import { Modal } from "./Modal";
import { StatusPill, type PillTone } from "./StatusPill";

const QUEUE_STATUS_TONE: Record<string, PillTone> = {
  conflict: "danger",
  failed: "warning",
  queued: "info",
  in_flight: "info",
};

const METHOD_VERB: Record<QueuedMutation["method"], string> = {
  POST: "Create",
  PATCH: "Update",
  PUT: "Update",
  DELETE: "Delete",
};

const RESOURCE_LABELS: Record<string, string> = {
  "work-orders": "work order",
  "service-requests": "service request",
  inspections: "inspection",
  assets: "asset",
  comments: "comment",
  links: "link",
  schedules: "schedule",
  "daily-assignments": "daily assignment",
};

function describeMutation(m: QueuedMutation): string {
  const verb = METHOD_VERB[m.method] ?? m.method;
  const pathname = m.url.split("?")[0];
  const segments = pathname
    .replace(/^\/api\/v1\//, "")
    .split("/")
    .filter(Boolean);
  const resource = segments[0];
  const label = (resource && RESOURCE_LABELS[resource]) || resource || "item";
  const targetId = segments[1] ? decodeURIComponent(segments[1]) : null;
  const sub = segments[2] ? decodeURIComponent(segments[2]) : null;

  if (targetId && sub) {
    return `${verb} ${label} ${targetId} (${sub})`;
  }
  if (targetId) {
    return `${verb} ${label} ${targetId}`;
  }
  return `${verb} ${label}`;
}

function formatPayloadPreview(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

interface Props {
  onClose: () => void;
}

export function ConflictDrawer({ onClose }: Props) {
  const [items, setItems] = useState<QueuedMutation[]>([]);
  const [busyId, setBusyId] = useState<number | null>(null);

  async function refresh() {
    const all = await listMutations();
    setItems(
      all.filter(
        (m) =>
          m.status === "conflict" ||
          m.status === "failed" ||
          m.status === "queued" ||
          m.status === "in_flight",
      ),
    );
  }

  useEffect(() => {
    let active = true;
    async function load() {
      const all = await listMutations();
      if (!active) return;
      setItems(
        all.filter(
          (m) =>
            m.status === "conflict" ||
            m.status === "failed" ||
            m.status === "queued" ||
            m.status === "in_flight",
        ),
      );
    }
    void load();
    const unsub = subscribeQueue(() => {
      void load();
    });
    return () => {
      active = false;
      unsub();
    };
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
      zIndexClass="z-50"
    >
      <ul className="flex-1 divide-y divide-slate-800 overflow-y-auto">
        {items.length === 0 && (
          <li className="p-6 text-center text-sm text-slate-400">
            Nothing pending. You're caught up.
          </li>
        )}
        {items.map((m) => (
          <li key={m.id} className="space-y-2 p-4 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-slate-100">{describeMutation(m)}</p>
                <p className="truncate font-mono text-[11px] text-slate-400">
                  {m.method} {m.url}
                </p>
              </div>
              <StatusPill tone={QUEUE_STATUS_TONE[m.status] ?? "neutral"}>{m.status}</StatusPill>
            </div>
            <p className="text-xs text-slate-400">
              Enqueued {formatDateTime(new Date(m.enqueuedAt).toISOString())} · attempts:{" "}
              {m.attempts}
            </p>
            {(m.errorStatus !== undefined || m.errorMessage) && (
              <p className="text-xs text-rose-300">
                {m.errorStatus !== undefined
                  ? `Server returned ${m.errorStatus}${m.errorMessage ? `: ${m.errorMessage}` : ""}`
                  : `Network error: ${m.errorMessage}`}
              </p>
            )}
            {m.body && (
              <details className="rounded border border-slate-800 bg-slate-950/60 text-xs">
                <summary className="cursor-pointer select-none px-2.5 py-1.5 text-slate-300 hover:text-slate-100">
                  Payload preview
                </summary>
                <pre className="max-h-40 overflow-auto border-t border-slate-800 p-2.5 font-mono text-[11px] text-slate-300 whitespace-pre-wrap break-all">
                  {formatPayloadPreview(m.body)}
                </pre>
              </details>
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
