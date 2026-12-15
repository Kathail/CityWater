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
  channel: string;
  subject: string | null;
  body_template: string;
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

export async function getDispatchBoard(): Promise<DispatchBoardResponse> {
  return apiJson<DispatchBoardResponse>("/api/v1/dispatch/board");
}

export async function updateCrewDispatchStatus(
  crewId: number,
  payload: UpdateCrewStatusPayload,
): Promise<DispatchCrew> {
  return apiJson<DispatchCrew>(
    `/api/v1/dispatch/crews/${encodeURIComponent(String(crewId))}/status`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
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
  return apiJson<{ items: CallerTemplate[] }>("/api/v1/dispatch/caller-templates");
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
  | "handoff.acknowledged";

export type DispatchStreamStatus = "connecting" | "live" | "reconnecting" | "polling";

const DOMAIN_STREAM_EVENTS: ReadonlyArray<Exclude<DispatchStreamEventType, "connected">> = [
  "crew.status_updated",
  "dispatch.assigned",
  "caller.notified",
  "handoff.created",
  "handoff.acknowledged",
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
