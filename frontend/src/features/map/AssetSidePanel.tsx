import { Link, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { StatusPill } from "../../components/StatusPill";
import { PRIORITY_TEXT } from "../../lib/theme";
import type { IsolationAssetSummary, IsolationTraceResponse } from "../assets/api";

export type ClickedFeature =
  | {
      kind: "asset";
      asset_uid: string;
      class_code: string;
      domain: string;
      status: string;
      condition: number | null;
    }
  | {
      kind: "work_order";
      wo_number: string;
      title: string;
      category: string;
      priority: string;
      status: string;
      asset_uid: string | null;
    }
  | {
      kind: "service_request";
      sr_number: string;
      category: string;
      priority: string;
      status: string;
      reported_address: string | null;
      asset_uid: string | null;
    };

interface Props {
  feature: ClickedFeature;
  onClose: () => void;
  /** Optional valve-isolation trace controls for water assets on the map. */
  isolationTrace?: IsolationTraceResponse | null;
  isolationLoading?: boolean;
  isolationError?: string | null;
  isolationRadiusM?: number;
  canCreateWo?: boolean;
  onRunIsolation?: (assetUid: string, radiusM?: number) => void;
  onClearIsolation?: () => void;
  onFocusIsolationAsset?: (asset: IsolationAssetSummary) => void;
  onCreateIsolationWo?: (trace: IsolationTraceResponse) => void;
}

const RADIUS_OPTIONS = [50, 150, 300, 500];

export function AssetSidePanel({
  feature,
  onClose,
  isolationTrace,
  isolationLoading = false,
  isolationError = null,
  isolationRadiusM = 150,
  canCreateWo = false,
  onRunIsolation,
  onClearIsolation,
  onFocusIsolationAsset,
  onCreateIsolationWo,
}: Props) {
  const { slug } = useParams<{ slug: string }>();
  const encSlug = encodeURIComponent(slug ?? "");

  if (feature.kind === "work_order") {
    return (
      <PanelShell onClose={onClose} eyebrow="WORK ORDER" title={feature.wo_number}>
        <p className="text-sm text-slate-200">{feature.title}</p>
        <dl className="mt-3 grid grid-cols-2 gap-y-1 text-sm">
          <Tag label="Status" value={feature.status} />
          <Tag label="Priority" value={feature.priority} priority={feature.priority} />
          <Tag label="Category" value={feature.category} />
          {feature.asset_uid && (
            <Tag
              label="Asset"
              valueNode={
                <Link
                  to={`/${encSlug}/assets/${encodeURIComponent(feature.asset_uid)}`}
                  className="font-mono hover:text-cyan-100"
                >
                  {feature.asset_uid}
                </Link>
              }
            />
          )}
        </dl>
        <Link
          to={`/${encSlug}/work-orders/${encodeURIComponent(feature.wo_number)}`}
          className="mt-4 inline-block text-sm text-signal hover:text-cyan-100 hover:underline"
        >
          Open work order →
        </Link>
      </PanelShell>
    );
  }

  if (feature.kind === "service_request") {
    return (
      <PanelShell onClose={onClose} eyebrow="SERVICE REQUEST" title={feature.sr_number}>
        <dl className="mt-1 grid grid-cols-2 gap-y-1 text-sm">
          <Tag label="Category" value={feature.category} />
          <Tag label="Priority" value={feature.priority} priority={feature.priority} />
          <Tag label="Status" value={feature.status} />
          {feature.reported_address && <Tag label="Reported at" value={feature.reported_address} />}
          {feature.asset_uid && (
            <Tag
              label="Asset"
              valueNode={
                <Link
                  to={`/${encSlug}/assets/${encodeURIComponent(feature.asset_uid)}`}
                  className="font-mono hover:text-cyan-100"
                >
                  {feature.asset_uid}
                </Link>
              }
            />
          )}
        </dl>
        <Link
          to={`/${encSlug}/service-requests/${encodeURIComponent(feature.sr_number)}`}
          className="mt-4 inline-block text-sm text-signal hover:text-cyan-100 hover:underline"
        >
          Open service request →
        </Link>
      </PanelShell>
    );
  }

  // Asset
  const isWaterAsset = feature.domain === "water" || feature.class_code.startsWith("WAT_");
  const activeTraceForThisAsset =
    isolationTrace && isolationTrace.target.asset_uid === feature.asset_uid ? isolationTrace : null;

  return (
    <PanelShell
      onClose={onClose}
      eyebrow={(feature.domain || "ASSET").toUpperCase()}
      title={feature.asset_uid}
    >
      <p className="text-xs text-slate-400">{feature.class_code}</p>
      <dl className="mt-3 grid grid-cols-2 gap-y-1 text-sm">
        <Tag label="Status" value={feature.status} />
        <Tag label="Condition" value={feature.condition ?? "—"} />
      </dl>

      {isWaterAsset && onRunIsolation && (
        <div className="mt-4 space-y-2.5 border-t border-dashed border-slate-800 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="section-label-signal">Valve isolation</span>
            {activeTraceForThisAsset && onClearIsolation && (
              <button
                type="button"
                onClick={onClearIsolation}
                className="font-mono text-[10px] uppercase tracking-wider text-slate-400 hover:text-slate-100"
              >
                Clear
              </button>
            )}
          </div>

          {!activeTraceForThisAsset ? (
            <Button
              type="button"
              size="sm"
              variant="primary"
              className="w-full"
              disabled={isolationLoading}
              onClick={() => onRunIsolation(feature.asset_uid, isolationRadiusM)}
            >
              {isolationLoading ? "Tracing isolation valves…" : "Find valves to isolate"}
            </Button>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <StatusPill
                  tone={activeTraceForThisAsset.mode === "topology" ? "success" : "warning"}
                >
                  {activeTraceForThisAsset.mode === "topology"
                    ? "Topology trace"
                    : `Nearby (${activeTraceForThisAsset.radius_m ?? isolationRadiusM}m)`}
                </StatusPill>
                {activeTraceForThisAsset.mode === "spatial_fallback" && (
                  <div className="flex items-center gap-1" role="group" aria-label="Search radius">
                    {RADIUS_OPTIONS.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => onRunIsolation(feature.asset_uid, r)}
                        disabled={isolationLoading}
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                          (activeTraceForThisAsset.radius_m ?? isolationRadiusM) === r
                            ? "bg-signal/20 text-signal"
                            : "bg-slate-800 text-slate-400 hover:text-slate-100"
                        }`}
                      >
                        {r}m
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-3 gap-1.5 text-center">
                <div className="rounded border border-rose-500/40 bg-rose-500/10 px-1.5 py-1.5">
                  <p className="font-mono text-base font-semibold text-rose-200 tabular-nums">
                    {activeTraceForThisAsset.summary.valves_to_close}
                  </p>
                  <p className="font-mono text-[9px] uppercase tracking-wider text-slate-300">
                    Valves
                  </p>
                </div>
                <div className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-1.5">
                  <p className="font-mono text-base font-semibold text-amber-200 tabular-nums">
                    {activeTraceForThisAsset.summary.affected_hydrants}
                  </p>
                  <p className="font-mono text-[9px] uppercase tracking-wider text-slate-300">
                    Hydrants
                  </p>
                </div>
                <div className="rounded border border-slate-700 bg-slate-950/60 px-1.5 py-1.5">
                  <p className="font-mono text-base font-semibold text-slate-100 tabular-nums">
                    {activeTraceForThisAsset.summary.affected_mains}
                  </p>
                  <p className="font-mono text-[9px] uppercase tracking-wider text-slate-300">
                    Mains
                  </p>
                </div>
              </div>

              {activeTraceForThisAsset.isolation_valves.length === 0 ? (
                <p className="rounded border border-dashed border-slate-700 bg-slate-950/60 p-2 text-xs text-slate-400">
                  No operable valves found in range. Try widening the radius or adding network
                  connections on the asset detail page.
                </p>
              ) : (
                <div className="space-y-1">
                  <p className="font-mono text-[10px] uppercase tracking-wider text-rose-300">
                    Valves to close ({activeTraceForThisAsset.isolation_valves.length})
                  </p>
                  <ul className="max-h-36 space-y-1 overflow-y-auto pr-0.5">
                    {activeTraceForThisAsset.isolation_valves.map((v) => (
                      <li key={v.id}>
                        <button
                          type="button"
                          onClick={() => onFocusIsolationAsset?.(v)}
                          className="flex w-full items-center justify-between gap-2 rounded border border-rose-500/30 bg-slate-950/70 px-2 py-1.5 text-left text-xs transition-colors hover:border-rose-400 hover:bg-rose-500/10"
                        >
                          <span className="min-w-0">
                            <span className="block font-mono font-medium text-rose-200">
                              {v.asset_uid}
                            </span>
                            <span className="block truncate text-[11px] text-slate-400">
                              {[
                                v.diameter_mm ? `${v.diameter_mm}mm` : null,
                                v.address_cached ?? null,
                              ]
                                .filter(Boolean)
                                .join(" · ") || "Water valve"}
                            </span>
                          </span>
                          {v.distance_m !== undefined && (
                            <span className="shrink-0 font-mono text-[10px] text-slate-400">
                              {Math.round(v.distance_m)}m
                            </span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {activeTraceForThisAsset.affected_hydrants.length > 0 && (
                <div className="space-y-1">
                  <p className="font-mono text-[10px] uppercase tracking-wider text-amber-300">
                    Affected hydrants ({activeTraceForThisAsset.affected_hydrants.length})
                  </p>
                  <ul className="max-h-24 space-y-1 overflow-y-auto pr-0.5">
                    {activeTraceForThisAsset.affected_hydrants.map((h) => (
                      <li key={h.id}>
                        <button
                          type="button"
                          onClick={() => onFocusIsolationAsset?.(h)}
                          className="flex w-full items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/60 px-2 py-1 text-left text-xs hover:border-amber-400/50"
                        >
                          <span className="font-mono text-amber-200">{h.asset_uid}</span>
                          {h.distance_m !== undefined && (
                            <span className="font-mono text-[10px] text-slate-400">
                              {Math.round(h.distance_m)}m
                            </span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {canCreateWo &&
                onCreateIsolationWo &&
                activeTraceForThisAsset.isolation_valves.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    className="w-full"
                    onClick={() => onCreateIsolationWo(activeTraceForThisAsset)}
                  >
                    Create emergency shutoff WO
                  </Button>
                )}
            </div>
          )}

          {isolationError && <Alert>{isolationError}</Alert>}
        </div>
      )}

      <div className="mt-4 flex flex-col gap-2 border-t border-dashed border-slate-800 pt-3">
        <div className="flex flex-wrap gap-2">
          <Link
            to={`/${encSlug}/work-orders?new=1&asset_uid=${encodeURIComponent(feature.asset_uid)}`}
            className="btn-primary btn-sm"
          >
            + Create WO
          </Link>
          <Link
            to={`/${encSlug}/inspections?new=1&asset_uid=${encodeURIComponent(feature.asset_uid)}`}
            className="btn-secondary btn-sm"
          >
            + Log inspection
          </Link>
        </div>
        <Link
          to={`/${encSlug}/assets/${encodeURIComponent(feature.asset_uid)}`}
          className="text-sm text-signal hover:text-cyan-100 hover:underline"
        >
          Open asset details →
        </Link>
        <Link
          to={`/${encSlug}/work-orders?asset_uid=${encodeURIComponent(feature.asset_uid)}`}
          className="text-sm text-slate-300 hover:text-cyan-100 hover:underline"
        >
          View work orders for this asset →
        </Link>
      </div>
    </PanelShell>
  );
}

function PanelShell({
  onClose,
  eyebrow,
  title,
  children,
}: {
  onClose: () => void;
  eyebrow: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <aside
      // Bottom sheet on mobile, side panel on desktop. Mobile gets
      // edge-to-edge (minus 8px) anchored bottom, max-height 60vh with
      // overflow-y so a long body still scrolls within the sheet
      // instead of pushing the map off-screen.
      className="absolute inset-x-2 bottom-2 z-20 max-h-[65vh] overflow-y-auto rounded-md border border-slate-700 bg-slate-900/95 p-4 backdrop-blur md:inset-x-auto md:bottom-auto md:right-4 md:top-16 md:max-h-[calc(100%-5rem)] md:w-80 md:overflow-y-auto"
      role="region"
      aria-label="Selected feature"
    >
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
            {eyebrow}
          </p>
          <h3 className="font-mono text-base text-slate-100">{title}</h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close panel"
          className="flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded border border-slate-800 text-slate-400 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-slate-100"
        >
          <span aria-hidden="true">✕</span>
        </button>
      </header>
      {children}
    </aside>
  );
}

function Tag({
  label,
  value,
  valueNode,
  priority,
}: {
  label: string;
  value?: string | number;
  valueNode?: React.ReactNode;
  priority?: string;
}) {
  const cls = priority ? (PRIORITY_TEXT[priority] ?? "text-slate-100") : "text-slate-100";
  return (
    <>
      <dt className="text-slate-400">{label}</dt>
      <dd className={cls}>{valueNode ?? String(value ?? "")}</dd>
    </>
  );
}
