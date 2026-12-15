import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "../../components/Button";
import { StatusPill } from "../../components/StatusPill";
import {
  doorHangerPdfUrl,
  type OroAssetSummary,
  type OroIsolationTraceResponse,
} from "../../lib/oroApi";

interface Props {
  trace: OroIsolationTraceResponse;
  radiusM: number;
  loading?: boolean;
  canCreateWo?: boolean;
  encodedSlug?: string;
  dispatching?: boolean;
  dispatchedWoNumber?: string | null;
  onRerunRadius?: (radiusM: number) => void;
  onClear?: () => void;
  onFocusAsset?: (asset: OroAssetSummary) => void;
  onDispatchIsolation?: (trace: OroIsolationTraceResponse) => void;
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
  onRerunRadius,
  onClear,
  onFocusAsset,
  onDispatchIsolation,
}: Props) {
  const [showAllAddresses, setShowAllAddresses] = useState(false);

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

  const visibleAddresses = showAllAddresses ? affectedAddresses : affectedAddresses.slice(0, 6);

  const pdfHref = doorHangerPdfUrl(trace.target.asset_uid, {
    spatial_fallback: trace.mode === "spatial_fallback",
    radius_m: trace.radius_m ?? radiusM,
  });

  return (
    <section
      aria-label="ORO isolation impact review"
      className="space-y-3 rounded-md border border-slate-800 bg-slate-950/60 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-slate-800 pb-2">
        <span className="section-label-signal">ORO Impact Review</span>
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
        <div className="rounded border border-rose-500/40 bg-rose-500/10 px-1.5 py-1.5">
          <p className="font-mono text-base font-semibold text-rose-200 tabular-nums">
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
        <div className="rounded border border-slate-700 bg-slate-900/80 px-1.5 py-1.5">
          <p className="font-mono text-base font-semibold text-slate-100 tabular-nums">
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
                <span className="ml-1 font-mono text-[11px] text-slate-300">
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
          className="space-y-1.5 rounded border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs"
        >
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-amber-200">
            Blast-radius expanded · {skippedValves.length || blastDelta?.skipped_valve_count || 0}{" "}
            seized valve
            {(skippedValves.length || blastDelta?.skipped_valve_count || 0) === 1 ? "" : "s"}{" "}
            bypassed
          </p>
          {blastDelta && (
            <p className="font-mono text-[11px] text-amber-100">
              +{blastDelta.extra_buildings} bldgs · +{blastDelta.extra_occupants} people · +
              {blastDelta.extra_hydrants} hydrants · +{blastDelta.extra_valves_to_close} valves
            </p>
          )}
          {skippedValves.length > 0 && (
            <ul className="space-y-0.5 font-mono text-[11px] text-slate-200">
              {skippedValves.map((sv) => (
                <li key={sv.id} className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onFocusAsset?.(sv)}
                    className="field-target inline-flex min-h-11 items-center text-amber-200 hover:underline"
                  >
                    {sv.asset_uid}
                  </button>
                  <span className="truncate text-[10px] text-slate-300">
                    {sv.inoperable_reason ?? sv.status}
                  </span>
                </li>
              ))}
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
          <p className="font-mono text-[10px] uppercase tracking-wider text-rose-300">
            Valves to close ({trace.isolation_valves.length})
          </p>
          <ul className="max-h-36 space-y-1 overflow-y-auto pr-0.5">
            {trace.isolation_valves.map((v) => (
              <li key={v.id}>
                <button
                  type="button"
                  onClick={() => onFocusAsset?.(v)}
                  className="field-target flex min-h-11 w-full items-start justify-between gap-2 rounded border border-rose-500/30 bg-slate-900/80 px-2 py-1.5 text-left text-xs transition-colors hover:border-rose-400 hover:bg-rose-500/10"
                >
                  <span className="min-w-0">
                    <span className="block font-mono font-medium text-rose-200">{v.asset_uid}</span>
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

      {/* Out-of-service hydrants */}
      {trace.affected_hydrants.length > 0 && (
        <div className="space-y-1">
          <p className="font-mono text-[10px] uppercase tracking-wider text-amber-300">
            Out-of-service hydrants ({trace.affected_hydrants.length})
          </p>
          <ul className="max-h-24 space-y-1 overflow-y-auto pr-0.5">
            {trace.affected_hydrants.map((h) => (
              <li key={h.id}>
                <button
                  type="button"
                  onClick={() => onFocusAsset?.(h)}
                  className="field-target flex min-h-11 w-full items-center justify-between gap-2 rounded border border-slate-800 bg-slate-900/70 px-2 py-1 text-left text-xs hover:border-amber-400/50"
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

      {/* Actions: single primary CTA + printable door-hanger PDF */}
      <div className="flex flex-col gap-1.5 border-t border-dashed border-slate-800 pt-2.5">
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
        <a
          href={pdfHref}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-secondary btn-sm block w-full text-center"
        >
          Printable Door-Hanger PDF
        </a>
      </div>
    </section>
  );
}
