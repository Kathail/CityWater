import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import { ApiError, apiJson, isOfflineQueuedError } from "../../lib/apiClient";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useAuth } from "../auth/useAuth";
import { useInspections } from "../inspections/hooks";
import { useServiceRequests } from "../service-requests/hooks";
import { useWorkOrders } from "../work-orders/hooks";
import { type LinkEntityType, type LinkKind, type LinkRead } from "./api";
import { useCreateLink, useDeleteLink, useLinks } from "./hooks";

const ENTITY_LABELS: Record<LinkEntityType, string> = {
  work_order: "Work order",
  inspection: "Inspection",
  service_request: "Service request",
};

const KIND_LABELS: Record<LinkKind, string> = {
  parent_of: "is parent of",
  related: "related to",
  caused_by: "caused by",
};

const KIND_TONE: Record<LinkKind, PillTone> = {
  parent_of: "neutral",
  related: "info",
  caused_by: "warning",
};

interface Props {
  /** The entity this section is rendered against. */
  entityType: LinkEntityType;
  entityId: number;
}

export function LinkedItems({ entityType, entityId }: Props) {
  const { user } = useAuth();
  const canEditLinks =
    user?.roles.some((r) => ["admin", "supervisor", "tech", "intake"].includes(r.code)) ?? false;
  const links = useLinks(entityType, entityId);
  const remove = useDeleteLink(entityType, entityId);
  const [adding, setAdding] = useState(false);
  const [unlinkTarget, setUnlinkTarget] = useState<{ id: number; label: string } | null>(null);
  const [unlinkError, setUnlinkError] = useState<string | null>(null);

  return (
    <section className="surface p-4">
      <div className="flex items-center justify-between">
        <h2 className="section-label">Linked items</h2>
        {canEditLinks && (
          <button
            type="button"
            onClick={() => setAdding((v) => !v)}
            className="text-xs text-signal hover:text-cyan-100 hover:underline"
          >
            {adding ? "Cancel" : "+ Link an item"}
          </button>
        )}
      </div>

      {canEditLinks && adding && (
        <AddLinkForm sourceType={entityType} sourceId={entityId} onDone={() => setAdding(false)} />
      )}

      {links.isError && <Alert className="mt-3">Failed to load linked items.</Alert>}

      <ul className="mt-3 divide-y divide-slate-800">
        {links.isLoading && <li className="py-3 text-sm text-slate-400">Loading…</li>}
        {links.data && links.data.items.length === 0 && (
          <li className="py-3 text-sm text-slate-400">No linked items yet.</li>
        )}
        {links.data?.items.map((link) => (
          <LinkRow
            key={link.id}
            link={link}
            self={{ type: entityType, id: entityId }}
            canUnlink={canEditLinks}
            onRequestRemove={(label) => {
              setUnlinkError(null);
              setUnlinkTarget({ id: link.id, label });
            }}
          />
        ))}
      </ul>

      {unlinkTarget && (
        <ConfirmDialog
          title={`Unlink ${unlinkTarget.label}?`}
          message="This removes the link between the two records. Neither record is deleted."
          confirmLabel="Unlink"
          errorMessage={unlinkError}
          busy={remove.isPending}
          onConfirm={() =>
            remove.mutate(unlinkTarget.id, {
              onSuccess: () => setUnlinkTarget(null),
              onError: (err) => {
                if (isOfflineQueuedError(err)) {
                  showToast({ tone: "info", message: err.message });
                  setUnlinkTarget(null);
                  return;
                }
                setUnlinkError(translateApiError(err));
              },
            })
          }
          onCancel={() => {
            setUnlinkTarget(null);
            setUnlinkError(null);
          }}
        />
      )}
    </section>
  );
}

function LinkRow({
  link,
  self,
  canUnlink,
  onRequestRemove,
}: {
  link: LinkRead;
  self: { type: LinkEntityType; id: number };
  canUnlink: boolean;
  onRequestRemove: (label: string) => void;
}) {
  const { slug } = useParams<{ slug: string }>();
  const encodedSlug = encodeURIComponent(slug ?? "");
  // Determine which side of the link is "the other" relative to `self`.
  const showingOther = link.source_type === self.type && link.source_id === self.id;
  const otherType = showingOther ? link.target_type : link.source_type;
  const otherRef = showingOther ? link.target_ref : link.source_ref;
  const directionLabel = showingOther
    ? KIND_LABELS[link.kind]
    : `${KIND_LABELS[link.kind]} (incoming)`;

  const path = otherRef
    ? otherType === "work_order"
      ? `/${encodedSlug}/work-orders/${encodeURIComponent(otherRef)}`
      : otherType === "service_request"
        ? `/${encodedSlug}/service-requests/${encodeURIComponent(otherRef)}`
        : `/${encodedSlug}/inspections/${encodeURIComponent(otherRef)}`
    : null;

  return (
    <li className="py-3 text-sm flex items-start justify-between gap-3">
      <div className="flex-1 min-w-0">
        <p className="text-xs text-slate-400">
          {ENTITY_LABELS[self.type]} {directionLabel}
        </p>
        <p className="mt-0.5 flex items-center gap-2">
          <StatusPill tone={KIND_TONE[link.kind]}>{ENTITY_LABELS[otherType]}</StatusPill>
          {path && otherRef ? (
            <Link
              to={path}
              className="font-mono text-slate-100 hover:text-cyan-100 hover:underline"
            >
              {otherRef}
            </Link>
          ) : (
            <span className="font-mono text-slate-400">{otherRef ?? "(deleted)"}</span>
          )}
        </p>
        {link.note && <p className="mt-1 text-xs text-slate-400">{link.note}</p>}
      </div>
      {canUnlink && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onRequestRemove(otherRef ?? ENTITY_LABELS[otherType])}
          title="Remove link"
        >
          Unlink
        </Button>
      )}
    </li>
  );
}

function AddLinkForm({
  sourceType,
  sourceId,
  onDone,
}: {
  sourceType: LinkEntityType;
  sourceId: number;
  onDone: () => void;
}) {
  const [targetType, setTargetType] = useState<LinkEntityType>(
    sourceType === "service_request" ? "work_order" : "service_request",
  );
  const [targetRef, setTargetRef] = useState("");
  const [kind, setKind] = useState<LinkKind>("related");
  const [note, setNote] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const create = useCreateLink(sourceType, sourceId);

  // Pull candidates only for the active targetType tab so opening the picker
  // fires 1 query instead of 3 simultaneous page_size=200 fetches.
  const wos = useWorkOrders({ page: 1, page_size: 200 }, targetType === "work_order");
  const srs = useServiceRequests({ page: 1, page_size: 200 }, targetType === "service_request");
  const ins = useInspections({ page: 1, page_size: 200 }, targetType === "inspection");

  async function lookupId(): Promise<number | null> {
    const ref = targetRef.trim();
    if (!ref) return null;
    const path =
      targetType === "work_order"
        ? `/api/v1/work-orders/${encodeURIComponent(ref)}`
        : targetType === "service_request"
          ? `/api/v1/service-requests/${encodeURIComponent(ref)}`
          : `/api/v1/inspections/${encodeURIComponent(ref)}`;
    try {
      const body = await apiJson<{ id?: number }>(path);
      return body.id ?? null;
    } catch {
      return null;
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    const targetId = await lookupId();
    if (targetId === null) {
      setErrorMessage(`Couldn't find that ${ENTITY_LABELS[targetType]}.`);
      return;
    }
    try {
      await create.mutateAsync({
        source_type: sourceType,
        source_id: sourceId,
        target_type: targetType,
        target_id: targetId,
        kind,
        note: note.trim() || undefined,
      });
      onDone();
    } catch (err) {
      if (isOfflineQueuedError(err)) {
        showToast({ tone: "info", message: err.message });
        onDone();
        return;
      }
      setErrorMessage(err instanceof ApiError ? err.message : translateApiError(err));
    }
  }

  // Datalist hints - show recent codes for the chosen target type.
  const hints =
    targetType === "work_order"
      ? (wos.data?.items.map((w) => w.wo_number) ?? [])
      : targetType === "service_request"
        ? (srs.data?.items.map((s) => s.sr_number) ?? [])
        : (ins.data?.items.map((i) => i.inspection_number) ?? []);

  return (
    <form
      onSubmit={onSubmit}
      className="mt-3 space-y-2 rounded border border-slate-800 bg-slate-950/40 p-3 text-sm"
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <label className="block text-xs">
          <span className="text-slate-400">Type</span>
          <select
            className="input"
            value={targetType}
            onChange={(e) => setTargetType(e.target.value as LinkEntityType)}
          >
            <option value="work_order">Work order</option>
            <option value="service_request">Service request</option>
            <option value="inspection">Inspection</option>
          </select>
        </label>
        <label className="block text-xs sm:col-span-2">
          <span className="text-slate-400">Number</span>
          <input
            className="input font-mono"
            list="link-target-hints"
            value={targetRef}
            onChange={(e) => setTargetRef(e.target.value)}
            placeholder={
              targetType === "work_order"
                ? "WO-2026-00001"
                : targetType === "service_request"
                  ? "SR-2026-00001"
                  : "INS-2026-00001"
            }
            required
          />
          <datalist id="link-target-hints">
            {hints.slice(0, 30).map((h) => (
              <option key={h} value={h} />
            ))}
          </datalist>
        </label>
      </div>

      <label className="block text-xs">
        <span className="text-slate-400">Relationship</span>
        <select
          className="input"
          value={kind}
          onChange={(e) => setKind(e.target.value as LinkKind)}
        >
          <option value="related">Related to</option>
          <option value="caused_by">Caused by</option>
          <option value="parent_of">Is parent of</option>
        </select>
      </label>

      <label className="block text-xs">
        <span className="text-slate-400">Note (optional)</span>
        <input
          className="input"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={500}
          placeholder="Why are these linked?"
        />
      </label>

      {errorMessage && <Alert>{errorMessage}</Alert>}

      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={create.isPending}>
          {create.isPending ? "Linking…" : "Link"}
        </Button>
      </div>
    </form>
  );
}
