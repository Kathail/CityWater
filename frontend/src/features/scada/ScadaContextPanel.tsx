import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Panel } from "../../components/Panel";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import { formatDateTime, formatRelative } from "../../lib/format";
import {
  acknowledgeScadaAlarm,
  getScadaContext,
  scadaContextQueryKey,
  type ScadaAlarm,
  type ScadaContextResponse,
  type ScadaPointCategory,
  type ScadaPointStatus,
  type ScadaTelemetryPoint,
} from "../../lib/scadaBactiApi";
import { translateApiError } from "../../lib/translateApiError";

export interface ScadaContextPanelProps {
  /** Scope telemetry to an asset UID. */
  assetUid?: string;
  /** Scope telemetry to a service area ID. */
  serviceAreaId?: number;
  /** Latitude for spatial telemetry lookup. */
  lat?: number;
  /** Longitude for spatial telemetry lookup. */
  lng?: number;
  /** Search radius in metres for spatial lookup. */
  radiusM?: number;
  /** When true, hides alarm acknowledgement actions (e.g. readonly role). */
  readOnly?: boolean;
  /** Tenant slug for linking auto-intaked WO/SR numbers when available. */
  tenantSlug?: string;
  /** Polling interval in ms; defaults to 30_000. Pass false to disable polling. */
  refetchInterval?: number | false;
  /** Optional close handler when rendered as an overlay panel beside the map. */
  onClose?: () => void;
  className?: string;
}

type GroupKey =
  | "zone_pressure"
  | "reservoir_tank"
  | "booster_pump"
  | "lift_station_wet_well"
  | "other";

const GROUP_ORDER: ReadonlyArray<{ key: GroupKey; label: string }> = [
  { key: "zone_pressure", label: "Zone Pressure" },
  { key: "reservoir_tank", label: "Reservoir / Tank Levels" },
  { key: "booster_pump", label: "Booster Pumps" },
  { key: "lift_station_wet_well", label: "Lift-Station Wet Wells" },
  { key: "other", label: "Other Telemetry" },
];

function classifyCategory(category: ScadaPointCategory): GroupKey {
  const norm = String(category).trim().toLowerCase();
  if (norm === "zone_pressure" || norm === "pressure" || norm.includes("pressure")) {
    return "zone_pressure";
  }
  if (
    norm === "reservoir_level" ||
    norm === "tank_level" ||
    norm === "reservoir" ||
    norm === "tank" ||
    norm.includes("reservoir") ||
    norm.includes("tank")
  ) {
    return "reservoir_tank";
  }
  if (norm === "booster_pump" || norm === "booster" || norm.includes("pump")) {
    return "booster_pump";
  }
  if (
    norm === "lift_station_wet_well" ||
    norm === "wet_well" ||
    norm === "lift_station" ||
    norm.includes("wet_well") ||
    norm.includes("lift")
  ) {
    return "lift_station_wet_well";
  }
  return "other";
}

function pointStatusTone(status: ScadaPointStatus): PillTone {
  const norm = String(status).trim().toLowerCase();
  if (norm === "alarm" || norm === "critical" || norm === "emergency") return "danger";
  if (norm === "warning" || norm === "warn") return "warning";
  if (norm === "normal" || norm === "ok") return "success";
  return "muted";
}

function alarmSeverityTone(severity: string): PillTone {
  const norm = severity.trim().toLowerCase();
  if (norm === "alarm" || norm === "critical" || norm === "emergency") return "danger";
  if (norm === "warning" || norm === "warn") return "warning";
  return "info";
}

function formatReadingValue(value: number | string | null): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "number") {
    return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, "");
  }
  return value;
}

function isAlarmActive(alarm: ScadaAlarm): boolean {
  return String(alarm.status).trim().toLowerCase() === "active";
}

export function ScadaContextPanel({
  assetUid,
  serviceAreaId,
  lat,
  lng,
  radiusM,
  readOnly = false,
  tenantSlug,
  refetchInterval = 30_000,
  onClose,
  className = "",
}: ScadaContextPanelProps) {
  const queryClient = useQueryClient();
  const [ackError, setAckError] = useState<string | null>(null);
  const [ackingId, setAckingId] = useState<number | null>(null);

  const queryParams = useMemo(
    () => ({
      asset_uid: assetUid,
      service_area_id: serviceAreaId,
      lat,
      lng,
      radius_m: radiusM,
    }),
    [assetUid, serviceAreaId, lat, lng, radiusM],
  );

  const contextQuery = useQuery<ScadaContextResponse, Error>({
    queryKey: scadaContextQueryKey(queryParams),
    queryFn: () => getScadaContext(queryParams),
    refetchInterval,
    refetchIntervalInBackground: false,
  });

  const ackMutation = useMutation<ScadaAlarm, Error, number>({
    mutationFn: (alarmId) => acknowledgeScadaAlarm(alarmId),
    onMutate: (alarmId) => {
      setAckError(null);
      setAckingId(alarmId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["scada-context"] });
    },
    onError: (err) => {
      setAckError(translateApiError(err));
    },
    onSettled: () => {
      setAckingId(null);
    },
  });

  const groupedPoints = useMemo(() => {
    const map = new Map<GroupKey, ScadaTelemetryPoint[]>();
    for (const point of contextQuery.data?.points ?? []) {
      const key = classifyCategory(point.category);
      const list = map.get(key) ?? [];
      list.push(point);
      map.set(key, list);
    }
    return GROUP_ORDER.map((group) => ({
      ...group,
      points: map.get(group.key) ?? [],
    })).filter((group) => group.points.length > 0);
  }, [contextQuery.data?.points]);

  const sortedAlarms = useMemo(() => {
    const alarms = contextQuery.data?.alarms ?? [];
    return [...alarms].sort((a, b) => {
      const aActive = isAlarmActive(a) ? 0 : 1;
      const bActive = isAlarmActive(b) ? 0 : 1;
      return aActive - bActive;
    });
  }, [contextQuery.data?.alarms]);

  const summary = contextQuery.data?.summary;
  const encSlug = tenantSlug ? encodeURIComponent(tenantSlug) : null;

  return (
    <Panel
      className={className}
      title={
        <div className="min-w-0">
          <h2 className="section-label-strong">SCADA / AMI Context</h2>
          {assetUid && (
            <p className="mt-0.5 font-mono text-[11px] text-slate-400">
              Asset <span className="text-slate-200">{assetUid}</span>
            </p>
          )}
        </div>
      }
      trailing={
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void contextQuery.refetch()}
            disabled={contextQuery.isFetching}
            aria-label="Refresh SCADA telemetry"
          >
            {contextQuery.isFetching ? "Refreshing…" : "Refresh"}
          </Button>
          {onClose && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onClose}
              aria-label="Close SCADA telemetry panel"
            >
              Close
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        {/* Prominent zero-control guardrail banner */}
        <div
          role="note"
          aria-label="Read-only telemetry notice"
          className="flex items-center justify-between gap-2 rounded border border-signal/30 bg-signal/5 px-3 py-1.5"
        >
          <span className="inline-flex items-center gap-2 font-mono text-[10px] font-medium uppercase tracking-[0.18em] text-signal">
            <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full bg-signal" />
            READ-ONLY TELEMETRY · ZERO PLANT CONTROL
          </span>
          <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
            One-Way Feed
          </span>
        </div>

        {contextQuery.isLoading && !contextQuery.data && (
          <LoadingState label="Loading SCADA telemetry…" />
        )}

        {contextQuery.isError && !contextQuery.data && (
          <ErrorState
            message={translateApiError(contextQuery.error)}
            retry={() => void contextQuery.refetch()}
          />
        )}

        {ackError && <Alert variant="error">{ackError}</Alert>}

        {summary && (
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded border border-slate-800 bg-slate-900/60 px-2.5 py-2">
              <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                Points
              </dt>
              <dd className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-100">
                {summary.total_points}
              </dd>
            </div>
            <div className="rounded border border-slate-800 bg-slate-900/60 px-2.5 py-2">
              <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                Active Alarms
              </dt>
              <dd
                className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
                  summary.active_alarms > 0 ? "text-rose-200" : "text-slate-100"
                }`}
              >
                {summary.active_alarms}
              </dd>
            </div>
            <div className="rounded border border-slate-800 bg-slate-900/60 px-2.5 py-2">
              <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                Warnings
              </dt>
              <dd
                className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
                  summary.warning_points > 0 ? "text-amber-200" : "text-slate-100"
                }`}
              >
                {summary.warning_points}
              </dd>
            </div>
            <div className="rounded border border-slate-800 bg-slate-900/60 px-2.5 py-2">
              <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                In Alarm
              </dt>
              <dd
                className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
                  summary.alarm_points > 0 ? "text-rose-200" : "text-slate-100"
                }`}
              >
                {summary.alarm_points}
              </dd>
            </div>
          </dl>
        )}

        {/* Active deduplicated alarms */}
        {sortedAlarms.length > 0 && (
          <section aria-label="Active SCADA alarms" className="space-y-2">
            <div className="flex items-baseline justify-between border-b border-dashed border-slate-800 pb-1.5">
              <h3 className="section-label">Active Alarms</h3>
              <span className="font-mono text-[11px] tabular-nums text-slate-400">
                {sortedAlarms.filter(isAlarmActive).length} active · {sortedAlarms.length} total
              </span>
            </div>
            <ul className="space-y-2">
              {sortedAlarms.map((alarm) => {
                const active = isAlarmActive(alarm);
                const timestamp = alarm.last_seen_at ?? alarm.triggered_at ?? alarm.first_seen_at;
                const occCount = Math.max(1, alarm.occurrence_count ?? 1);
                return (
                  <li
                    key={alarm.id}
                    className={`rounded border px-3 py-2.5 ${
                      active
                        ? "border-rose-500/40 bg-rose-500/5"
                        : "border-slate-800 bg-slate-900/60"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusPill tone={alarmSeverityTone(alarm.severity)} dot>
                            {alarm.severity}
                          </StatusPill>
                          {!active && <StatusPill tone="muted">{alarm.status}</StatusPill>}
                          <span
                            className="inline-flex items-center rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-200"
                            aria-label={`${occCount} deduplicated occurrences`}
                            title={`${occCount} deduplicated occurrences`}
                          >
                            ×{occCount}
                          </span>
                          {alarm.point_code && (
                            <span className="font-mono text-[11px] text-slate-300">
                              {alarm.point_code}
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-slate-100">{alarm.message}</p>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-slate-400">
                          {alarm.point_name && <span>{alarm.point_name}</span>}
                          {timestamp && (
                            <time dateTime={timestamp} title={formatDateTime(timestamp)}>
                              {formatRelative(timestamp) || formatDateTime(timestamp)}
                            </time>
                          )}
                          {alarm.wo_number &&
                            (encSlug ? (
                              <Link
                                to={`/${encSlug}/work-orders/${encodeURIComponent(alarm.wo_number)}`}
                                className="text-signal underline hover:text-cyan-100"
                              >
                                {alarm.wo_number}
                              </Link>
                            ) : (
                              <span className="text-slate-300">{alarm.wo_number}</span>
                            ))}
                          {alarm.sr_number &&
                            (encSlug ? (
                              <Link
                                to={`/${encSlug}/service-requests/${encodeURIComponent(alarm.sr_number)}`}
                                className="text-signal underline hover:text-cyan-100"
                              >
                                {alarm.sr_number}
                              </Link>
                            ) : (
                              <span className="text-slate-300">{alarm.sr_number}</span>
                            ))}
                          {!active && alarm.acknowledged_at && (
                            <span>
                              Ack {formatDateTime(alarm.acknowledged_at)}
                              {alarm.acknowledged_by_name ? ` · ${alarm.acknowledged_by_name}` : ""}
                            </span>
                          )}
                        </div>
                      </div>
                      {!readOnly && active && (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={ackingId === alarm.id && ackMutation.isPending}
                          onClick={() => ackMutation.mutate(alarm.id)}
                        >
                          {ackingId === alarm.id && ackMutation.isPending
                            ? "Acknowledging…"
                            : "Acknowledge"}
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* Grouped telemetry readings */}
        {contextQuery.data && groupedPoints.length === 0 && sortedAlarms.length === 0 && (
          <EmptyState
            title="No telemetry readings in range"
            hint="No read-only SCADA points matched this investigation scope."
          />
        )}

        {groupedPoints.length > 0 && (
          <div className="space-y-3">
            {groupedPoints.map((group) => (
              <section
                key={group.key}
                aria-label={group.label}
                className="rounded-md border border-slate-800 bg-slate-900/60 p-3"
              >
                <header className="mb-2 flex items-baseline justify-between border-b border-dashed border-slate-800 pb-1.5">
                  <h3 className="section-label-strong">{group.label}</h3>
                  <span className="font-mono text-[11px] tabular-nums text-slate-400">
                    {group.points.length}
                  </span>
                </header>
                <ul className="divide-y divide-dashed divide-slate-800">
                  {group.points.map((point) => {
                    const ts = point.recorded_at ?? point.updated_at;
                    return (
                      <li
                        key={point.id}
                        className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-slate-100">{point.name}</span>
                            <StatusPill tone={pointStatusTone(point.status)} dot>
                              {point.status}
                            </StatusPill>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[11px] text-slate-400">
                            <span>{point.point_code}</span>
                            {point.distance_m !== null && point.distance_m !== undefined && (
                              <span>{Math.round(point.distance_m)} m</span>
                            )}
                            {ts && (
                              <time dateTime={ts} title={formatDateTime(ts)}>
                                {formatDateTime(ts)}
                              </time>
                            )}
                          </div>
                        </div>
                        <div className="text-right font-mono tabular-nums">
                          <span className="text-sm font-semibold text-slate-100">
                            {formatReadingValue(point.value)}
                          </span>
                          {point.unit && (
                            <span className="ml-1 text-xs text-slate-400">{point.unit}</span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </Panel>
  );
}
