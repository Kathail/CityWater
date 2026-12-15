import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Dash } from "../../components/Dash";
import { Modal } from "../../components/Modal";
import { PageHeader } from "../../components/PageHeader";
import { ErrorState, LoadingState } from "../../components/States";
import { StatusPill } from "../../components/StatusPill";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { formatDateTime } from "../../lib/format";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useAuth } from "../auth/useAuth";
import { CreateScheduleDialog, type ScheduleTemplatePrefill } from "./CreateScheduleDialog";
import { type ScheduleRead } from "./api";
import { useDeleteSchedule, useSchedules, useTickSchedules, useUpdateSchedule } from "./hooks";

/**
 * Suggested schedules tailored to small-utility maintenance programs.
 * These are NOT created automatically — they're inspirational
 * starting points that prefill the Create dialog when clicked.
 */
const SCHEDULE_TEMPLATES: Array<ScheduleTemplatePrefill & { blurb: string }> = [
  {
    name: "Hydrant flushing — quarterly",
    description: "AWWA-recommended unidirectional flush across each pressure zone.",
    blurb:
      "Quarterly flushing keeps water-quality complaints down and exercises the valves at the same time.",
    kind: "work_order",
    rrule: "FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=1",
    woCategory: "flushing",
  },
  {
    name: "Valve exercising — semi-annual",
    description: "Operate every distribution valve through full open/close, log torque + turns.",
    blurb:
      "Stuck valves cost hours during a main-break response. Twice-a-year exercising catches them early.",
    kind: "work_order",
    rrule: "FREQ=MONTHLY;INTERVAL=6;BYMONTHDAY=15",
    woCategory: "valve_exercise",
  },
  {
    name: "Catch basin cleaning — pre-spring",
    description: "Sediment + debris removal ahead of snowmelt + spring rains.",
    blurb: "Run once in March before peak rainfall. Reduces downstream flooding complaints.",
    kind: "work_order",
    rrule: "FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=15",
    woCategory: "cleaning",
  },
  {
    name: "Lift station rounds — weekly",
    description: "Visual + operational check of pumps, alarms, wet wells.",
    blurb: "Weekly rounds catch impeller wear + float issues before they become callouts.",
    kind: "inspection",
    rrule: "FREQ=WEEKLY;BYDAY=MO",
    insKind: "lift_station_round",
  },
  {
    name: "Manhole condition assessment — annual",
    description: "Visual inspection of the top 10% of the network on a 10-year rotating cycle.",
    blurb: "Cheaper than CCTV, identifies candidates for full PACP survey.",
    kind: "inspection",
    rrule: "FREQ=YEARLY;BYMONTH=6;BYMONTHDAY=1",
    insKind: "manhole",
  },
  {
    name: "Hydrant flow test — annual",
    description: "Static + residual + flow on every hydrant; updates AWWA NFPA 291 colour class.",
    blurb:
      "Required by most insurance + ISO ratings. Drives hydrant colour-coding for fire response.",
    kind: "inspection",
    rrule: "FREQ=YEARLY;BYMONTH=5;BYMONTHDAY=1",
    insKind: "hydrant_flow",
  },
];

export function SchedulesPage() {
  const query = useSchedules();
  const { user } = useAuth();
  const canManage = !!user?.roles.some((r) => r.code === "admin" || r.code === "supervisor");
  const [createOpen, setCreateOpen] = useState(false);
  const [createInitial, setCreateInitial] = useState<ScheduleTemplatePrefill | undefined>();
  const [tickResult, setTickResult] = useState<string | null>(null);
  const [tickError, setTickError] = useState<string | null>(null);
  const tick = useTickSchedules();

  function openCreate(initial?: ScheduleTemplatePrefill) {
    if (!canManage) return;
    setCreateInitial(initial);
    setCreateOpen(true);
  }
  function closeCreate() {
    setCreateOpen(false);
    setCreateInitial(undefined);
  }

  async function fireTick() {
    setTickResult(null);
    setTickError(null);
    try {
      const r = await tick.mutateAsync();
      setTickResult(
        `Fired ${r.fired} of ${r.schedules_processed} due schedule${r.schedules_processed === 1 ? "" : "s"}` +
          (r.instances.length ? ` — created ${r.instances.join(", ")}` : ""),
      );
    } catch (err) {
      setTickError(translateApiError(err));
    }
  }

  return (
    <div className="p-4 sm:p-8 space-y-4">
      <PageHeader
        eyebrow="Recurrence"
        title="Schedules"
        caption="Recurring work orders + inspections, expressed as iCalendar RRULE."
        trailing={
          canManage ? (
            <>
              <Button
                variant="ghost"
                onClick={fireTick}
                disabled={tick.isPending}
                title="Manually fire any due schedules"
              >
                {tick.isPending ? "Ticking…" : "Run tick now"}
              </Button>
              <Button onClick={() => openCreate()}>+ New schedule</Button>
            </>
          ) : undefined
        }
      />

      {tickResult && <Alert variant="info">{tickResult}</Alert>}
      {tickError && <Alert>{tickError}</Alert>}

      {query.isLoading && <LoadingState />}
      {query.isError && (
        <ErrorState message="Failed to load schedules." retry={() => query.refetch()} />
      )}

      {query.data && query.data.items.length > 0 && (
        <div className="surface overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-950/40 text-left text-xs uppercase text-slate-400">
              <tr>
                <th scope="col" className="px-3 py-2">
                  Name
                </th>
                <th scope="col" className="px-3 py-2">
                  Kind
                </th>
                <th scope="col" className="px-3 py-2">
                  RRULE
                </th>
                <th scope="col" className="px-3 py-2">
                  Scope
                </th>
                <th scope="col" className="px-3 py-2">
                  Next run
                </th>
                <th scope="col" className="px-3 py-2">
                  Last run
                </th>
                <th scope="col" className="px-3 py-2">
                  Active
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {query.data.items.map((s) => (
                <Row key={s.id} schedule={s} canManage={canManage} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {query.data && query.data.items.length === 0 && (
        <EmptySchedulesHero onPick={openCreate} canManage={canManage} />
      )}

      {createOpen && <CreateScheduleDialog onClose={closeCreate} initial={createInitial} />}
    </div>
  );
}

function Row({ schedule, canManage }: { schedule: ScheduleRead; canManage: boolean }) {
  const { slug } = useParams<{ slug: string }>();
  const encSlug = encodeURIComponent(slug ?? "");
  const update = useUpdateSchedule(schedule.id);
  const remove = useDeleteSchedule();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  return (
    <>
      <tr>
        <td className="px-3 py-2">
          <div className="text-slate-100">{schedule.name}</div>
          {schedule.description && (
            <div className="text-xs text-slate-400">{schedule.description}</div>
          )}
        </td>
        <td className="px-3 py-2">
          <StatusPill tone={schedule.kind === "work_order" ? "info" : "neutral"}>
            {schedule.kind === "work_order" ? "WO" : "Inspection"}
          </StatusPill>
        </td>
        <td className="px-3 py-2 font-mono text-xs text-slate-300">{schedule.rrule}</td>
        <td className="px-3 py-2 font-mono text-xs">
          {schedule.asset_uid && slug ? (
            <Link
              to={`/${encSlug}/assets/${encodeURIComponent(schedule.asset_uid)}`}
              className="text-slate-300 hover:text-cyan-200 hover:underline"
            >
              {schedule.asset_uid}
            </Link>
          ) : schedule.spec?.asset_class_code || schedule.spec?.service_area_id ? (
            <span className="text-signal">
              {[
                schedule.spec.asset_class_code ? String(schedule.spec.asset_class_code) : null,
                schedule.spec.service_area_id
                  ? `Area #${String(schedule.spec.service_area_id)}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          ) : (
            <Dash />
          )}
        </td>
        <td className="px-3 py-2 text-xs text-slate-300">
          {formatDateTime(schedule.next_run_at) || <Dash />}
        </td>
        <td className="px-3 py-2 text-xs text-slate-400">
          {schedule.last_run_at ? formatDateTime(schedule.last_run_at) : "never"}
        </td>
        <td className="px-3 py-2">
          {canManage ? (
            <button
              type="button"
              onClick={() => update.mutate({ active: !schedule.active })}
              className={`text-xs hover:underline ${schedule.active ? "text-emerald-300" : "text-slate-400"}`}
              aria-label={
                schedule.active
                  ? `Active — pause ${schedule.name}`
                  : `Paused — activate ${schedule.name}`
              }
            >
              {schedule.active ? "Active" : "Paused"}
            </button>
          ) : (
            <span className={`text-xs ${schedule.active ? "text-emerald-300" : "text-slate-400"}`}>
              {schedule.active ? "Active" : "Paused"}
            </span>
          )}
        </td>
        <td className="px-3 py-2 text-right">
          {canManage && (
            <div className="inline-flex items-center gap-3">
              <button
                type="button"
                onClick={() => setEditOpen(true)}
                className="text-xs text-slate-300 hover:text-signal hover:underline"
              >
                Edit
              </button>
              <button
                type="button"
                onClick={() => {
                  setDeleteError(null);
                  setDeleteOpen(true);
                }}
                className="text-xs text-rose-300 hover:text-rose-200 hover:underline"
              >
                Delete
              </button>
            </div>
          )}
        </td>
      </tr>
      {editOpen && <EditScheduleDialog schedule={schedule} onClose={() => setEditOpen(false)} />}
      {deleteOpen && (
        <ConfirmDialog
          title={`Delete schedule "${schedule.name}"?`}
          message="The schedule and any future runs are removed. Existing work orders or inspections it has already created stay in place."
          confirmLabel="Delete schedule"
          errorMessage={deleteError}
          busy={remove.isPending}
          onConfirm={() =>
            remove.mutate(schedule.id, {
              onSuccess: () => setDeleteOpen(false),
              onError: (e) => setDeleteError(translateApiError(e)),
            })
          }
          onCancel={() => setDeleteOpen(false)}
        />
      )}
    </>
  );
}

function EditScheduleDialog({
  schedule,
  onClose,
}: {
  schedule: ScheduleRead;
  onClose: () => void;
}) {
  const update = useUpdateSchedule(schedule.id);
  const [name, setName] = useState(schedule.name);
  const [description, setDescription] = useState(schedule.description ?? "");
  const [rrule, setRrule] = useState(schedule.rrule);
  const [assetUid, setAssetUid] = useState(schedule.asset_uid ?? "");
  const [active, setActive] = useState(schedule.active);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !rrule.trim()) return;
    setErrorMessage(null);
    try {
      await update.mutateAsync({
        name: name.trim(),
        description: description.trim() || undefined,
        rrule: rrule.trim(),
        asset_uid: assetUid.trim() || undefined,
        active,
      });
      showToast({ tone: "success", message: "Schedule updated." });
      onClose();
    } catch (err) {
      if (isOfflineQueuedError(err)) {
        showToast({ tone: "info", message: err.message });
        onClose();
        return;
      }
      setErrorMessage(translateApiError(err));
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit schedule`}
      eyebrow={schedule.kind === "work_order" ? "Work order recurrence" : "Inspection recurrence"}
      dismissible={!update.isPending}
    >
      <form onSubmit={onSubmit} className="space-y-3">
        <label className="block text-sm">
          <span className="text-slate-200">Name</span>
          <input
            data-autofocus
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="input"
          />
        </label>
        <label className="block text-sm">
          <span className="text-slate-200">Description</span>
          <textarea
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="input"
          />
        </label>
        <label className="block text-sm">
          <span className="text-slate-200">RRULE</span>
          <input
            required
            value={rrule}
            onChange={(e) => setRrule(e.target.value)}
            className="input font-mono"
          />
        </label>
        <label className="block text-sm">
          <span className="text-slate-200">Asset UID (optional)</span>
          <input
            value={assetUid}
            onChange={(e) => setAssetUid(e.target.value)}
            className="input font-mono"
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-200">
          <input
            type="checkbox"
            checked={active}
            onChange={(e) => setActive(e.target.checked)}
            className="h-4 w-4 accent-signal"
          />
          <span>Active</span>
        </label>
        {errorMessage && <Alert>{errorMessage}</Alert>}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!name.trim() || !rrule.trim() || update.isPending}>
            {update.isPending ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* Empty-state hero — value pitch + suggested template cards.                 */
/* -------------------------------------------------------------------------- */

function EmptySchedulesHero({
  onPick,
  canManage,
}: {
  onPick: (initial: ScheduleTemplatePrefill) => void;
  canManage: boolean;
}) {
  return (
    <div className="space-y-6">
      <section className="rounded-md border border-slate-800 bg-slate-900 p-8 text-center">
        <p className="section-label">No schedules yet</p>
        <h2 className="mt-2 text-2xl font-semibold text-slate-100">
          Stop forgetting the work that runs the utility.
        </h2>
        <p className="mx-auto mt-3 max-w-2xl text-sm text-slate-400">
          Schedules generate work orders + inspections automatically on the cadence you set:
          quarterly hydrant flushing, weekly lift-station rounds, semi-annual valve exercising. The
          system creates them, your crews close them, you have an audit trail without anyone keeping
          a separate calendar.
        </p>
      </section>

      {canManage && (
        <section>
          <header className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-medium uppercase tracking-wide text-slate-300">
              Suggested schedules
            </h3>
            <p className="text-xs text-slate-400">Click a card to start with it pre-filled.</p>
          </header>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {SCHEDULE_TEMPLATES.map((t) => (
              <button
                key={t.name}
                type="button"
                onClick={() => onPick(t)}
                className="group flex flex-col gap-2 rounded-md border border-slate-800 bg-slate-900 p-4 text-left transition-colors hover:border-signal/40 hover:bg-slate-900/80"
              >
                <header className="flex items-start justify-between gap-2">
                  <h4 className="text-sm font-medium text-slate-100 group-hover:text-cyan-100">
                    {t.name}
                  </h4>
                  <StatusPill tone={t.kind === "work_order" ? "info" : "neutral"}>
                    {t.kind === "work_order" ? "WO" : "Inspection"}
                  </StatusPill>
                </header>
                <p className="text-xs leading-snug text-slate-400">{t.blurb}</p>
                <p className="font-mono text-[11px] text-slate-400">{t.rrule}</p>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
