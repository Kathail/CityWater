import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { apiJson } from "./apiClient";

export const DISPATCH_BOARD_QUERY_KEY = ["dispatch-board"] as const;

export type CrewDispatchStatus = "available" | "en_route" | "on_site" | "out_of_service";

export type EquipmentKitCode =
  | "vac_truck"
  | "jetter"
  | "excavator"
  | "valve_turner"
  | "hydrant_kit"
  | "cctv_van";

export const EQUIPMENT_KIT_OPTIONS: ReadonlyArray<{ code: EquipmentKitCode; label: string }> = [
  { code: "vac_truck", label: "Vac Truck" },
  { code: "jetter", label: "Jetter" },
  { code: "excavator", label: "Excavator" },
  { code: "valve_turner", label: "Valve Turner" },
  { code: "hydrant_kit", label: "Hydrant Kit" },
  { code: "cctv_van", label: "CCTV Van" },
];

export const CREW_DISPATCH_STATUS_OPTIONS: ReadonlyArray<{
  value: CrewDispatchStatus;
  label: string;
}> = [
  { value: "available", label: "Available" },
  { value: "en_route", label: "En Route" },
  { value: "on_site", label: "On Site" },
  { value: "out_of_service", label: "Out of Service" },
];

export type SlaState = "ok" | "at_risk" | "breached";

export interface DispatchGeoPoint {
  type: "Point";
  coordinates: [number, number];
}

export interface DispatchCrew {
  id: number;
  name: string;
  lead_user_id: number | null;
  lead_name?: string | null;
  is_active: boolean;
  dispatch_status: CrewDispatchStatus;
  equipment_kits: string[];
  location: DispatchGeoPoint | null;
  location_updated_at: string | null;
  active_work_order_id: number | null;
  active_wo_number: string | null;
  active_wo_title?: string | null;
  member_count: number;
  clocked_in_count: number;
  clocked_in?: boolean;
  vehicles: string[];
  service_area_name?: string | null;
  updated_at?: string | null;
}

export interface NearestCrewCandidate {
  crew_id: number;
  crew_name: string;
  dispatch_status: CrewDispatchStatus;
  distance_m: number | null;
  eta_minutes: number | null;
  equipment_kits: string[];
  clocked_in_count?: number;
}

export interface IncomingQueueItem {
  id: number;
  sr_number: string;
  category: string;
  domain: string;
  status: string;
  priority: string;
  reported_at: string;
  caller_name: string | null;
  caller_phone: string | null;
  caller_email: string | null;
  reported_address: string | null;
  resolved_address?: string | null;
  description: string | null;
  location: DispatchGeoPoint | null;
  work_order_id: number | null;
  wo_number?: string | null;
  sla_target_minutes: number;
  sla_due_at: string;
  sla_remaining_seconds: number;
  sla_state: SlaState;
  nearest_crew: NearestCrewCandidate | null;
  nearest_crews?: NearestCrewCandidate[];
  notification_count?: number;
  last_notified_at?: string | null;
}

export interface DispatchActiveWo {
  id: number;
  wo_number: string;
  title: string;
  status: string;
  priority: string;
  category?: string | null;
  crew_id: number | null;
  crew_name: string | null;
  assigned_to: number | null;
  assigned_to_name?: string | null;
  asset_uid?: string | null;
  address?: string | null;
  location: DispatchGeoPoint | null;
  scheduled_start?: string | null;
  due_at?: string | null;
  updated_at?: string | null;
}

export interface DispatchHandoffItem {
  id: number;
  entry_type: string;
  shift_label: string | null;
  severity: string;
  summary: string;
  created_by: number | null;
  created_by_name?: string | null;
  on_call_user_id: number | null;
  on_call_user_name?: string | null;
  sr_number: string | null;
  wo_number: string | null;
  acknowledged_at: string | null;
  acknowledged_by: number | null;
  acknowledged_by_name?: string | null;
  created_at: string;
  updated_at?: string | null;
}

export interface DispatchBoardSummary {
  available_crews: number;
  en_route_crews: number;
  on_site_crews: number;
  out_of_service_crews: number;
  incoming_queue_count: number;
  sla_at_risk_count: number;
  sla_breached_count: number;
  active_work_orders_count: number;
  unacknowledged_handoffs_count: number;
}

export interface DispatchBoardResponse {
  crews: DispatchCrew[];
  incoming_queue: IncomingQueueItem[];
  active_work_orders: DispatchActiveWo[];
  handoff_logs: DispatchHandoffItem[];
  summary: DispatchBoardSummary;
}

export interface CallerTemplate {
  code: string;
  label: string;
  channel?: string;
  subject: string;
  body_sms: string;
  body_email: string;
  body_template: string;
  default_subject?: string;
  sms_template?: string;
  email_template?: string;
  description?: string | null;
}

export interface CallerNotification {
  id: number;
  sr_number: string;
  channel: string;
  template_code: string;
  recipient: string | null;
  subject: string | null;
  body: string;
  status: string;
  sent_at: string;
  sent_by?: number | null;
  sent_by_name?: string | null;
}

export interface UpdateCrewStatusPayload {
  dispatch_status?: CrewDispatchStatus;
  equipment_kits?: string[];
  location?: DispatchGeoPoint | null;
  active_work_order_id?: number | null;
}

export interface AssignNearestPayload {
  crew_id?: number | null;
  title?: string;
  priority?: string;
  category?: string;
  auto_set_en_route?: boolean;
}

export interface AssignNearestResponse {
  work_order: DispatchActiveWo;
  service_request: IncomingQueueItem;
  crew: DispatchCrew | null;
}

export interface NotifyCallerPayload {
  channel: string;
  template_code: string;
  recipient?: string;
  subject?: string;
  body?: string;
  eta_minutes?: number;
  crew_name?: string;
}

export interface CreateHandoffPayload {
  entry_type: string;
  shift_label?: string;
  severity?: string;
  summary: string;
  on_call_user_id?: number | null;
  sr_number?: string | null;
  wo_number?: string | null;
}

type RawRecord = Record<string, unknown>;

function normalizeCrew(raw: RawRecord): DispatchCrew {
  const members = Array.isArray(raw.members) ? (raw.members as RawRecord[]) : [];
  const existingVehicles = Array.isArray(raw.vehicles) ? (raw.vehicles as string[]) : [];
  const location = (raw.location ?? raw.current_location ?? null) as DispatchGeoPoint | null;
  const memberCount = typeof raw.member_count === "number" ? raw.member_count : members.length;
  const clockedIn = Boolean(raw.clocked_in ?? raw.dispatch_status !== "out_of_service");
  const clockedInCount =
    typeof raw.clocked_in_count === "number"
      ? raw.clocked_in_count
      : clockedIn
        ? Math.max(memberCount, 1)
        : 0;
  return {
    id: Number(raw.id),
    name: String(raw.name ?? ""),
    lead_user_id: (raw.lead_user_id as number | null) ?? null,
    lead_name: (raw.lead_name ?? raw.lead_user_name ?? null) as string | null,
    is_active: Boolean(raw.is_active ?? true),
    dispatch_status: (raw.dispatch_status as CrewDispatchStatus) ?? "available",
    equipment_kits: Array.isArray(raw.equipment_kits) ? (raw.equipment_kits as string[]) : [],
    location,
    location_updated_at: (raw.location_updated_at ?? raw.status_updated_at ?? null) as
      | string
      | null,
    active_work_order_id: (raw.active_work_order_id as number | null) ?? null,
    active_wo_number: (raw.active_wo_number ?? raw.active_work_order_number ?? null) as
      | string
      | null,
    active_wo_title: (raw.active_wo_title ?? raw.active_work_order_title ?? null) as string | null,
    member_count: memberCount,
    clocked_in_count: clockedInCount,
    clocked_in: clockedIn,
    vehicles: existingVehicles,
    service_area_name: (raw.service_area_name as string | null) ?? null,
    updated_at: (raw.updated_at ?? raw.status_updated_at ?? null) as string | null,
  };
}

function normalizeNearestCandidate(raw: RawRecord): NearestCrewCandidate {
  const distKm = typeof raw.distance_km === "number" ? raw.distance_km : null;
  const distM =
    typeof raw.distance_m === "number"
      ? raw.distance_m
      : distKm !== null
        ? Math.round(distKm * 1000)
        : null;
  const etaMinutes =
    typeof raw.eta_minutes === "number"
      ? raw.eta_minutes
      : distKm !== null
        ? Math.max(2, Math.round((distKm / 40) * 60))
        : null;
  return {
    crew_id: Number(raw.crew_id),
    crew_name: String(raw.crew_name ?? ""),
    dispatch_status: (raw.dispatch_status as CrewDispatchStatus) ?? "available",
    distance_m: distM,
    eta_minutes: etaMinutes,
    equipment_kits: Array.isArray(raw.equipment_kits) ? (raw.equipment_kits as string[]) : [],
    clocked_in_count: typeof raw.clocked_in_count === "number" ? raw.clocked_in_count : undefined,
  };
}

function normalizeQueueItem(raw: RawRecord): IncomingQueueItem {
  const slaObj = (raw.sla && typeof raw.sla === "object" ? raw.sla : null) as RawRecord | null;
  const slaTargetMinutes = Number(raw.sla_target_minutes ?? slaObj?.sla_target_minutes ?? 480);
  const remainingMinutes =
    typeof slaObj?.remaining_minutes === "number"
      ? slaObj.remaining_minutes
      : typeof raw.sla_remaining_seconds === "number"
        ? raw.sla_remaining_seconds / 60
        : slaTargetMinutes;
  const slaRemainingSeconds =
    typeof raw.sla_remaining_seconds === "number"
      ? raw.sla_remaining_seconds
      : Math.round(remainingMinutes * 60);
  const reportedAt = String(raw.reported_at ?? raw.created_at ?? new Date().toISOString());
  const slaDueAt =
    typeof raw.sla_due_at === "string"
      ? raw.sla_due_at
      : new Date(Date.parse(reportedAt) + slaTargetMinutes * 60_000).toISOString();
  const slaState = (raw.sla_state ?? slaObj?.sla_state ?? "ok") as SlaState;

  const nearestList = Array.isArray(raw.nearest_crews)
    ? (raw.nearest_crews as RawRecord[]).map(normalizeNearestCandidate)
    : raw.nearest_crew && typeof raw.nearest_crew === "object"
      ? [normalizeNearestCandidate(raw.nearest_crew as RawRecord)]
      : [];

  return {
    id: Number(raw.id),
    sr_number: String(raw.sr_number ?? ""),
    category: String(raw.category ?? "other"),
    domain: String(raw.domain ?? "water"),
    status: String(raw.status ?? "open"),
    priority: String(raw.priority ?? "normal"),
    reported_at: reportedAt,
    caller_name: (raw.caller_name as string | null) ?? null,
    caller_phone: (raw.caller_phone as string | null) ?? null,
    caller_email: (raw.caller_email as string | null) ?? null,
    reported_address: (raw.reported_address as string | null) ?? null,
    resolved_address: (raw.resolved_address ?? raw.address_override ?? null) as string | null,
    description: (raw.description as string | null) ?? null,
    location: (raw.location as DispatchGeoPoint | null) ?? null,
    work_order_id: (raw.work_order_id as number | null) ?? null,
    wo_number: (raw.wo_number as string | null) ?? null,
    sla_target_minutes: slaTargetMinutes,
    sla_due_at: slaDueAt,
    sla_remaining_seconds: slaRemainingSeconds,
    sla_state: slaState,
    nearest_crew: nearestList[0] ?? null,
    nearest_crews: nearestList,
    notification_count: Number(raw.notification_count ?? raw.notifications_count ?? 0),
    last_notified_at: (raw.last_notified_at as string | null) ?? null,
  };
}

function normalizeSummary(
  raw: RawRecord | undefined,
  counts: {
    crews: DispatchCrew[];
    queue: IncomingQueueItem[];
    wos: DispatchActiveWo[];
    handoffs: DispatchHandoffItem[];
  },
): DispatchBoardSummary {
  const s = raw ?? {};
  return {
    available_crews: Number(
      s.available_crews ??
        s.crews_available ??
        counts.crews.filter((c) => c.dispatch_status === "available").length,
    ),
    en_route_crews: Number(
      s.en_route_crews ??
        s.crews_en_route ??
        counts.crews.filter((c) => c.dispatch_status === "en_route").length,
    ),
    on_site_crews: Number(
      s.on_site_crews ??
        s.crews_on_site ??
        counts.crews.filter((c) => c.dispatch_status === "on_site").length,
    ),
    out_of_service_crews: Number(
      s.out_of_service_crews ??
        s.crews_out_of_service ??
        counts.crews.filter((c) => c.dispatch_status === "out_of_service").length,
    ),
    incoming_queue_count: Number(s.incoming_queue_count ?? s.queue_total ?? counts.queue.length),
    sla_at_risk_count: Number(
      s.sla_at_risk_count ??
        s.sla_at_risk ??
        counts.queue.filter((q) => q.sla_state === "at_risk").length,
    ),
    sla_breached_count: Number(
      s.sla_breached_count ??
        s.sla_breached ??
        counts.queue.filter((q) => q.sla_state === "breached").length,
    ),
    active_work_orders_count: Number(
      s.active_work_orders_count ?? s.active_work_orders_total ?? counts.wos.length,
    ),
    unacknowledged_handoffs_count: Number(
      s.unacknowledged_handoffs_count ??
        (typeof s.unacknowledged_handoffs === "number"
          ? s.unacknowledged_handoffs + Number(s.unacknowledged_escalations ?? 0)
          : counts.handoffs.filter((h) => !h.acknowledged_at).length),
    ),
  };
}

export async function getDispatchBoard(): Promise<DispatchBoardResponse> {
  const raw = await apiJson<RawRecord>("/api/v1/dispatch/board");
  const crews = Array.isArray(raw.crews) ? (raw.crews as RawRecord[]).map(normalizeCrew) : [];
  const incoming_queue = Array.isArray(raw.incoming_queue)
    ? (raw.incoming_queue as RawRecord[]).map(normalizeQueueItem)
    : [];
  const active_work_orders = Array.isArray(raw.active_work_orders)
    ? (raw.active_work_orders as DispatchActiveWo[])
    : [];
  const handoff_logs = Array.isArray(raw.handoff_logs)
    ? (raw.handoff_logs as DispatchHandoffItem[])
    : [];
  return {
    crews,
    incoming_queue,
    active_work_orders,
    handoff_logs,
    summary: normalizeSummary(raw.summary as RawRecord | undefined, {
      crews,
      queue: incoming_queue,
      wos: active_work_orders,
      handoffs: handoff_logs,
    }),
  };
}

export async function updateCrewDispatchStatus(
  crewId: number,
  payload: UpdateCrewStatusPayload,
): Promise<DispatchCrew> {
  const raw = await apiJson<RawRecord>(
    `/api/v1/dispatch/crews/${encodeURIComponent(String(crewId))}/status`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
  return normalizeCrew(raw);
}

export async function assignNearestCrew(
  srNumber: string,
  payload: AssignNearestPayload = {},
): Promise<AssignNearestResponse> {
  return apiJson<AssignNearestResponse>(
    `/api/v1/dispatch/queue/${encodeURIComponent(srNumber)}/assign-nearest`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export async function getCallerTemplates(): Promise<{ items: CallerTemplate[] }> {
  const raw = await apiJson<{ items?: RawRecord[] }>("/api/v1/dispatch/caller-templates");
  const items: CallerTemplate[] = (raw.items ?? []).map((t) => {
    const subject = String(t.subject ?? t.default_subject ?? "");
    const bodySms = String(t.body_sms ?? t.sms_template ?? t.body_template ?? "");
    const bodyEmail = String(t.body_email ?? t.email_template ?? t.body_template ?? "");
    return {
      code: String(t.code ?? ""),
      label: String(t.label ?? t.code ?? ""),
      channel: typeof t.channel === "string" ? t.channel : undefined,
      subject,
      body_sms: bodySms,
      body_email: bodyEmail,
      body_template: String(t.body_template ?? bodySms),
      default_subject: subject,
      sms_template: bodySms,
      email_template: bodyEmail,
      description: (t.description as string | null) ?? null,
    };
  });
  return { items };
}

export async function getCallerNotifications(
  srNumber: string,
): Promise<{ items: CallerNotification[] }> {
  return apiJson<{ items: CallerNotification[] }>(
    `/api/v1/dispatch/service-requests/${encodeURIComponent(srNumber)}/notifications`,
  );
}

export async function notifyCaller(
  srNumber: string,
  payload: NotifyCallerPayload,
): Promise<CallerNotification> {
  return apiJson<CallerNotification>(
    `/api/v1/dispatch/service-requests/${encodeURIComponent(srNumber)}/notify-caller`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export async function getDispatchHandoffs(): Promise<{ items: DispatchHandoffItem[] }> {
  return apiJson<{ items: DispatchHandoffItem[] }>("/api/v1/dispatch/handoffs");
}

export async function createDispatchHandoff(
  payload: CreateHandoffPayload,
): Promise<DispatchHandoffItem> {
  return apiJson<DispatchHandoffItem>("/api/v1/dispatch/handoffs", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function acknowledgeDispatchHandoff(handoffId: number): Promise<DispatchHandoffItem> {
  return apiJson<DispatchHandoffItem>(
    `/api/v1/dispatch/handoffs/${encodeURIComponent(String(handoffId))}/ack`,
    {
      method: "POST",
    },
  );
}

export type DispatchStreamEventType =
  | "connected"
  | "crew.status_updated"
  | "dispatch.assigned"
  | "caller.notified"
  | "handoff.created"
  | "handoff.acknowledged"
  | "sr.created"
  | "sr.dispatched"
  | "wo.transitioned";

export type DispatchStreamStatus = "connecting" | "live" | "reconnecting" | "polling";

const DOMAIN_STREAM_EVENTS: ReadonlyArray<Exclude<DispatchStreamEventType, "connected">> = [
  "crew.status_updated",
  "dispatch.assigned",
  "caller.notified",
  "handoff.created",
  "handoff.acknowledged",
  "sr.created",
  "sr.dispatched",
  "wo.transitioned",
];

export interface UseDispatchStreamOptions {
  enabled?: boolean;
  onEvent?: (eventType: DispatchStreamEventType, payload: unknown) => void;
}

export interface UseDispatchStreamResult {
  status: DispatchStreamStatus;
  lastEventAt: string | null;
  lastEventType: DispatchStreamEventType | null;
  reconnect: () => void;
}

function parseSseData(raw: string): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/**
 * Subscribe to the tenant-scoped Server-Sent Events stream at
 * `/api/v1/events/stream`. Invalidates the `["dispatch-board"]` TanStack Query
 * key whenever dispatch state changes so the console updates in real time
 * without aggressive polling, and degrades cleanly to `"reconnecting"` or
 * `"polling"` when EventSource is unavailable or disconnected.
 */
export function useDispatchStream(options: UseDispatchStreamOptions = {}): UseDispatchStreamResult {
  const { enabled = true, onEvent } = options;
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<DispatchStreamStatus>(() =>
    !enabled || typeof EventSource === "undefined" ? "polling" : "connecting",
  );
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const [lastEventType, setLastEventType] = useState<DispatchStreamEventType | null>(null);
  const [connectNonce, setConnectNonce] = useState(0);
  const onEventRef = useRef(onEvent);

  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  const reconnect = useCallback(() => {
    setConnectNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!enabled) {
      setStatus("polling");
      return;
    }
    if (typeof EventSource === "undefined") {
      setStatus("polling");
      return;
    }

    let closed = false;
    let reconnectTimer: number | null = null;
    let source: EventSource | null = null;
    let cleanupActive: (() => void) | undefined;
    let attempt = 0;

    function openStream() {
      if (closed) return;
      cleanupActive?.();
      cleanupActive = undefined;
      setStatus(attempt === 0 ? "connecting" : "reconnecting");
      try {
        source = new EventSource("/api/v1/events/stream", { withCredentials: true });
      } catch {
        setStatus("polling");
        return;
      }

      const handleConnected = (ev: Event) => {
        if (closed) return;
        attempt = 0;
        setStatus("live");
        setLastEventAt(new Date().toISOString());
        setLastEventType("connected");
        const data = "data" in ev ? parseSseData(String((ev as MessageEvent).data ?? "")) : null;
        onEventRef.current?.("connected", data);
      };

      const handleOpen = () => {
        if (closed) return;
        attempt = 0;
        setStatus("live");
      };

      const makeDomainHandler = (eventType: Exclude<DispatchStreamEventType, "connected">) => {
        return (ev: Event) => {
          if (closed) return;
          setStatus("live");
          setLastEventAt(new Date().toISOString());
          setLastEventType(eventType);
          const data = "data" in ev ? parseSseData(String((ev as MessageEvent).data ?? "")) : null;
          void queryClient.invalidateQueries({ queryKey: DISPATCH_BOARD_QUERY_KEY });
          onEventRef.current?.(eventType, data);
        };
      };

      const domainListeners: Array<[string, EventListener]> = [];
      for (const evt of DOMAIN_STREAM_EVENTS) {
        const listener = makeDomainHandler(evt);
        domainListeners.push([evt, listener]);
        source.addEventListener(evt, listener);
      }

      source.addEventListener("connected", handleConnected);
      source.onopen = handleOpen;

      const currentSource = source;
      cleanupActive = () => {
        currentSource.removeEventListener("connected", handleConnected);
        for (const [evt, listener] of domainListeners) {
          currentSource.removeEventListener(evt, listener);
        }
        currentSource.close();
        if (source === currentSource) {
          source = null;
        }
      };

      source.onerror = () => {
        if (closed) return;
        const closedState = typeof EventSource.CLOSED === "number" ? EventSource.CLOSED : 2;
        if (currentSource.readyState === closedState) {
          cleanupActive?.();
          cleanupActive = undefined;
          attempt += 1;
          setStatus("polling");
          const delayMs = Math.min(30_000, 2_000 * Math.pow(2, Math.min(attempt - 1, 4)));
          reconnectTimer = window.setTimeout(() => {
            openStream();
          }, delayMs);
        } else {
          setStatus("reconnecting");
        }
      };
    }

    openStream();

    return () => {
      closed = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      cleanupActive?.();
      cleanupActive = undefined;
    };
  }, [enabled, queryClient, connectNonce]);

  return {
    status,
    lastEventAt,
    lastEventType,
    reconnect,
  };
}
