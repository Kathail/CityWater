import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { PageHeader } from "../../components/PageHeader";
import { ErrorState, LoadingState } from "../../components/States";
import {
  acknowledgeDispatchHandoff,
  assignNearestCrew,
  createDispatchHandoff,
  DISPATCH_BOARD_QUERY_KEY,
  getCallerNotifications,
  getCallerTemplates,
  getDispatchBoard,
  notifyCaller,
  updateCrewDispatchStatus,
  useDispatchStream,
  type AssignNearestPayload,
  type CreateHandoffPayload,
  type DispatchActiveWo,
  type DispatchBoardResponse,
  type DispatchCrew,
  type DispatchHandoffItem,
  type IncomingQueueItem,
  type NotifyCallerPayload,
  type UpdateCrewStatusPayload,
} from "../../lib/dispatchApi";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useAuth } from "../auth/useAuth";
import { CallerUpdateModal } from "./CallerUpdateModal";
import { CrewStatusPanel } from "./CrewStatusPanel";
import { DispatchMap, type DispatchMapFocusTarget } from "./DispatchMap";
import type {
  CallerNotification as PanelCallerNotification,
  CallerNotificationChannel,
  CreateHandoffInput,
  DispatchCrewSummary,
  DispatchHandoffItem as PanelDispatchHandoffItem,
  DispatchPriority,
  HandoffEntryType,
  HandoffSeverity,
  IncomingQueueItem as PanelIncomingQueueItem,
  NotifyCallerInput,
} from "./dispatchPanelTypes";
import { IncomingQueuePanel } from "./IncomingQueuePanel";
import { ShiftHandoffPanel } from "./ShiftHandoffPanel";

export type DispatcherTab = "queue" | "crews" | "handoff";

export interface DispatchQueueSlotContext {
  slug: string;
  items: IncomingQueueItem[];
  crews: DispatchCrew[];
  canMutate: boolean;
  selectedSrNumber: string | null;
  assigningSrNumber: string | null;
  onSelectItem: (item: IncomingQueueItem) => void;
  onAssignNearest: (srNumber: string, payload?: AssignNearestPayload) => Promise<void>;
  onOpenCallerModal: (item: IncomingQueueItem) => void;
  onRefresh: () => void;
}

export interface DispatchHandoffSlotContext {
  slug: string;
  items: DispatchHandoffItem[];
  canMutate: boolean;
  acknowledgingId: number | null;
  onAcknowledge: (handoffId: number) => Promise<void>;
  onRefresh: () => void;
}

export interface DispatchCallerModalSlotContext {
  item: IncomingQueueItem | null;
  onClose: () => void;
  onNotified: () => void;
}

export interface DispatcherPageProps {
  renderQueuePanel?: (ctx: DispatchQueueSlotContext) => ReactNode;
  renderHandoffPanel?: (ctx: DispatchHandoffSlotContext) => ReactNode;
  renderCallerModal?: (ctx: DispatchCallerModalSlotContext) => ReactNode;
}

const MUTATING_ROLES = new Set(["admin", "supervisor", "dispatcher", "tech"]);
const DISPATCH_ADMIN_ROLES = new Set(["admin", "supervisor"]);

function toDispatchPriority(priority: string): DispatchPriority {
  if (
    priority === "emergency" ||
    priority === "high" ||
    priority === "normal" ||
    priority === "low"
  ) {
    return priority;
  }
  return "normal";
}

function toPanelQueueItem(item: IncomingQueueItem): PanelIncomingQueueItem {
  const candidates =
    item.nearest_crews && item.nearest_crews.length > 0
      ? item.nearest_crews
      : item.nearest_crew
        ? [item.nearest_crew]
        : [];
  return {
    sr_number: item.sr_number,
    category: item.category,
    domain: item.domain,
    priority: toDispatchPriority(item.priority),
    status: item.status,
    reported_at: item.reported_at,
    sla_target_minutes: item.sla_target_minutes,
    sla_due_at: item.sla_due_at,
    sla_remaining_minutes: item.sla_remaining_seconds / 60,
    sla_state: item.sla_state,
    caller_name: item.caller_name,
    caller_phone: item.caller_phone,
    caller_email: item.caller_email,
    reported_address: item.resolved_address ?? item.reported_address,
    description: item.description,
    location: item.location,
    nearest_crews: candidates.map((c) => ({
      crew_id: c.crew_id,
      crew_name: c.crew_name,
      status: c.dispatch_status,
      distance_km: c.distance_m !== null ? c.distance_m / 1000 : null,
      distance_m: c.distance_m,
      equipment_kit: c.equipment_kits,
    })),
  };
}

function toPanelCrewSummary(crew: DispatchCrew): DispatchCrewSummary {
  return {
    id: crew.id,
    name: crew.name,
    status: crew.dispatch_status,
    active_vehicle: crew.vehicles[0] ?? null,
    equipment_kit: crew.equipment_kits,
    lead_name: crew.lead_name ?? null,
    member_count: crew.member_count,
    current_wo_number: crew.active_wo_number,
    lat: crew.location?.coordinates[1] ?? null,
    lng: crew.location?.coordinates[0] ?? null,
    status_updated_at: crew.location_updated_at,
  };
}

function toHandoffSeverity(severity: string): HandoffSeverity {
  if (severity === "urgent" || severity === "critical") return "urgent";
  if (severity === "warning") return "warning";
  return "info";
}

function toHandoffEntryType(entryType: string): HandoffEntryType {
  return entryType === "on_call_escalation" ? "on_call_escalation" : "shift_handoff";
}

function toPanelHandoffItem(item: DispatchHandoffItem): PanelDispatchHandoffItem {
  return {
    id: item.id,
    entry_type: toHandoffEntryType(item.entry_type),
    severity: toHandoffSeverity(item.severity),
    shift_label: item.shift_label ?? "Shift Handoff",
    summary: item.summary,
    on_call_user_id: item.on_call_user_id,
    on_call_user_name: item.on_call_user_name ?? null,
    linked_sr_number: item.sr_number,
    linked_wo_number: item.wo_number,
    created_by_id: item.created_by,
    created_by_name: item.created_by_name ?? null,
    created_at: item.created_at,
    acknowledged_by_id: item.acknowledged_by,
    acknowledged_by_name: item.acknowledged_by_name ?? null,
    acknowledged_at: item.acknowledged_at,
  };
}

export function DispatcherPage({
  renderQueuePanel,
  renderHandoffPanel,
  renderCallerModal,
}: DispatcherPageProps = {}) {
  const { slug: routeSlug } = useParams<{ slug: string }>();
  const { user, tenant } = useAuth();
  const slug = tenant?.slug ?? routeSlug ?? "";
  const encSlug = encodeURIComponent(slug);
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<DispatcherTab>("queue");
  const [focusedTarget, setFocusedTarget] = useState<DispatchMapFocusTarget | null>(null);
  const [selectedCrewId, setSelectedCrewId] = useState<number | null>(null);
  const [selectedSrNumber, setSelectedSrNumber] = useState<string | null>(null);
  const [callerModalItem, setCallerModalItem] = useState<IncomingQueueItem | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const canMutate = Boolean(user?.roles.some((r) => MUTATING_ROLES.has(r.code)));
  const canDispatch = Boolean(user?.roles.some((r) => DISPATCH_ADMIN_ROLES.has(r.code)));
  const [handoffSubmitError, setHandoffSubmitError] = useState<string | null>(null);
  const [callerSubmitError, setCallerSubmitError] = useState<string | null>(null);

  const stream = useDispatchStream({ enabled: Boolean(user) });

  const boardQuery = useQuery<DispatchBoardResponse, Error>({
    queryKey: DISPATCH_BOARD_QUERY_KEY,
    queryFn: getDispatchBoard,
    refetchInterval: stream.status === "live" ? 60_000 : 15_000,
    refetchIntervalInBackground: false,
  });

  const invalidateBoard = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: DISPATCH_BOARD_QUERY_KEY });
  }, [queryClient]);

  const updateCrewMutation = useMutation({
    mutationFn: ({ crewId, payload }: { crewId: number; payload: UpdateCrewStatusPayload }) =>
      updateCrewDispatchStatus(crewId, payload),
    onSuccess: (updated) => {
      setActionError(null);
      queryClient.setQueryData<DispatchBoardResponse>(DISPATCH_BOARD_QUERY_KEY, (prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          crews: prev.crews.map((c) => (c.id === updated.id ? updated : c)),
        };
      });
      invalidateBoard();
    },
    onError: (err) => {
      setActionError(translateApiError(err));
    },
  });

  const assignNearestMutation = useMutation({
    mutationFn: ({ srNumber, payload }: { srNumber: string; payload?: AssignNearestPayload }) =>
      assignNearestCrew(srNumber, payload),
    onSuccess: (res) => {
      setActionError(null);
      showToast({
        tone: "success",
        message: `Dispatched ${res.work_order.wo_number}${res.crew ? ` to ${res.crew.name}` : ""}.`,
      });
      invalidateBoard();
    },
    onError: (err) => {
      setActionError(translateApiError(err));
    },
  });

  const ackHandoffMutation = useMutation({
    mutationFn: (handoffId: number) => acknowledgeDispatchHandoff(handoffId),
    onSuccess: () => {
      setActionError(null);
      showToast({ tone: "success", message: "Shift handoff entry acknowledged." });
      invalidateBoard();
    },
    onError: (err) => {
      setActionError(translateApiError(err));
    },
  });

  const createHandoffMutation = useMutation({
    mutationFn: (payload: CreateHandoffPayload) => createDispatchHandoff(payload),
    onSuccess: () => {
      setHandoffSubmitError(null);
      setActionError(null);
      showToast({ tone: "success", message: "Shift handoff entry logged." });
      invalidateBoard();
    },
    onError: (err) => {
      setHandoffSubmitError(translateApiError(err));
    },
  });

  const callerTemplatesQuery = useQuery({
    queryKey: ["dispatch-caller-templates"],
    queryFn: getCallerTemplates,
    enabled: Boolean(callerModalItem),
    staleTime: 5 * 60_000,
  });

  const callerNotificationsQuery = useQuery({
    queryKey: ["dispatch-caller-notifications", callerModalItem?.sr_number ?? null],
    queryFn: () => getCallerNotifications(callerModalItem!.sr_number),
    enabled: Boolean(callerModalItem),
  });

  const notifyCallerMutation = useMutation({
    mutationFn: ({ srNumber, payload }: { srNumber: string; payload: NotifyCallerPayload }) =>
      notifyCaller(srNumber, payload),
    onSuccess: (_res, vars) => {
      setCallerSubmitError(null);
      setActionError(null);
      showToast({ tone: "success", message: `Caller update sent for ${vars.srNumber}.` });
      void queryClient.invalidateQueries({
        queryKey: ["dispatch-caller-notifications", vars.srNumber],
      });
      invalidateBoard();
    },
    onError: (err) => {
      setCallerSubmitError(translateApiError(err));
    },
  });

  const handleUpdateCrew = useCallback(
    async (crewId: number, payload: UpdateCrewStatusPayload) => {
      await updateCrewMutation.mutateAsync({ crewId, payload });
    },
    [updateCrewMutation],
  );

  const handleAssignNearest = useCallback(
    async (srNumber: string, payload?: AssignNearestPayload) => {
      await assignNearestMutation.mutateAsync({ srNumber, payload });
    },
    [assignNearestMutation],
  );

  const handleAcknowledgeHandoff = useCallback(
    async (handoffId: number) => {
      await ackHandoffMutation.mutateAsync(handoffId);
    },
    [ackHandoffMutation],
  );

  const handleCreateHandoff = useCallback(
    async (input: CreateHandoffInput) => {
      await createHandoffMutation.mutateAsync({
        entry_type: input.entry_type,
        severity: input.severity,
        shift_label: input.shift_label,
        summary: input.summary,
        on_call_user_id: input.on_call_user_id ?? null,
        sr_number: input.linked_sr_number ?? null,
        wo_number: input.linked_wo_number ?? null,
      });
    },
    [createHandoffMutation],
  );

  const handleNotifyCallerSubmit = useCallback(
    async (srNumber: string, input: NotifyCallerInput) => {
      await notifyCallerMutation.mutateAsync({
        srNumber,
        payload: {
          channel: input.channel,
          template_code: input.template_code,
          recipient: input.recipient,
          subject: input.subject,
          body: input.body,
          eta_minutes: input.eta_minutes ?? undefined,
          crew_name: input.crew_name ?? undefined,
        },
      });
    },
    [notifyCallerMutation],
  );

  const handleSelectCrew = useCallback((crew: DispatchCrew) => {
    setSelectedCrewId(crew.id);
    setSelectedSrNumber(null);
    setActiveTab("crews");
    if (crew.location?.coordinates) {
      setFocusedTarget({
        kind: "crew",
        id: crew.id,
        coordinates: crew.location.coordinates,
        label: crew.name,
      });
    }
  }, []);

  const handleSelectQueueItem = useCallback((item: IncomingQueueItem) => {
    setSelectedSrNumber(item.sr_number);
    setSelectedCrewId(null);
    setActiveTab("queue");
    if (item.location?.coordinates) {
      setFocusedTarget({
        kind: "sr",
        srNumber: item.sr_number,
        coordinates: item.location.coordinates,
        label: item.sr_number,
      });
    }
  }, []);

  const handleSelectWorkOrder = useCallback((wo: DispatchActiveWo) => {
    if (wo.location?.coordinates) {
      setFocusedTarget({
        kind: "wo",
        woNumber: wo.wo_number,
        coordinates: wo.location.coordinates,
        label: wo.wo_number,
      });
    }
  }, []);

  const board = boardQuery.data;
  const crews = useMemo(() => board?.crews ?? [], [board]);
  const incomingQueue = useMemo(() => board?.incoming_queue ?? [], [board]);
  const activeWorkOrders = useMemo(() => board?.active_work_orders ?? [], [board]);
  const handoffLogs = useMemo(() => board?.handoff_logs ?? [], [board]);
  const summary = board?.summary ?? {
    available_crews: 0,
    en_route_crews: 0,
    on_site_crews: 0,
    out_of_service_crews: 0,
    incoming_queue_count: 0,
    sla_at_risk_count: 0,
    sla_breached_count: 0,
    active_work_orders_count: 0,
    unacknowledged_handoffs_count: 0,
  };

  const panelQueueItems = useMemo(() => incomingQueue.map(toPanelQueueItem), [incomingQueue]);
  const queueItemBySr = useMemo(
    () => new Map(incomingQueue.map((item) => [item.sr_number, item])),
    [incomingQueue],
  );
  const panelCrews = useMemo(() => crews.map(toPanelCrewSummary), [crews]);
  const panelHandoffs = useMemo(() => handoffLogs.map(toPanelHandoffItem), [handoffLogs]);
  const panelCallerModalItem = useMemo(
    () => (callerModalItem ? toPanelQueueItem(callerModalItem) : null),
    [callerModalItem],
  );
  const panelCallerHistory = useMemo<PanelCallerNotification[]>(
    () =>
      (callerNotificationsQuery.data?.items ?? []).map((n) => ({
        id: n.id,
        sr_number: n.sr_number,
        channel: (n.channel === "email" ? "email" : "sms") as CallerNotificationChannel,
        template_code: n.template_code,
        recipient: n.recipient ?? "",
        subject: n.subject,
        body: n.body,
        status: n.status,
        sent_at: n.sent_at,
        sent_by_name: n.sent_by_name ?? null,
      })),
    [callerNotificationsQuery.data],
  );

  const slaPressureTotal = summary.sla_at_risk_count + summary.sla_breached_count;

  const updatingCrewId = updateCrewMutation.isPending
    ? (updateCrewMutation.variables?.crewId ?? null)
    : null;
  const assigningSrNumber = assignNearestMutation.isPending
    ? (assignNearestMutation.variables?.srNumber ?? null)
    : null;
  const acknowledgingId = ackHandoffMutation.isPending
    ? (ackHandoffMutation.variables ?? null)
    : null;

  const streamBadge =
    stream.status === "live" ? (
      <span
        role="status"
        aria-label="Live stream connected"
        className="inline-flex items-center gap-1.5 rounded px-2 py-1 font-mono text-[11px] font-medium uppercase tracking-wider bg-emerald-500/15 text-emerald-200 ring-1 ring-emerald-500/30"
      >
        <span
          aria-hidden="true"
          className="inline-block h-2 w-2 rounded-full bg-emerald-400 animate-pulse-soft"
        />
        LIVE
      </span>
    ) : (
      <button
        type="button"
        onClick={stream.reconnect}
        aria-label={
          stream.status === "reconnecting"
            ? "Live stream reconnecting: click to retry"
            : "Live stream disconnected, falling back to polling: click to reconnect"
        }
        className="inline-flex items-center gap-1.5 rounded px-2 py-1 font-mono text-[11px] font-medium uppercase tracking-wider bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/40 transition-colors hover:bg-amber-500/25"
      >
        <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full bg-amber-400" />
        {stream.status === "reconnecting" ? "RECONNECTING" : "POLLING"}
      </button>
    );

  const queueSlotCtx: DispatchQueueSlotContext = {
    slug,
    items: incomingQueue,
    crews,
    canMutate,
    selectedSrNumber,
    assigningSrNumber,
    onSelectItem: handleSelectQueueItem,
    onAssignNearest: handleAssignNearest,
    onOpenCallerModal: (item) => setCallerModalItem(item),
    onRefresh: invalidateBoard,
  };

  const handoffSlotCtx: DispatchHandoffSlotContext = {
    slug,
    items: handoffLogs,
    canMutate,
    acknowledgingId,
    onAcknowledge: handleAcknowledgeHandoff,
    onRefresh: invalidateBoard,
  };

  const callerModalSlotCtx: DispatchCallerModalSlotContext = {
    item: callerModalItem,
    onClose: () => setCallerModalItem(null),
    onNotified: invalidateBoard,
  };

  return (
    <div className="space-y-4 p-4 sm:p-6">
      <PageHeader
        eyebrow="Operations · Dispatch"
        title="Dispatcher Workspace"
        caption={
          board
            ? `${crews.length} crews · ${incomingQueue.length} queued · ${activeWorkOrders.length} active WOs`
            : "Live crew status, priority intake queue, and shift handoff"
        }
        trailing={
          <>
            {streamBadge}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void boardQuery.refetch()}
              disabled={boardQuery.isFetching}
            >
              {boardQuery.isFetching ? "Refreshing…" : "Refresh"}
            </Button>
            <Link
              to={`/${encSlug}/map`}
              className="btn-ghost btn-sm inline-flex items-center font-mono text-[11px] uppercase tracking-wider"
            >
              Full GIS Map
            </Link>
          </>
        }
      />

      {actionError && <Alert variant="error">{actionError}</Alert>}

      {/* Top operational summary strip */}
      <div
        role="region"
        aria-label="Dispatch board summary"
        className="grid grid-cols-2 gap-3 rounded-md border border-slate-800 bg-slate-900 p-3 sm:grid-cols-3 lg:grid-cols-5"
      >
        <button
          type="button"
          onClick={() => setActiveTab("crews")}
          className="rounded border border-transparent px-2 py-1 text-left transition-colors hover:border-slate-800 hover:bg-slate-950/60"
        >
          <p className="section-label">Available Crews</p>
          <p className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-emerald-300">
            {summary.available_crews}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("crews")}
          className="rounded border border-transparent px-2 py-1 text-left transition-colors hover:border-slate-800 hover:bg-slate-950/60"
        >
          <p className="section-label">En Route / On Site</p>
          <p className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-100">
            {summary.en_route_crews}
            <span className="mx-1 text-slate-400">/</span>
            {summary.on_site_crews}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("queue")}
          className="rounded border border-transparent px-2 py-1 text-left transition-colors hover:border-slate-800 hover:bg-slate-950/60"
        >
          <p className="section-label">Incoming Queue</p>
          <p
            className={`mt-0.5 font-mono text-lg font-semibold tabular-nums ${
              summary.incoming_queue_count > 0 ? "text-signal" : "text-slate-100"
            }`}
          >
            {summary.incoming_queue_count}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("queue")}
          className="rounded border border-transparent px-2 py-1 text-left transition-colors hover:border-slate-800 hover:bg-slate-950/60"
        >
          <p className="section-label">SLA At Risk / Breached</p>
          <p
            className={`mt-0.5 font-mono text-lg font-semibold tabular-nums ${
              summary.sla_breached_count > 0
                ? "text-rose-300"
                : slaPressureTotal > 0
                  ? "text-amber-300"
                  : "text-slate-300"
            }`}
          >
            {summary.sla_at_risk_count}
            <span className="mx-1 text-slate-400">/</span>
            {summary.sla_breached_count}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("handoff")}
          className="col-span-2 rounded border border-transparent px-2 py-1 text-left transition-colors hover:border-slate-800 hover:bg-slate-950/60 sm:col-span-1"
        >
          <p className="section-label">Unack Handoffs</p>
          <p
            className={`mt-0.5 font-mono text-lg font-semibold tabular-nums ${
              summary.unacknowledged_handoffs_count > 0 ? "text-amber-300" : "text-slate-300"
            }`}
          >
            {summary.unacknowledged_handoffs_count}
          </p>
        </button>
      </div>

      {boardQuery.isLoading ? (
        <LoadingState label="Loading live dispatch board…" />
      ) : boardQuery.isError ? (
        <ErrorState
          message={translateApiError(boardQuery.error)}
          retry={() => void boardQuery.refetch()}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(340px,0.95fr)] xl:grid-cols-[minmax(0,1.25fr)_minmax(420px,0.95fr)]">
          {/* Left column: Live operational map */}
          <div className="min-h-[420px] lg:h-[calc(100vh-17.5rem)] lg:min-h-[420px]">
            <DispatchMap
              slug={slug}
              crews={crews}
              incomingQueue={incomingQueue}
              activeWorkOrders={activeWorkOrders}
              focusedTarget={focusedTarget}
              onSelectCrew={handleSelectCrew}
              onSelectQueueItem={handleSelectQueueItem}
              onSelectWorkOrder={handleSelectWorkOrder}
              className="h-full"
            />
          </div>

          {/* Right column: Operations tabs (Queue, Crews, Shift Handoff) */}
          <section
            aria-label="Dispatch operations console"
            className="console-panel flex flex-col lg:h-[calc(100vh-17.5rem)] lg:min-h-[420px]"
          >
            <div
              role="tablist"
              aria-label="Dispatch sections"
              className="flex items-center border-b border-dashed border-slate-800 px-3 pt-2"
            >
              {(
                [
                  { id: "queue", label: "Queue", count: incomingQueue.length },
                  { id: "crews", label: "Crews", count: crews.length },
                  {
                    id: "handoff",
                    label: "Shift Handoff",
                    count: summary.unacknowledged_handoffs_count,
                  },
                ] as const
              ).map((tab) => {
                const isSelected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    id={`dispatch-tab-${tab.id}`}
                    role="tab"
                    type="button"
                    aria-selected={isSelected}
                    aria-controls={`dispatch-panel-${tab.id}`}
                    onClick={() => setActiveTab(tab.id)}
                    className={`relative -mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 font-mono text-[11px] uppercase tracking-[0.16em] transition-colors ${
                      isSelected
                        ? "border-signal text-signal"
                        : "border-transparent text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] tabular-nums ${
                        isSelected ? "bg-signal/15 text-signal" : "bg-slate-800/80 text-slate-300"
                      }`}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              {activeTab === "queue" && (
                <div id="dispatch-panel-queue" role="tabpanel" aria-labelledby="dispatch-tab-queue">
                  {renderQueuePanel ? (
                    renderQueuePanel(queueSlotCtx)
                  ) : (
                    <IncomingQueuePanel
                      items={panelQueueItems}
                      crews={panelCrews}
                      assigningSrNumber={assigningSrNumber}
                      selectedSrNumber={selectedSrNumber}
                      readOnly={!canDispatch}
                      onAssignNearest={(srNumber, crewId) =>
                        handleAssignNearest(srNumber, {
                          crew_id: crewId ?? undefined,
                          auto_set_en_route: true,
                        })
                      }
                      onNotifyCaller={(panelItem) => {
                        const raw = queueItemBySr.get(panelItem.sr_number);
                        if (raw) {
                          setCallerSubmitError(null);
                          setCallerModalItem(raw);
                        }
                      }}
                      onFocusOnMap={(panelItem) => {
                        const raw = queueItemBySr.get(panelItem.sr_number);
                        if (raw) handleSelectQueueItem(raw);
                      }}
                    />
                  )}
                </div>
              )}

              {activeTab === "crews" && (
                <div id="dispatch-panel-crews" role="tabpanel" aria-labelledby="dispatch-tab-crews">
                  <CrewStatusPanel
                    crews={crews}
                    slug={slug}
                    canMutate={canMutate}
                    selectedCrewId={selectedCrewId}
                    onSelectCrew={handleSelectCrew}
                    onUpdateCrew={handleUpdateCrew}
                    updatingCrewId={updatingCrewId}
                  />
                </div>
              )}

              {activeTab === "handoff" && (
                <div
                  id="dispatch-panel-handoff"
                  role="tabpanel"
                  aria-labelledby="dispatch-tab-handoff"
                >
                  {renderHandoffPanel ? (
                    renderHandoffPanel(handoffSlotCtx)
                  ) : (
                    <ShiftHandoffPanel
                      entries={panelHandoffs}
                      submitError={handoffSubmitError}
                      submitting={createHandoffMutation.isPending}
                      acknowledgingId={acknowledgingId}
                      readOnly={!canMutate}
                      canAcknowledge={canDispatch}
                      onCreateEntry={handleCreateHandoff}
                      onAcknowledge={handleAcknowledgeHandoff}
                    />
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {renderCallerModal ? (
        renderCallerModal(callerModalSlotCtx)
      ) : (
        <CallerUpdateModal
          open={Boolean(callerModalItem)}
          onClose={() => {
            setCallerSubmitError(null);
            setCallerModalItem(null);
          }}
          serviceRequest={panelCallerModalItem}
          templates={
            callerTemplatesQuery.data?.items && callerTemplatesQuery.data.items.length > 0
              ? callerTemplatesQuery.data.items
              : undefined
          }
          history={panelCallerHistory}
          historyLoading={callerNotificationsQuery.isLoading}
          submitting={notifyCallerMutation.isPending}
          error={callerSubmitError}
          readOnly={!canDispatch}
          onSubmit={handleNotifyCallerSubmit}
        />
      )}
    </div>
  );
}
