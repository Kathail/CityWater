import { createContext, type ReactNode, useContext, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "../../components/Button";
import { StatusPill } from "../../components/StatusPill";
import {
  doorHangerPdfUrl,
  type OroAssetSummary,
  type OroIsolationTraceResponse,
} from "../../lib/oroApi";

export interface OroImpactActionsContextValue {
  bypassedValveIds?: number[];
  baggingHydrantUid?: string | null;
  baggedHydrantUids?: ReadonlySet<string> | string[];
  onToggleBypassValve?: (valveId: number) => void;
  onBagHydrant?: (hydrant: OroAssetSummary) => void;
  onBagAllHydrants?: (hydrants: OroAssetSummary[]) => void;
  onOpenLocate?: () => void;
}

const OroImpactActionsContext = createContext<OroImpactActionsContextValue>({});

export function OroImpactActionsProvider({
  value,
  children,
}: {
  value: OroImpactActionsContextValue;
  children: ReactNode;
}) {
  return (
    <OroImpactActionsContext.Provider value={value}>{children}</OroImpactActionsContext.Provider>
  );
}

interface Props {
  trace: OroIsolationTraceResponse;
  radiusM: number;
  loading?: boolean;
  canCreateWo?: boolean;
  encodedSlug?: string;
  dispatching?: boolean;
  dispatchedWoNumber?: string | null;
  bypassedValveIds?: number[];
  baggingHydrantUid?: string | null;
  baggedHydrantUids?: ReadonlySet<string> | string[];
  onRerunRadius?: (radiusM: number) => void;
  onClear?: () => void;
  onFocusAsset?: (asset: OroAssetSummary) => void;
  onDispatchIsolation?: (trace: OroIsolationTraceResponse) => void;
  onToggleBypassValve?: (valveId: number) => void;
  onBagHydrant?: (hydrant: OroAssetSummary) => void;
  onOpenLocate?: () => void;
}

const RADIUS_OPTIONS = [50, 150, 300, 500];

export function OroImpactCard({
  trace,
  radiusM,
  loading = false,
  canCreateWo = false,
  encodedSlug = "",
  dispatching = false,
  dispatchedWoNumber = null,
  bypassedValveIds,
  baggingHydrantUid,
  baggedHydrantUids,
  onRerunRadius,
  onClear,
  onFocusAsset,
  onDispatchIsolation,
  onToggleBypassValve,
  onBagHydrant,
  onOpenLocate,
}: Props) {
  const [showAllAddresses, setShowAllAddresses] = useState(false);
  const ctx = useContext(OroImpactActionsContext);

  const effectiveBypassedValveIds = bypassedValveIds ?? ctx.bypassedValveIds ?? [];
  const effectiveBaggingHydrantUid =
    baggingHydrantUid !== undefined ? baggingHydrantUid : (ctx.baggingHydrantUid ?? null);
  const effectiveBaggedHydrantUids = baggedHydrantUids ?? ctx.baggedHydrantUids;
  const effectiveOnToggleBypassValve = onToggleBypassValve ?? ctx.onToggleBypassValve;
  const effectiveOnBagHydrant = onBagHydrant ?? ctx.onBagHydrant;
  const effectiveOnBagAllHydrants = ctx.onBagAllHydrants;
  const effectiveOnOpenLocate = onOpenLocate ?? ctx.onOpenLocate;

  const bypassedSet = new Set(effectiveBypassedValveIds);
  const baggedSet =
    effectiveBaggedHydrantUids instanceof Set
      ? effectiveBaggedHydrantUids
      : new Set(effectiveBaggedHydrantUids ?? []);

  const isHydrantBagged = (h: OroAssetSummary) =>
    Boolean(h.bagged) || h.status === "out_of_service" || baggedSet.has(h.asset_uid);

  const estimatedPeople =
    trace.impact?.estimated_people_affected ?? trace.summary.estimated_people_affected ?? 0;
  const buildingsAffected =
    trace.impact?.buildings_affected ??
    trace.summary.buildings_affected ??
    trace.affected_addresses?.length ??
    0;
  const unitsAffected = trace.impact?.units_affected ?? trace.summary.units_affected ?? 0;
  const oosHydrants = trace.impact?.out_of_service_hydrants ?? trace.summary.affected_hydrants ?? 0;
  const criticalFacilities = trace.critical_facilities ?? [];
  const skippedValves = trace.skipped_valves ?? [];
  const blastDelta = trace.impact?.blast_radius_delta;
  const affectedAddresses = trace.affected_addresses ?? [];
  const unbaggedHydrants = trace.affected_hydrants.filter((h) => !isHydrantBagged(h));

  const visibleAddresses = showAllAddresses ? affectedAddresses : affectedAddresses.slice(0, 6);

  const pdfHref = doorHangerPdfUrl(trace.target.asset_uid, {
    spatial_fallback: trace.mode === "spatial_fallback",
    radius_m: trace.radius_m ?? radiusM,
    bypass_valve_ids: effectiveBypassedValveIds,
  });

  const skippedCount = skippedValves.length || blastDelta?.skipped_valve_count || 0;

  return (
    <section
      aria-label="ORO isolation impact review"
      className="space-y-3 rounded-md border border-slate-800 bg-slate-950/60 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-slate-800 pb-2">
        <span className="section-label-signal">ORO Valve Isolation</span>
        <div className="flex items-center gap-2">
          <StatusPill tone={trace.mode === "topology" ? "success" : "warning"}>
            {trace.mode === "topology"
              ? "Topology trace"
              : `Nearby (${trace.radius_m ?? radiusM}m)`}
          </StatusPill>
          {onClear && (
            <button
              type="button"
              onClick={onClear}
              className="field-target inline-flex min-h-11 items-center rounded px-2 font-mono text-[10px] uppercase tracking-wider text-slate-400 hover:bg-slate-800/70 hover:text-slate-100"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {trace.mode === "spatial_fallback" && onRerunRadius && (
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
            Search radius
          </span>
          <div className="flex items-center gap-1" role="group" aria-label="Search radius">
            {RADIUS_OPTIONS.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => onRerunRadius(r)}
                disabled={loading}
                className={`field-target min-h-11 rounded px-2 py-1 font-mono text-[10px] ${
                  (trace.radius_m ?? radiusM) === r
                    ? "bg-signal/20 text-signal"
                    : "bg-slate-800 text-slate-400 hover:text-slate-100"
                }`}
              >
                {r}m
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Single editorial Instrument Serif hero numeral per screen */}
      <div className="flex items-end justify-between gap-3 border-b border-dashed border-slate-800 pb-3">
        <div>
          <p className="section-label">Est. people affected</p>
          <p
            data-testid="oro-hero-people"
            className="mt-1 font-display text-5xl leading-none text-slate-100 tabular-nums"
          >
            {estimatedPeople.toLocaleString()}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-right font-mono text-xs">
          <div>
            <span className="block text-[10px] uppercase tracking-wider text-slate-400">
              Buildings
            </span>
            <span className="font-semibold text-slate-100 tabular-nums">{buildingsAffected}</span>
          </div>
          <div>
            <span className="block text-[10px] uppercase tracking-wider text-slate-400">Units</span>
            <span className="font-semibold text-slate-100 tabular-nums">{unitsAffected}</span>
          </div>
        </div>
      </div>

      {/* Key ORO counts */}
      <div className="grid grid-cols-3 gap-1.5 text-center">
        <div className="rounded border border-signal/35 bg-signal/10 px-1.5 py-1.5">
          <p className="font-mono text-base font-semibold text-signal tabular-nums">
            {trace.summary.valves_to_close}
          </p>
          <p className="font-mono text-[9px] uppercase tracking-wider text-slate-300">Valves</p>
        </div>
        <div className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-1.5">
          <p className="font-mono text-base font-semibold text-amber-200 tabular-nums">
            {oosHydrants}
          </p>
          <p className="font-mono text-[9px] uppercase tracking-wider text-slate-300">
            OOS Hydrants
          </p>
        </div>
        <div className="rounded border border-rose-500/40 bg-rose-500/10 px-1.5 py-1.5">
          <p className="font-mono text-base font-semibold text-rose-200 tabular-nums">
            {trace.summary.affected_mains}
          </p>
          <p className="font-mono text-[9px] uppercase tracking-wider text-slate-300">Mains</p>
        </div>
      </div>

      {/* Critical facility alerts */}
      {criticalFacilities.length > 0 && (
        <div
          role="alert"
          className="space-y-1.5 rounded border border-rose-500/50 bg-rose-500/10 p-2.5 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-rose-200">
              Critical facility alert ({criticalFacilities.length})
            </span>
            <StatusPill tone="danger">Priority notice</StatusPill>
          </div>
          <ul className="space-y-1">
            {criticalFacilities.map((cf) => (
              <li key={cf.address_id} className="text-slate-100">
                <span className="font-mono text-[11px] uppercase text-rose-200">
                  {(cf.critical_facility_type ?? "facility").replace(/_/g, " ")}
                </span>
                {" · "}
                <span>{cf.full_address}</span>
                <span className="ml-1 font-mono text-[11px] text-slate-300 tabular-nums">
                  (~{cf.estimated_occupants})
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Seized / skipped valve blast-radius delta */}
      {(blastDelta?.triggered || skippedValves.length > 0) && (
        <div
          role="status"
          className="space-y-1.5 rounded border border-amber-500/45 bg-amber-500/10 p-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-amber-200">
              SEIZED VALVE BYPASS · {skippedCount} seized valve
              {skippedCount === 1 ? "" : "s"} bypassed
            </p>
            <StatusPill tone="warning">Blast-radius expanded</StatusPill>
          </div>
          {blastDelta && (
            <p className="font-mono text-[11px] text-amber-100 tabular-nums">
              +{blastDelta.extra_buildings} bldgs · +{blastDelta.extra_occupants} people · +
              {blastDelta.extra_hydrants} hydrants · +{blastDelta.extra_valves_to_close} valves
            </p>
          )}
          {skippedValves.length > 0 && (
            <ul className="space-y-1 font-mono text-[11px] text-slate-200">
              {skippedValves.map((sv) => {
                const isManuallyBypassed = bypassedSet.has(sv.id);
                return (
                  <li
                    key={sv.id}
                    className="flex items-center justify-between gap-2 rounded border border-amber-500/25 bg-slate-950/60 px-2 py-0.5"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onFocusAsset?.(sv)}
                        className="field-target inline-flex min-h-11 items-center text-amber-200 hover:underline"
                      >
                        {sv.asset_uid}
                      </button>
                      <span className="truncate text-[10px] text-slate-300">
                        {sv.inoperable_reason ?? (isManuallyBypassed ? "bypassed" : sv.status)}
                      </span>
                    </div>
                    {effectiveOnToggleBypassValve && isManuallyBypassed && (
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => effectiveOnToggleBypassValve(sv.id)}
                        title={`Restore ${sv.asset_uid}`}
                        className="field-target inline-flex min-h-11 shrink-0 items-center rounded border border-amber-400/50 bg-slate-900 px-2 py-1 font-mono text-[10px] font-medium uppercase tracking-wider text-amber-200 transition-colors hover:border-amber-300 hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Restore
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {/* Valves to close */}
      {trace.isolation_valves.length === 0 ? (
        <p className="rounded border border-dashed border-slate-700 bg-slate-900/60 p-2 text-xs text-slate-400">
          No operable valves found in range. Try widening the radius or adding network connections
          on the asset detail page.
        </p>
      ) : (
        <div className="space-y-1">
          <p className="font-mono text-[10px] uppercase tracking-wider text-signal">
            Valves to close ({trace.isolation_valves.length}) · Tie notes
          </p>
          <ul className="max-h-48 space-y-1.5 overflow-y-auto pr-0.5">
            {trace.isolation_valves.map((v) => (
              <li
                key={v.id}
                className="flex items-stretch gap-1.5 rounded border border-signal/30 bg-slate-900/80 px-2 py-1 transition-colors hover:border-signal/60"
              >
                <button
                  type="button"
                  onClick={() => onFocusAsset?.(v)}
                  className="field-target flex min-h-11 min-w-0 flex-1 items-start justify-between gap-2 py-0.5 text-left text-xs"
                >
                  <span className="flex min-w-0 items-start gap-2">
                    <span
                      aria-hidden="true"
                      className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-signal"
                    />
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-baseline gap-x-1.5 font-mono font-medium text-slate-100">
                        <span>{v.asset_uid}</span>
                        {v.turns_to_close != null && (
                          <span className="text-[10px] font-normal text-signal tabular-nums">
                            ({v.turns_to_close} turns)
                          </span>
                        )}
                      </span>
                      <span className="block truncate text-[11px] text-slate-400">
                        {[v.diameter_mm ? `${v.diameter_mm}mm` : null, v.address_cached ?? null]
                          .filter(Boolean)
                          .join(" · ") || "Water valve"}
                      </span>
                      {v.tie_notes && (
                        <span className="mt-0.5 block truncate font-mono text-[10px] text-slate-300">
                          Tie: {v.tie_notes}
                        </span>
                      )}
                    </span>
                  </span>
                  {v.distance_m !== undefined && (
                    <span className="shrink-0 pt-0.5 font-mono text-[10px] text-slate-400 tabular-nums">
                      {Math.round(v.distance_m)}m
                    </span>
                  )}
                </button>
                {effectiveOnToggleBypassValve && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => effectiveOnToggleBypassValve(v.id)}
                    title={`Simulate ${v.asset_uid} seized and bypass`}
                    className="field-target my-auto inline-flex min-h-11 shrink-0 items-center rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 font-mono text-[10px] font-medium uppercase tracking-wider text-amber-200 transition-colors hover:border-amber-400 hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Seized? Bypass
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Out-of-service hydrants */}
      {trace.affected_hydrants.length > 0 && (
        <div className="space-y-1">
          <p className="font-mono text-[10px] uppercase tracking-wider text-amber-300">
            Out-of-service hydrants ({trace.affected_hydrants.length})
          </p>
          <ul className="max-h-36 space-y-1 overflow-y-auto pr-0.5">
            {trace.affected_hydrants.map((h) => {
              const bagged = isHydrantBagged(h);
              const isBaggingThis = effectiveBaggingHydrantUid === h.asset_uid;
              return (
                <li
                  key={h.id}
                  className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-900/70 px-2 py-0.5 hover:border-amber-400/50"
                >
                  <button
                    type="button"
                    onClick={() => onFocusAsset?.(h)}
                    className="field-target flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 text-left text-xs"
                  >
                    <span className="min-w-0">
                      <span className="block font-mono text-amber-200">{h.asset_uid}</span>
                      {h.address_cached && (
                        <span className="block truncate text-[10px] text-slate-400">
                          {h.address_cached}
                        </span>
                      )}
                    </span>
                    {h.distance_m !== undefined && (
                      <span className="shrink-0 font-mono text-[10px] text-slate-400 tabular-nums">
                        {Math.round(h.distance_m)}m
                      </span>
                    )}
                  </button>
                  {bagged ? (
                    <StatusPill tone="danger">Bagged OOS</StatusPill>
                  ) : (
                    effectiveOnBagHydrant && (
                      <button
                        type="button"
                        disabled={effectiveBaggingHydrantUid !== null}
                        onClick={() => effectiveOnBagHydrant(h)}
                        title={`Bag ${h.asset_uid} out of service`}
                        className="field-target inline-flex min-h-11 shrink-0 items-center rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 font-mono text-[10px] font-medium uppercase tracking-wider text-rose-200 transition-colors hover:border-rose-400 hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isBaggingThis ? "Bagging…" : "Bag OOS"}
                      </button>
                    )
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Sorted affected civic addresses */}
      {affectedAddresses.length > 0 && (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <p className="font-mono text-[10px] uppercase tracking-wider text-slate-300">
              Affected addresses ({affectedAddresses.length})
            </p>
            {affectedAddresses.length > 6 && (
              <button
                type="button"
                onClick={() => setShowAllAddresses((v) => !v)}
                className="field-target inline-flex min-h-11 items-center rounded px-2 font-mono text-[10px] uppercase tracking-wider text-signal hover:bg-slate-800/70 hover:text-cyan-100"
              >
                {showAllAddresses ? "Show fewer" : `Show all ${affectedAddresses.length}`}
              </button>
            )}
          </div>
          <ul className="max-h-40 space-y-1 overflow-y-auto pr-0.5">
            {visibleAddresses.map((addr) => (
              <li
                key={addr.address_id}
                className="rounded border border-slate-800 bg-slate-900/60 px-2 py-1 text-xs"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-medium text-slate-100">{addr.full_address}</span>
                  <span className="shrink-0 font-mono text-[10px] text-slate-400 tabular-nums">
                    {addr.unit_count}u · ~{addr.estimated_occupants}p
                  </span>
                </div>
                {addr.curb_stop_tie_notes && (
                  <p className="mt-0.5 truncate font-mono text-[10px] text-slate-400">
                    CS: {addr.curb_stop_tie_notes}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 1-Tap Actions: single primary CTA + compact secondary actions */}
      <div className="space-y-1.5 border-t border-dashed border-slate-800 pt-2.5">
        <p className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
          1-Tap Actions
        </p>
        {dispatchedWoNumber && encodedSlug ? (
          <Link
            to={`/${encodedSlug}/work-orders/${encodeURIComponent(dispatchedWoNumber)}`}
            className="btn-primary btn-sm block w-full text-center font-mono"
          >
            Open Dispatched WO · {dispatchedWoNumber} →
          </Link>
        ) : (
          canCreateWo &&
          onDispatchIsolation &&
          trace.isolation_valves.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="primary"
              className="w-full"
              disabled={dispatching}
              onClick={() => onDispatchIsolation(trace)}
            >
              {dispatching ? "Dispatching Isolation WO…" : "Dispatch Isolation WO"}
            </Button>
          )
        )}
        <div className="flex flex-wrap items-stretch gap-1.5">
          <a
            href={pdfHref}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-secondary btn-sm field-target inline-flex min-h-11 flex-1 items-center justify-center whitespace-nowrap text-center"
          >
            Door-Hanger PDF
          </a>
          {effectiveOnOpenLocate && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="field-target min-h-11 flex-1 whitespace-nowrap"
              onClick={effectiveOnOpenLocate}
            >
              Locate Packet
            </Button>
          )}
          {effectiveOnBagHydrant && unbaggedHydrants.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="field-target min-h-11 flex-1 whitespace-nowrap border-rose-500/40 text-rose-200 hover:border-rose-400"
              disabled={effectiveBaggingHydrantUid !== null}
              onClick={() => {
                if (unbaggedHydrants.length === 1) {
                  effectiveOnBagHydrant(unbaggedHydrants[0]);
                } else if (effectiveOnBagAllHydrants) {
                  effectiveOnBagAllHydrants(unbaggedHydrants);
                } else {
                  for (const h of unbaggedHydrants) {
                    effectiveOnBagHydrant(h);
                  }
                }
              }}
            >
              {effectiveBaggingHydrantUid !== null
                ? "Bagging…"
                : unbaggedHydrants.length === 1
                  ? `Bag ${unbaggedHydrants[0].asset_uid}`
                  : `Bag all OOS (${unbaggedHydrants.length})`}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
