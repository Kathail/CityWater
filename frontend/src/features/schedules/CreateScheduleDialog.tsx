import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { ApiError } from "../../lib/apiClient";
import { listAdminServiceAreas, listAssetClasses } from "../admin/api";
import { type ScheduleKind } from "./api";
import { useCreateSchedule } from "./hooks";

const RRULE_PRESETS: { label: string; rrule: string }[] = [
  { label: "Daily", rrule: "FREQ=DAILY" },
  { label: "Weekly (Monday)", rrule: "FREQ=WEEKLY;BYDAY=MO" },
  { label: "Monthly (1st)", rrule: "FREQ=MONTHLY;BYMONTHDAY=1" },
  { label: "Quarterly", rrule: "FREQ=MONTHLY;INTERVAL=3" },
  { label: "Annually", rrule: "FREQ=YEARLY" },
];

const WO_CATEGORIES = [
  "main_break",
  "flushing",
  "valve_exercise",
  "cleaning",
  "inspection",
  "investigation",
  "repair",
  "install",
  "other",
];

const INSPECTION_KINDS = [
  "hydrant_flow",
  "valve_exercise",
  "manhole",
  "catch_basin",
  "lift_station_round",
  "cctv",
];

/** Optional prefill - used by the "suggested template" cards on the
 * Schedules empty state so a user can land on this dialog with a
 * realistic name + RRULE already filled in. */
export interface ScheduleTemplatePrefill {
  kind: ScheduleKind;
  name: string;
  description?: string;
  rrule: string;
  woCategory?: string;
  insKind?: string;
}

interface Props {
  onClose: () => void;
  initial?: ScheduleTemplatePrefill;
}

export function CreateScheduleDialog({ onClose, initial }: Props) {
  const create = useCreateSchedule();
  const [kind, setKind] = useState<ScheduleKind>(initial?.kind ?? "work_order");
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [rrule, setRrule] = useState(initial?.rrule ?? "FREQ=MONTHLY;BYMONTHDAY=1");
  const [assetUid, setAssetUid] = useState("");
  const [assetClassCode, setAssetClassCode] = useState("");
  const [serviceAreaId, setServiceAreaId] = useState("");
  const [woCategory, setWoCategory] = useState(initial?.woCategory ?? "repair");
  const [woTitle, setWoTitle] = useState("");
  const [woPriority, setWoPriority] = useState("normal");
  const [insKind, setInsKind] = useState(initial?.insKind ?? "manhole");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const classesQuery = useQuery({
    queryKey: ["asset-classes"],
    queryFn: listAssetClasses,
  });
  const areasQuery = useQuery({
    queryKey: ["service-areas", "lite"],
    queryFn: () => listAdminServiceAreas(false),
  });

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    const spec: Record<string, unknown> =
      kind === "work_order"
        ? {
            category: woCategory,
            priority: woPriority,
            title: woTitle.trim() || name.trim(),
            ...(assetUid.trim()
              ? {}
              : {
                  ...(assetClassCode ? { asset_class_code: assetClassCode } : {}),
                  ...(serviceAreaId ? { service_area_id: Number.parseInt(serviceAreaId, 10) } : {}),
                }),
          }
        : { kind: insKind };
    try {
      await create.mutateAsync({
        name: name.trim(),
        description: description.trim() || undefined,
        kind,
        rrule: rrule.trim(),
        spec,
        asset_uid: assetUid.trim() || undefined,
      });
      onClose();
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : String(err));
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="New schedule"
      maxWidthClass="max-w-xl"
      dismissible={!create.isPending}
    >
      <form onSubmit={onSubmit} className="space-y-3">
        <label className="block text-sm">
          <span className="text-slate-300">Name</span>
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            placeholder="Quarterly hydrant flushing · N grid"
          />
        </label>

        <label className="block text-sm">
          <span className="text-slate-300">Description (optional)</span>
          <input
            className="input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="text-slate-300">Kind</span>
            <select
              className="input"
              value={kind}
              onChange={(e) => setKind(e.target.value as ScheduleKind)}
            >
              <option value="work_order">Work order</option>
              <option value="inspection">Inspection</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="text-slate-300">Asset UID (optional)</span>
            <input
              className="input font-mono"
              value={assetUid}
              onChange={(e) => setAssetUid(e.target.value)}
              placeholder="HYD-00001"
            />
          </label>
        </div>

        <fieldset className="space-y-2 rounded border border-slate-800 bg-slate-950/30 p-3">
          <legend className="px-1 text-xs font-medium uppercase tracking-wider text-slate-300">
            Recurrence
          </legend>
          <label className="block text-sm">
            <span className="text-slate-300">Preset</span>
            <select
              className="input"
              value={RRULE_PRESETS.find((p) => p.rrule === rrule)?.rrule ?? "custom"}
              onChange={(e) => {
                if (e.target.value !== "custom") setRrule(e.target.value);
              }}
            >
              {RRULE_PRESETS.map((p) => (
                <option key={p.rrule} value={p.rrule}>
                  {p.label} · {p.rrule}
                </option>
              ))}
              <option value="custom">Custom RRULE…</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="text-slate-300">RRULE expression</span>
            <input
              className="input font-mono"
              value={rrule}
              onChange={(e) => setRrule(e.target.value)}
              placeholder="FREQ=MONTHLY;BYMONTHDAY=1"
            />
          </label>
          <p className="text-xs text-slate-400">
            iCalendar RRULE (RFC 5545). The server validates before saving.
          </p>
        </fieldset>

        {kind === "work_order" ? (
          <div className="surface space-y-2 p-3">
            <p className="section-label">Work order template</p>
            <label className="block text-sm">
              <span className="text-slate-300">Title (defaults to name)</span>
              <input
                className="input"
                value={woTitle}
                onChange={(e) => setWoTitle(e.target.value)}
              />
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="block text-sm">
                <span className="text-slate-300">Category</span>
                <select
                  className="input"
                  value={woCategory}
                  onChange={(e) => setWoCategory(e.target.value)}
                >
                  {WO_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                <span className="text-slate-300">Priority</span>
                <select
                  className="input"
                  value={woPriority}
                  onChange={(e) => setWoPriority(e.target.value)}
                >
                  {["low", "normal", "high", "emergency"].map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {!assetUid.trim() && (
              <div className="grid grid-cols-1 gap-2 border-t border-dashed border-slate-800 pt-2 sm:grid-cols-2">
                <label className="block text-sm">
                  <span className="text-slate-300">Class-wide route scope (optional)</span>
                  <select
                    className="input"
                    value={assetClassCode}
                    onChange={(e) => setAssetClassCode(e.target.value)}
                  >
                    <option value="">None (ad-hoc WO)</option>
                    {(classesQuery.data ?? [])
                      .filter((c) => c.is_active)
                      .map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.code} · {c.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="block text-sm">
                  <span className="text-slate-300">Service area filter (optional)</span>
                  <select
                    className="input"
                    value={serviceAreaId}
                    onChange={(e) => setServiceAreaId(e.target.value)}
                  >
                    <option value="">All areas</option>
                    {(areasQuery.data?.items ?? []).map((a) => (
                      <option key={a.id} value={String(a.id)}>
                        {a.name} ({a.code})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
          </div>
        ) : (
          <div className="surface space-y-2 p-3">
            <p className="section-label">Inspection template</p>
            <label className="block text-sm">
              <span className="text-slate-300">Inspection kind</span>
              <select
                className="input"
                value={insKind}
                onChange={(e) => setInsKind(e.target.value)}
              >
                {INSPECTION_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        {errorMessage && <Alert>{errorMessage}</Alert>}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={create.isPending}>
            {create.isPending ? "Creating…" : "Create"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
