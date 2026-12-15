import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useDraggable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { Link } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { transitionWorkOrder, type WoStatus, type WorkOrderListItem } from "./api";
import { WO_TRANSITIONS } from "./tones";

const ACTIVE_COLUMNS: { id: WoStatus; label: string }[] = [
  { id: "draft", label: "Draft" },
  { id: "open", label: "Open" },
  { id: "assigned", label: "Assigned" },
  { id: "in_progress", label: "In progress" },
  { id: "on_hold", label: "On hold" },
];

const STATUS_LABEL: Record<WoStatus, string> = {
  draft: "Draft",
  open: "Open",
  assigned: "Assigned",
  in_progress: "In progress",
  on_hold: "On hold",
  completed: "Completed",
  cancelled: "Cancelled",
};

interface Props {
  items: WorkOrderListItem[];
  slug: string;
}

export function KanbanBoard({ items, slug }: Props) {
  const queryClient = useQueryClient();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Pointer for mouse/touch + Keyboard so drag & drop is reachable
  // without a pointer (Tab to a drag handle, Space to pick up, arrows
  // to move, Space again to drop). Each card also exposes a compact
  // status `<select>` as a WCAG 2.5.7 single-pointer alternative.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor),
  );

  const grouped = useMemo(() => {
    const m: Record<string, WorkOrderListItem[]> = {};
    for (const c of ACTIVE_COLUMNS) m[c.id] = [];
    for (const wo of items) {
      if (m[wo.status]) m[wo.status].push(wo);
    }
    return m;
  }, [items]);

  const transition = useMutation({
    mutationFn: ({ wo_number, to }: { wo_number: string; to: WoStatus }) =>
      transitionWorkOrder(wo_number, to),
    onSuccess: (_data, vars) => {
      setErrorMessage(null);
      queryClient.invalidateQueries({ queryKey: ["work-order", vars.wo_number] });
      queryClient.invalidateQueries({ queryKey: ["work-orders"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["map-overlays"] });
      queryClient.invalidateQueries({ queryKey: ["operator-load"] });
    },
    onError: (err: Error) => {
      if (isOfflineQueuedError(err)) {
        setErrorMessage(null);
        showToast({ tone: "info", message: err.message });
        return;
      }
      const msg = translateApiError(err);
      setErrorMessage(msg);
      showToast({ tone: "danger", message: msg });
    },
  });

  function onDragEnd(event: DragEndEvent) {
    const wo_number = String(event.active.id);
    const to = event.over?.id as WoStatus | undefined;
    if (!to) return;
    const current = items.find((i) => i.wo_number === wo_number);
    if (!current || current.status === to) return;
    transition.mutate({ wo_number, to });
  }

  return (
    <div className="space-y-3">
      {errorMessage && <Alert>{errorMessage}</Alert>}
      <DndContext sensors={sensors} onDragEnd={onDragEnd}>
        <div className="flex gap-3 overflow-x-auto pb-2">
          {ACTIVE_COLUMNS.map((col) => (
            <Column
              key={col.id}
              id={col.id}
              label={col.label}
              items={grouped[col.id] ?? []}
              slug={slug}
              onMove={(wo_number, to) => transition.mutate({ wo_number, to })}
              busy={transition.isPending}
            />
          ))}
        </div>
      </DndContext>
    </div>
  );
}

function Column({
  id,
  label,
  items,
  slug,
  onMove,
  busy,
}: {
  id: WoStatus;
  label: string;
  items: WorkOrderListItem[];
  slug: string;
  onMove: (woNumber: string, to: WoStatus) => void;
  busy: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <section
      ref={setNodeRef}
      aria-labelledby={`col-${id}-heading`}
      className={`flex flex-col w-72 shrink-0 rounded-md border transition-colors ${
        isOver ? "border-signal/40 bg-signal/5" : "border-slate-800 bg-slate-900"
      }`}
    >
      <header className="px-3 py-2 border-b border-dashed border-slate-800 flex items-center justify-between">
        <h2 id={`col-${id}-heading`} className="text-sm font-medium text-slate-200">
          {label}
        </h2>
        <span className="font-mono text-xs tabular-nums text-slate-400">{items.length}</span>
      </header>
      <ul className="flex-1 p-2 space-y-2 min-h-32">
        {items.map((wo) => (
          <Card key={wo.wo_number} wo={wo} slug={slug} onMove={onMove} busy={busy} />
        ))}
        {items.length === 0 && <li className="text-xs text-slate-400 text-center py-4">Empty</li>}
      </ul>
    </section>
  );
}

function Card({
  wo,
  slug,
  onMove,
  busy,
}: {
  wo: WorkOrderListItem;
  slug: string;
  onMove: (woNumber: string, to: WoStatus) => void;
  busy: boolean;
}) {
  const { setNodeRef, listeners, attributes, transform, isDragging } = useDraggable({
    id: wo.wo_number,
  });
  const style = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
    : undefined;
  const allowedTargets = (WO_TRANSITIONS[wo.status] ?? []).filter((s) => s !== "cancelled");
  return (
    <li
      ref={setNodeRef}
      style={style}
      className={`rounded border bg-slate-900 px-2.5 py-2 text-sm ${
        isDragging ? "opacity-50 border-signal/50" : "border-slate-800 hover:border-slate-700"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <Link
          to={`/${encodeURIComponent(slug)}/work-orders/${encodeURIComponent(wo.wo_number)}`}
          className="font-mono text-xs text-slate-300 hover:text-signal hover:underline"
        >
          {wo.wo_number}
        </Link>
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Drag work order ${wo.wo_number}`}
          title="Drag to move column"
          className="inline-flex min-h-7 min-w-7 shrink-0 cursor-grab items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100 active:cursor-grabbing"
        >
          <span aria-hidden="true" className="font-mono text-xs leading-none">
            ⋮⋮
          </span>
        </button>
      </div>
      <p className="mt-0.5 text-slate-100 line-clamp-2">{wo.title}</p>
      <div className="mt-1.5 flex items-center justify-between gap-2">
        <p className="text-xs text-slate-400">
          {wo.priority} · {wo.category}
        </p>
        {allowedTargets.length > 0 && (
          <select
            aria-label={`Move work order ${wo.wo_number} status`}
            value={wo.status}
            disabled={busy}
            onChange={(e) => {
              const next = e.target.value as WoStatus;
              if (next && next !== wo.status) onMove(wo.wo_number, next);
            }}
            className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[11px] text-slate-200"
          >
            <option value={wo.status}>{STATUS_LABEL[wo.status]}</option>
            {allowedTargets.map((st) => (
              <option key={st} value={st}>
                → {STATUS_LABEL[st]}
              </option>
            ))}
          </select>
        )}
      </div>
    </li>
  );
}
