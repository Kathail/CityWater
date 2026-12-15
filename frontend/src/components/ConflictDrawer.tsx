import { useEffect, useState } from "react";
import { apiJson } from "../lib/apiClient";
import { formatDateTime } from "../lib/format";
import {
  type QueuedMutation,
  discardMutation,
  listMutations,
  retryMutation,
  subscribeQueue,
} from "../lib/offline";
import { translateApiError } from "../lib/translateApiError";
import { Button } from "./Button";
import {
  type FieldDiffRow,
  computeFieldDiff,
  formatDiffValue,
  resolveLiveTarget,
} from "./conflictDiff";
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

function parseJsonObject(body: string | null): Record<string, unknown> | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as unknown;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

interface DiffState {
  loading: boolean;
  error: string | null;
  rows: FieldDiffRow[] | null;
}

interface Props {
  onClose: () => void;
}

export function ConflictDrawer({ onClose }: Props) {
  const [items, setItems] = useState<QueuedMutation[]>([]);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [diffs, setDiffs] = useState<Record<number, DiffState>>({});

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

  async function compareWithServer(m: QueuedMutation) {
    if (m.id === undefined) return;
    const target = resolveLiveTarget(m.method, m.url);
    const localPayload = parseJsonObject(m.body);
    if (!target || !localPayload) return;

    const mutationId = m.id;
    setDiffs((prev) => ({
      ...prev,
      [mutationId]: { loading: true, error: null, rows: null },
    }));
    try {
      const live = await apiJson<Record<string, unknown>>(target.url);
      let record: Record<string, unknown> = live;
      if (target.nestedAssetUid && Array.isArray(live.assets)) {
        const stop = (live.assets as Record<string, unknown>[]).find(
          (a) => a.asset_uid === target.nestedAssetUid,
        );
        if (stop) record = stop;
      }
      const rows = computeFieldDiff(record, localPayload);
      setDiffs((prev) => ({
        ...prev,
        [mutationId]: { loading: false, error: null, rows },
      }));
    } catch (err) {
      setDiffs((prev) => ({
        ...prev,
        [mutationId]: {
          loading: false,
          error: translateApiError(err),
          rows: null,
        },
      }));
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      variant="drawer"
      title="Sync conflicts"
      eyebrow="Offline queue"
      maxWidthClass="max-w-lg"
      zIndexClass="z-50"
    >
      <ul className="flex-1 divide-y divide-slate-800 overflow-y-auto">
        {items.length === 0 && (
          <li className="p-6 text-center text-sm text-slate-400">
            Nothing pending. You're caught up.
          </li>
        )}
        {items.map((m) => {
          const target = resolveLiveTarget(m.method, m.url);
          const localObj = parseJsonObject(m.body);
          const canCompare = Boolean(m.id !== undefined && target && localObj);
          const diff = m.id !== undefined ? diffs[m.id] : undefined;

          return (
            <li key={m.id} className="space-y-2 p-4 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-100">
                    {describeMutation(m)}
                  </p>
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
              {m.formEntries && m.formEntries.length > 0 && (
                <div className="rounded border border-slate-800 bg-slate-950/60 px-2.5 py-2 text-xs text-slate-300">
                  <p className="section-label mb-1">Queued attachment</p>
                  {m.formEntries.map((entry, idx) =>
                    entry.kind === "file" ? (
                      <p key={idx} className="font-mono text-[11px] text-slate-200">
                        {entry.filename} ({(entry.size / 1024).toFixed(1)} KB)
                      </p>
                    ) : (
                      <p key={idx} className="font-mono text-[11px] text-slate-400">
                        {entry.name}: {entry.value}
                      </p>
                    ),
                  )}
                </div>
              )}
              {diff && (
                <div className="rounded border border-slate-800 bg-slate-950/70 p-2.5 text-xs">
                  {diff.loading && <p className="text-slate-400">Loading live server state…</p>}
                  {diff.error && <p className="text-rose-300">Could not compare: {diff.error}</p>}
                  {diff.rows && (
                    <div className="overflow-x-auto">
                      <p className="section-label mb-1.5">Field comparison</p>
                      <table className="w-full text-left text-[11px]">
                        <thead className="border-b border-dashed border-slate-800 text-slate-400">
                          <tr>
                            <th scope="col" className="pb-1 pr-2 font-mono">
                              Field
                            </th>
                            <th scope="col" className="pb-1 pr-2">
                              Server (live)
                            </th>
                            <th scope="col" className="pb-1">
                              Your change
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {diff.rows.map((row) => (
                            <tr key={row.field} className={row.changed ? "bg-amber-500/5" : ""}>
                              <td className="py-1 pr-2 font-mono text-slate-300">{row.field}</td>
                              <td className="py-1 pr-2 font-mono text-slate-400 break-all">
                                {formatDiffValue(row.serverValue)}
                              </td>
                              <td
                                className={`py-1 font-mono break-all ${
                                  row.changed ? "text-signal" : "text-slate-400"
                                }`}
                              >
                                {formatDiffValue(row.localValue)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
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
              <div className="flex flex-wrap gap-2">
                {canCompare && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => void compareWithServer(m)}
                    disabled={diff?.loading}
                  >
                    {diff?.rows ? "Refresh diff" : "Compare with server"}
                  </Button>
                )}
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
          );
        })}
      </ul>
    </Modal>
  );
}
