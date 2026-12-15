import { Link } from "react-router-dom";
import { Button } from "../../components/Button";
import { StatusPill } from "../../components/StatusPill";
import type { OroAssetSummary, SewerTraceResponse } from "../../lib/oroApi";

interface Props {
  trace: SewerTraceResponse;
  canCreateWo?: boolean;
  encodedSlug?: string;
  dispatching?: boolean;
  dispatchedWoNumber?: string | null;
  onClear?: () => void;
  onFocusAsset?: (asset: OroAssetSummary) => void;
  onDispatchVacTruck?: (trace: SewerTraceResponse) => void;
}

export function SewerTracePanel({
  trace,
  canCreateWo = false,
  encodedSlug = "",
  dispatching = false,
  dispatchedWoNumber = null,
  onClear,
  onFocusAsset,
  onDispatchVacTruck,
}: Props) {
  const setupMh = trace.setup_manhole ?? null;
  const checkMh = trace.check_manhole ?? null;
  const homes = trace.upstream_surcharge_risk_homes ?? [];
  const pacp = trace.pacp_defects ?? [];

  return (
    <section
      aria-label="Sewer clearing trace summary"
      className="space-y-3 rounded-md border border-slate-800 bg-slate-950/60 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-slate-800 pb-2">
        <span className="section-label-signal">Sewer Clearing Overlay</span>
        <div className="flex items-center gap-2">
          <StatusPill tone={trace.mode === "topology" ? "success" : "warning"}>
            {trace.mode === "topology" ? "Gravity flow" : "Spatial nearby"}
          </StatusPill>
          {onClear && (
            <button
              type="button"
              onClick={onClear}
              className="font-mono text-[10px] uppercase tracking-wider text-slate-400 hover:text-slate-100"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* SETUP MH & CHECK MH cards */}
      <div className="space-y-2">
        <ManholeCard
          badgeLabel="SETUP MH"
          subtitle="Downstream vac / jetter setup"
          tone="emerald"
          manhole={setupMh}
          onFocus={onFocusAsset}
        />
        <ManholeCard
          badgeLabel="CHECK MH"
          subtitle="Upstream flow verification"
          tone="cyan"
          manhole={checkMh}
          onFocus={onFocusAsset}
        />
      </div>

      {/* Upstream surcharge-risk summary */}
      <div className="grid grid-cols-3 gap-1.5 text-center">
        <div className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-1.5">
          <p className="font-mono text-base font-semibold text-amber-200 tabular-nums">
            {trace.summary.surcharge_risk_buildings}
          </p>
          <p className="font-mono text-[9px] uppercase tracking-wider text-slate-300">Risk Homes</p>
        </div>
        <div className="rounded border border-slate-700 bg-slate-900/80 px-1.5 py-1.5">
          <p className="font-mono text-base font-semibold text-slate-100 tabular-nums">
            {trace.summary.surcharge_risk_occupants}
          </p>
          <p className="font-mono text-[9px] uppercase tracking-wider text-slate-300">Occupants</p>
        </div>
        <div className="rounded border border-slate-700 bg-slate-900/80 px-1.5 py-1.5">
          <p className="font-mono text-base font-semibold text-slate-100 tabular-nums">
            {trace.summary.pacp_defect_count}
          </p>
          <p className="font-mono text-[9px] uppercase tracking-wider text-slate-300">
            PACP Defects
          </p>
        </div>
      </div>

      {trace.summary.critical_facility_count > 0 && (
        <div
          role="alert"
          className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 font-mono text-[11px] text-rose-200"
        >
          {trace.summary.critical_facility_count} upstream critical facilit
          {trace.summary.critical_facility_count === 1 ? "y" : "ies"} in surcharge zone
        </div>
      )}

      {/* Upstream surcharge-risk homes list */}
      {homes.length > 0 && (
        <div className="space-y-1">
          <p className="font-mono text-[10px] uppercase tracking-wider text-amber-300">
            Upstream surcharge-risk homes ({homes.length})
          </p>
          <ul className="max-h-32 space-y-1 overflow-y-auto pr-0.5">
            {homes.map((h) => (
              <li
                key={h.address_id}
                className="rounded border border-slate-800 bg-slate-900/70 px-2 py-1 text-xs"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-medium text-slate-100">{h.full_address}</span>
                  <span className="shrink-0 font-mono text-[10px] text-slate-400 tabular-nums">
                    {h.unit_count}u · ~{h.estimated_occupants}p
                  </span>
                </div>
                {h.cleanout_tie_notes && (
                  <p className="mt-0.5 truncate font-mono text-[10px] text-slate-400">
                    CO: {h.cleanout_tie_notes}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Latest PACP / CCTV defects */}
      {pacp.length > 0 && (
        <div className="space-y-1">
          <p className="font-mono text-[10px] uppercase tracking-wider text-slate-300">
            Latest PACP / CCTV defects ({trace.summary.pacp_defect_count})
          </p>
          <ul className="max-h-36 space-y-1.5 overflow-y-auto pr-0.5">
            {pacp.map((insp) => (
              <li
                key={insp.inspection_number}
                className="rounded border border-slate-800 bg-slate-900/70 p-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-medium text-slate-100">
                    {insp.inspection_number}
                    {insp.asset_uid ? ` · ${insp.asset_uid}` : ""}
                  </span>
                  {insp.structural_rating !== null && (
                    <StatusPill tone={insp.structural_rating >= 4 ? "danger" : "warning"}>
                      SR {insp.structural_rating}
                    </StatusPill>
                  )}
                </div>
                {insp.defects.length > 0 ? (
                  <ul className="mt-1 space-y-0.5 font-mono text-[10px] text-slate-300">
                    {insp.defects.slice(0, 4).map((d, idx) => (
                      <li key={`${insp.inspection_number}-def-${idx}`} className="truncate">
                        {d.code ?? "OBS"}
                        {d.distance_m !== null && d.distance_m !== undefined
                          ? ` @ ${d.distance_m}m`
                          : ""}
                        {d.severity ? ` · sev ${d.severity}` : ""}
                        {d.remarks ? ` — ${d.remarks}` : ""}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1 text-[11px] text-slate-400">No coded defects recorded.</p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 1-click Vac Truck Dispatch (single primary CTA) */}
      <div className="border-t border-dashed border-slate-800 pt-2.5">
        {dispatchedWoNumber && encodedSlug ? (
          <Link
            to={`/${encodedSlug}/work-orders/${encodeURIComponent(dispatchedWoNumber)}`}
            className="btn-primary btn-sm block w-full text-center font-mono"
          >
            Open Vac Truck WO · {dispatchedWoNumber} →
          </Link>
        ) : (
          canCreateWo &&
          onDispatchVacTruck && (
            <Button
              type="button"
              size="sm"
              variant="primary"
              className="w-full"
              disabled={dispatching}
              onClick={() => onDispatchVacTruck(trace)}
            >
              {dispatching ? "Dispatching Vac Truck…" : "Dispatch Vac Truck"}
            </Button>
          )
        )}
      </div>
    </section>
  );
}

function ManholeCard({
  badgeLabel,
  subtitle,
  tone,
  manhole,
  onFocus,
}: {
  badgeLabel: string;
  subtitle: string;
  tone: "emerald" | "cyan";
  manhole: OroAssetSummary | null;
  onFocus?: (asset: OroAssetSummary) => void;
}) {
  const borderClass = tone === "emerald" ? "border-emerald-500/40" : "border-signal/40";
  const pillClass =
    tone === "emerald"
      ? "bg-emerald-500/15 text-emerald-200 ring-emerald-500/30"
      : "bg-signal/15 text-signal ring-signal/30";

  return (
    <div className={`rounded border ${borderClass} bg-slate-900/80 p-2.5`}>
      <div className="flex items-center justify-between gap-2">
        <span
          className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider ring-1 ${pillClass}`}
        >
          {badgeLabel}
        </span>
        <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
          {subtitle}
        </span>
      </div>
      {manhole ? (
        <div className="mt-1.5 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => onFocus?.(manhole)}
              className="font-mono text-xs font-semibold text-slate-100 hover:text-signal hover:underline"
            >
              {manhole.asset_uid}
            </button>
            {manhole.distance_m !== undefined && (
              <span className="font-mono text-[10px] text-slate-400">
                {Math.round(manhole.distance_m)}m
              </span>
            )}
          </div>
          {manhole.address_cached && (
            <p className="truncate text-[11px] text-slate-400">{manhole.address_cached}</p>
          )}
          <p className="rounded border border-slate-800 bg-slate-950/70 px-2 py-1 font-mono text-[11px] text-slate-200">
            {manhole.tie_notes ? (
              manhole.tie_notes
            ) : (
              <span className="text-slate-400">No tie notes on file.</span>
            )}
          </p>
        </div>
      ) : (
        <p className="mt-1.5 text-xs text-slate-400">Not identified in current network graph.</p>
      )}
    </div>
  );
}
