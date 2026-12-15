import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Modal } from "../../components/Modal";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { interpolate, safeEvaluate } from "../../lib/expr";
import {
  getRoutePrefetchedAt,
  prefetchWorkOrderRoute,
  type RoutePrefetchProgress,
} from "../../lib/offline";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useDebouncedValue } from "../../lib/useDebouncedValue";
import { useAssetClasses, useAssets } from "../assets/hooks";
import { TaskFormRenderer } from "../tasks/TaskFormRenderer";
import type { TaskDefinitionRead } from "../tasks/api";
import {
  addWoAssets,
  removeWoAsset,
  updateWoAsset,
  type WoAsset,
  type WorkOrderDetail,
} from "./api";

/** Most common asset class on this WO so the AssetPicker can default
 * its class filter to it - second/third stop adds don't make the
 * operator re-pick the same class every time. Returns undefined for
 * an empty WO so the picker stays "Any class". */
function mostCommonClassOf(assets: { class_code: string }[]): string | undefined {
  if (!assets.length) return undefined;
  const counts = new Map<string, number>();
  for (const a of assets) counts.set(a.class_code, (counts.get(a.class_code) ?? 0) + 1);
  let best: string | undefined;
  let bestN = 0;
  for (const [code, n] of counts) {
    if (n > bestN) {
      best = code;
      bestN = n;
    }
  }
  return best;
}

/** Render the first matching smart_comment for `taskData` against the
 * task definition. Returns null when nothing applies. Mirrors the
 * SmartCommentChips pick logic so the operator gets the same narrative
 * the chip strip would produce - without typing anything. */
function renderSmartComment(
  task: TaskDefinitionRead | undefined,
  taskData: Record<string, unknown>,
): string | null {
  if (!task?.smart_comments?.length) return null;
  for (const c of task.smart_comments) {
    if (!c?.id || !c?.text) continue;
    if (c.condition && !safeEvaluate(c.condition, taskData, false)) continue;
    return interpolate(c.text, taskData);
  }
  return null;
}

/**
 * Route view for a work order's assets.
 *
 * Daily WOs (hydrant flushing, valve exercising, manhole inspection)
 * carry many assets - sometimes 20+ per day. This panel renders them as
 * an ordered checklist with per-stop completion + a multi-select picker
 * for adding more.
 *
 * Optimistic cache writes keep the UI snappy; the underlying mutations
 * patch through the React Query cache on success.
 */

export function RouteSection({
  wo,
  slug,
  task,
  readOnly = false,
  onAssetCompleted,
}: {
  wo: WorkOrderDetail;
  slug: string | undefined;
  /** Active task definition for the WO. When present, each stop renders
   * the task's `form` fields and the rendered smart_comment is passed
   * to the parent via onAssetCompleted so the comment composer can
   * surface ready-to-post text. */
  task?: TaskDefinitionRead;
  readOnly?: boolean;
  /** Called when the operator ticks an asset complete. The second arg
   * is the rendered smart-comment text (if the task definition + this
   * stop's task_data produced one) - null otherwise so the parent can
   * fall back to the bare UID chip. */
  onAssetCompleted?: (asset_uid: string, comment: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  // Completed stops disappear from the visible list by default - the
  // operator's mental model is "what's left to do." A toggle expands
  // them inline when needed (audit, mistake recovery).
  const [showCompleted, setShowCompleted] = useState(false);
  const [prefetchProgress, setPrefetchProgress] = useState<RoutePrefetchProgress | null>(null);
  const [prefetchedAt, setPrefetchedAt] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    void getRoutePrefetchedAt(wo.wo_number).then((ts) => {
      if (active) setPrefetchedAt(ts);
    });
    return () => {
      active = false;
    };
  }, [wo.wo_number]);

  async function handleDownloadOffline() {
    if (prefetchProgress) return;
    const uids = wo.assets.map((a) => a.asset_uid);
    setPrefetchProgress({ completed: 0, total: uids.length + 3, failed: 0 });
    try {
      const result = await prefetchWorkOrderRoute(wo.wo_number, uids, setPrefetchProgress);
      if (result.failed === 0) {
        setPrefetchedAt(result.cachedAt);
        showToast({
          tone: "success",
          message: `Route cached offline (${uids.length} asset${uids.length === 1 ? "" : "s"}).`,
        });
      } else if (result.failed < result.total) {
        setPrefetchedAt(result.cachedAt);
        showToast({
          tone: "info",
          message: `Route partially cached (${result.total - result.failed}/${result.total} items).`,
        });
      } else {
        showToast({
          tone: "danger",
          message: "Could not cache route for offline use: check connection.",
        });
      }
    } finally {
      setPrefetchProgress(null);
    }
  }

  const completed = wo.assets.filter((a) => a.completed_at).length;
  const total = wo.assets.length;
  const visibleAssets = showCompleted ? wo.assets : wo.assets.filter((a) => !a.completed_at);

  const invalidateRelated = () => {
    queryClient.invalidateQueries({ queryKey: ["work-orders"] });
    queryClient.invalidateQueries({ queryKey: ["map-overlays"] });
    queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };

  const update = useMutation({
    mutationFn: (vars: { uid: string; patch: Parameters<typeof updateWoAsset>[2] }) =>
      updateWoAsset(wo.wo_number, vars.uid, vars.patch),
    onSuccess: (next) => {
      queryClient.setQueryData(["work-order", wo.wo_number], next);
      invalidateRelated();
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        showToast({ tone: "info", message: err.message });
      }
    },
  });
  const remove = useMutation({
    mutationFn: (uid: string) => removeWoAsset(wo.wo_number, uid),
    onSuccess: (next) => {
      queryClient.setQueryData(["work-order", wo.wo_number], next);
      invalidateRelated();
      setRemoveTarget(null);
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        showToast({ tone: "info", message: err.message });
        setRemoveTarget(null);
        return;
      }
      setRemoveError(translateApiError(err));
    },
  });
  const add = useMutation({
    mutationFn: (uids: string[]) => addWoAssets(wo.wo_number, uids),
    onSuccess: (next) => {
      queryClient.setQueryData(["work-order", wo.wo_number], next);
      invalidateRelated();
      setPickerOpen(false);
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        showToast({ tone: "info", message: err.message });
        setPickerOpen(false);
      }
    },
  });

  return (
    <section className="rounded-md border border-slate-800 bg-slate-900 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="section-label-strong">
            Assets ({completed}/{total})
          </h2>
          {prefetchedAt !== null && (
            <span className="font-mono text-[10px] uppercase tracking-wider text-emerald-300">
              Offline ready ·{" "}
              {new Date(prefetchedAt).toLocaleTimeString(undefined, {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {wo.assets.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={prefetchProgress !== null}
              onClick={() => void handleDownloadOffline()}
            >
              {prefetchProgress
                ? `Caching ${prefetchProgress.completed}/${prefetchProgress.total}…`
                : prefetchedAt !== null
                  ? "Refresh offline cache"
                  : "Download route for offline"}
            </Button>
          )}
          <button
            type="button"
            onClick={() => setShowCompleted((v) => !v)}
            disabled={completed === 0}
            className="text-xs text-slate-400 hover:text-cyan-100 disabled:cursor-not-allowed disabled:text-slate-600 disabled:hover:text-slate-600"
          >
            {showCompleted ? "Hide completed" : `Show ${completed} completed`}
          </button>
          {!readOnly && <Button onClick={() => setPickerOpen(true)}>+ Add assets</Button>}
        </div>
      </div>

      {wo.assets.length === 0 ? (
        <p className="mt-3 text-sm text-slate-400">
          {readOnly ? (
            "No assets attached."
          ) : (
            <>
              No assets attached. Tap <em>Add assets</em> to build the route.
            </>
          )}
        </p>
      ) : visibleAssets.length === 0 ? (
        <p className="mt-3 text-sm text-emerald-400">All {total} stops complete. ✓</p>
      ) : (
        <ol className="mt-3 space-y-2">
          {visibleAssets.map((a) => (
            <RouteRow
              key={a.asset_uid}
              asset={a}
              slug={slug}
              task={task}
              readOnly={readOnly}
              onToggle={(complete) => {
                if (readOnly) return;
                update.mutate({ uid: a.asset_uid, patch: { mark_complete: complete } });
                if (complete) {
                  onAssetCompleted?.(a.asset_uid, renderSmartComment(task, a.task_data ?? {}));
                }
              }}
              onSaveTaskData={(taskData) =>
                update.mutateAsync({
                  uid: a.asset_uid,
                  patch: { task_data: taskData },
                })
              }
              onSaveCompletionNotes={(notes) =>
                update.mutateAsync({
                  uid: a.asset_uid,
                  patch: { completion_notes: notes || null },
                })
              }
              onRemove={() => {
                setRemoveError(null);
                setRemoveTarget(a.asset_uid);
              }}
            />
          ))}
        </ol>
      )}

      {pickerOpen && (
        <AssetPicker
          existingUids={new Set(wo.assets.map((a) => a.asset_uid))}
          defaultClass={mostCommonClassOf(wo.assets)}
          onClose={() => setPickerOpen(false)}
          onAdd={(uids) => add.mutate(uids)}
          isPending={add.isPending}
        />
      )}

      {removeTarget && (
        <ConfirmDialog
          title={`Remove ${removeTarget} from this WO?`}
          message="The asset stays in your inventory; only its association with this work order is removed."
          confirmLabel="Remove"
          errorMessage={removeError}
          busy={remove.isPending}
          onConfirm={() => remove.mutate(removeTarget)}
          onCancel={() => setRemoveTarget(null)}
        />
      )}
    </section>
  );
}

function RouteRow({
  asset,
  slug,
  task,
  readOnly,
  onToggle,
  onSaveTaskData,
  onSaveCompletionNotes,
  onRemove,
}: {
  asset: WoAsset;
  slug: string | undefined;
  task?: TaskDefinitionRead;
  readOnly: boolean;
  onToggle: (complete: boolean) => void;
  onSaveTaskData: (taskData: Record<string, unknown>) => Promise<unknown>;
  onSaveCompletionNotes: (notes: string) => Promise<unknown>;
  onRemove: () => void;
}) {
  const [notesOpen, setNotesOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, unknown>>(asset.task_data ?? {});
  const checked = !!asset.completed_at;
  const renderedComment = useMemo(
    () => renderSmartComment(task, asset.task_data ?? {}),
    [task, asset.task_data],
  );
  const hasFormFields = !!task?.form?.length;
  const encSlug = encodeURIComponent(slug ?? "");

  return (
    <li
      className={`rounded-md border p-3 ${
        checked ? "border-emerald-500/40 bg-emerald-500/5" : "border-slate-800 bg-slate-950/60"
      }`}
    >
      <div className="flex items-start gap-3">
        <button
          type="button"
          onClick={() => onToggle(!checked)}
          disabled={readOnly}
          aria-pressed={checked}
          aria-label={checked ? `Mark ${asset.asset_uid} not done` : `Mark ${asset.asset_uid} done`}
          className={`inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded border transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
            checked
              ? "border-emerald-500 bg-emerald-500 text-slate-950 font-semibold"
              : "border-slate-600 bg-slate-900 text-slate-300 hover:border-slate-400"
          }`}
        >
          <span aria-hidden="true">{checked ? "✓" : ""}</span>
        </button>
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-sm">
              <span className="text-slate-400 mr-2">{asset.sequence ?? "—"}.</span>
              <Link
                to={`/${encSlug}/assets/${encodeURIComponent(asset.asset_uid)}`}
                className="font-mono text-slate-100 hover:text-cyan-100 hover:underline"
              >
                {asset.asset_uid}
              </Link>
              <span className="ml-2 text-xs text-slate-400">{asset.class_code}</span>
              {asset.role !== "affected" && (
                <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-400">
                  {asset.role}
                </span>
              )}
            </p>
            <div className="flex gap-2 text-xs">
              {(!readOnly || hasFormFields || asset.completion_notes) && (
                <button
                  type="button"
                  onClick={() => setNotesOpen((v) => !v)}
                  className="text-slate-400 hover:text-cyan-100"
                >
                  {notesOpen
                    ? "Hide"
                    : hasFormFields
                      ? Object.keys(asset.task_data ?? {}).length > 0
                        ? "Observations ✎"
                        : "+ Observations"
                      : asset.completion_notes
                        ? "Note ✎"
                        : "+ Note"}
                </button>
              )}
              {!readOnly && (
                <button
                  type="button"
                  onClick={onRemove}
                  className="text-slate-400 hover:text-rose-300"
                >
                  Remove
                </button>
              )}
            </div>
          </div>
          {asset.address_cached && (
            <p className="mt-0.5 text-xs text-slate-400">{asset.address_cached}</p>
          )}
          {!notesOpen && renderedComment && (
            <p className="mt-1 text-xs italic text-emerald-300">— {renderedComment}</p>
          )}
          {!notesOpen && !hasFormFields && asset.completion_notes && (
            <p className="mt-1 text-xs text-slate-300">{asset.completion_notes}</p>
          )}
          {notesOpen && hasFormFields && task && (
            <ObservationsPanel
              task={task}
              draft={draft}
              setDraft={setDraft}
              initial={asset.task_data ?? {}}
              readOnly={readOnly}
              onSave={onSaveTaskData}
              onClose={() => setNotesOpen(false)}
            />
          )}
          {notesOpen && !hasFormFields && (
            <FreeTextNote
              initial={asset.completion_notes ?? ""}
              readOnly={readOnly}
              onSave={async (notes) => {
                await onSaveCompletionNotes(notes);
                setNotesOpen(false);
              }}
              onCancel={() => setNotesOpen(false)}
            />
          )}
        </div>
      </div>
    </li>
  );
}

/** Per-stop observation panel with debounced autosave that awaits the
 * server response before showing "Saved" and keeps a stable callback ref. */
function ObservationsPanel({
  task,
  draft,
  setDraft,
  initial,
  readOnly,
  onSave,
  onClose,
}: {
  task: TaskDefinitionRead;
  draft: Record<string, unknown>;
  setDraft: (next: Record<string, unknown>) => void;
  initial: Record<string, unknown>;
  readOnly: boolean;
  onSave: (taskData: Record<string, unknown>) => Promise<unknown>;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "queued" | "error">("idle");
  const isFirst = useRef(true);
  const timer = useRef<number | null>(null);
  const fadeTimer = useRef<number | null>(null);
  const revRef = useRef(0);
  const mountedRef = useRef(true);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const draftKey = JSON.stringify(draft);
  const initialKey = JSON.stringify(initial);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timer.current !== null) window.clearTimeout(timer.current);
      if (fadeTimer.current !== null) window.clearTimeout(fadeTimer.current);
    };
  }, []);

  useEffect(() => {
    if (readOnly) return;
    if (isFirst.current) {
      isFirst.current = false;
      return;
    }
    if (draftKey === initialKey) return;
    const rev = ++revRef.current;
    setStatus("saving");
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      timer.current = null;
      try {
        await onSaveRef.current(draft);
        if (!mountedRef.current || rev !== revRef.current) return;
        setStatus("saved");
        if (fadeTimer.current !== null) window.clearTimeout(fadeTimer.current);
        fadeTimer.current = window.setTimeout(() => {
          if (mountedRef.current) setStatus("idle");
        }, 1500);
      } catch (err) {
        if (!mountedRef.current || rev !== revRef.current) return;
        if (isOfflineQueuedError(err)) {
          setStatus("queued");
        } else {
          setStatus("error");
        }
      }
    }, 800);
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
    // initialKey is intentionally excluded so server acks don't re-trigger autosave.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, readOnly]);

  return (
    <div className="mt-3 space-y-3 rounded border border-slate-800 bg-slate-950/40 p-3">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium uppercase tracking-wider text-slate-400">Observations</span>
        <span className="flex items-center gap-2">
          {status === "saving" && <span className="text-slate-400">Saving…</span>}
          {status === "saved" && <span className="text-emerald-300">Saved</span>}
          {status === "queued" && <span className="text-signal">Queued offline</span>}
          {status === "error" && <span className="text-rose-300">Save failed</span>}
          <Button variant="ghost" size="sm" onClick={onClose}>
            Done
          </Button>
        </span>
      </div>
      <TaskFormRenderer task={task} value={draft} onChange={setDraft} readOnly={readOnly} />
    </div>
  );
}

function FreeTextNote({
  initial,
  readOnly,
  onSave,
  onCancel,
}: {
  initial: string;
  readOnly: boolean;
  onSave: (notes: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  const [saving, setSaving] = useState(false);
  return (
    <div className="mt-2 flex gap-2">
      <input
        aria-label="Per-stop note"
        value={text}
        onChange={(e) => setText(e.target.value)}
        disabled={readOnly || saving}
        placeholder="Per-stop note"
        className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-sm text-slate-100 disabled:opacity-60"
      />
      <Button variant="ghost" size="sm" onClick={onCancel}>
        {readOnly ? "Close" : "Cancel"}
      </Button>
      {!readOnly && (
        <Button
          size="sm"
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            try {
              await onSave(text);
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? "Saving…" : "Save"}
        </Button>
      )}
    </div>
  );
}

function AssetPicker({
  existingUids,
  defaultClass,
  onClose,
  onAdd,
  isPending,
}: {
  existingUids: Set<string>;
  /** When the WO already has stops, default the class filter to the
   * most-common existing class so adding the second asset doesn't make
   * the operator re-pick it from scratch. */
  defaultClass?: string;
  onClose: () => void;
  onAdd: (uids: string[]) => void;
  isPending: boolean;
}) {
  const [q, setQ] = useState("");
  const debouncedQ = useDebouncedValue(q, 250);
  const [classCode, setClassCode] = useState(defaultClass ?? "");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const classesQuery = useAssetClasses();

  const assetsQuery = useAssets(
    { q: debouncedQ, class: classCode || undefined, page_size: 50 },
    debouncedQ.length >= 1 || !!classCode,
  );

  function togglePick(uid: string) {
    const next = new Set(picked);
    if (next.has(uid)) next.delete(uid);
    else next.add(uid);
    setPicked(next);
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Add assets to this WO"
      maxWidthClass="max-w-2xl"
      dismissible={!isPending}
    >
      <div className="flex max-h-[65vh] flex-col gap-3">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            aria-label="Search assets by UID or material"
            data-autofocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by UID, material…"
            className="flex-1 rounded border border-slate-700 bg-slate-950/60 px-3 py-1.5 text-sm text-slate-100"
          />
          <select
            aria-label="Filter by asset class"
            value={classCode}
            onChange={(e) => setClassCode(e.target.value)}
            className="rounded border border-slate-700 bg-slate-950/60 px-2 py-1.5 text-sm text-slate-100"
          >
            <option value="">Any class</option>
            {(classesQuery.data ?? []).map((cls) => (
              <option key={cls.code} value={cls.code}>
                {cls.code} · {cls.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex-1 overflow-y-auto py-1">
          {assetsQuery.isLoading && <p className="text-sm text-slate-400">Loading…</p>}
          {assetsQuery.data?.items.length === 0 && (
            <p className="text-sm text-slate-400">No matches.</p>
          )}
          <ul className="space-y-1">
            {(assetsQuery.data?.items ?? []).map((a) => {
              const already = existingUids.has(a.asset_uid);
              const isPicked = picked.has(a.asset_uid);
              return (
                <li key={a.asset_uid}>
                  <button
                    type="button"
                    aria-pressed={isPicked}
                    onClick={() => !already && togglePick(a.asset_uid)}
                    disabled={already}
                    className={`flex w-full items-baseline justify-between gap-3 rounded-md border px-3 py-2 text-left ${
                      already
                        ? "border-slate-800 bg-slate-900/40 text-slate-400"
                        : isPicked
                          ? "border-signal/40 bg-signal/15 text-slate-100"
                          : "border-slate-800 bg-slate-950/60 text-slate-200 hover:border-slate-700"
                    }`}
                  >
                    <span className="font-mono text-sm">
                      {isPicked && !already ? "✓ " : "  "}
                      {a.asset_uid}
                    </span>
                    <span className="text-xs text-slate-400">
                      {a.class_code}
                      {already && " · already on WO"}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-dashed border-slate-800 pt-3">
          <p className="text-xs text-slate-400">{picked.size} selected</p>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={picked.size === 0 || isPending}
              onClick={() => onAdd(Array.from(picked))}
            >
              {isPending ? "Adding…" : `Add ${picked.size}`}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
