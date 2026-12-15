/**
 * Shared TypeScript contracts for the Dispatcher workspace panels:
 * Incoming Queue, Caller Comms modal, and Shift Handoff / On-Call Escalation log.
 *
 * Pure types + default template constants (no React imports) so both UI panels
 * and API layers can share the exact same contract without circular dependencies.
 */

export type CrewDispatchStatus = "available" | "en_route" | "on_site" | "out_of_service";

export type SlaState = "ok" | "at_risk" | "breached";

export type DispatchPriority = "emergency" | "high" | "normal" | "low";

export type DispatchDomain = "water" | "sewer" | "storm";

export interface NearestCrewCandidate {
  crew_id: number;
  crew_name: string;
  status: CrewDispatchStatus;
  distance_km: number | null;
  distance_m?: number | null;
  active_vehicle?: string | null;
  equipment_kit?: string[];
}

export interface IncomingQueueItem {
  sr_number: string;
  category: string;
  domain: DispatchDomain | string;
  priority: DispatchPriority;
  status: string;
  reported_at: string;
  sla_target_minutes: number;
  sla_due_at: string;
  sla_remaining_minutes: number;
  sla_state: SlaState;
  caller_name: string | null;
  caller_phone: string | null;
  caller_email: string | null;
  reported_address: string | null;
  description: string | null;
  asset_uid?: string | null;
  location: { lat: number; lng: number } | { type: "Point"; coordinates: [number, number] } | null;
  nearest_crews: NearestCrewCandidate[];
}

export interface DispatchCrewSummary {
  id: number;
  name: string;
  status: CrewDispatchStatus;
  active_vehicle?: string | null;
  equipment_kit?: string[];
  lead_name?: string | null;
  member_count?: number;
  current_wo_number?: string | null;
  lat?: number | null;
  lng?: number | null;
  status_updated_at?: string | null;
}

export type CallerNotificationChannel = "sms" | "email";

export interface CallerTemplate {
  code: string;
  label: string;
  subject: string;
  body_sms: string;
  body_email: string;
  channels?: CallerNotificationChannel[];
}

export interface CallerNotification {
  id: number | string;
  sr_number: string;
  channel: CallerNotificationChannel;
  template_code: string | null;
  recipient: string;
  subject: string | null;
  body: string;
  status: string;
  sent_at: string;
  sent_by_name?: string | null;
}

export interface NotifyCallerInput {
  channel: CallerNotificationChannel;
  template_code: string;
  recipient: string;
  subject?: string;
  body: string;
  eta_minutes?: number | null;
  crew_name?: string | null;
}

export type HandoffEntryType = "shift_handoff" | "on_call_escalation";

export type HandoffSeverity = "info" | "warning" | "urgent";

export interface DispatchOperatorOption {
  id: number;
  user_uid?: string;
  full_name: string;
  role?: string;
}

export interface DispatchHandoffItem {
  id: number;
  entry_type: HandoffEntryType;
  severity: HandoffSeverity;
  shift_label: string;
  summary: string;
  on_call_user_id: number | null;
  on_call_user_name: string | null;
  linked_sr_number: string | null;
  linked_wo_number: string | null;
  created_by_id?: number | null;
  created_by_name: string | null;
  created_at: string;
  acknowledged_by_id?: number | null;
  acknowledged_by_name: string | null;
  acknowledged_at: string | null;
}

export interface CreateHandoffInput {
  entry_type: HandoffEntryType;
  severity: HandoffSeverity;
  shift_label: string;
  summary: string;
  on_call_user_id?: number | null;
  linked_sr_number?: string | null;
  linked_wo_number?: string | null;
}

export const DEFAULT_CALLER_TEMPLATES: readonly CallerTemplate[] = [
  {
    code: "received",
    label: "Received",
    subject: "Service Request {{sr_number}} Received",
    body_sms:
      "CityWater: Request {{sr_number}} at {{address}} has been received and queued for dispatch.",
    body_email:
      "Hello {{caller_name}},\n\nWe have received your service request {{sr_number}} for {{address}}. Our dispatch desk is reviewing it and will assign the nearest available field crew shortly.\n\nThank you,\nCityWater Dispatch",
  },
  {
    code: "crew_en_route",
    label: "Crew En Route",
    subject: "Crew En Route — Service Request {{sr_number}}",
    body_sms:
      "CityWater: {{crew_name}} is en route to {{address}} for {{sr_number}}. Estimated arrival: {{eta}}.",
    body_email:
      "Hello {{caller_name}},\n\n{{crew_name}} has been dispatched and is en route to {{address}} regarding service request {{sr_number}}.\n\nEstimated time of arrival: {{eta}}.\n\nThank you,\nCityWater Dispatch",
  },
  {
    code: "crew_on_site",
    label: "Crew On Site",
    subject: "Crew On Site — Service Request {{sr_number}}",
    body_sms:
      "CityWater: {{crew_name}} has arrived on site at {{address}} for {{sr_number}} and is assessing the issue.",
    body_email:
      "Hello {{caller_name}},\n\n{{crew_name}} has arrived on site at {{address}} to investigate service request {{sr_number}}. We will update you once repairs are underway or complete.\n\nThank you,\nCityWater Dispatch",
  },
  {
    code: "shutoff_notice",
    label: "Shutoff Notice",
    subject: "Temporary Water Shutoff Notice — {{sr_number}}",
    body_sms:
      "CityWater: Temporary water shutoff near {{address}} for urgent repairs ({{sr_number}}). Est. restoration: {{eta}}.",
    body_email:
      "Hello {{caller_name}},\n\nTo complete urgent repairs for service request {{sr_number}}, {{crew_name}} must temporarily shut off water service near {{address}}.\n\nEstimated restoration window: {{eta}}. Once restored, please run cold water briefly if discolouration appears.\n\nThank you,\nCityWater Dispatch",
  },
  {
    code: "resolved",
    label: "Resolved",
    subject: "Service Request {{sr_number}} Resolved",
    body_sms:
      "CityWater: Service request {{sr_number}} at {{address}} has been resolved and normal service restored.",
    body_email:
      "Hello {{caller_name}},\n\nField work for service request {{sr_number}} at {{address}} is complete and normal service has been restored. Please contact dispatch if you notice any further issues.\n\nThank you,\nCityWater Dispatch",
  },
];
