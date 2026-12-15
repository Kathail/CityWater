import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { StatusPill } from "../../components/StatusPill";
import { isOfflineQueuedError } from "../../lib/apiClient";
import {
  createSewerBackupReport,
  createWatermainBreakReport,
  finalizeSewerBackupReport,
  finalizeWatermainBreakReport,
  inferIncidentKind,
  listSewerBackupReports,
  listWatermainBreakReports,
  sewerBackupReportPdfUrl,
  spawnSewerBackupCctv,
  updateSewerBackupReport,
  updateWatermainBreakReport,
  watermainBreakReportPdfUrl,
  type IncidentReport,
  type IncidentReportKind,
  type SewerBackupReportInput,
  type SpawnCctvResponse,
  type WatermainBreakReportInput,
} from "../../lib/incidentReportsApi";
import { formatDateTime } from "../../lib/format";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import type { WorkOrderDetail } from "./api";

interface Props {
  wo: WorkOrderDetail;
  slug: string | undefined;
  open: boolean;
  onClose: () => void;
  readOnly: boolean;
  initialKind?: IncidentReportKind;
}

const MECP_CATEGORIES = [
  { value: "cat_1", label: "MECP Cat 1 · No Depressurization" },
  { value: "cat_2", label: "MECP Cat 2 · Depressurization / Risk" },
] as const;

const BREAK_TYPES = [
  { value: "circumferential", label: "Circumferential" },
  { value: "longitudinal", label: "Longitudinal" },
  { value: "split", label: "Split / Blowout" },
  { value: "joint_leak", label: "Joint Leak" },
  { value: "service_saddle", label: "Service Saddle" },
  { value: "corrosion_hole", label: "Corrosion Hole" },
] as const;

const REPAIR_METHODS = [
  { value: "full_circle_clamp", label: "Full-Circle Clamp" },
  { value: "cut_in_spool", label: "Cut-in Spool" },
  { value: "bell_joint_clamp", label: "Bell Joint Clamp" },
  { value: "saddle_replacement", label: "Saddle Replacement" },
  { value: "pipe_replacement", label: "Pipe Replacement" },
] as const;

const DISINFECTION_METHODS = [
  { value: "swabbing", label: "Swabbing (NaOCl)" },
  { value: "flushing", label: "Flushing to Residual" },
  { value: "slug_chlorination", label: "Slug Chlorination" },
  { value: "awwa_c651", label: "AWWA C651 Tablet" },
] as const;

const PIPE_MATERIALS = ["CI", "DI", "PVC", "AC", "HDPE", "Copper"] as const;

const SEWER_RESPONSIBILITY = [
  { value: "municipal_main", label: "Municipal Main" },
  { value: "private_lateral", label: "Private Lateral" },
  { value: "undetermined", label: "Undetermined" },
] as const;

const BLOCKAGE_CAUSES = [
  { value: "grease", label: "Grease / FOG" },
  { value: "tree_roots", label: "Tree Roots" },
  { value: "debris_wipes", label: "Debris / Wipes" },
  { value: "structural_collapse", label: "Collapse / Offset" },
  { value: "surcharge", label: "Wet-Weather Surcharge" },
  { value: "ice_frozen", label: "Ice / Frozen" },
] as const;

function readString(obj: Record<string, unknown> | undefined, key: string): string {
  const val = obj?.[key];
  return typeof val === "string" ? val : typeof val === "number" ? String(val) : "";
}

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function parseOptionalInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number.parseInt(trimmed, 10);
  return Number.isFinite(n) ? n : null;
}

function chipClass(active: boolean): string {
  return `min-h-9 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
    active
      ? "bg-signal/15 text-signal ring-1 ring-signal/40"
      : "bg-slate-950/60 text-slate-300 ring-1 ring-slate-700 hover:bg-slate-800 hover:text-slate-100"
  }`;
}

export function IncidentReportDrawer({ wo, slug, open, onClose, readOnly, initialKind }: Props) {
  const qc = useQueryClient();
  const encSlug = encodeURIComponent(slug ?? "");
  const defaultKind = initialKind ?? inferIncidentKind(wo);
  const [kind, setKind] = useState<IncidentReportKind>(defaultKind);

  // Saved/finalized report reference for this WO
  const [activeReport, setActiveReport] = useState<IncidentReport | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [spawnedCctv, setSpawnedCctv] = useState<SpawnCctvResponse | null>(null);

  // Watermain break state
  const [mecpCategory, setMecpCategory] = useState<string>("cat_1");
  const [breakType, setBreakType] = useState<string>("circumferential");
  const [depressurization, setDepressurization] = useState<boolean>(false);
  const [boilWater, setBoilWater] = useState<boolean>(false);
  const [pipeMaterial, setPipeMaterial] = useState<string>("");
  const [pipeDiameter, setPipeDiameter] = useState<string>("");
  const [excavationDepth, setExcavationDepth] = useState<string>("");
  const [repairMethod, setRepairMethod] = useState<string>("full_circle_clamp");
  const [chlorineResidual, setChlorineResidual] = useState<string>("");
  const [disinfectionMethod, setDisinfectionMethod] = useState<string>("swabbing");

  // Sewer backup state
  const [responsibility, setResponsibility] = useState<string>("municipal_main");
  const [blockageCause, setBlockageCause] = useState<string>("grease");
  const [jettingPasses, setJettingPasses] = useState<string>("2");
  const [vacLoads, setVacLoads] = useState<string>("1");
  const [basementFlooding, setBasementFlooding] = useState<boolean>(false);
  const [cleanoutAccessible, setCleanoutAccessible] = useState<boolean>(true);

  // Shared notes
  const [notes, setNotes] = useState<string>(wo.resolution ?? wo.description ?? "");

  const ids = {
    pipeDiameter: useId(),
    excavationDepth: useId(),
    chlorineResidual: useId(),
    jettingPasses: useId(),
    vacLoads: useId(),
    notes: useId(),
  };

  // Load any existing report linked to this WO for the active tab
  const existingQuery = useQuery({
    queryKey: ["incident-reports", kind, { wo_number: wo.wo_number }],
    queryFn: () =>
      kind === "watermain_break"
        ? listWatermainBreakReports({ wo_number: wo.wo_number })
        : listSewerBackupReports({ wo_number: wo.wo_number }),
    enabled: open,
  });

  // Hydrate defaults from WO or from existing saved report
  useEffect(() => {
    if (!open) return;
    const existing = existingQuery.data?.items?.[0] ?? null;
    if (existing) {
      setActiveReport(existing);
      if (kind === "watermain_break") {
        if (existing.mecp_category) {
          const normCat =
            existing.mecp_category === "cat1"
              ? "cat_1"
              : existing.mecp_category === "cat2"
                ? "cat_2"
                : existing.mecp_category;
          setMecpCategory(normCat);
        }
        if (existing.break_type) setBreakType(existing.break_type);
        if (
          existing.depressurization_occurred !== undefined &&
          existing.depressurization_occurred !== null
        ) {
          setDepressurization(Boolean(existing.depressurization_occurred));
        }
        if (existing.boil_water_advisory !== undefined && existing.boil_water_advisory !== null) {
          setBoilWater(Boolean(existing.boil_water_advisory));
        }
        if (existing.pipe_material) setPipeMaterial(existing.pipe_material);
        if (existing.pipe_diameter_mm !== undefined && existing.pipe_diameter_mm !== null) {
          setPipeDiameter(String(existing.pipe_diameter_mm));
        }
        if (existing.excavation_depth_m !== undefined && existing.excavation_depth_m !== null) {
          setExcavationDepth(String(existing.excavation_depth_m));
        }
        if (existing.repair_method) setRepairMethod(existing.repair_method);
        if (
          existing.chlorine_residual_mg_l !== undefined &&
          existing.chlorine_residual_mg_l !== null
        ) {
          setChlorineResidual(String(existing.chlorine_residual_mg_l));
        }
        if (existing.disinfection_method) setDisinfectionMethod(existing.disinfection_method);
      } else {
        if (existing.responsibility) setResponsibility(existing.responsibility);
        if (existing.blockage_cause) setBlockageCause(existing.blockage_cause);
        if (existing.jetting_passes !== undefined && existing.jetting_passes !== null) {
          setJettingPasses(String(existing.jetting_passes));
        }
        if (existing.vac_loads !== undefined && existing.vac_loads !== null) {
          setVacLoads(String(existing.vac_loads));
        }
        if (
          existing.basement_flooding_reported !== undefined &&
          existing.basement_flooding_reported !== null
        ) {
          setBasementFlooding(Boolean(existing.basement_flooding_reported));
        }
        if (existing.cleanout_accessible !== undefined && existing.cleanout_accessible !== null) {
          setCleanoutAccessible(Boolean(existing.cleanout_accessible));
        }
      }
      if (existing.notes) setNotes(existing.notes);
      return;
    }

    // No server report yet - auto-populate from WO fields
    setActiveReport(null);
    const td = wo.task_data;
    setPipeMaterial(readString(td, "pipe_material") || readString(wo.attrs, "material"));
    setPipeDiameter(readString(td, "pipe_diameter_mm") || readString(wo.attrs, "diameter_mm"));
    setExcavationDepth(readString(td, "excavation_depth_m"));
    setChlorineResidual(readString(td, "chlorine_residual_mg_l") || readString(td, "residual_ppm"));
    setNotes(wo.resolution ?? wo.description ?? "");
  }, [open, kind, existingQuery.data, wo]);

  const photos = useMemo(() => wo.attachments.filter((a) => a.kind === "photo"), [wo.attachments]);

  const isFinalized = activeReport?.status === "finalized";
  const formLocked = readOnly || isFinalized;

  function buildWatermainPayload(finalize: boolean): WatermainBreakReportInput {
    return {
      wo_number: wo.wo_number,
      asset_uid: wo.asset_uid,
      mecp_category: mecpCategory,
      break_type: breakType,
      depressurization_occurred: depressurization,
      boil_water_advisory: boilWater,
      excavation_depth_m: parseOptionalNumber(excavationDepth),
      pipe_material: pipeMaterial.trim() || null,
      pipe_diameter_mm: parseOptionalNumber(pipeDiameter),
      repair_method: repairMethod,
      chlorine_residual_mg_l: parseOptionalNumber(chlorineResidual),
      disinfection_method: disinfectionMethod,
      notes: notes.trim() || null,
      finalize,
    };
  }

  function buildSewerPayload(finalize: boolean): SewerBackupReportInput {
    return {
      wo_number: wo.wo_number,
      asset_uid: wo.asset_uid,
      responsibility,
      blockage_cause: blockageCause,
      jetting_passes: parseOptionalInt(jettingPasses),
      vac_loads: parseOptionalInt(vacLoads),
      basement_flooding_reported: basementFlooding,
      cleanout_accessible: cleanoutAccessible,
      notes: notes.trim() || null,
      finalize,
    };
  }

  async function saveOrFinalizeReport(finalize: boolean): Promise<IncidentReport> {
    if (kind === "watermain_break") {
      const payload = buildWatermainPayload(finalize);
      if (activeReport?.report_number) {
        const updated = await updateWatermainBreakReport(activeReport.report_number, payload);
        if (finalize && updated.status !== "finalized") {
          return finalizeWatermainBreakReport(updated.report_number);
        }
        return updated;
      }
      const created = await createWatermainBreakReport(payload);
      if (finalize && created.status !== "finalized") {
        return finalizeWatermainBreakReport(created.report_number);
      }
      return created;
    }

    const payload = buildSewerPayload(finalize);
    if (activeReport?.report_number) {
      const updated = await updateSewerBackupReport(activeReport.report_number, payload);
      if (finalize && updated.status !== "finalized") {
        return finalizeSewerBackupReport(updated.report_number);
      }
      return updated;
    }
    const created = await createSewerBackupReport(payload);
    if (finalize && created.status !== "finalized") {
      return finalizeSewerBackupReport(created.report_number);
    }
    return created;
  }

  const submitMutation = useMutation({
    mutationFn: (finalize: boolean) => saveOrFinalizeReport(finalize),
    onSuccess: (saved, finalize) => {
      setActiveReport(saved);
      setErrorMessage(null);
      void qc.invalidateQueries({ queryKey: ["incident-reports"] });
      showToast({
        tone: "success",
        message: finalize
          ? `Report ${saved.report_number} finalized: downloading PDF.`
          : `Draft report ${saved.report_number} saved.`,
      });
      if (finalize && saved.report_number) {
        const dlUrl =
          kind === "watermain_break"
            ? watermainBreakReportPdfUrl(saved.report_number)
            : sewerBackupReportPdfUrl(saved.report_number);
        const link = document.createElement("a");
        link.href = dlUrl;
        link.download = `${saved.report_number}.pdf`;
        link.rel = "noopener noreferrer";
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        showToast({ tone: "info", message: err.message });
        return;
      }
      setErrorMessage(translateApiError(err));
    },
  });

  const spawnCctvMutation = useMutation({
    mutationFn: async () => {
      let reportNumber = activeReport?.report_number;
      if (!reportNumber) {
        const saved = await createSewerBackupReport(buildSewerPayload(false));
        setActiveReport(saved);
        reportNumber = saved.report_number;
      }
      return spawnSewerBackupCctv(reportNumber);
    },
    onSuccess: (resp) => {
      setSpawnedCctv(resp);
      setErrorMessage(null);
      void qc.invalidateQueries({ queryKey: ["work-orders"] });
      void qc.invalidateQueries({ queryKey: ["inspections"] });
      showToast({
        tone: "success",
        message: resp.wo_number
          ? `Spawned CCTV follow-up ${resp.wo_number}.`
          : "CCTV follow-up spawned.",
      });
    },
    onError: (err) => {
      setErrorMessage(translateApiError(err));
    },
  });

  const pdfHref = activeReport?.report_number
    ? kind === "watermain_break"
      ? watermainBreakReportPdfUrl(activeReport.report_number)
      : sewerBackupReportPdfUrl(activeReport.report_number)
    : null;

  const busy = submitMutation.isPending || spawnCctvMutation.isPending;

  return (
    <Modal
      open={open}
      onClose={onClose}
      variant="drawer"
      maxWidthClass="max-w-2xl"
      title="Post-Incident Report Review"
      eyebrow={`${wo.wo_number} · ${wo.asset_uid ?? "No primary asset"}`}
      dismissible={!busy}
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
          {/* Report kind selector & status */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-slate-800 pb-3">
            <div
              role="tablist"
              aria-label="Incident report type"
              className="inline-flex rounded border border-slate-800 bg-slate-950/60 p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={kind === "watermain_break"}
                disabled={busy}
                onClick={() => {
                  setErrorMessage(null);
                  setKind("watermain_break");
                }}
                className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  kind === "watermain_break"
                    ? "bg-signal/15 text-signal ring-1 ring-signal/40"
                    : "text-slate-300 hover:text-slate-100"
                }`}
              >
                Watermain Break
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={kind === "sewer_backup"}
                disabled={busy}
                onClick={() => {
                  setErrorMessage(null);
                  setKind("sewer_backup");
                }}
                className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  kind === "sewer_backup"
                    ? "bg-signal/15 text-signal ring-1 ring-signal/40"
                    : "text-slate-300 hover:text-slate-100"
                }`}
              >
                Sewer Backup
              </button>
            </div>

            <div className="flex items-center gap-2">
              {activeReport?.report_number && (
                <span className="font-mono text-xs text-slate-300">
                  {activeReport.report_number}
                </span>
              )}
              <StatusPill tone={isFinalized ? "success" : activeReport ? "warning" : "neutral"} dot>
                {isFinalized ? "Finalized" : activeReport ? "Draft" : "Auto-populated"}
              </StatusPill>
            </div>
          </div>

          {isFinalized && activeReport && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
              <span>
                Finalized immutable snapshot{" "}
                {activeReport.finalized_at ? `on ${formatDateTime(activeReport.finalized_at)}` : ""}
                .
              </span>
              {pdfHref && (
                <a
                  href={pdfHref}
                  download
                  className="btn-secondary btn-sm"
                  aria-label={`Download PDF for ${activeReport.report_number}`}
                >
                  Download PDF
                </a>
              )}
            </div>
          )}

          {/* Auto-populated context summary */}
          <dl className="grid grid-cols-2 gap-2 rounded-md border border-slate-800 bg-slate-950/60 p-3 text-xs sm:grid-cols-4">
            <div>
              <dt className="section-label">Work order</dt>
              <dd className="mt-0.5 font-mono text-slate-100">{wo.wo_number}</dd>
            </div>
            <div>
              <dt className="section-label">Asset</dt>
              <dd className="mt-0.5 font-mono text-slate-100">{wo.asset_uid ?? "—"}</dd>
            </div>
            <div>
              <dt className="section-label">District</dt>
              <dd className="mt-0.5 truncate text-slate-200">
                {wo.areas[0]?.name ?? "Unassigned"}
              </dd>
            </div>
            <div>
              <dt className="section-label">Photos attached</dt>
              <dd className="mt-0.5 font-mono text-slate-100">
                {photos.length} {photos.length === 1 ? "photo" : "photos"}
              </dd>
            </div>
          </dl>

          {kind === "watermain_break" ? (
            <div className="space-y-4">
              <fieldset className="space-y-1.5" disabled={formLocked}>
                <legend className="section-label">MECP Category (O. Reg. 170/03)</legend>
                <div className="flex flex-wrap gap-2">
                  {MECP_CATEGORIES.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={mecpCategory === opt.value}
                      disabled={formLocked}
                      onClick={() => {
                        setMecpCategory(opt.value);
                        if (opt.value === "cat_2") setDepressurization(true);
                      }}
                      className={chipClass(mecpCategory === opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </fieldset>

              <fieldset className="space-y-1.5" disabled={formLocked}>
                <legend className="section-label">Break Type</legend>
                <div className="flex flex-wrap gap-2">
                  {BREAK_TYPES.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={breakType === opt.value}
                      disabled={formLocked}
                      onClick={() => setBreakType(opt.value)}
                      className={chipClass(breakType === opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </fieldset>

              <fieldset className="space-y-1.5" disabled={formLocked}>
                <legend className="section-label">Repair Method</legend>
                <div className="flex flex-wrap gap-2">
                  {REPAIR_METHODS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={repairMethod === opt.value}
                      disabled={formLocked}
                      onClick={() => setRepairMethod(opt.value)}
                      className={chipClass(repairMethod === opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </fieldset>

              <fieldset className="space-y-1.5" disabled={formLocked}>
                <legend className="section-label">Disinfection Method</legend>
                <div className="flex flex-wrap gap-2">
                  {DISINFECTION_METHODS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={disinfectionMethod === opt.value}
                      disabled={formLocked}
                      onClick={() => setDisinfectionMethod(opt.value)}
                      className={chipClass(disinfectionMethod === opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </fieldset>

              <fieldset className="space-y-1.5" disabled={formLocked}>
                <legend className="section-label">Pipe Material</legend>
                <div className="flex flex-wrap gap-2">
                  {PIPE_MATERIALS.map((mat) => (
                    <button
                      key={mat}
                      type="button"
                      aria-pressed={pipeMaterial === mat}
                      disabled={formLocked}
                      onClick={() => setPipeMaterial(pipeMaterial === mat ? "" : mat)}
                      className={`${chipClass(pipeMaterial === mat)} font-mono`}
                    >
                      {mat}
                    </button>
                  ))}
                </div>
              </fieldset>

              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2 text-sm text-slate-200">
                  <input
                    type="checkbox"
                    checked={depressurization}
                    disabled={formLocked}
                    onChange={(e) => {
                      setDepressurization(e.target.checked);
                      if (e.target.checked) setMecpCategory("cat_2");
                    }}
                  />
                  <span>Depressurization occurred</span>
                </label>
                <label className="flex items-center gap-2 text-sm text-slate-200">
                  <input
                    type="checkbox"
                    checked={boilWater}
                    disabled={formLocked}
                    onChange={(e) => setBoilWater(e.target.checked)}
                  />
                  <span>Boil water advisory issued</span>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor={ids.pipeDiameter} className="section-label block">
                    Diameter (mm)
                  </label>
                  <input
                    id={ids.pipeDiameter}
                    type="number"
                    min="0"
                    disabled={formLocked}
                    value={pipeDiameter}
                    onChange={(e) => setPipeDiameter(e.target.value)}
                    placeholder="150"
                    className="input font-mono"
                  />
                </div>
                <div>
                  <label htmlFor={ids.excavationDepth} className="section-label block">
                    Excavation depth (m)
                  </label>
                  <input
                    id={ids.excavationDepth}
                    type="number"
                    min="0"
                    step="0.1"
                    disabled={formLocked}
                    value={excavationDepth}
                    onChange={(e) => setExcavationDepth(e.target.value)}
                    placeholder="2.4"
                    className="input font-mono"
                  />
                </div>
                <div>
                  <label htmlFor={ids.chlorineResidual} className="section-label block">
                    Free chlorine (mg/L)
                  </label>
                  <input
                    id={ids.chlorineResidual}
                    type="number"
                    min="0"
                    step="0.01"
                    disabled={formLocked}
                    value={chlorineResidual}
                    onChange={(e) => setChlorineResidual(e.target.value)}
                    placeholder="0.45"
                    className="input font-mono"
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <fieldset className="space-y-1.5" disabled={formLocked}>
                <legend className="section-label">Responsibility</legend>
                <div className="flex flex-wrap gap-2">
                  {SEWER_RESPONSIBILITY.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={responsibility === opt.value}
                      disabled={formLocked}
                      onClick={() => setResponsibility(opt.value)}
                      className={chipClass(responsibility === opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </fieldset>

              <fieldset className="space-y-1.5" disabled={formLocked}>
                <legend className="section-label">Blockage Cause</legend>
                <div className="flex flex-wrap gap-2">
                  {BLOCKAGE_CAUSES.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={blockageCause === opt.value}
                      disabled={formLocked}
                      onClick={() => setBlockageCause(opt.value)}
                      className={chipClass(blockageCause === opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </fieldset>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor={ids.jettingPasses} className="section-label block">
                    Jetting passes
                  </label>
                  <div className="mt-1 flex items-center gap-2">
                    {[1, 2, 3, 4].map((n) => (
                      <button
                        key={n}
                        type="button"
                        aria-pressed={jettingPasses === String(n)}
                        disabled={formLocked}
                        onClick={() => setJettingPasses(String(n))}
                        className={`${chipClass(jettingPasses === String(n))} font-mono`}
                      >
                        {n}
                      </button>
                    ))}
                    <input
                      id={ids.jettingPasses}
                      type="number"
                      min="0"
                      disabled={formLocked}
                      value={jettingPasses}
                      onChange={(e) => setJettingPasses(e.target.value)}
                      className="input mt-0 w-20 font-mono"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor={ids.vacLoads} className="section-label block">
                    Vac truck loads
                  </label>
                  <div className="mt-1 flex items-center gap-2">
                    {[0, 1, 2, 3].map((n) => (
                      <button
                        key={n}
                        type="button"
                        aria-pressed={vacLoads === String(n)}
                        disabled={formLocked}
                        onClick={() => setVacLoads(String(n))}
                        className={`${chipClass(vacLoads === String(n))} font-mono`}
                      >
                        {n}
                      </button>
                    ))}
                    <input
                      id={ids.vacLoads}
                      type="number"
                      min="0"
                      disabled={formLocked}
                      value={vacLoads}
                      onChange={(e) => setVacLoads(e.target.value)}
                      className="input mt-0 w-20 font-mono"
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2 text-sm text-slate-200">
                  <input
                    type="checkbox"
                    checked={basementFlooding}
                    disabled={formLocked}
                    onChange={(e) => setBasementFlooding(e.target.checked)}
                  />
                  <span>Basement flooding reported</span>
                </label>
                <label className="flex items-center gap-2 text-sm text-slate-200">
                  <input
                    type="checkbox"
                    checked={cleanoutAccessible}
                    disabled={formLocked}
                    onChange={(e) => setCleanoutAccessible(e.target.checked)}
                  />
                  <span>Property cleanout accessible</span>
                </label>
              </div>

              {!readOnly && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-dashed border-slate-700 bg-slate-950/60 p-3">
                  <div>
                    <p className="section-label">Follow-up CCTV Inspection</p>
                    <p className="mt-0.5 text-xs text-slate-400">
                      Queue a PACP CCTV camera inspection on this sewer reach to inspect for roots
                      or structural defects.
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      setErrorMessage(null);
                      spawnCctvMutation.mutate();
                    }}
                  >
                    {spawnCctvMutation.isPending ? "Spawning…" : "Spawn CCTV Follow-up"}
                  </Button>
                </div>
              )}

              {spawnedCctv && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                  <span>
                    CCTV follow-up created:{" "}
                    <span className="font-mono font-semibold">
                      {spawnedCctv.wo_number ?? spawnedCctv.inspection_number ?? "Queued"}
                    </span>
                  </span>
                  {spawnedCctv.wo_number && (
                    <Link
                      to={`/${encSlug}/work-orders/${encodeURIComponent(spawnedCctv.wo_number)}`}
                      onClick={onClose}
                      className="font-mono text-signal hover:underline"
                    >
                      Open {spawnedCctv.wo_number} →
                    </Link>
                  )}
                </div>
              )}
            </div>
          )}

          <div>
            <label htmlFor={ids.notes} className="section-label block">
              Field findings &amp; closeout notes
            </label>
            <textarea
              id={ids.notes}
              rows={3}
              disabled={formLocked}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Auto-filled from WO resolution. Add any MECP / ORO remarks…"
              className="input"
            />
          </div>

          {photos.length > 0 && (
            <div className="rounded border border-slate-800 bg-slate-950/60 p-3">
              <p className="section-label">Embedded before/after photos ({photos.length})</p>
              <ul className="mt-1.5 flex flex-wrap gap-1.5">
                {photos.map((p) => (
                  <li
                    key={p.id}
                    className="rounded border border-slate-800 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300"
                  >
                    {p.original_filename}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {errorMessage && <Alert>{errorMessage}</Alert>}
        </div>

        {/* Sticky footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              Close
            </Button>
            {pdfHref && !isFinalized && (
              <a
                href={pdfHref}
                download
                className="btn-ghost btn-sm"
                aria-label="Download draft report PDF"
              >
                Draft PDF
              </a>
            )}
          </div>

          {!formLocked && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setErrorMessage(null);
                  submitMutation.mutate(false);
                }}
              >
                {submitMutation.isPending ? "Saving…" : "Save Draft"}
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={busy}
                onClick={() => {
                  setErrorMessage(null);
                  submitMutation.mutate(true);
                }}
              >
                {submitMutation.isPending ? "Finalizing…" : "Finalize & Export PDF"}
              </Button>
            </div>
          )}

          {isFinalized && pdfHref && (
            <a
              href={pdfHref}
              download
              className="btn-primary"
              aria-label={`Export finalized PDF for ${activeReport?.report_number}`}
            >
              Export Final PDF
            </a>
          )}
        </div>
      </div>
    </Modal>
  );
}
