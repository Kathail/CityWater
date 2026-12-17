import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import {
  type HydrantBagResponse,
  type HydrantBagStatus,
  type OroAssetSummary,
  type OroIsolationTraceResponse,
  type SewerTraceResponse,
} from "../../lib/oroApi";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { PRIORITY_TEXT } from "../../lib/theme";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { type AssetOut, getAsset, type IsolationTraceResponse, updateAsset } from "../assets/api";
import { HydrantBagControl } from "./HydrantBagControl";
import { OroImpactCard } from "./OroImpactCard";
import { QuickResidualModal } from "./QuickResidualModal";
import { SewerTracePanel } from "./SewerTracePanel";

export type ClickedFeature =
  | {
      kind: "asset";
      asset_uid: string;
      class_code: string;
      domain: string;
      status: string;
      condition: number | null;
      tie_notes?: string | null;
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

const TIE_NOTES_CLASSES = new Set([
  "WAT_VLV",
  "WAT_HYD",
  "WAT_SVC",
  "WAT_CS",
  "SAN_MH",
  "SAN_CO",
  "SAN_LAT",
  "STM_MH",
  "STR_MH",
]);

interface Props {
  feature: ClickedFeature;
  onClose: () => void;
  /** Optional valve-isolation trace controls for water assets on the map. */
  isolationTrace?: OroIsolationTraceResponse | IsolationTraceResponse | null;
  isolationLoading?: boolean;
  isolationError?: string | null;
  isolationRadiusM?: number;
  isolationDispatching?: boolean;
  dispatchedIsolationWo?: string | null;
  /** Optional sewer clearing trace controls for sanitary sewer assets on the map. */
  sewerTrace?: SewerTraceResponse | null;
  sewerLoading?: boolean;
  sewerError?: string | null;
  sewerDispatching?: boolean;
  dispatchedSewerWo?: string | null;
  canCreateWo?: boolean;
  canEditAssets?: boolean;
  onRunIsolation?: (assetUid: string, radiusM?: number) => void;
  onClearIsolation?: () => void;
  onFocusIsolationAsset?: (asset: OroAssetSummary) => void;
  onCreateIsolationWo?: (trace: OroIsolationTraceResponse) => void;
  onDispatchIsolation?: (trace: OroIsolationTraceResponse) => void;
  onRunSewerTrace?: (assetUid: string) => void;
  onClearSewerTrace?: () => void;
  onFocusSewerAsset?: (asset: OroAssetSummary) => void;
  onDispatchSewerVac?: (trace: SewerTraceResponse) => void;
  onAssetMutated?: () => void;
}

export function AssetSidePanel({
  feature,
  onClose,
  isolationTrace,
  isolationLoading = false,
  isolationError = null,
  isolationRadiusM = 150,
  isolationDispatching = false,
  dispatchedIsolationWo = null,
  sewerTrace = null,
  sewerLoading = false,
  sewerError = null,
  sewerDispatching = false,
  dispatchedSewerWo = null,
  canCreateWo = false,
  canEditAssets = false,
  onRunIsolation,
  onClearIsolation,
  onFocusIsolationAsset,
  onCreateIsolationWo,
  onDispatchIsolation,
  onRunSewerTrace,
  onClearSewerTrace,
  onFocusSewerAsset,
  onDispatchSewerVac,
  onAssetMutated,
}: Props) {
  const { slug } = useParams<{ slug: string }>();
  const encSlug = encodeURIComponent(slug ?? "");
  const [residualOpen, setResidualOpen] = useState(false);

  const assetUid = feature.kind === "asset" ? feature.asset_uid : "";
  const assetDetailQuery = useQuery<AssetOut, Error>({
    queryKey: ["map-asset-detail", assetUid],
    queryFn: () => getAsset(assetUid),
    enabled: feature.kind === "asset" && Boolean(assetUid),
    staleTime: 20_000,
    retry: false,
  });

  if (feature.kind === "work_order") {
    return (
      <PanelShell onClose={onClose} eyebrow="WORK ORDER" title={feature.wo_number}>
        <p className="mt-1 text-sm text-slate-200">{feature.title}</p>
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
        <div
          role="group"
          aria-label="Work order quick actions"
          className="mt-4 grid grid-cols-3 gap-1.5 border-t border-dashed border-slate-800 pt-3"
        >
          <Link
            to={`/${encSlug}/work-orders/${encodeURIComponent(feature.wo_number)}`}
            className="btn-primary btn-sm text-center"
          >
            Open WO
          </Link>
          {feature.asset_uid ? (
            <Link
              to={`/${encSlug}/assets/${encodeURIComponent(feature.asset_uid)}`}
              className="btn-secondary btn-sm text-center"
            >
              Asset
            </Link>
          ) : (
            <Link to={`/${encSlug}/work-orders`} className="btn-secondary btn-sm text-center">
              All WOs
            </Link>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              if (navigator.clipboard?.writeText) {
                void navigator.clipboard.writeText(feature.wo_number);
              }
              showToast({ tone: "info", message: `Copied ${feature.wo_number}.` });
            }}
          >
            Copy ID
          </Button>
        </div>
      </PanelShell>
    );
  }

  if (feature.kind === "service_request") {
    return (
      <PanelShell onClose={onClose} eyebrow="SERVICE REQUEST" title={feature.sr_number}>
        <dl className="mt-2 grid grid-cols-2 gap-y-1 text-sm">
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
        <div
          role="group"
          aria-label="Service request quick actions"
          className="mt-4 grid grid-cols-3 gap-1.5 border-t border-dashed border-slate-800 pt-3"
        >
          <Link
            to={`/${encSlug}/service-requests/${encodeURIComponent(feature.sr_number)}`}
            className="btn-primary btn-sm text-center"
          >
            Open SR
          </Link>
          {feature.asset_uid ? (
            <Link
              to={`/${encSlug}/assets/${encodeURIComponent(feature.asset_uid)}`}
              className="btn-secondary btn-sm text-center"
            >
              Asset
            </Link>
          ) : (
            <Link to={`/${encSlug}/service-requests`} className="btn-secondary btn-sm text-center">
              All SRs
            </Link>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              if (navigator.clipboard?.writeText) {
                void navigator.clipboard.writeText(feature.sr_number);
              }
              showToast({ tone: "info", message: `Copied ${feature.sr_number}.` });
            }}
          >
            Copy ID
          </Button>
        </div>
      </PanelShell>
    );
  }

  // Asset console panel
  const detail = assetDetailQuery.data;
  const effectiveStatus = detail?.status ?? feature.status;
  const effectiveCondition = detail?.condition ?? feature.condition;
  const effectiveTieNotes = detail ? (detail.tie_notes ?? null) : (feature.tie_notes ?? null);
  const attrs = detail?.attrs ?? {};
  const isHydrant = feature.class_code === "WAT_HYD";
  const isWaterAsset = feature.domain === "water" || feature.class_code.startsWith("WAT_");
  const isSewerAsset =
    feature.domain === "sewer" ||
    feature.class_code.startsWith("SAN_") ||
    feature.class_code.startsWith("SEW_");
  const supportsTieNotes = TIE_NOTES_CLASSES.has(feature.class_code);
  const isBagged = Boolean(attrs.bagged) || effectiveStatus === ("out_of_service" as string);
  const bagStatus =
    attrs.bag_status && typeof attrs.bag_status === "object"
      ? (attrs.bag_status as HydrantBagStatus)
      : null;

  const activeTraceForThisAsset: OroIsolationTraceResponse | null =
    isolationTrace && isolationTrace.target.asset_uid === feature.asset_uid
      ? (isolationTrace as OroIsolationTraceResponse)
      : null;

  const activeSewerTraceForThisAsset: SewerTraceResponse | null =
    sewerTrace && sewerTrace.target.asset_uid === feature.asset_uid ? sewerTrace : null;

  const hasSubcardPrimaryCta = Boolean(activeTraceForThisAsset || activeSewerTraceForThisAsset);
  const dispatchHandler = onDispatchIsolation ?? onCreateIsolationWo;

  const encUid = encodeURIComponent(feature.asset_uid);

  return (
    <PanelShell
      onClose={onClose}
      eyebrow={(feature.domain || "ASSET").toUpperCase()}
      title={feature.asset_uid}
    >
      <p className="font-mono text-xs text-slate-400">
        {[
          feature.class_code,
          detail?.diameter_mm ? `${detail.diameter_mm}mm` : null,
          detail?.material ?? null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <dl className="mt-2.5 grid grid-cols-2 gap-y-1 text-sm">
        <Tag label="Status" value={effectiveStatus} />
        <Tag label="Condition" value={effectiveCondition ?? "—"} />
      </dl>

      {/* 3-Button Smart Action Strip - strictly one #67e8f9 primary CTA */}
      <div
        role="group"
        aria-label="Asset smart actions"
        className="mt-3 grid grid-cols-3 gap-1.5 border-y border-dashed border-slate-800 py-2.5"
      >
        {isHydrant ? (
          <>
            <Button
              size="sm"
              variant={hasSubcardPrimaryCta ? "secondary" : "primary"}
              className="w-full"
              onClick={() => setResidualOpen(true)}
            >
              Log Residual
            </Button>
            {onRunIsolation ? (
              <Button
                size="sm"
                variant="secondary"
                className="w-full"
                disabled={isolationLoading}
                onClick={() => onRunIsolation(feature.asset_uid, isolationRadiusM)}
              >
                {isolationLoading ? "Tracing…" : "Isolate"}
              </Button>
            ) : (
              <Link
                to={`/${encSlug}/inspections?new=1&asset_uid=${encUid}`}
                className="btn-secondary btn-sm text-center"
              >
                + Inspect
              </Link>
            )}
            <Link
              to={`/${encSlug}/work-orders?new=1&asset_uid=${encUid}`}
              className="btn-ghost btn-sm text-center"
            >
              + New WO
            </Link>
          </>
        ) : isWaterAsset ? (
          <>
            {onRunIsolation ? (
              <Button
                size="sm"
                variant={hasSubcardPrimaryCta ? "secondary" : "primary"}
                className="w-full"
                disabled={isolationLoading}
                aria-label="Find valves to isolate"
                onClick={() => onRunIsolation(feature.asset_uid, isolationRadiusM)}
              >
                {isolationLoading ? "Tracing…" : "Isolate"}
              </Button>
            ) : (
              <Link
                to={`/${encSlug}/work-orders?new=1&asset_uid=${encUid}`}
                className="btn-primary btn-sm text-center"
              >
                + New WO
              </Link>
            )}
            <Button
              size="sm"
              variant="secondary"
              className="w-full"
              onClick={() => setResidualOpen(true)}
            >
              Log Residual
            </Button>
            <Link
              to={`/${encSlug}/work-orders?new=1&asset_uid=${encUid}`}
              className="btn-ghost btn-sm text-center"
            >
              + New WO
            </Link>
          </>
        ) : isSewerAsset ? (
          <>
            {onRunSewerTrace ? (
              <Button
                size="sm"
                variant={hasSubcardPrimaryCta ? "secondary" : "primary"}
                className="w-full"
                disabled={sewerLoading}
                onClick={() => onRunSewerTrace(feature.asset_uid)}
              >
                {sewerLoading ? "Tracing…" : "Sewer Trace"}
              </Button>
            ) : (
              <Link
                to={`/${encSlug}/work-orders?new=1&asset_uid=${encUid}`}
                className="btn-primary btn-sm text-center"
              >
                + New WO
              </Link>
            )}
            <Link
              to={`/${encSlug}/work-orders?new=1&asset_uid=${encUid}`}
              className="btn-secondary btn-sm text-center"
            >
              + New WO
            </Link>
            <Link
              to={`/${encSlug}/inspections?new=1&asset_uid=${encUid}`}
              className="btn-ghost btn-sm text-center"
            >
              + Inspect
            </Link>
          </>
        ) : (
          <>
            <Link
              to={`/${encSlug}/work-orders?new=1&asset_uid=${encUid}`}
              className="btn-primary btn-sm text-center"
            >
              + New WO
            </Link>
            <Link
              to={`/${encSlug}/inspections?new=1&asset_uid=${encUid}`}
              className="btn-secondary btn-sm text-center"
            >
              + Inspect
            </Link>
            <Link to={`/${encSlug}/assets/${encUid}`} className="btn-ghost btn-sm text-center">
              Details
            </Link>
          </>
        )}
      </div>

      {/* Hydrant 1-tap Bag Out of Service / Return to Service */}
      {isHydrant && (
        <div className="mt-3">
          <HydrantBagControl
            assetUid={feature.asset_uid}
            bagged={isBagged}
            bagStatus={bagStatus}
            canEdit={canEditAssets}
            onUpdated={(res) => {
              handleHydrantBagUpdate(res);
            }}
          />
        </div>
      )}

      {/* Editable monospace Tie Notes for Valves, Hydrants, Manholes, Curb Stops & Cleanouts */}
      {supportsTieNotes && (
        <div className="mt-3">
          <AssetTieNotesEditor
            assetUid={feature.asset_uid}
            tieNotes={effectiveTieNotes}
            canEdit={canEditAssets}
            onSaved={onAssetMutated}
          />
        </div>
      )}

      {/* ORO Impact Review Card when valve isolation trace is active */}
      {isWaterAsset && activeTraceForThisAsset && (
        <div className="mt-3">
          <OroImpactCard
            trace={activeTraceForThisAsset}
            radiusM={isolationRadiusM}
            loading={isolationLoading}
            canCreateWo={canCreateWo}
            encodedSlug={encSlug}
            dispatching={isolationDispatching}
            dispatchedWoNumber={dispatchedIsolationWo}
            onRerunRadius={onRunIsolation ? (r) => onRunIsolation(feature.asset_uid, r) : undefined}
            onClear={onClearIsolation}
            onFocusAsset={onFocusIsolationAsset}
            onDispatchIsolation={dispatchHandler}
          />
        </div>
      )}
      {isWaterAsset && isolationError && (
        <div className="mt-2">
          <Alert>{isolationError}</Alert>
        </div>
      )}

      {/* Sewer Clearing Overlay summary when sewer trace is active */}
      {isSewerAsset && activeSewerTraceForThisAsset && (
        <div className="mt-3">
          <SewerTracePanel
            trace={activeSewerTraceForThisAsset}
            canCreateWo={canCreateWo}
            encodedSlug={encSlug}
            dispatching={sewerDispatching}
            dispatchedWoNumber={dispatchedSewerWo}
            onClear={onClearSewerTrace}
            onFocusAsset={onFocusSewerAsset}
            onDispatchVacTruck={onDispatchSewerVac}
          />
        </div>
      )}
      {isSewerAsset && sewerError && (
        <div className="mt-2">
          <Alert>{sewerError}</Alert>
        </div>
      )}

      <div className="mt-4 flex flex-col gap-1.5 border-t border-dashed border-slate-800 pt-3">
        <Link
          to={`/${encSlug}/assets/${encUid}`}
          className="text-sm text-signal hover:text-cyan-100 hover:underline"
        >
          Open asset details →
        </Link>
        <Link
          to={`/${encSlug}/work-orders?asset_uid=${encUid}`}
          className="text-sm text-slate-300 hover:text-cyan-100 hover:underline"
        >
          View work orders for this asset →
        </Link>
      </div>

      {isWaterAsset && (
        <QuickResidualModal
          open={residualOpen}
          assetUid={feature.asset_uid}
          onClose={() => setResidualOpen(false)}
        />
      )}
    </PanelShell>
  );

  function handleHydrantBagUpdate(res: HydrantBagResponse) {
    void assetDetailQuery.refetch();
    onAssetMutated?.();
    return res;
  }
}

function AssetTieNotesEditor({
  assetUid,
  tieNotes,
  canEdit,
  onSaved,
}: {
  assetUid: string;
  tieNotes: string | null;
  canEdit: boolean;
  onSaved?: () => void;
}) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(tieNotes ?? "");
  const [saveError, setSaveError] = useState<string | null>(null);
  const inputId = useId();

  const saveMutation = useMutation({
    mutationFn: (nextTieNotes: string | null) => updateAsset(assetUid, { tie_notes: nextTieNotes }),
    onSuccess: async (_updated, nextTieNotes) => {
      const previousTieNotes = tieNotes;
      setEditing(false);
      setSaveError(null);
      await queryClient.invalidateQueries({ queryKey: ["map-asset-detail", assetUid] });
      onSaved?.();
      if (previousTieNotes !== nextTieNotes) {
        showToast({
          tone: "success",
          message: `Saved tie notes for ${assetUid}.`,
          action: {
            label: "Undo",
            onClick: () => {
              void updateAsset(assetUid, { tie_notes: previousTieNotes })
                .then(() =>
                  queryClient.invalidateQueries({ queryKey: ["map-asset-detail", assetUid] }),
                )
                .then(() => {
                  onSaved?.();
                  showToast({ tone: "info", message: `Reverted tie notes for ${assetUid}.` });
                })
                .catch((err) => showToast({ tone: "danger", message: translateApiError(err) }));
            },
          },
        });
      }
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        setEditing(false);
        setSaveError(null);
        showToast({
          tone: "info",
          message: `Tie notes for ${assetUid} saved offline: will sync when you reconnect.`,
        });
        return;
      }
      setSaveError(translateApiError(err));
    },
  });

  return (
    <section className="rounded border border-slate-800 bg-slate-950/60 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={editing ? inputId : undefined} className="section-label">
          Tie Notes
        </label>
        {canEdit && !editing && (
          <button
            type="button"
            onClick={() => {
              setDraft(tieNotes ?? "");
              setSaveError(null);
              setEditing(true);
            }}
            className="field-target inline-flex min-h-11 items-center rounded px-2 font-mono text-[10px] uppercase tracking-wider text-signal hover:bg-slate-800/70 hover:text-cyan-100"
          >
            Edit
          </button>
        )}
      </div>

      {editing ? (
        <div className="mt-1.5 space-y-2">
          <textarea
            id={inputId}
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="e.g. 3.4m N of hydro pole #42, 1.5m W of curb"
            className="input mt-0 font-mono text-xs"
          />
          {saveError && <Alert>{saveError}</Alert>}
          <div className="flex items-center justify-end gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              disabled={saveMutation.isPending}
              onClick={() => {
                setEditing(false);
                setSaveError(null);
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={saveMutation.isPending}
              onClick={() => {
                const trimmed = draft.trim();
                saveMutation.mutate(trimmed ? trimmed : null);
              }}
            >
              {saveMutation.isPending ? "Saving…" : "Save tie notes"}
            </Button>
          </div>
        </div>
      ) : (
        <p className="mt-1 whitespace-pre-wrap rounded border border-slate-800/80 bg-slate-900/70 px-2 py-1.5 font-mono text-xs text-slate-200">
          {tieNotes ? tieNotes : <span className="text-slate-400">No tie notes recorded.</span>}
        </p>
      )}
    </section>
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
      className="absolute inset-x-2 bottom-2 z-20 max-h-[65vh] overflow-y-auto rounded-md border border-slate-700 bg-slate-900/95 p-4 backdrop-blur md:inset-x-auto md:bottom-auto md:right-4 md:top-16 md:max-h-[calc(100%-5rem)] md:w-96 md:overflow-y-auto"
      role="region"
      aria-label="Selected feature"
    >
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-mono text-[10px] font-medium uppercase tracking-wider text-slate-400">
            {eyebrow}
          </p>
          <h3 className="font-mono text-base text-slate-100">{title}</h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="field-target flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded border border-slate-700 bg-slate-950/70 text-slate-300 transition-colors hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100"
        >
          <svg
            aria-hidden="true"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.25"
            strokeLinecap="round"
            className="h-4 w-4"
          >
            <line x1="6" y1="6" x2="18" y2="18" />
            <line x1="18" y1="6" x2="6" y2="18" />
          </svg>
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
