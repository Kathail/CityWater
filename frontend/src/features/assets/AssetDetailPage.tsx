import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DetailHeader } from "../../components/DetailHeader";
import { ErrorState, LoadingState } from "../../components/States";
import { StatusPill } from "../../components/StatusPill";
import { UnsavedChangesGuard } from "../../components/UnsavedChangesGuard";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { formatDate, formatDateTime } from "../../lib/format";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { formatDepth, formatDiameter, formatLength, getTenantUnits } from "../../lib/units";
import { useAuth } from "../auth/useAuth";
import { listInspections } from "../inspections/api";
import { listServiceRequests } from "../service-requests/api";
import { SR_STATUS_TONE } from "../service-requests/tones";
import { AreaChips } from "../tasks/AreaChips";
import { CreateWorkOrderDialog } from "../work-orders/CreateWorkOrderDialog";
import { listWorkOrders } from "../work-orders/api";
import { WO_STATUS_TONE } from "../work-orders/tones";
import {
  deleteAsset,
  getAssetHistory,
  updateAsset,
  type AssetOut,
  type AssetUpdateInput,
} from "./api";
import { useAsset, useAssetClasses } from "./hooks";
import { IsolationTraceModal, NetworkConnectivitySection } from "./NetworkConnectivitySection";

const STATUSES = ["active", "abandoned", "removed", "proposed"] as const;

interface JsonSchemaProp {
  type?: string | string[];
  title?: string;
  description?: string;
  enum?: unknown[];
}

interface FormState {
  material: string;
  diameter_mm: string;
  manufacturer: string;
  model: string;
  install_date: string;
  condition: string;
  criticality: string;
  status: (typeof STATUSES)[number];
  notes: string;
  attrs: Record<string, unknown>;
}

function toFormState(a: AssetOut): FormState {
  return {
    material: a.material ?? "",
    diameter_mm: a.diameter_mm?.toString() ?? "",
    manufacturer: a.manufacturer ?? "",
    model: a.model ?? "",
    install_date: a.install_date ?? "",
    condition: a.condition?.toString() ?? "",
    criticality: a.criticality?.toString() ?? "",
    status: a.status,
    notes: a.notes ?? "",
    attrs: { ...(a.attrs ?? {}) },
  };
}

function diff(prev: AssetOut, next: FormState): AssetUpdateInput {
  const out: AssetUpdateInput = {};
  const setIf = <K extends keyof AssetUpdateInput>(
    key: K,
    incoming: AssetUpdateInput[K],
    current: AssetUpdateInput[K],
  ) => {
    if (incoming !== current) out[key] = incoming;
  };
  setIf("material", next.material || null, prev.material);
  setIf("diameter_mm", next.diameter_mm === "" ? null : Number(next.diameter_mm), prev.diameter_mm);
  setIf("manufacturer", next.manufacturer || null, prev.manufacturer);
  setIf("model", next.model || null, prev.model);
  setIf("install_date", next.install_date || null, prev.install_date);
  setIf("condition", next.condition === "" ? null : Number(next.condition), prev.condition);
  setIf("criticality", next.criticality === "" ? null : Number(next.criticality), prev.criticality);
  setIf("status", next.status, prev.status);
  setIf("notes", next.notes || null, prev.notes);
  if (JSON.stringify(prev.attrs ?? {}) !== JSON.stringify(next.attrs ?? {})) {
    out.attrs = next.attrs;
  }
  return out;
}

export function AssetDetailPage() {
  const params = useParams<{ slug: string; uid: string }>();
  const encSlug = encodeURIComponent(params.slug ?? "");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, tenant } = useAuth();
  const units = getTenantUnits(tenant?.settings);
  const canWrite = !!user?.roles.some((r) =>
    ["admin", "supervisor", "dispatcher", "tech"].includes(r.code),
  );
  const canDelete = !!user?.roles.some((r) => r.code === "admin" || r.code === "supervisor");

  const assetQuery = useAsset(params.uid);
  const classesQuery = useAssetClasses();
  const historyQuery = useQuery({
    queryKey: ["asset-history", params.uid],
    queryFn: () => getAssetHistory(params.uid!),
    enabled: !!params.uid && !!assetQuery.data,
  });

  const [form, setForm] = useState<FormState | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [createWoOpen, setCreateWoOpen] = useState(false);
  const [isolationOpen, setIsolationOpen] = useState(false);

  useEffect(() => {
    if (assetQuery.data) setForm(toFormState(assetQuery.data));
  }, [assetQuery.data]);

  const assetClass = useMemo(
    () => classesQuery.data?.find((c) => c.code === assetQuery.data?.class_code),
    [classesQuery.data, assetQuery.data?.class_code],
  );

  const schemaProps = useMemo(() => {
    const raw = (
      assetClass?.attribute_schema as { properties?: Record<string, JsonSchemaProp> } | undefined
    )?.properties;
    const entries: Array<[string, JsonSchemaProp]> = raw ? Object.entries(raw) : [];
    const seen = new Set(entries.map(([k]) => k));
    for (const k of Object.keys(form?.attrs ?? {})) {
      if (!seen.has(k)) entries.push([k, { type: typeof form?.attrs[k] }]);
    }
    return entries;
  }, [assetClass, form?.attrs]);

  const dirty = !!form && !!assetQuery.data && Object.keys(diff(assetQuery.data, form)).length > 0;

  const save = useMutation<AssetOut, Error, AssetUpdateInput>({
    mutationFn: (patch) => updateAsset(params.uid!, patch),
    onSuccess: (saved) => {
      queryClient.setQueryData(["asset", params.uid], saved);
      queryClient.invalidateQueries({ queryKey: ["assets"] });
      queryClient.invalidateQueries({ queryKey: ["tile-layers"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["asset-history", params.uid] });
      setForm(toFormState(saved));
      setErrorMessage(null);
      showToast({ tone: "success", message: "Asset saved." });
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        setErrorMessage(null);
        showToast({ tone: "info", message: err.message });
        return;
      }
      setErrorMessage(translateApiError(err));
    },
  });

  const remove = useMutation({
    mutationFn: () => deleteAsset(params.uid!),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: ["asset", params.uid] });
      queryClient.invalidateQueries({ queryKey: ["assets"] });
      queryClient.invalidateQueries({ queryKey: ["tile-layers"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["map-overlays"] });
      navigate(`/${encSlug}/assets`);
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        showToast({ tone: "info", message: err.message });
        setDeleteOpen(false);
        return;
      }
      setDeleteError(translateApiError(err));
    },
  });

  // CRITICAL: check error BEFORE checking `!form` so a failed fetch renders
  // ErrorState instead of spinning forever on LoadingState.
  if (assetQuery.error) {
    return (
      <ErrorState
        message={translateApiError(assetQuery.error)}
        retry={() => assetQuery.refetch()}
      />
    );
  }
  if (assetQuery.isLoading || !form || !assetQuery.data) {
    return <LoadingState />;
  }
  const asset = assetQuery.data;

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  }

  function updateAttr(key: string, value: unknown) {
    setForm((prev) => {
      if (!prev) return prev;
      const nextAttrs = { ...prev.attrs };
      if (value === undefined || value === "") {
        delete nextAttrs[key];
      } else {
        nextAttrs[key] = value;
      }
      return { ...prev, attrs: nextAttrs };
    });
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite || !form || !assetQuery.data) return;
    const patch = diff(assetQuery.data, form);
    if (Object.keys(patch).length === 0) return;
    save.mutate(patch);
  }

  return (
    <div className="p-4 sm:p-8 space-y-6 max-w-5xl">
      <UnsavedChangesGuard dirty={dirty && canWrite} />
      <DetailHeader
        backTo={`/${encSlug}/assets`}
        backLabel="Back to assets"
        title={asset.asset_uid}
        subtitle={`${assetClass?.name ? `${assetClass.name} (${asset.class_code})` : asset.class_code} · ${asset.domain}`}
        meta={<AreaChips areas={asset.areas} domain={asset.domain} />}
        trailing={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to={`/${encSlug}/map?focus=${encodeURIComponent(asset.asset_uid)}`}
              className="btn-ghost"
            >
              Show on map
            </Link>
            {asset.class_code.startsWith("WAT_") && (
              <Button variant="secondary" onClick={() => setIsolationOpen(true)}>
                Trace valve isolation
              </Button>
            )}
            {canWrite && <Button onClick={() => setCreateWoOpen(true)}>Create work order</Button>}
            {canDelete && (
              <Button
                variant="danger"
                onClick={() => {
                  setDeleteError(null);
                  setDeleteOpen(true);
                }}
                disabled={remove.isPending}
              >
                Delete
              </Button>
            )}
          </div>
        }
      />

      <RelatedWork slug={params.slug!} assetUid={asset.asset_uid} />

      {createWoOpen && (
        <CreateWorkOrderDialog
          onClose={() => setCreateWoOpen(false)}
          defaults={{ asset_uid: asset.asset_uid }}
        />
      )}

      {isolationOpen && (
        <IsolationTraceModal
          assetUid={asset.asset_uid}
          encSlug={encSlug}
          canWrite={canWrite}
          onClose={() => setIsolationOpen(false)}
        />
      )}

      {deleteOpen && (
        <ConfirmDialog
          title={`Soft-delete ${asset.asset_uid}?`}
          message="The asset will be hidden from lists and the map but kept in the database. An admin can restore it later."
          confirmLabel="Delete asset"
          errorMessage={deleteError}
          busy={remove.isPending}
          onConfirm={() => remove.mutate()}
          onCancel={() => setDeleteOpen(false)}
        />
      )}

      <form
        onSubmit={onSubmit}
        className="rounded-md border border-slate-800 bg-slate-900 p-4 space-y-4"
      >
        <h2 className="section-label-strong">Properties</h2>
        {errorMessage && <Alert>{errorMessage}</Alert>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Material">
            <input
              value={form.material}
              disabled={!canWrite}
              onChange={(e) => update("material", e.target.value)}
              className="input"
            />
          </Field>
          <Field label={units === "imperial" ? "Diameter (mm · stored SI)" : "Diameter (mm)"}>
            <input
              type="number"
              value={form.diameter_mm}
              disabled={!canWrite}
              onChange={(e) => update("diameter_mm", e.target.value)}
              className="input"
            />
            {units === "imperial" && form.diameter_mm && (
              <p className="mt-1 font-mono text-[11px] text-slate-400">
                ≈ {formatDiameter(form.diameter_mm, "imperial")}
              </p>
            )}
          </Field>
          {(asset.length_m !== null || asset.depth_m !== null) && (
            <div className="flex flex-wrap gap-4 sm:col-span-2 rounded border border-dashed border-slate-800 bg-slate-950/50 px-3 py-2 text-xs">
              {asset.length_m !== null && (
                <div>
                  <span className="section-label mr-2">Length</span>
                  <span className="font-mono text-slate-200">
                    {formatLength(asset.length_m, units)}
                  </span>
                </div>
              )}
              {asset.depth_m !== null && (
                <div>
                  <span className="section-label mr-2">Depth</span>
                  <span className="font-mono text-slate-200">
                    {formatDepth(asset.depth_m, units)}
                  </span>
                </div>
              )}
            </div>
          )}
          <Field label="Manufacturer">
            <input
              value={form.manufacturer}
              disabled={!canWrite}
              onChange={(e) => update("manufacturer", e.target.value)}
              className="input"
            />
          </Field>
          <Field label="Model">
            <input
              value={form.model}
              disabled={!canWrite}
              onChange={(e) => update("model", e.target.value)}
              className="input"
            />
          </Field>
          <Field label="Install date">
            <input
              type="date"
              value={form.install_date}
              disabled={!canWrite}
              onChange={(e) => update("install_date", e.target.value)}
              className="input"
            />
          </Field>
          <Field label="Status">
            <select
              value={form.status}
              disabled={!canWrite}
              onChange={(e) => update("status", e.target.value as FormState["status"])}
              className="input"
            >
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Condition (1–5)">
            <input
              type="number"
              min={1}
              max={5}
              value={form.condition}
              disabled={!canWrite}
              onChange={(e) => update("condition", e.target.value)}
              className="input"
            />
          </Field>
          <Field label="Criticality (1–5)">
            <input
              type="number"
              min={1}
              max={5}
              value={form.criticality}
              disabled={!canWrite}
              onChange={(e) => update("criticality", e.target.value)}
              className="input"
            />
          </Field>
        </div>

        {schemaProps.length > 0 && (
          <div className="border-t border-dashed border-slate-800 pt-4 space-y-3">
            <h3 className="section-label-strong">Class attributes</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {schemaProps.map(([key, prop]) => {
                const rawType = Array.isArray(prop.type)
                  ? prop.type.find((t) => t !== "null")
                  : prop.type;
                const label = prop.title ?? key.replace(/_/g, " ");
                const val = form.attrs[key];
                if (Array.isArray(prop.enum) && prop.enum.length > 0) {
                  return (
                    <Field key={key} label={label}>
                      <select
                        value={val === undefined || val === null ? "" : String(val)}
                        disabled={!canWrite}
                        onChange={(e) => updateAttr(key, e.target.value || undefined)}
                        className="input"
                      >
                        <option value="">—</option>
                        {prop.enum.map((opt) => (
                          <option key={String(opt)} value={String(opt)}>
                            {String(opt)}
                          </option>
                        ))}
                      </select>
                    </Field>
                  );
                }
                if (rawType === "boolean") {
                  return (
                    <label
                      key={key}
                      className="flex items-center gap-2 pt-5 text-sm text-slate-200"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(val)}
                        disabled={!canWrite}
                        onChange={(e) => updateAttr(key, e.target.checked)}
                        className="h-4 w-4 accent-signal"
                      />
                      <span>{label}</span>
                    </label>
                  );
                }
                if (rawType === "number" || rawType === "integer") {
                  return (
                    <Field key={key} label={label}>
                      <input
                        type="number"
                        step={rawType === "integer" ? "1" : "any"}
                        value={val === undefined || val === null ? "" : String(val)}
                        disabled={!canWrite}
                        onChange={(e) =>
                          updateAttr(
                            key,
                            e.target.value === "" ? undefined : Number(e.target.value),
                          )
                        }
                        className="input"
                      />
                    </Field>
                  );
                }
                return (
                  <Field key={key} label={label}>
                    <input
                      type="text"
                      value={
                        val === undefined || val === null
                          ? ""
                          : typeof val === "object"
                            ? JSON.stringify(val)
                            : String(val)
                      }
                      disabled={!canWrite}
                      onChange={(e) => updateAttr(key, e.target.value)}
                      className="input"
                    />
                  </Field>
                );
              })}
            </div>
          </div>
        )}

        <Field label="Notes">
          <textarea
            value={form.notes}
            disabled={!canWrite}
            onChange={(e) => update("notes", e.target.value)}
            rows={3}
            className="input"
          />
        </Field>
        {canWrite && (
          <Button type="submit" disabled={save.isPending || !dirty}>
            {save.isPending ? "Saving…" : "Save changes"}
          </Button>
        )}
      </form>

      <NetworkConnectivitySection
        assetUid={asset.asset_uid}
        encSlug={encSlug}
        canWrite={canWrite}
        canDelete={canDelete}
      />

      <section className="rounded-md border border-slate-800 bg-slate-900 p-4 space-y-3">
        <div className="flex items-baseline justify-between border-b border-dashed border-slate-800 pb-2">
          <h2 className="section-label-strong">Audit history</h2>
          {historyQuery.data && (
            <span className="font-mono text-xs tabular-nums text-slate-400">
              {historyQuery.data.total} {historyQuery.data.total === 1 ? "event" : "events"}
            </span>
          )}
        </div>
        {historyQuery.isLoading && <p className="text-xs text-slate-400">Loading history…</p>}
        {historyQuery.isError && <p className="text-xs text-slate-400">History unavailable.</p>}
        {historyQuery.data && historyQuery.data.items.length === 0 && (
          <p className="text-xs text-slate-400">No recorded changes yet.</p>
        )}
        {historyQuery.data && historyQuery.data.items.length > 0 && (
          <ol className="divide-y divide-dashed divide-slate-800 text-sm">
            {historyQuery.data.items.map((item, idx) => {
              const changedKeys = summarizeDiffKeys(item.before, item.after);
              return (
                <li key={`${item.occurred_at}-${idx}`} className="py-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-mono text-xs text-slate-200">{item.action}</span>
                    <span className="font-mono text-[11px] text-slate-400">
                      {item.user_full_name ?? item.user_uid ?? "System"} ·{" "}
                      {formatDateTime(item.occurred_at)}
                    </span>
                  </div>
                  {changedKeys.length > 0 && (
                    <p className="mt-0.5 text-xs text-slate-400">
                      Changed: {changedKeys.join(", ")}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <details className="rounded-md border border-slate-800 bg-slate-900 p-4">
        <summary className="text-sm font-medium text-slate-200 cursor-pointer">
          Geometry (raw GeoJSON)
        </summary>
        <pre className="mt-3 overflow-x-auto text-xs text-slate-200">
          {JSON.stringify(asset.geometry, null, 2)}
        </pre>
      </details>
    </div>
  );
}

function summarizeDiffKeys(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): string[] {
  if (!before || !after) return [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changed: string[] = [];
  for (const k of keys) {
    if (k === "updated_at") continue;
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) changed.push(k);
  }
  return changed;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs text-slate-300">{label}</span>
      <div className="mt-1">{children}</div>
    </label>
  );
}

/**
 * Three-column strip of recent activity tied to this asset. Each panel
 * pulls top 5 from the corresponding list endpoint with `?asset_uid=`,
 * shows a one-line row per item, and footer-links to the filtered list
 * for the full history. Empty states intentionally encourage the next
 * action ("No work orders - Create one") rather than just saying
 * "none" - the asset detail page is where operators land *because*
 * they're triaging a problem with this asset.
 */
function RelatedWork({ slug, assetUid }: { slug: string; assetUid: string }) {
  const encSlug = encodeURIComponent(slug);
  const encUid = encodeURIComponent(assetUid);
  const woQuery = useQuery({
    queryKey: ["asset-related", "wo", assetUid],
    queryFn: () =>
      listWorkOrders({
        asset_uid: assetUid,
        status_in: "open,assigned,in_progress,on_hold",
        page_size: 5,
      }),
  });
  const insQuery = useQuery({
    queryKey: ["asset-related", "ins", assetUid],
    queryFn: () => listInspections({ asset_uid: assetUid, page_size: 5 }),
  });
  const srQuery = useQuery({
    queryKey: ["asset-related", "sr", assetUid],
    queryFn: () => listServiceRequests({ asset_uid: assetUid, page_size: 5 }),
  });

  return (
    <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
      <Panel
        title="Open work orders"
        count={woQuery.data?.total}
        viewAllTo={`/${encSlug}/work-orders?asset_uid=${encUid}`}
        loading={woQuery.isLoading}
      >
        {woQuery.data?.items.length === 0 ? (
          <Empty label="No open work" />
        ) : (
          <ul className="divide-y divide-slate-800/70">
            {woQuery.data?.items.map((w) => (
              <li key={w.wo_number} className="py-2">
                <Link
                  to={`/${encSlug}/work-orders/${encodeURIComponent(w.wo_number)}`}
                  className="block group hover:text-slate-100"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-mono text-xs text-slate-400 group-hover:text-cyan-200">
                      {w.wo_number}
                    </span>
                    <StatusPill tone={WO_STATUS_TONE[w.status]} dot>
                      {w.status.replace(/_/g, " ")}
                    </StatusPill>
                  </div>
                  <div className="mt-0.5 truncate text-sm text-slate-200">{w.title}</div>
                  {w.due_by && (
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      due {formatDate(w.due_by)}
                    </div>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel
        title="Recent inspections"
        count={insQuery.data?.total}
        viewAllTo={`/${encSlug}/inspections?asset_uid=${encUid}`}
        loading={insQuery.isLoading}
      >
        {insQuery.data?.items.length === 0 ? (
          <Empty label="No inspections" />
        ) : (
          <ul className="divide-y divide-slate-800/70">
            {insQuery.data?.items.map((i) => (
              <li key={i.inspection_number} className="py-2">
                <Link
                  to={`/${encSlug}/inspections/${encodeURIComponent(i.inspection_number)}`}
                  className="block group hover:text-slate-100"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-mono text-xs text-slate-400 group-hover:text-cyan-200">
                      {i.inspection_number}
                    </span>
                    <StatusPill
                      tone={i.pass === false ? "danger" : i.pass === true ? "success" : "muted"}
                      dot
                    >
                      {i.pass === false ? "fail" : i.pass === true ? "pass" : "—"}
                    </StatusPill>
                  </div>
                  <div className="mt-0.5 truncate text-sm text-slate-200">
                    {i.kind.replace(/_/g, " ")}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    {formatDateTime(i.performed_at)}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel
        title="Service requests"
        count={srQuery.data?.total}
        viewAllTo={`/${encSlug}/service-requests?asset_uid=${encUid}`}
        loading={srQuery.isLoading}
      >
        {srQuery.data?.items.length === 0 ? (
          <Empty label="No requests" />
        ) : (
          <ul className="divide-y divide-slate-800/70">
            {srQuery.data?.items.map((s) => (
              <li key={s.sr_number} className="py-2">
                <Link
                  to={`/${encSlug}/service-requests/${encodeURIComponent(s.sr_number)}`}
                  className="block group hover:text-slate-100"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-mono text-xs text-slate-400 group-hover:text-cyan-200">
                      {s.sr_number}
                    </span>
                    <StatusPill tone={SR_STATUS_TONE[s.status]} dot>
                      {s.status}
                    </StatusPill>
                  </div>
                  <div className="mt-0.5 truncate text-sm text-slate-200">
                    {s.category.replace(/_/g, " ")}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    {formatDateTime(s.reported_at)}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </section>
  );
}

function Panel({
  title,
  count,
  viewAllTo,
  loading,
  children,
}: {
  title: string;
  count?: number;
  viewAllTo: string;
  loading: boolean;
  children: ReactNode;
}) {
  return (
    <div className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
      <div className="mb-2 flex items-baseline justify-between border-b border-dashed border-slate-800 pb-2">
        <h3 className="section-label-strong">{title}</h3>
        {typeof count === "number" && count > 0 && (
          <span className="font-mono text-[11px] tabular-nums text-slate-400">{count}</span>
        )}
      </div>
      {loading ? <p className="py-2 text-xs text-slate-400">Loading…</p> : children}
      <div className="mt-3 border-t border-dashed border-slate-800 pt-2 text-right">
        <Link
          to={viewAllTo}
          className="text-[11px] uppercase tracking-wider text-slate-400 hover:text-signal"
        >
          View all →
        </Link>
      </div>
    </div>
  );
}

function Empty({ label }: { label: string }) {
  return <p className="py-2 text-xs text-slate-400">{label}.</p>;
}
