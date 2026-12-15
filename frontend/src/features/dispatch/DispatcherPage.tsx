import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { PageHeader } from "../../components/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import {
  acknowledgeDispatchHandoff,
  assignNearestCrew,
  DISPATCH_BOARD_QUERY_KEY,
  getDispatchBoard,
  updateCrewDispatchStatus,
  useDispatchStream,
  type AssignNearestPayload,
  type DispatchActiveWo,
  type DispatchBoardResponse,
  type DispatchCrew,
  type DispatchHandoffItem,
  type IncomingQueueItem,
  type SlaState,
  type UpdateCrewStatusPayload,
} from "../../lib/dispatchApi";
import { formatRelative } from "../../lib/format";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useAuth } from "../auth/useAuth";
import { CrewStatusPanel } from "./CrewStatusPanel";
import { DispatchMap, type DispatchMapFocusTarget } from "./DispatchMap";
// COORDINATOR_WIRE_PANELS: import IncomingQueuePanel, CallerUpdateModal, ShiftHandoffPanel here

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

function priorityTone(priority: string): PillTone {
  switch (priority) {
    case "emergency":
      return "danger";
    case "high":
      return "warning";
    case "normal":
      return "info";
    default:
      return "muted";
  }
}

function slaTone(state: SlaState): PillTone {
  switch (state) {
    case "breached":
      return "danger";
    case "at_risk":
      return "warning";
    default:
      return "success";
  }
}

function handoffSeverityTone(severity: string): PillTone {
  switch (severity) {
    case "critical":
      return "danger";
    case "warning":
      return "warning";
    default:
      return "info";
  }
}

function formatSlaCountdown(seconds: number): string {
  const abs = Math.abs(Math.round(seconds));
  const mins = Math.floor(abs / 60);
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  const label = hrs > 0 ? `${hrs}h ${remMins}m` : `${mins}m`;
  return seconds < 0 ? `-${label}` : `${label} left`;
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
            ? "Live stream reconnecting — click to retry"
            : "Live stream disconnected, falling back to polling — click to reconnect"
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
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(420px,0.95fr)]">
          {/* Left column: Live operational map */}
          <div className="min-h-[420px] xl:h-[calc(100vh-17.5rem)] xl:min-h-[540px]">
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
            className="console-panel flex flex-col xl:h-[calc(100vh-17.5rem)] xl:min-h-[540px]"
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
                  {/* COORDINATOR_WIRE_PANELS: replace fallback with <IncomingQueuePanel ... /> */}
                  {renderQueuePanel ? (
                    renderQueuePanel(queueSlotCtx)
                  ) : (
                    <FallbackIncomingQueuePanel ctx={queueSlotCtx} />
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
                  {/* COORDINATOR_WIRE_PANELS: replace fallback with <ShiftHandoffPanel ... /> */}
                  {renderHandoffPanel ? (
                    renderHandoffPanel(handoffSlotCtx)
                  ) : (
                    <FallbackShiftHandoffPanel ctx={handoffSlotCtx} />
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* COORDINATOR_WIRE_PANELS: mount <CallerUpdateModal ... /> when callerModalItem is set */}
      {renderCallerModal ? renderCallerModal(callerModalSlotCtx) : null}
    </div>
  );
}

function FallbackIncomingQueuePanel({ ctx }: { ctx: DispatchQueueSlotContext }) {
  const encSlug = encodeURIComponent(ctx.slug);

  if (ctx.items.length === 0) {
    return (
      <EmptyState
        title="Incoming queue is clear."
        hint="New and triaged service requests awaiting dispatch appear here in priority order."
      />
    );
  }

  return (
    <ul className="space-y-2.5" aria-label="Incoming dispatch queue">
      {ctx.items.map((item) => {
        const isSelected = ctx.selectedSrNumber === item.sr_number;
        const isAssigning = ctx.assigningSrNumber === item.sr_number;
        const address = item.resolved_address || item.reported_address || "Address pending";

        return (
          <li
            key={item.sr_number}
            className={`rounded-md border p-3 transition-colors ${
              isSelected
                ? "border-signal/60 bg-signal/5"
                : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Link
                    to={`/${encSlug}/service-requests/${encodeURIComponent(item.sr_number)}`}
                    className="font-mono text-xs font-semibold text-signal hover:underline"
                  >
                    {item.sr_number}
                  </Link>
                  <StatusPill dot tone={priorityTone(item.priority)}>
                    {item.priority}
                  </StatusPill>
                  <StatusPill tone={slaTone(item.sla_state)}>
                    {formatSlaCountdown(item.sla_remaining_seconds)}
                  </StatusPill>
                </div>
                <p className="mt-1 text-sm font-medium text-slate-100">
                  {item.category.replaceAll("_", " ")} · {address}
                </p>
                {item.nearest_crew && (
                  <p className="mt-1 font-mono text-[11px] text-slate-400">
                    Nearest: {item.nearest_crew.crew_name}
                    {item.nearest_crew.eta_minutes !== null
                      ? ` (~${item.nearest_crew.eta_minutes}m)`
                      : ""}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {item.location && (
                  <Button variant="ghost" size="sm" onClick={() => ctx.onSelectItem(item)}>
                    Map
                  </Button>
                )}
                {ctx.canMutate && (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={isAssigning}
                    onClick={() =>
                      void ctx.onAssignNearest(item.sr_number, {
                        crew_id: item.nearest_crew?.crew_id ?? undefined,
                        auto_set_en_route: true,
                      })
                    }
                  >
                    {isAssigning ? "Assigning…" : "Assign Nearest"}
                  </Button>
                )}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function FallbackShiftHandoffPanel({ ctx }: { ctx: DispatchHandoffSlotContext }) {
  if (ctx.items.length === 0) {
    return (
      <EmptyState
        title="No shift handoff entries yet."
        hint="Log overnight incidents, valve shutdowns, or after-hours escalations for the incoming shift."
      />
    );
  }

  return (
    <ul className="space-y-2.5" aria-label="Shift handoff log">
      {ctx.items.map((entry) => {
        const isAcking = ctx.acknowledgingId === entry.id;
        return (
          <li key={entry.id} className="rounded-md border border-slate-800 bg-slate-900/60 p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <StatusPill dot tone={handoffSeverityTone(entry.severity)}>
                    {entry.severity}
                  </StatusPill>
                  <span className="font-mono text-[11px] uppercase tracking-wider text-slate-400">
                    {entry.entry_type.replaceAll("_", " ")}
                  </span>
                  {entry.shift_label && (
                    <span className="font-mono text-[11px] text-slate-400">
                      · {entry.shift_label}
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-sm text-slate-200">{entry.summary}</p>
                <p className="mt-1 font-mono text-[11px] text-slate-400">
                  Logged {formatRelative(entry.created_at)}
                  {entry.acknowledged_at ? " · Acknowledged" : " · Unacknowledged"}
                </p>
              </div>
              {ctx.canMutate && !entry.acknowledged_at && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={isAcking}
                  onClick={() => void ctx.onAcknowledge(entry.id)}
                >
                  {isAcking ? "Saving…" : "Acknowledge"}
                </Button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
