import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import {
  addWoAssets,
  createWorkOrder,
  type WoCategory,
  type WoPriority,
  type WoType,
  type WorkOrderDetail,
} from "./api";
import { useTemplates } from "./hooks";

const CATEGORIES: WoCategory[] = [
  "main_break",
  "flushing",
  "valve_exercise",
  "cleaning",
  "inspection",
  "investigation",
  "repair",
  "install",
  "other",
];
const PRIORITIES: WoPriority[] = ["low", "normal", "high", "emergency"];
const TYPES: WoType[] = ["planned", "reactive"];

interface Props {
  onClose: () => void;
  /** Optional lon/lat coordinates pinned from the map context menu. */
  initialLocation?: [number, number] | null;
  /** Optional ordered asset UIDs selected spatially on the map to create a route WO. */
  routeAssetUids?: string[];
  /** Prefill the form (used when launched via deep-link from another page). */
  defaults?: {
    asset_uid?: string;
    title?: string;
    category?: WoCategory;
    priority?: WoPriority;
    type?: WoType;
    description?: string;
  };
}

export function CreateWorkOrderDialog({
  onClose,
  initialLocation,
  routeAssetUids,
  defaults,
}: Props) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { slug } = useParams<{ slug: string }>();
  const templatesQuery = useTemplates();
  const routeStops = Array.from(new Set((routeAssetUids ?? []).filter(Boolean)));
  const [form, setForm] = useState({
    title: defaults?.title ?? "",
    type: defaults?.type ?? ((routeStops.length > 1 ? "planned" : "reactive") as WoType),
    category: defaults?.category ?? ("other" as WoCategory),
    priority: defaults?.priority ?? ("normal" as WoPriority),
    description: defaults?.description ?? "",
    asset_uid: defaults?.asset_uid ?? routeStops[0] ?? "",
    due_by: "",
    scheduled_for: "",
    from_template_id: 0,
  });
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const create = useMutation<WorkOrderDetail, Error>({
    mutationFn: async () => {
      const wo = await createWorkOrder({
        title: form.title,
        type: form.type,
        category: form.category,
        priority: form.priority,
        description: form.description || undefined,
        asset_uid: form.asset_uid || undefined,
        location: initialLocation
          ? { type: "Point", coordinates: [initialLocation[0], initialLocation[1]] }
          : undefined,
        due_by: form.due_by ? new Date(form.due_by).toISOString() : undefined,
        scheduled_for: form.scheduled_for ? new Date(form.scheduled_for).toISOString() : undefined,
        from_template_id: form.from_template_id || undefined,
      });
      const extraStops = routeStops.filter((uid) => uid !== form.asset_uid);
      if (wo?.wo_number && extraStops.length > 0) {
        return addWoAssets(wo.wo_number, extraStops, "affected");
      }
      return wo;
    },
    onSuccess: (wo) => {
      queryClient.invalidateQueries({ queryKey: ["work-orders"] });
      queryClient.invalidateQueries({ queryKey: ["map-overlays"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["operator-load"] });
      if (wo?.wo_number) {
        navigate(
          `/${encodeURIComponent(slug ?? "")}/work-orders/${encodeURIComponent(wo.wo_number)}`,
        );
      } else {
        showToast({
          tone: "info",
          message: "Saved offline — work order will sync when you're back online.",
        });
        onClose();
      }
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        showToast({
          tone: "info",
          message: err.message || "Saved offline — work order will sync when you're back online.",
        });
        onClose();
        return;
      }
      setErrorMessage(translateApiError(err));
    },
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    create.mutate();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={
        routeStops.length > 1
          ? `New route work order (${routeStops.length} stops)`
          : "New work order"
      }
      eyebrow={slug ? `Tenant: ${slug}` : undefined}
      dismissible={!create.isPending}
    >
      <form onSubmit={onSubmit} className="space-y-3">
        {routeStops.length > 0 && (
          <div className="rounded border border-signal/30 bg-signal/5 px-3 py-2 text-xs">
            <p className="section-label-signal">Route stops ({routeStops.length})</p>
            <p className="mt-1 font-mono text-slate-200">
              {routeStops.slice(0, 6).join(", ")}
              {routeStops.length > 6 ? ` +${routeStops.length - 6} more` : ""}
            </p>
          </div>
        )}
        <label className="block">
          <span className="text-xs text-slate-300">
            Title{" "}
            <span className="text-rose-400" aria-hidden="true">
              *
            </span>
          </span>
          <input
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            required
            aria-required="true"
            className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
          />
        </label>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <label className="block">
            <span className="text-xs text-slate-300">Type</span>
            <select
              value={form.type}
              onChange={(e) => setForm({ ...form, type: e.target.value as WoType })}
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm bg-slate-900"
            >
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-xs text-slate-300">Category</span>
            <select
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value as WoCategory })}
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm bg-slate-900"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-xs text-slate-300">Priority</span>
            <select
              value={form.priority}
              onChange={(e) => setForm({ ...form, priority: e.target.value as WoPriority })}
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm bg-slate-900"
            >
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="block">
          <span className="text-xs text-slate-300">Asset UID (optional)</span>
          <input
            value={form.asset_uid}
            onChange={(e) => setForm({ ...form, asset_uid: e.target.value })}
            className="input"
          />
        </label>

        {initialLocation && (
          <div className="rounded border border-signal/30 bg-signal/5 px-3 py-1.5 font-mono text-xs text-slate-300">
            Pinned location: {initialLocation[0].toFixed(5)}, {initialLocation[1].toFixed(5)}
          </div>
        )}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs text-slate-300">Scheduled for (optional)</span>
            <input
              type="datetime-local"
              value={form.scheduled_for}
              onChange={(e) => setForm({ ...form, scheduled_for: e.target.value })}
              className="input"
            />
          </label>
          <label className="block">
            <span className="text-xs text-slate-300">Due by (optional)</span>
            <input
              type="datetime-local"
              value={form.due_by}
              onChange={(e) => setForm({ ...form, due_by: e.target.value })}
              className="input"
            />
          </label>
        </div>

        <label className="block">
          <span className="text-xs text-slate-300">From template (optional)</span>
          <select
            value={form.from_template_id}
            onChange={(e) => {
              const id = Number(e.target.value);
              const tpl = templatesQuery.data?.find((t) => t.id === id);
              // Picking a template pre-fills category, priority, title,
              // and description so the operator doesn't re-enter what
              // the template already specifies. We only overwrite empty
              // fields — anything the operator already typed stays.
              setForm((prev) => ({
                ...prev,
                from_template_id: id,
                category: tpl?.category ?? prev.category,
                priority: tpl?.default_priority ?? prev.priority,
                title: prev.title || tpl?.name || "",
                description: prev.description || tpl?.instructions || "",
              }));
            }}
            className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm bg-slate-900"
          >
            <option value={0}>None</option>
            {templatesQuery.data?.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="text-xs text-slate-300">Description</span>
          <textarea
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            rows={3}
            className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
          />
        </label>

        {errorMessage && <Alert>{errorMessage}</Alert>}

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!form.title || create.isPending}>
            {create.isPending ? "Creating…" : "Create"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
