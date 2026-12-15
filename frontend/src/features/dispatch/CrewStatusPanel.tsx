import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { EmptyState } from "../../components/States";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import {
  CREW_DISPATCH_STATUS_OPTIONS,
  EQUIPMENT_KIT_OPTIONS,
  type CrewDispatchStatus,
  type DispatchCrew,
  type UpdateCrewStatusPayload,
} from "../../lib/dispatchApi";
import { formatRelative } from "../../lib/format";

export interface CrewStatusPanelProps {
  crews: DispatchCrew[];
  slug: string;
  canMutate: boolean;
  selectedCrewId?: number | null;
  onSelectCrew?: (crew: DispatchCrew) => void;
  onUpdateCrew: (crewId: number, payload: UpdateCrewStatusPayload) => void | Promise<void>;
  updatingCrewId?: number | null;
}

const STATUS_META: Record<CrewDispatchStatus, { label: string; tone: PillTone }> = {
  available: { label: "Available", tone: "success" },
  en_route: { label: "En Route", tone: "info" },
  on_site: { label: "On Site", tone: "warning" },
  out_of_service: { label: "Out of Service", tone: "danger" },
};

const KIT_LABELS: Record<string, string> = Object.fromEntries(
  EQUIPMENT_KIT_OPTIONS.map((k) => [k.code, k.label]),
);

const STATUS_SORT_ORDER: Record<CrewDispatchStatus, number> = {
  available: 0,
  en_route: 1,
  on_site: 2,
  out_of_service: 3,
};

function formatKitLabel(code: string): string {
  if (KIT_LABELS[code]) return KIT_LABELS[code];
  return code
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function CrewStatusPanel({
  crews,
  slug,
  canMutate,
  selectedCrewId = null,
  onSelectCrew,
  onUpdateCrew,
  updatingCrewId = null,
}: CrewStatusPanelProps) {
  const [statusFilter, setStatusFilter] = useState<"all" | CrewDispatchStatus>("all");
  const encSlug = encodeURIComponent(slug);

  const counts = useMemo(() => {
    const map: Record<"all" | CrewDispatchStatus, number> = {
      all: crews.length,
      available: 0,
      en_route: 0,
      on_site: 0,
      out_of_service: 0,
    };
    for (const crew of crews) {
      if (crew.dispatch_status in map) {
        map[crew.dispatch_status] += 1;
      }
    }
    return map;
  }, [crews]);

  const filteredCrews = useMemo(() => {
    const list =
      statusFilter === "all" ? crews : crews.filter((c) => c.dispatch_status === statusFilter);
    return [...list].sort((a, b) => {
      const aClocked = a.clocked_in_count > 0 || a.clocked_in ? 0 : 1;
      const bClocked = b.clocked_in_count > 0 || b.clocked_in ? 0 : 1;
      if (aClocked !== bClocked) return aClocked - bClocked;
      const statusDiff =
        (STATUS_SORT_ORDER[a.dispatch_status] ?? 9) - (STATUS_SORT_ORDER[b.dispatch_status] ?? 9);
      if (statusDiff !== 0) return statusDiff;
      return a.name.localeCompare(b.name);
    });
  }, [crews, statusFilter]);

  function handleStatusSwitch(crew: DispatchCrew, nextStatus: CrewDispatchStatus) {
    if (!canMutate || crew.dispatch_status === nextStatus || updatingCrewId === crew.id) return;
    void onUpdateCrew(crew.id, { dispatch_status: nextStatus });
  }

  function handleKitToggle(crew: DispatchCrew, kitCode: string) {
    if (!canMutate || updatingCrewId === crew.id) return;
    const current = crew.equipment_kits ?? [];
    const exists = current.includes(kitCode);
    const nextKits = exists ? current.filter((k) => k !== kitCode) : [...current, kitCode];
    void onUpdateCrew(crew.id, { equipment_kits: nextKits });
  }

  return (
    <div className="space-y-3">
      {/* Status filter strip */}
      <div
        role="group"
        aria-label="Filter crews by dispatch status"
        className="flex flex-wrap items-center gap-1.5 border-b border-dashed border-slate-800 pb-2.5"
      >
        <button
          type="button"
          onClick={() => setStatusFilter("all")}
          aria-pressed={statusFilter === "all"}
          className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors ${
            statusFilter === "all"
              ? "border-signal/50 bg-signal/15 text-signal"
              : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700 hover:text-slate-100"
          }`}
        >
          <span>All</span>
          <span className="tabular-nums text-slate-400">{counts.all}</span>
        </button>
        {CREW_DISPATCH_STATUS_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            onClick={() => setStatusFilter(opt.value)}
            aria-pressed={statusFilter === opt.value}
            className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 font-mono text-[11px] uppercase tracking-wider transition-colors ${
              statusFilter === opt.value
                ? "border-signal/50 bg-signal/15 text-signal"
                : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700 hover:text-slate-100"
            }`}
          >
            <span>{opt.label}</span>
            <span className="tabular-nums text-slate-400">{counts[opt.value]}</span>
          </button>
        ))}
      </div>

      {filteredCrews.length === 0 ? (
        <EmptyState
          title={
            crews.length === 0
              ? "No active crews on the dispatch board."
              : "No crews match the selected status filter."
          }
          hint={
            crews.length === 0
              ? "Clocked-in field crews and assigned trucks appear here automatically."
              : "Select All to view every crew on shift."
          }
        />
      ) : (
        <ul className="space-y-3" aria-label="Clocked-in crews">
          {filteredCrews.map((crew) => {
            const statusMeta = STATUS_META[crew.dispatch_status] ?? {
              label: crew.dispatch_status,
              tone: "neutral" as PillTone,
            };
            const isSelected = selectedCrewId === crew.id;
            const isUpdating = updatingCrewId === crew.id;
            const equippedKits = crew.equipment_kits ?? [];
            const vehicles = crew.vehicles ?? [];
            const extraKits = equippedKits.filter(
              (code) => !EQUIPMENT_KIT_OPTIONS.some((opt) => opt.code === code),
            );
            const allKitCodes = [...EQUIPMENT_KIT_OPTIONS.map((opt) => opt.code), ...extraKits];

            return (
              <li
                key={crew.id}
                className={`rounded-md border p-3 transition-colors ${
                  isSelected
                    ? "border-signal/60 bg-signal/5"
                    : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
                }`}
              >
                {/* Header row: crew identity, status pill, map focus */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {onSelectCrew ? (
                        <button
                          type="button"
                          onClick={() => onSelectCrew(crew)}
                          className="truncate text-left text-sm font-semibold text-slate-100 hover:text-signal"
                        >
                          {crew.name}
                        </button>
                      ) : (
                        <h3 className="truncate text-sm font-semibold text-slate-100">
                          {crew.name}
                        </h3>
                      )}
                      <StatusPill dot tone={statusMeta.tone}>
                        {statusMeta.label}
                      </StatusPill>
                      {isUpdating && (
                        <span className="font-mono text-[10px] uppercase tracking-wider text-signal">
                          Saving…
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-slate-400">
                      <span>
                        {crew.clocked_in_count > 0
                          ? `${crew.clocked_in_count}/${crew.member_count} clocked in`
                          : `${crew.member_count} ${crew.member_count === 1 ? "member" : "members"}`}
                      </span>
                      {crew.lead_name && <span>Lead: {crew.lead_name}</span>}
                      {crew.service_area_name && <span>{crew.service_area_name}</span>}
                      {crew.location_updated_at && (
                        <span>GPS {formatRelative(crew.location_updated_at)}</span>
                      )}
                    </div>
                  </div>
                  {onSelectCrew && crew.location && (
                    <button
                      type="button"
                      onClick={() => onSelectCrew(crew)}
                      aria-label={`Locate ${crew.name} on map`}
                      className="rounded border border-slate-700 bg-slate-950/70 px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-slate-300 transition-colors hover:border-signal/50 hover:text-signal"
                    >
                      Locate
                    </button>
                  )}
                </div>

                {/* Vehicles + Active WO strip */}
                {(vehicles.length > 0 || crew.active_wo_number) && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-dashed border-slate-800 pt-2">
                    {vehicles.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                          Trucks:
                        </span>
                        {vehicles.map((vehicle) => (
                          <span
                            key={vehicle}
                            className="rounded border border-slate-700/80 bg-slate-950/70 px-1.5 py-0.5 font-mono text-[11px] text-slate-200"
                          >
                            {vehicle}
                          </span>
                        ))}
                      </div>
                    )}
                    {crew.active_wo_number && (
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                          Active WO:
                        </span>
                        <Link
                          to={`/${encSlug}/work-orders/${encodeURIComponent(crew.active_wo_number)}`}
                          className="font-mono text-xs font-medium text-signal hover:underline"
                        >
                          {crew.active_wo_number}
                        </Link>
                        {crew.active_wo_title && (
                          <span className="max-w-[14rem] truncate text-xs text-slate-300">
                            · {crew.active_wo_title}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* 1-tap Status Switcher */}
                <div className="mt-2.5 border-t border-dashed border-slate-800 pt-2.5">
                  <p className="section-label mb-1.5">Status</p>
                  <div
                    role="group"
                    aria-label={`Dispatch status for ${crew.name}`}
                    className="grid grid-cols-2 gap-1.5 sm:grid-cols-4"
                  >
                    {CREW_DISPATCH_STATUS_OPTIONS.map((opt) => {
                      const active = crew.dispatch_status === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          disabled={!canMutate || isUpdating}
                          aria-pressed={active}
                          onClick={() => handleStatusSwitch(crew, opt.value)}
                          className={`rounded border px-2 py-1 text-center font-mono text-[11px] uppercase tracking-wider transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                            active
                              ? "border-signal/60 bg-signal/15 font-medium text-cyan-100"
                              : "border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700 hover:text-slate-100"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Equipment Kits + Quick Toggle */}
                <div className="mt-2.5 border-t border-dashed border-slate-800 pt-2.5">
                  <div className="mb-1.5 flex items-baseline justify-between">
                    <p className="section-label">Equipment Kits</p>
                    <span className="font-mono text-[10px] tabular-nums text-slate-400">
                      {equippedKits.length} equipped
                    </span>
                  </div>
                  <div
                    role="group"
                    aria-label={`Equipment kits for ${crew.name}`}
                    className="flex flex-wrap gap-1.5"
                  >
                    {allKitCodes.map((code) => {
                      const equipped = equippedKits.includes(code);
                      return (
                        <button
                          key={code}
                          type="button"
                          disabled={!canMutate || isUpdating}
                          aria-pressed={equipped}
                          onClick={() => handleKitToggle(crew, code)}
                          className={`rounded border px-2 py-0.5 font-mono text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                            equipped
                              ? "border-signal/50 bg-signal/15 text-cyan-100"
                              : "border-slate-800 bg-slate-950/50 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                          }`}
                        >
                          {equipped ? "✓ " : "+ "}
                          {formatKitLabel(code)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
