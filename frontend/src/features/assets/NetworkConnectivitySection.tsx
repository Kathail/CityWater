import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { ErrorState, LoadingState } from "../../components/States";
import { StatusPill } from "../../components/StatusPill";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { CreateWorkOrderDialog } from "../work-orders/CreateWorkOrderDialog";
import {
  type AssetLinkType,
  type IsolationAssetSummary,
  createAssetConnection,
  deleteAssetConnection,
  getIsolationTrace,
  listAssetConnections,
} from "./api";

const LINK_TYPES: { value: AssetLinkType; label: string }[] = [
  { value: "connected_to", label: "Connected to" },
  { value: "feeds", label: "Feeds" },
  { value: "isolates", label: "Isolates" },
  { value: "drains_to", label: "Drains to" },
];

export function NetworkConnectivitySection({
  assetUid,
  encSlug,
  canWrite,
  canDelete,
}: {
  assetUid: string;
  encSlug: string;
  canWrite: boolean;
  canDelete: boolean;
}) {
  const qc = useQueryClient();
  const [targetUid, setTargetUid] = useState("");
  const [linkType, setLinkType] = useState<AssetLinkType>("connected_to");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["asset-connections", assetUid],
    queryFn: () => listAssetConnections(assetUid),
  });

  const addMutation = useMutation({
    mutationFn: () =>
      createAssetConnection(assetUid, {
        target_asset_uid: targetUid.trim(),
        link_type: linkType,
      }),
    onSuccess: (created) => {
      setTargetUid("");
      setErrorMessage(null);
      qc.invalidateQueries({ queryKey: ["asset-connections", assetUid] });
      qc.invalidateQueries({ queryKey: ["asset-isolation", assetUid] });
      showToast({ tone: "success", message: `Connected to ${created.asset_uid}.` });
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  const removeMutation = useMutation({
    mutationFn: (linkId: number) => deleteAssetConnection(assetUid, linkId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["asset-connections", assetUid] });
      qc.invalidateQueries({ queryKey: ["asset-isolation", assetUid] });
      showToast({ tone: "info", message: "Connection removed." });
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!targetUid.trim()) return;
    setErrorMessage(null);
    addMutation.mutate();
  }

  return (
    <section className="rounded-md border border-slate-800 bg-slate-900 p-4 space-y-3">
      <div className="flex items-baseline justify-between border-b border-dashed border-slate-800 pb-2">
        <h2 className="section-label-strong">Network connections</h2>
        {query.data && (
          <span className="font-mono text-xs tabular-nums text-slate-400">
            {query.data.items.length} link{query.data.items.length === 1 ? "" : "s"}
          </span>
        )}
      </div>

      {query.isLoading && <p className="text-xs text-slate-400">Loading topology…</p>}
      {query.isError && <p className="text-xs text-slate-400">Connections unavailable.</p>}

      {query.data && query.data.items.length === 0 && (
        <p className="text-xs text-slate-400">
          No explicit network links yet. Link adjacent valves, mains, or hydrants to power exact
          valve isolation traces.
        </p>
      )}

      {query.data && query.data.items.length > 0 && (
        <ul className="divide-y divide-dashed divide-slate-800 text-sm">
          {query.data.items.map((conn) => (
            <li key={conn.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="font-mono text-xs text-slate-400" aria-hidden="true">
                  {conn.direction === "outgoing" ? "→" : "←"}
                </span>
                <StatusPill tone="neutral">{conn.link_type.replace(/_/g, " ")}</StatusPill>
                <Link
                  to={`/${encSlug}/assets/${encodeURIComponent(conn.asset_uid)}`}
                  className="font-mono text-xs text-signal hover:underline"
                >
                  {conn.asset_uid}
                </Link>
                <span className="font-mono text-[11px] text-slate-400">{conn.class_code}</span>
                {conn.address_cached && (
                  <span className="truncate text-xs text-slate-300">{conn.address_cached}</span>
                )}
              </div>
              {canDelete && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={removeMutation.isPending}
                  onClick={() => removeMutation.mutate(conn.id)}
                >
                  Unlink
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canWrite && (
        <form
          onSubmit={onSubmit}
          className="grid gap-2 border-t border-dashed border-slate-800 pt-3 sm:grid-cols-[1fr_auto_auto]"
        >
          <div>
            <label htmlFor="connect-asset-uid" className="sr-only">
              Target asset UID
            </label>
            <input
              id="connect-asset-uid"
              type="text"
              value={targetUid}
              onChange={(e) => setTargetUid(e.target.value)}
              placeholder="Connect asset UID (e.g. WAT-VLV-001)…"
              className="input mt-0 font-mono text-xs"
            />
          </div>
          <div>
            <label htmlFor="connect-link-type" className="sr-only">
              Connection type
            </label>
            <select
              id="connect-link-type"
              value={linkType}
              onChange={(e) => setLinkType(e.target.value as AssetLinkType)}
              className="input mt-0 text-xs"
            >
              {LINK_TYPES.map((lt) => (
                <option key={lt.value} value={lt.value}>
                  {lt.label}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" size="sm" disabled={addMutation.isPending || !targetUid.trim()}>
            {addMutation.isPending ? "Linking…" : "+ Connect"}
          </Button>
        </form>
      )}
      {errorMessage && <Alert>{errorMessage}</Alert>}
    </section>
  );
}

export function IsolationTraceModal({
  assetUid,
  encSlug,
  canWrite,
  onClose,
}: {
  assetUid: string;
  encSlug: string;
  canWrite: boolean;
  onClose: () => void;
}) {
  const [radiusM, setRadiusM] = useState(150);
  const [woDialogOpen, setWoDialogOpen] = useState(false);

  const traceQuery = useQuery({
    queryKey: ["asset-isolation", assetUid, radiusM],
    queryFn: () => getIsolationTrace(assetUid, { spatial_fallback: true, radius_m: radiusM }),
  });

  const data = traceQuery.data;
  const routeUids = data
    ? [data.target.asset_uid, ...data.isolation_valves.map((v) => v.asset_uid)]
    : [];

  return (
    <>
      <Modal
        open={!woDialogOpen}
        onClose={onClose}
        title={`Valve isolation · ${assetUid}`}
        eyebrow="Main break shutoff analysis"
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-4">
          {traceQuery.isLoading && <LoadingState label="Tracing isolation zone…" />}
          {traceQuery.isError && (
            <ErrorState
              message={translateApiError(traceQuery.error)}
              retry={() => traceQuery.refetch()}
            />
          )}
          {data && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <StatusPill tone={data.mode === "topology" ? "success" : "warning"} dot>
                  {data.mode === "topology"
                    ? "Exact topology trace"
                    : `Spatial proximity fallback (${data.radius_m ?? radiusM} m)`}
                </StatusPill>
                {data.mode === "spatial_fallback" && (
                  <label className="flex items-center gap-2 text-xs text-slate-300">
                    <span>Search radius</span>
                    <select
                      aria-label="Spatial fallback radius"
                      value={radiusM}
                      onChange={(e) => setRadiusM(Number(e.target.value))}
                      className="input mt-0 w-auto py-0.5 text-xs"
                    >
                      <option value={75}>75 m</option>
                      <option value={150}>150 m</option>
                      <option value={300}>300 m</option>
                      <option value={500}>500 m</option>
                    </select>
                  </label>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="rounded border border-rose-500/30 bg-rose-500/5 p-3">
                  <p className="section-label">Valves to close</p>
                  <p className="mt-1 font-mono text-xl font-semibold text-rose-200">
                    {data.summary.valves_to_close}
                  </p>
                </div>
                <div className="rounded border border-amber-500/30 bg-amber-500/5 p-3">
                  <p className="section-label">Affected hydrants</p>
                  <p className="mt-1 font-mono text-xl font-semibold text-amber-200">
                    {data.summary.affected_hydrants}
                  </p>
                </div>
                <div className="rounded border border-slate-800 bg-slate-950/60 p-3">
                  <p className="section-label">Isolated mains</p>
                  <p className="mt-1 font-mono text-xl font-semibold text-slate-100">
                    {data.summary.affected_mains}
                  </p>
                </div>
              </div>

              <AssetGroupList
                title="Valves to close"
                items={data.isolation_valves}
                encSlug={encSlug}
                emptyText="No isolation valves found in trace."
                onNavigate={onClose}
              />

              <AssetGroupList
                title="Affected hydrants (notify fire department if out of service)"
                items={data.affected_hydrants}
                encSlug={encSlug}
                emptyText="No hydrants impacted."
                onNavigate={onClose}
              />

              {data.affected_mains.length > 0 && (
                <AssetGroupList
                  title="Isolated water mains"
                  items={data.affected_mains}
                  encSlug={encSlug}
                  emptyText="None"
                  onNavigate={onClose}
                />
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-dashed border-slate-800 pt-3">
                <Button type="button" variant="ghost" onClick={onClose}>
                  Close
                </Button>
                {canWrite && (
                  <Button type="button" onClick={() => setWoDialogOpen(true)}>
                    Create emergency isolation WO ({data.summary.valves_to_close} valve
                    {data.summary.valves_to_close === 1 ? "" : "s"})
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </Modal>

      {woDialogOpen && data && (
        <CreateWorkOrderDialog
          routeAssetUids={routeUids}
          defaults={{
            title: `Emergency valve isolation — ${assetUid}`,
            category: "main_break",
            priority: "emergency",
            type: "reactive",
            description: `Close ${data.summary.valves_to_close} isolation valve(s) (${data.isolation_valves.map((v) => v.asset_uid).join(", ") || "verify in field"}). ${data.summary.affected_hydrants} hydrant(s) affected.`,
          }}
          onClose={() => {
            setWoDialogOpen(false);
            onClose();
          }}
        />
      )}
    </>
  );
}

function AssetGroupList({
  title,
  items,
  encSlug,
  emptyText,
  onNavigate,
}: {
  title: string;
  items: IsolationAssetSummary[];
  encSlug: string;
  emptyText: string;
  onNavigate: () => void;
}) {
  return (
    <div className="space-y-1.5">
      <p className="section-label">{title}</p>
      {items.length === 0 ? (
        <p className="text-xs text-slate-400">{emptyText}</p>
      ) : (
        <ul className="max-h-36 divide-y divide-dashed divide-slate-800 overflow-y-auto rounded border border-slate-800 bg-slate-950/60 px-3 text-xs">
          {items.map((item) => (
            <li
              key={item.asset_uid}
              className="flex flex-wrap items-center justify-between gap-2 py-1.5"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Link
                  to={`/${encSlug}/assets/${encodeURIComponent(item.asset_uid)}`}
                  onClick={onNavigate}
                  className="font-mono font-medium text-signal hover:underline"
                >
                  {item.asset_uid}
                </Link>
                {item.address_cached && (
                  <span className="truncate text-slate-300">{item.address_cached}</span>
                )}
              </div>
              <div className="flex items-center gap-2 font-mono text-[11px] text-slate-400">
                {item.distance_m !== undefined && <span>{item.distance_m} m</span>}
                {item.condition !== null && <span>Cond {item.condition}/5</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
