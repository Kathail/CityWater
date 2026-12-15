import { useId, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useInRouterContext } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Modal } from "../../components/Modal";
import { PageHeader } from "../../components/PageHeader";
import { Panel } from "../../components/Panel";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import { formatDate } from "../../lib/format";
import {
  BACKLOG_SOURCE_LABELS,
  CONDITION_OPERATORS,
  PLANNER_ASSET_CLASSES,
  PM_WORK_KINDS,
  PROGRAM_TYPE_LABELS,
  REGULATORY_FRAMEWORKS,
  buildConditionJson,
  commitRouteClusters,
  convertBacklogToWorkOrder,
  createBacklogItem,
  createInspectionProgram,
  createPmRule,
  deleteInspectionProgram,
  deletePmRule,
  formatConditionChips,
  formatCurrency,
  getComplianceDashboard,
  getWorkloadForecast,
  listBacklog,
  listInspectionPrograms,
  listPmRules,
  parseConditionInputValue,
  parseConditionJson,
  previewRouteClusters,
  syncFieldDefects,
  updateBacklogItem,
  updateInspectionProgram,
  updatePmRule,
  type BacklogItemRead,
  type BacklogSeverity,
  type BacklogSourceType,
  type BacklogStatus,
  type ClusterAssetStatusFilter,
  type ClusterCommitResponse,
  type ClusterPreviewResponse,
  type ComplianceStatus,
  type ConditionOperator,
  type InspectionProgramRead,
  type PmRuleRead,
  type ProgramStatus,
  type ProgramType,
  type RouteClusterCandidate,
} from "../../lib/plannerApi";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useDebouncedValue } from "../../lib/useDebouncedValue";
import { useAuth } from "../auth/useAuth";

type PlannerTabId = "compliance" | "pm-rules" | "clusters" | "backlog" | "forecast" | "programs";

interface PlannerTabDef {
  id: PlannerTabId;
  label: string;
}

const PLANNER_TABS: ReadonlyArray<PlannerTabDef> = [
  { id: "compliance", label: "Compliance" },
  { id: "pm-rules", label: "PM Rules" },
  { id: "clusters", label: "Route Clusters" },
  { id: "backlog", label: "Defect Backlog" },
  { id: "forecast", label: "90-Day Forecast" },
  { id: "programs", label: "Multi-Year Programs" },
];

const CLUSTER_COLORS = [
  "#67e8f9", // signal cyan
  "#34d399", // emerald
  "#fbbf24", // amber
  "#a78bfa", // violet
  "#38bdf8", // sky
  "#fb7185", // rose
];

function complianceStatusTone(status: ComplianceStatus): PillTone {
  switch (status) {
    case "overdue":
      return "danger";
    case "due_quarter":
      return "warning";
    case "compliant":
      return "success";
  }
}

function complianceStatusLabel(status: ComplianceStatus): string {
  switch (status) {
    case "overdue":
      return "Overdue";
    case "due_quarter":
      return "Due This Quarter";
    case "compliant":
      return "Compliant";
  }
}

function severityTone(severity: BacklogSeverity): PillTone {
  switch (severity) {
    case "critical":
      return "danger";
    case "high":
      return "warning";
    case "medium":
      return "info";
    case "low":
      return "neutral";
  }
}

function backlogStatusTone(status: BacklogStatus): PillTone {
  switch (status) {
    case "open":
      return "info";
    case "deferred":
      return "warning";
    case "converted":
      return "success";
    case "closed":
      return "muted";
  }
}

function agingTone(days: number): PillTone {
  if (days >= 90) return "danger";
  if (days >= 31) return "warning";
  return "neutral";
}

function programStatusTone(status: ProgramStatus): PillTone {
  switch (status) {
    case "active":
      return "info";
    case "completed":
      return "success";
    case "paused":
      return "warning";
    case "planned":
      return "neutral";
  }
}

function SafeAssetLink({ slug, assetUid }: { slug?: string; assetUid: string }) {
  const inRouter = useInRouterContext();
  if (inRouter && slug) {
    return (
      <Link
        to={`/${encodeURIComponent(slug)}/assets/${encodeURIComponent(assetUid)}`}
        className="font-mono text-xs font-medium text-signal hover:underline"
      >
        {assetUid}
      </Link>
    );
  }
  return <span className="font-mono text-xs font-medium text-signal">{assetUid}</span>;
}

function SafeWoLink({ slug, woNumber }: { slug?: string; woNumber: string }) {
  const inRouter = useInRouterContext();
  if (inRouter && slug) {
    return (
      <Link
        to={`/${encodeURIComponent(slug)}/work-orders/${encodeURIComponent(woNumber)}`}
        className="font-mono text-xs font-medium text-emerald-200 hover:underline"
      >
        {woNumber}
      </Link>
    );
  }
  return <span className="font-mono text-xs font-medium text-emerald-200">{woNumber}</span>;
}

// ============================================================================
// Main Workspace Page
// ============================================================================

export function PlannerWorkspacePage() {
  const { user, tenant } = useAuth();
  const [activeTab, setActiveTab] = useState<PlannerTabId>("compliance");

  // Only admins and supervisors may mutate PM rules, commit clustered routes,
  // sync/defer/convert backlog defects, or edit multi-year programs.
  // Readonly and field tech users receive a clean read-only view.
  const canManage = Boolean(user?.roles.some((r) => r.code === "admin" || r.code === "supervisor"));
  const tenantSlug = tenant?.slug;

  return (
    <div className="space-y-4 p-4 sm:p-8">
      <PageHeader
        eyebrow="Maintenance Planner"
        title="Planner workspace"
        caption="Regulatory PM compliance, conditional interval rules, spatial route clustering, defect backlog, 90-day crew forecast, and multi-year inspection cycles."
        trailing={
          !canManage ? (
            <StatusPill tone="muted" dot>
              Read-only view
            </StatusPill>
          ) : undefined
        }
      />

      {/* Operations console tab strip */}
      <div
        role="tablist"
        aria-label="Maintenance Planner sections"
        className="flex flex-wrap gap-1 border-b border-dashed border-slate-800 pb-2"
      >
        {PLANNER_TABS.map((tab) => {
          const isSelected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`planner-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={`planner-panel-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`rounded border px-3 py-1.5 font-mono text-xs uppercase tracking-[0.14em] transition-colors ${
                isSelected
                  ? "border-signal/50 bg-signal/15 text-signal"
                  : "border-transparent bg-transparent text-slate-400 hover:border-slate-800 hover:bg-slate-900 hover:text-slate-200"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div
        id={`planner-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`planner-tab-${activeTab}`}
      >
        {activeTab === "compliance" && <ComplianceTab tenantSlug={tenantSlug} />}
        {activeTab === "pm-rules" && <PmRulesTab canManage={canManage} />}
        {activeTab === "clusters" && (
          <RouteClustersTab canManage={canManage} tenantSlug={tenantSlug} />
        )}
        {activeTab === "backlog" && (
          <DefectBacklogTab canManage={canManage} tenantSlug={tenantSlug} />
        )}
        {activeTab === "forecast" && <ForecastTab />}
        {activeTab === "programs" && <ProgramsTab canManage={canManage} />}
      </div>
    </div>
  );
}

// ============================================================================
// Tab 1: Regulatory Compliance
// ============================================================================

function ComplianceTab({ tenantSlug }: { tenantSlug?: string }) {
  const [framework, setFramework] = useState("all");
  const [classCode, setClassCode] = useState("all");
  const [status, setStatus] = useState<ComplianceStatus | "all">("all");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 250);

  const fwId = useId();
  const classId = useId();
  const statusId = useId();
  const searchId = useId();

  const query = useQuery({
    queryKey: ["planner", "compliance", { framework, classCode, status, search: debouncedSearch }],
    queryFn: () =>
      getComplianceDashboard({
        framework,
        class_code: classCode,
        status,
        q: debouncedSearch,
      }),
    placeholderData: keepPreviousData,
  });

  if (query.isLoading && !query.data)
    return <LoadingState label="Loading regulatory compliance…" />;
  if (query.isError && !query.data) {
    return (
      <ErrorState
        message={translateApiError(query.error)}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const data = query.data;
  const summary = data?.summary ?? {
    total_assets: 0,
    overdue_count: 0,
    due_quarter_count: 0,
    compliant_count: 0,
    compliance_pct: 0,
  };
  const items = data?.items ?? [];
  const frameworks = data?.by_framework ?? [];

  const pctColor =
    summary.compliance_pct >= 90
      ? "text-emerald-200"
      : summary.compliance_pct >= 75
        ? "text-amber-200"
        : "text-rose-200";

  return (
    <div className="space-y-4">
      {/* KPI strip - single editorial serif numeral on Compliance % */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
          <p className="section-label">Compliance %</p>
          <p className={`mt-1 font-display text-4xl leading-none ${pctColor}`}>
            {summary.compliance_pct.toFixed(1)}%
          </p>
          <p className="mt-2 font-mono text-xs text-slate-400">
            {summary.compliant_count} / {summary.total_assets} regulated assets on schedule
          </p>
        </div>

        <div className="rounded-md border border-rose-500/30 bg-rose-500/5 p-4">
          <p className="section-label text-rose-200">Overdue</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-rose-200">
            {summary.overdue_count}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">Past regulatory interval</p>
        </div>

        <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-4">
          <p className="section-label text-amber-200">Due This Quarter</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-amber-200">
            {summary.due_quarter_count}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">Next 90 days window</p>
        </div>

        <div className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
          <p className="section-label">Compliant</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-emerald-200">
            {summary.compliant_count}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">Within inspection interval</p>
        </div>
      </div>

      {/* Framework breakdown cards */}
      {frameworks.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {frameworks.map((fw) => {
            const active = framework === fw.framework;
            return (
              <button
                key={fw.framework}
                type="button"
                onClick={() => setFramework(active ? "all" : fw.framework)}
                className={`rounded-md border p-3 text-left transition-colors ${
                  active
                    ? "border-signal/60 bg-signal/10"
                    : "border-slate-800 bg-slate-900/40 hover:border-slate-700 hover:bg-slate-900"
                }`}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-slate-100">
                    {fw.framework}
                  </span>
                  <span className="font-mono text-xs text-signal">
                    {fw.compliance_pct.toFixed(0)}%
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap gap-3 font-mono text-[11px] text-slate-400">
                  <span className={fw.overdue_count > 0 ? "text-rose-300" : "text-slate-400"}>
                    {fw.overdue_count} overdue
                  </span>
                  <span>{fw.due_quarter_count} due Q</span>
                  <span>{fw.total_assets} total</span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Filter bar */}
      <Panel
        title="Asset compliance schedule"
        trailing={
          <span className="font-mono text-xs text-slate-400">
            {data?.total ?? items.length} rows
          </span>
        }
      >
        <div className="mb-4 grid gap-3 border-b border-dashed border-slate-800 pb-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor={fwId} className="section-label">
              Framework
            </label>
            <select
              id={fwId}
              className="input"
              value={framework}
              onChange={(e) => setFramework(e.target.value)}
            >
              <option value="all">All frameworks</option>
              {REGULATORY_FRAMEWORKS.map((fw) => (
                <option key={fw.value} value={fw.value}>
                  {fw.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={classId} className="section-label">
              Asset class
            </label>
            <select
              id={classId}
              className="input"
              value={classCode}
              onChange={(e) => setClassCode(e.target.value)}
            >
              <option value="all">All classes</option>
              {PLANNER_ASSET_CLASSES.map((ac) => (
                <option key={ac.code} value={ac.code}>
                  {ac.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={statusId} className="section-label">
              Compliance status
            </label>
            <select
              id={statusId}
              className="input"
              value={status}
              onChange={(e) => setStatus(e.target.value as ComplianceStatus | "all")}
            >
              <option value="all">All statuses</option>
              <option value="overdue">Overdue</option>
              <option value="due_quarter">Due This Quarter</option>
              <option value="compliant">Compliant</option>
            </select>
          </div>

          <div>
            <label htmlFor={searchId} className="section-label">
              Search
            </label>
            <input
              id={searchId}
              type="search"
              className="input"
              placeholder="Asset UID, rule, street…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {items.length === 0 ? (
          <EmptyState
            title="No compliance records match these filters"
            hint="Adjust framework, class, or status filters to inspect other regulated assets."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-dashed border-slate-800 text-slate-400">
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Asset
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Class
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Framework
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    PM Rule / Interval
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Last Completed
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Next Due
                  </th>
                  <th className="py-2 font-mono text-[11px] uppercase tracking-wider">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-dashed divide-slate-800/80">
                {items.map((row) => (
                  <tr
                    key={`${row.asset_uid}-${row.rule_id ?? row.rule_name}`}
                    className="hover:bg-slate-900/50"
                  >
                    <td className="py-2.5 pr-3">
                      <SafeAssetLink slug={tenantSlug} assetUid={row.asset_uid} />
                      {row.location_label && (
                        <p className="text-xs text-slate-400">{row.location_label}</p>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-300">
                      {row.class_code}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-200">
                      {row.framework}
                    </td>
                    <td className="py-2.5 pr-3">
                      <p className="text-sm text-slate-100">{row.rule_name}</p>
                      <p className="font-mono text-xs text-slate-400">{row.interval_days} days</p>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-300">
                      {row.last_completed_at ? formatDate(row.last_completed_at) : "Never"}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-200">
                      {row.next_due_at ? formatDate(row.next_due_at) : "—"}
                    </td>
                    <td className="py-2.5">
                      <div className="flex flex-col items-start gap-1">
                        <StatusPill tone={complianceStatusTone(row.status)} dot>
                          {complianceStatusLabel(row.status)}
                        </StatusPill>
                        {row.status === "overdue" && row.days_overdue > 0 && (
                          <span className="font-mono text-[11px] text-rose-300">
                            {row.days_overdue}d overdue
                          </span>
                        )}
                        {row.status === "due_quarter" && row.days_until_due !== null && (
                          <span className="font-mono text-[11px] text-amber-200">
                            in {row.days_until_due}d
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

// ============================================================================
// Tab 2: Conditional JSONB PM Rules
// ============================================================================

interface ConditionRowDraft {
  id: string;
  field: string;
  op: ConditionOperator;
  rawValue: string;
}

interface PmRuleFormState {
  name: string;
  class_code: string;
  work_kind: string;
  regulatory_framework: string;
  interval_days: string;
  estimated_hours: string;
  priority_order: string;
  is_active: boolean;
  notes: string;
  clauses: ConditionRowDraft[];
}

function emptyPmRuleForm(): PmRuleFormState {
  return {
    name: "",
    class_code: "WAT_MAIN",
    work_kind: "flushing",
    regulatory_framework: "MECP",
    interval_days: "180",
    estimated_hours: "1.5",
    priority_order: "10",
    is_active: true,
    notes: "",
    clauses: [{ id: "c-1", field: "dead_end", op: "=", rawValue: "true" }],
  };
}

function ruleToFormState(rule: PmRuleRead): PmRuleFormState {
  const parsed = parseConditionJson(rule.condition_json);
  return {
    name: rule.name,
    class_code: rule.class_code,
    work_kind: rule.work_kind || "pm",
    regulatory_framework: rule.regulatory_framework ?? "",
    interval_days: String(rule.interval_days),
    estimated_hours: String(rule.estimated_hours),
    priority_order: String(rule.priority_order),
    is_active: rule.is_active,
    notes: rule.notes ?? "",
    clauses:
      parsed.length > 0
        ? parsed.map((c, idx) => ({
            id: `c-${idx + 1}`,
            field: c.field,
            op: c.op,
            rawValue: Array.isArray(c.value) ? c.value.join(", ") : String(c.value),
          }))
        : [{ id: "c-1", field: "", op: "=", rawValue: "" }],
  };
}

function PmRulesTab({ canManage }: { canManage: boolean }) {
  const queryClient = useQueryClient();
  const [classFilter, setClassFilter] = useState("all");
  const [fwFilter, setFwFilter] = useState("all");
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<PmRuleRead | null>(null);
  const [form, setForm] = useState<PmRuleFormState>(emptyPmRuleForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PmRuleRead | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const classFilterId = useId();
  const fwFilterId = useId();

  const rulesQuery = useQuery({
    queryKey: ["planner", "pm-rules", { classFilter, fwFilter }],
    queryFn: () =>
      listPmRules({
        class_code: classFilter,
        framework: fwFilter,
      }),
  });

  const createMut = useMutation({
    mutationFn: createPmRule,
    onSuccess: (created) => {
      setModalOpen(false);
      setFormError(null);
      showToast({ tone: "success", message: `Created PM rule "${created.name}".` });
      void queryClient.invalidateQueries({ queryKey: ["planner", "pm-rules"] });
      void queryClient.invalidateQueries({ queryKey: ["planner", "compliance"] });
    },
    onError: (err) => setFormError(translateApiError(err)),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, input }: { id: number; input: Parameters<typeof updatePmRule>[1] }) =>
      updatePmRule(id, input),
    onSuccess: (updated) => {
      setModalOpen(false);
      setEditingRule(null);
      setFormError(null);
      showToast({ tone: "success", message: `Updated PM rule "${updated.name}".` });
      void queryClient.invalidateQueries({ queryKey: ["planner", "pm-rules"] });
      void queryClient.invalidateQueries({ queryKey: ["planner", "compliance"] });
    },
    onError: (err) => setFormError(translateApiError(err)),
  });

  const deleteMut = useMutation({
    mutationFn: deletePmRule,
    onSuccess: () => {
      const name = deleteTarget?.name ?? "PM rule";
      setDeleteTarget(null);
      setDeleteError(null);
      showToast({ tone: "info", message: `Deleted "${name}".` });
      void queryClient.invalidateQueries({ queryKey: ["planner", "pm-rules"] });
      void queryClient.invalidateQueries({ queryKey: ["planner", "compliance"] });
    },
    onError: (err) => setDeleteError(translateApiError(err)),
  });

  const openCreateModal = () => {
    setEditingRule(null);
    setForm(emptyPmRuleForm());
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (rule: PmRuleRead) => {
    setEditingRule(rule);
    setForm(ruleToFormState(rule));
    setFormError(null);
    setModalOpen(true);
  };

  const compiledConditionJson = useMemo(() => {
    const clauses = form.clauses
      .filter((c) => c.field.trim() !== "")
      .map((c) => ({
        field: c.field.trim(),
        op: c.op,
        value: parseConditionInputValue(c.rawValue, c.op),
      }));
    return buildConditionJson(clauses);
  }, [form.clauses]);

  const handleSaveRule = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedName = form.name.trim();
    const interval = Number(form.interval_days);
    const estHours = Number(form.estimated_hours);
    const prio = Number(form.priority_order);

    if (!trimmedName) {
      setFormError("Rule name is required.");
      return;
    }
    if (!Number.isFinite(interval) || interval < 1) {
      setFormError("Interval must be at least 1 day.");
      return;
    }
    if (!Number.isFinite(estHours) || estHours < 0) {
      setFormError("Estimated hours must be 0 or greater.");
      return;
    }

    const payload = {
      name: trimmedName,
      class_code: form.class_code,
      work_kind: form.work_kind,
      condition_json: compiledConditionJson,
      interval_days: Math.round(interval),
      regulatory_framework: form.regulatory_framework || null,
      estimated_hours: estHours,
      priority_order: Number.isFinite(prio) ? Math.round(prio) : 10,
      is_active: form.is_active,
      notes: form.notes.trim() || null,
    };

    if (editingRule) {
      updateMut.mutate({ id: editingRule.id, input: payload });
    } else {
      createMut.mutate(payload);
    }
  };

  const applyPreset = (preset: "dead_end" | "critical_valve" | "fog_sewer") => {
    if (preset === "dead_end") {
      setForm({
        name: "Dead-end watermain semi-annual flush",
        class_code: "WAT_MAIN",
        work_kind: "flushing",
        regulatory_framework: "MECP",
        interval_days: "180",
        estimated_hours: "1.5",
        priority_order: "5",
        is_active: true,
        notes: "Semi-annual dead-end flushing per MECP water quality guidelines.",
        clauses: [{ id: "p-1", field: "dead_end", op: "=", rawValue: "true" }],
      });
    } else if (preset === "critical_valve") {
      setForm({
        name: "Transmission valve ≥300mm annual exercise",
        class_code: "WAT_VLV",
        work_kind: "valve_exercise",
        regulatory_framework: "AWWA",
        interval_days: "365",
        estimated_hours: "1",
        priority_order: "10",
        is_active: true,
        notes: "AWWA M44 critical isolation valve exercising.",
        clauses: [{ id: "p-1", field: "diameter_mm", op: ">=", rawValue: "300" }],
      });
    } else {
      setForm({
        name: "High-FOG sanitary main quarterly jetting",
        class_code: "SAN_MAIN",
        work_kind: "jetting",
        regulatory_framework: "Internal SOP",
        interval_days: "90",
        estimated_hours: "2.5",
        priority_order: "5",
        is_active: true,
        notes: "Quarterly hotspot jetting for grease-prone sanitary segments.",
        clauses: [{ id: "p-1", field: "fog_hotspot", op: "=", rawValue: "true" }],
      });
    }
  };

  if (rulesQuery.isLoading) return <LoadingState label="Loading conditional PM rules…" />;
  if (rulesQuery.isError) {
    return (
      <ErrorState
        message={translateApiError(rulesQuery.error)}
        retry={() => {
          void rulesQuery.refetch();
        }}
      />
    );
  }

  const rules = rulesQuery.data?.items ?? [];

  return (
    <div className="space-y-4">
      <Panel
        title="Conditional JSONB PM rules"
        trailing={
          canManage ? (
            <Button variant="primary" size="sm" onClick={openCreateModal}>
              + New PM Rule
            </Button>
          ) : undefined
        }
      >
        <div className="mb-4 grid gap-3 border-b border-dashed border-slate-800 pb-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor={classFilterId} className="section-label">
              Asset class
            </label>
            <select
              id={classFilterId}
              className="input"
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
            >
              <option value="all">All classes</option>
              {PLANNER_ASSET_CLASSES.map((ac) => (
                <option key={ac.code} value={ac.code}>
                  {ac.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={fwFilterId} className="section-label">
              Framework
            </label>
            <select
              id={fwFilterId}
              className="input"
              value={fwFilter}
              onChange={(e) => setFwFilter(e.target.value)}
            >
              <option value="all">All frameworks</option>
              {REGULATORY_FRAMEWORKS.map((fw) => (
                <option key={fw.value} value={fw.value}>
                  {fw.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {rules.length === 0 ? (
          <EmptyState
            title="No conditional PM rules configured"
            hint="Create per-class JSONB attribute rules to override default PM intervals."
            action={
              canManage ? (
                <Button variant="primary" size="sm" onClick={openCreateModal}>
                  + New PM Rule
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-dashed border-slate-800 text-slate-400">
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">Rule</th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Class
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Attribute Conditions (JSONB)
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Interval
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Est. Hrs
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Framework
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Status
                  </th>
                  {canManage && (
                    <th className="py-2 font-mono text-[11px] uppercase tracking-wider">Actions</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-dashed divide-slate-800/80">
                {rules.map((rule) => {
                  const chips = formatConditionChips(rule.condition_json);
                  return (
                    <tr key={rule.id} className="hover:bg-slate-900/50">
                      <td className="py-2.5 pr-3">
                        <p className="font-medium text-slate-100">{rule.name}</p>
                        {rule.notes && <p className="text-xs text-slate-400">{rule.notes}</p>}
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-signal">
                        {rule.class_code}
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="flex flex-wrap gap-1">
                          {chips.length === 0 ? (
                            <span className="font-mono text-xs text-slate-400">
                              All assets in class
                            </span>
                          ) : (
                            chips.map((chip) => (
                              <span
                                key={chip}
                                className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-xs text-slate-200"
                              >
                                {chip}
                              </span>
                            ))
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-100">
                        {rule.interval_days}d
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-300">
                        {rule.estimated_hours}h
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-300">
                        {rule.regulatory_framework ?? "—"}
                      </td>
                      <td className="py-2.5 pr-3">
                        <StatusPill tone={rule.is_active ? "success" : "muted"} dot>
                          {rule.is_active ? "Active" : "Paused"}
                        </StatusPill>
                      </td>
                      {canManage && (
                        <td className="py-2.5">
                          <div className="flex flex-wrap gap-1.5">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => openEditModal(rule)}
                            >
                              Edit
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={updateMut.isPending}
                              onClick={() =>
                                updateMut.mutate({
                                  id: rule.id,
                                  input: { is_active: !rule.is_active },
                                })
                              }
                            >
                              {rule.is_active ? "Pause" : "Activate"}
                            </Button>
                            <Button
                              variant="danger"
                              size="sm"
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTarget(rule);
                              }}
                            >
                              Delete
                            </Button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* Create / Edit Rule Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        eyebrow="Conditional PM engine"
        title={editingRule ? "Edit PM rule" : "New PM rule"}
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={handleSaveRule} className="space-y-3">
          {!editingRule && (
            <div className="flex flex-wrap items-center gap-2 border-b border-dashed border-slate-800 pb-3">
              <span className="section-label">Presets:</span>
              <Button variant="ghost" size="sm" onClick={() => applyPreset("dead_end")}>
                Dead-end main (180d)
              </Button>
              <Button variant="ghost" size="sm" onClick={() => applyPreset("critical_valve")}>
                Valve ≥300mm (365d)
              </Button>
              <Button variant="ghost" size="sm" onClick={() => applyPreset("fog_sewer")}>
                High-FOG sewer (90d)
              </Button>
            </div>
          )}

          {formError && <Alert variant="error">{formError}</Alert>}

          <div>
            <label htmlFor="pm-rule-name" className="section-label">
              Rule name
            </label>
            <input
              id="pm-rule-name"
              data-autofocus
              type="text"
              required
              className="input"
              placeholder="e.g. Dead-end watermain flushing"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="pm-rule-class" className="section-label">
                Asset class
              </label>
              <select
                id="pm-rule-class"
                className="input"
                value={form.class_code}
                onChange={(e) => setForm((f) => ({ ...f, class_code: e.target.value }))}
              >
                {PLANNER_ASSET_CLASSES.map((ac) => (
                  <option key={ac.code} value={ac.code}>
                    {ac.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pm-rule-framework" className="section-label">
                Regulatory framework
              </label>
              <select
                id="pm-rule-framework"
                className="input"
                value={form.regulatory_framework}
                onChange={(e) => setForm((f) => ({ ...f, regulatory_framework: e.target.value }))}
              >
                <option value="">None / General</option>
                {REGULATORY_FRAMEWORKS.map((fw) => (
                  <option key={fw.value} value={fw.value}>
                    {fw.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pm-rule-kind" className="section-label">
                Work kind
              </label>
              <select
                id="pm-rule-kind"
                className="input"
                value={form.work_kind}
                onChange={(e) => setForm((f) => ({ ...f, work_kind: e.target.value }))}
              >
                {PM_WORK_KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="pm-rule-interval" className="section-label">
                Interval (days)
              </label>
              <input
                id="pm-rule-interval"
                type="number"
                min={1}
                required
                className="input font-mono"
                value={form.interval_days}
                onChange={(e) => setForm((f) => ({ ...f, interval_days: e.target.value }))}
              />
            </div>

            <div>
              <label htmlFor="pm-rule-hours" className="section-label">
                Estimated hours
              </label>
              <input
                id="pm-rule-hours"
                type="number"
                min={0}
                step="0.25"
                required
                className="input font-mono"
                value={form.estimated_hours}
                onChange={(e) => setForm((f) => ({ ...f, estimated_hours: e.target.value }))}
              />
            </div>

            <div>
              <label htmlFor="pm-rule-priority" className="section-label">
                Precedence order
              </label>
              <input
                id="pm-rule-priority"
                type="number"
                min={1}
                className="input font-mono"
                value={form.priority_order}
                onChange={(e) => setForm((f) => ({ ...f, priority_order: e.target.value }))}
              />
            </div>
          </div>

          {/* JSONB Attribute Condition Builder */}
          <div className="rounded-md border border-slate-800 bg-slate-950/60 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="section-label-strong">JSONB attribute conditions</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  setForm((f) => ({
                    ...f,
                    clauses: [
                      ...f.clauses,
                      {
                        id: `c-${Date.now()}-${f.clauses.length}`,
                        field: "",
                        op: "=",
                        rawValue: "",
                      },
                    ],
                  }))
                }
              >
                + Add condition
              </Button>
            </div>

            {form.clauses.map((clause, index) => (
              <div key={clause.id} className="grid gap-2 sm:grid-cols-[1fr_92px_1fr_auto]">
                <div>
                  <label htmlFor={`cond-field-${clause.id}`} className="sr-only">
                    Condition {index + 1} attribute key
                  </label>
                  <input
                    id={`cond-field-${clause.id}`}
                    type="text"
                    className="input font-mono text-xs"
                    placeholder="Attribute (e.g. dead_end)"
                    value={clause.field}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        clauses: f.clauses.map((c) =>
                          c.id === clause.id ? { ...c, field: e.target.value } : c,
                        ),
                      }))
                    }
                  />
                </div>

                <div>
                  <label htmlFor={`cond-op-${clause.id}`} className="sr-only">
                    Condition {index + 1} operator
                  </label>
                  <select
                    id={`cond-op-${clause.id}`}
                    className="input font-mono text-xs"
                    value={clause.op}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        clauses: f.clauses.map((c) =>
                          c.id === clause.id
                            ? { ...c, op: e.target.value as ConditionOperator }
                            : c,
                        ),
                      }))
                    }
                  >
                    {CONDITION_OPERATORS.map((op) => (
                      <option key={op} value={op}>
                        {op}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor={`cond-val-${clause.id}`} className="sr-only">
                    Condition {index + 1} value
                  </label>
                  <input
                    id={`cond-val-${clause.id}`}
                    type="text"
                    className="input font-mono text-xs"
                    placeholder="Value (e.g. true, 300, CI)"
                    value={clause.rawValue}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        clauses: f.clauses.map((c) =>
                          c.id === clause.id ? { ...c, rawValue: e.target.value } : c,
                        ),
                      }))
                    }
                  />
                </div>

                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove condition ${index + 1}`}
                  disabled={form.clauses.length <= 1}
                  onClick={() =>
                    setForm((f) => ({
                      ...f,
                      clauses: f.clauses.filter((c) => c.id !== clause.id),
                    }))
                  }
                >
                  Remove
                </Button>
              </div>
            ))}

            <div className="border-t border-dashed border-slate-800 pt-2">
              <p className="section-label">Compiled JSONB predicate</p>
              <pre className="mt-1 overflow-x-auto rounded border border-slate-800 bg-slate-950 p-2 font-mono text-xs text-slate-300">
                {JSON.stringify(compiledConditionJson)}
              </pre>
            </div>
          </div>

          <div>
            <label htmlFor="pm-rule-notes" className="section-label">
              Notes
            </label>
            <textarea
              id="pm-rule-notes"
              rows={2}
              className="input"
              placeholder="Optional regulatory citation or crew SOP guidance…"
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
            />
          </div>

          <label className="flex items-center gap-2 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={form.is_active}
              onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.checked }))}
            />
            Rule is active and evaluated in compliance calculations
          </label>

          <div className="flex justify-end gap-2 border-t border-dashed border-slate-800 pt-3">
            <Button variant="ghost" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={createMut.isPending || updateMut.isPending}
            >
              {createMut.isPending || updateMut.isPending
                ? "Saving…"
                : editingRule
                  ? "Save rule"
                  : "Create rule"}
            </Button>
          </div>
        </form>
      </Modal>

      {deleteTarget && (
        <ConfirmDialog
          title="Delete PM rule"
          message={
            <p>
              Remove conditional rule{" "}
              <span className="font-semibold text-slate-100">{deleteTarget.name}</span>? Assets will
              fall back to base class intervals.
            </p>
          }
          confirmLabel="Delete rule"
          busy={deleteMut.isPending}
          errorMessage={deleteError}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => deleteMut.mutate(deleteTarget.id)}
        />
      )}
    </div>
  );
}

// ============================================================================
// Tab 3: Spatial Route Clusters
// ============================================================================

function RouteClustersTab({ canManage, tenantSlug }: { canManage: boolean; tenantSlug?: string }) {
  const queryClient = useQueryClient();
  const [classCode, setClassCode] = useState("WAT_HYD");
  const [statusFilter, setStatusFilter] = useState<ClusterAssetStatusFilter>("overdue");
  const [maxStops, setMaxStops] = useState("15");
  const [maxRadiusM, setMaxRadiusM] = useState("800");
  const [titlePrefix, setTitlePrefix] = useState("");
  const [priority, setPriority] = useState<"emergency" | "high" | "normal" | "low">("normal");
  const [scheduledFor, setScheduledFor] = useState("");

  const [preview, setPreview] = useState<ClusterPreviewResponse | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [focusedClusterId, setFocusedClusterId] = useState<string | null>(null);
  const [commitResult, setCommitResult] = useState<ClusterCommitResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const classId = useId();
  const statusId = useId();
  const stopsId = useId();
  const radiusId = useId();
  const prefixId = useId();
  const priorityId = useId();
  const schedId = useId();

  const previewMut = useMutation({
    mutationFn: previewRouteClusters,
    onSuccess: (res) => {
      setErrorMessage(null);
      setCommitResult(null);
      setPreview(res);
      setSelectedIds(new Set(res.clusters.map((c) => c.cluster_id)));
      setFocusedClusterId(res.clusters[0]?.cluster_id ?? null);
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  const commitMut = useMutation({
    mutationFn: commitRouteClusters,
    onSuccess: (res) => {
      setErrorMessage(null);
      setCommitResult(res);
      showToast({
        tone: "success",
        message: `Created ${res.created_count} multi-stop route work order(s).`,
      });
      void queryClient.invalidateQueries({ queryKey: ["planner", "compliance"] });
      void queryClient.invalidateQueries({ queryKey: ["planner", "forecast"] });
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  const handlePreview = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedStops = Math.max(1, Number(maxStops) || 15);
    const parsedRadius = Math.max(50, Number(maxRadiusM) || 800);
    previewMut.mutate({
      class_code: classCode,
      status: statusFilter,
      max_stops: parsedStops,
      max_radius_m: parsedRadius,
    });
  };

  const toggleCluster = (clusterId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(clusterId)) next.delete(clusterId);
      else next.add(clusterId);
      return next;
    });
  };

  const selectedClusters = useMemo(
    () => (preview?.clusters ?? []).filter((c) => selectedIds.has(c.cluster_id)),
    [preview, selectedIds],
  );

  const selectedTotals = useMemo(() => {
    let stops = 0;
    let hours = 0;
    for (const c of selectedClusters) {
      stops += c.stop_count;
      hours += c.estimated_hours;
    }
    return { stops, hours };
  }, [selectedClusters]);

  const handleCommit = () => {
    if (selectedClusters.length === 0) return;
    commitMut.mutate({
      class_code: classCode,
      title_prefix: titlePrefix.trim() || undefined,
      priority,
      scheduled_for: scheduledFor || null,
      clusters: selectedClusters.map((c) => ({
        cluster_id: c.cluster_id,
        name: c.name,
        asset_uids: c.stops.map((s) => s.asset_uid),
        estimated_hours: c.estimated_hours,
      })),
    });
  };

  const hasClusters = Boolean(preview && preview.clusters.length > 0);

  return (
    <div className="space-y-4">
      <Panel title="Spatial batch cluster generator">
        <form onSubmit={handlePreview} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label htmlFor={classId} className="section-label">
                Class
              </label>
              <select
                id={classId}
                className="input"
                value={classCode}
                onChange={(e) => setClassCode(e.target.value)}
              >
                {PLANNER_ASSET_CLASSES.map((ac) => (
                  <option key={ac.code} value={ac.code}>
                    {ac.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor={statusId} className="section-label">
                Status
              </label>
              <select
                id={statusId}
                className="input"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as ClusterAssetStatusFilter)}
              >
                <option value="overdue">Overdue PM</option>
                <option value="due_quarter">Due This Quarter</option>
                <option value="active">Active Assets</option>
                <option value="all">All Statuses</option>
              </select>
            </div>

            <div>
              <label htmlFor={stopsId} className="section-label">
                Max Stops
              </label>
              <input
                id={stopsId}
                type="number"
                min={1}
                max={100}
                className="input font-mono"
                value={maxStops}
                onChange={(e) => setMaxStops(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor={radiusId} className="section-label">
                Max Radius (m)
              </label>
              <input
                id={radiusId}
                type="number"
                min={50}
                max={25000}
                step={50}
                className="input font-mono"
                value={maxRadiusM}
                onChange={(e) => setMaxRadiusM(e.target.value)}
              />
            </div>

            <div className="flex items-end">
              <Button
                type="submit"
                variant={hasClusters && canManage ? "secondary" : "primary"}
                className="w-full"
                disabled={previewMut.isPending}
              >
                {previewMut.isPending ? "Clustering…" : "Preview Clusters"}
              </Button>
            </div>
          </div>
        </form>
      </Panel>

      {errorMessage && <Alert variant="error">{errorMessage}</Alert>}

      {commitResult && (
        <Alert variant="success">
          <div className="space-y-1">
            <p className="font-medium">
              Committed {commitResult.created_count} multi-stop route work order(s):
            </p>
            <div className="flex flex-wrap gap-2">
              {commitResult.work_orders.map((wo) => (
                <span
                  key={wo.wo_number}
                  className="inline-flex items-center gap-1.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-xs"
                >
                  <SafeWoLink slug={tenantSlug} woNumber={wo.wo_number} />
                  <span className="text-slate-300">({wo.stop_count} stops)</span>
                </span>
              ))}
            </div>
          </div>
        </Alert>
      )}

      {!preview && !previewMut.isPending && (
        <Panel title="Spatial route preview">
          <EmptyState
            title="Configure parameters and run Preview Clusters"
            hint="PostGIS geographic clustering groups nearby assets into balanced crew routes before committing work orders."
          />
        </Panel>
      )}

      {preview && preview.clusters.length === 0 && (
        <Panel title="Spatial route preview">
          <EmptyState
            title="No candidate clusters found"
            hint="Try expanding Max Radius (m) or switching Status to include Due This Quarter or Active assets."
          />
        </Panel>
      )}

      {preview && preview.clusters.length > 0 && (
        <>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
            <Panel
              title="Spatial cluster map preview"
              trailing={
                <span className="font-mono text-xs text-slate-400">
                  {preview.clusters.length} cluster(s) · {preview.total_stops} stops
                </span>
              }
            >
              <ClusterSpatialSvg
                clusters={preview.clusters}
                selectedIds={selectedIds}
                focusedClusterId={focusedClusterId}
                onFocusCluster={setFocusedClusterId}
              />
            </Panel>

            <Panel
              title="Candidate route clusters"
              trailing={
                <div className="flex items-center gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setSelectedIds(new Set(preview.clusters.map((c) => c.cluster_id)))
                    }
                  >
                    Select all
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>
                    Clear
                  </Button>
                </div>
              }
            >
              <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                {preview.clusters.map((cluster, idx) => {
                  const color = CLUSTER_COLORS[idx % CLUSTER_COLORS.length];
                  const isSelected = selectedIds.has(cluster.cluster_id);
                  const isFocused = focusedClusterId === cluster.cluster_id;
                  return (
                    <div
                      key={cluster.cluster_id}
                      onMouseEnter={() => setFocusedClusterId(cluster.cluster_id)}
                      className={`rounded-md border p-3 transition-colors ${
                        isFocused
                          ? "border-signal/60 bg-slate-900"
                          : isSelected
                            ? "border-slate-700 bg-slate-900/70"
                            : "border-slate-800/80 bg-slate-950/40 opacity-75"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <label className="flex cursor-pointer items-start gap-2.5">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleCluster(cluster.cluster_id)}
                            aria-label={`Select ${cluster.name}`}
                            className="mt-0.5"
                          />
                          <div>
                            <div className="flex items-center gap-2">
                              <span
                                aria-hidden="true"
                                className="inline-block h-2.5 w-2.5 rounded-full"
                                style={{ backgroundColor: color }}
                              />
                              <span className="text-sm font-medium text-slate-100">
                                {cluster.name}
                              </span>
                            </div>
                            <p className="mt-0.5 font-mono text-xs text-slate-400">
                              {cluster.stop_count} stops · {cluster.estimated_hours.toFixed(1)} hrs
                              · {Math.round(cluster.radius_m)} m radius
                            </p>
                          </div>
                        </label>
                        <span className="font-mono text-[11px] text-slate-400">C{idx + 1}</span>
                      </div>

                      <div className="mt-2 flex flex-wrap gap-1">
                        {cluster.stops.slice(0, 6).map((stop) => (
                          <span
                            key={stop.asset_uid}
                            className="rounded border border-slate-800 bg-slate-950 px-1.5 py-0.5 font-mono text-[11px] text-slate-300"
                          >
                            {stop.asset_uid}
                          </span>
                        ))}
                        {cluster.stops.length > 6 && (
                          <span className="font-mono text-[11px] text-slate-400">
                            +{cluster.stops.length - 6} more
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </Panel>
          </div>

          {canManage && (
            <div className="rounded-md border border-signal/30 bg-signal/5 p-4 space-y-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor={prefixId} className="section-label">
                    Route title prefix
                  </label>
                  <input
                    id={prefixId}
                    type="text"
                    className="input"
                    placeholder="e.g. Spring Hydrant Flushing"
                    value={titlePrefix}
                    onChange={(e) => setTitlePrefix(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor={priorityId} className="section-label">
                    WO priority
                  </label>
                  <select
                    id={priorityId}
                    className="input"
                    value={priority}
                    onChange={(e) =>
                      setPriority(e.target.value as "emergency" | "high" | "normal" | "low")
                    }
                  >
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                    <option value="low">Low</option>
                    <option value="emergency">Emergency</option>
                  </select>
                </div>
                <div>
                  <label htmlFor={schedId} className="section-label">
                    Scheduled date
                  </label>
                  <input
                    id={schedId}
                    type="date"
                    className="input font-mono"
                    value={scheduledFor}
                    onChange={(e) => setScheduledFor(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-dashed border-signal/30 pt-3">
                <p className="font-mono text-xs text-slate-200">
                  {selectedClusters.length} selected · {selectedTotals.stops} stops ·{" "}
                  {selectedTotals.hours.toFixed(1)} est. hrs
                </p>
                <Button
                  variant="primary"
                  disabled={selectedClusters.length === 0 || commitMut.isPending}
                  onClick={handleCommit}
                >
                  {commitMut.isPending ? "Committing…" : "Commit Selected Routes"}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ClusterSpatialSvg({
  clusters,
  selectedIds,
  focusedClusterId,
  onFocusCluster,
}: {
  clusters: RouteClusterCandidate[];
  selectedIds: Set<string>;
  focusedClusterId: string | null;
  onFocusCluster: (id: string) => void;
}) {
  const width = 640;
  const height = 340;
  const pad = 36;

  const projection = useMemo(() => {
    const allPoints: Array<[number, number]> = [];
    for (const c of clusters) {
      allPoints.push(c.centroid);
      for (const s of c.stops) {
        allPoints.push([s.lng, s.lat]);
      }
    }
    if (allPoints.length === 0) {
      return {
        minLng: 0,
        maxLng: 1,
        minLat: 0,
        maxLat: 1,
        toXY: () => [width / 2, height / 2] as [number, number],
      };
    }
    let minLng = Infinity;
    let maxLng = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const [lng, lat] of allPoints) {
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    const spanLng = Math.max(maxLng - minLng, 0.002);
    const spanLat = Math.max(maxLat - minLat, 0.002);
    const toXY = (lng: number, lat: number): [number, number] => {
      const x = pad + ((lng - minLng) / spanLng) * (width - pad * 2);
      const y = height - pad - ((lat - minLat) / spanLat) * (height - pad * 2);
      return [x, y];
    };
    return { minLng, maxLng, minLat, maxLat, toXY };
  }, [clusters]);

  const focusedCluster = clusters.find((c) => c.cluster_id === focusedClusterId) ?? clusters[0];

  return (
    <div className="space-y-2">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`Spatial preview of ${clusters.length} clustered routes`}
        className="w-full rounded border border-slate-800 bg-slate-950"
      >
        {/* Subtle coordinate grid hairlines */}
        {[0.25, 0.5, 0.75].map((frac) => (
          <g key={frac}>
            <line
              x1={pad}
              x2={width - pad}
              y1={pad + frac * (height - pad * 2)}
              y2={pad + frac * (height - pad * 2)}
              stroke="#1e293b"
              strokeDasharray="4 4"
            />
            <line
              x1={pad + frac * (width - pad * 2)}
              x2={pad + frac * (width - pad * 2)}
              y1={pad}
              y2={height - pad}
              stroke="#1e293b"
              strokeDasharray="4 4"
            />
          </g>
        ))}

        {/* Cluster route paths, envelopes, and stops */}
        {clusters.map((cluster, idx) => {
          const color = CLUSTER_COLORS[idx % CLUSTER_COLORS.length];
          const isSelected = selectedIds.has(cluster.cluster_id);
          const isFocused = focusedClusterId === cluster.cluster_id;
          const opacity = isSelected ? 1 : 0.28;
          const [cx, cy] = projection.toXY(cluster.centroid[0], cluster.centroid[1]);

          const stopCoords = cluster.stops.map((s) => projection.toXY(s.lng, s.lat));
          let maxDistPx = 18;
          for (const [sx, sy] of stopCoords) {
            const d = Math.hypot(sx - cx, sy - cy);
            if (d + 10 > maxDistPx) maxDistPx = d + 10;
          }

          const polylinePoints = stopCoords
            .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
            .join(" ");

          return (
            <g
              key={cluster.cluster_id}
              opacity={opacity}
              onClick={() => onFocusCluster(cluster.cluster_id)}
              className="cursor-pointer"
            >
              <circle
                cx={cx}
                cy={cy}
                r={Math.min(maxDistPx, 110)}
                fill={color}
                fillOpacity={isFocused ? 0.14 : 0.06}
                stroke={color}
                strokeOpacity={isFocused ? 0.85 : 0.4}
                strokeWidth={isFocused ? 1.5 : 1}
                strokeDasharray="4 3"
              />
              {stopCoords.length > 1 && (
                <polyline
                  points={polylinePoints}
                  fill="none"
                  stroke={color}
                  strokeWidth={isFocused ? 2 : 1.25}
                  strokeOpacity={0.75}
                />
              )}
              {cluster.stops.map((stop, sIdx) => {
                const [sx, sy] = stopCoords[sIdx];
                return (
                  <circle
                    key={stop.asset_uid}
                    cx={sx}
                    cy={sy}
                    r={isFocused ? 5 : 4}
                    fill="#020617"
                    stroke={color}
                    strokeWidth={2}
                  >
                    <title>
                      {stop.asset_uid} ({cluster.name})
                    </title>
                  </circle>
                );
              })}
              <rect
                x={cx - 14}
                y={cy - 10}
                width={28}
                height={18}
                rx={3}
                fill="#0f172a"
                stroke={color}
                strokeWidth={1}
              />
              <text
                x={cx}
                y={cy + 3}
                textAnchor="middle"
                fill={color}
                fontSize={10}
                fontFamily="IBM Plex Mono, monospace"
                fontWeight={600}
              >
                C{idx + 1}
              </text>
            </g>
          );
        })}
      </svg>

      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-400">
        <span>
          Bounds: {Math.abs(projection.minLat).toFixed(4)}°{projection.minLat >= 0 ? "N" : "S"}–
          {Math.abs(projection.maxLat).toFixed(4)}°{projection.maxLat >= 0 ? "N" : "S"},{" "}
          {Math.abs(projection.minLng).toFixed(4)}°{projection.minLng >= 0 ? "E" : "W"}–
          {Math.abs(projection.maxLng).toFixed(4)}°{projection.maxLng >= 0 ? "E" : "W"}
        </span>
        {focusedCluster && (
          <span className="text-slate-200">
            Active: {focusedCluster.name} ({focusedCluster.stop_count} stops)
          </span>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// Tab 4: Closed-Loop Defect Backlog
// ============================================================================

function DefectBacklogTab({ canManage, tenantSlug }: { canManage: boolean; tenantSlug?: string }) {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<BacklogStatus | "all">("all");
  const [sourceFilter, setSourceFilter] = useState<BacklogSourceType | "all">("all");
  const [severityFilter, setSeverityFilter] = useState<BacklogSeverity | "all">("all");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 250);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [convertingId, setConvertingId] = useState<number | null>(null);

  // Defer modal state
  const [deferTarget, setDeferTarget] = useState<BacklogItemRead | null>(null);
  const [deferUntil, setDeferUntil] = useState("");
  const [deferReason, setDeferReason] = useState("");
  const [deferError, setDeferError] = useState<string | null>(null);

  // Manual create modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newAssetUid, setNewAssetUid] = useState("");
  const [newClassCode, setNewClassCode] = useState("WAT_VLV");
  const [newSource, setNewSource] = useState<BacklogSourceType>("seized_valve");
  const [newSeverity, setNewSeverity] = useState<BacklogSeverity>("high");
  const [newHours, setNewHours] = useState("2");
  const [newDesc, setNewDesc] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);

  const statusId = useId();
  const sourceId = useId();
  const sevId = useId();
  const searchId = useId();

  const backlogQuery = useQuery({
    queryKey: [
      "planner",
      "backlog",
      { statusFilter, sourceFilter, severityFilter, search: debouncedSearch },
    ],
    queryFn: () =>
      listBacklog({
        status: statusFilter,
        source_type: sourceFilter,
        severity: severityFilter,
        q: debouncedSearch,
      }),
    placeholderData: keepPreviousData,
  });

  const syncMut = useMutation({
    mutationFn: syncFieldDefects,
    onSuccess: (res) => {
      setActionError(null);
      const msg = `Synced ${res.synced_count} field defect(s) (${res.created_count} new, ${res.updated_count} updated).`;
      setSyncNotice(msg);
      showToast({ tone: "success", message: msg });
      void queryClient.invalidateQueries({ queryKey: ["planner", "backlog"] });
    },
    onError: (err) => setActionError(translateApiError(err)),
  });

  const deferMut = useMutation({
    mutationFn: ({ id, until, reason }: { id: number; until: string; reason: string }) =>
      updateBacklogItem(id, {
        status: "deferred",
        deferred_until: until,
        deferral_reason: reason,
      }),
    onSuccess: () => {
      setDeferTarget(null);
      setDeferError(null);
      showToast({ tone: "info", message: "Backlog item deferred." });
      void queryClient.invalidateQueries({ queryKey: ["planner", "backlog"] });
      void queryClient.invalidateQueries({ queryKey: ["planner", "forecast"] });
    },
    onError: (err) => setDeferError(translateApiError(err)),
  });

  const convertMut = useMutation({
    mutationFn: (itemId: number) => convertBacklogToWorkOrder(itemId),
    onMutate: (itemId) => {
      setConvertingId(itemId);
      setActionError(null);
    },
    onSuccess: (res) => {
      setConvertingId(null);
      const msg = `Converted defect to work order ${res.wo_number}.`;
      setSyncNotice(msg);
      showToast({ tone: "success", message: msg });
      void queryClient.invalidateQueries({ queryKey: ["planner", "backlog"] });
      void queryClient.invalidateQueries({ queryKey: ["planner", "forecast"] });
    },
    onError: (err) => {
      setConvertingId(null);
      setActionError(translateApiError(err));
    },
  });

  const createMut = useMutation({
    mutationFn: createBacklogItem,
    onSuccess: (created) => {
      setCreateOpen(false);
      setCreateError(null);
      setNewTitle("");
      setNewAssetUid("");
      setNewDesc("");
      showToast({ tone: "success", message: `Added "${created.title}" to planner backlog.` });
      void queryClient.invalidateQueries({ queryKey: ["planner", "backlog"] });
    },
    onError: (err) => setCreateError(translateApiError(err)),
  });

  const openDeferModal = (item: BacklogItemRead) => {
    setDeferTarget(item);
    setDeferUntil(item.deferred_until ? item.deferred_until.slice(0, 10) : "");
    setDeferReason(item.deferral_reason ?? "");
    setDeferError(null);
  };

  const handleDeferSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!deferTarget) return;
    if (!deferUntil) {
      setDeferError("Choose a deferral date.");
      return;
    }
    if (!deferReason.trim()) {
      setDeferError("Provide a deferral reason for the audit trail.");
      return;
    }
    deferMut.mutate({ id: deferTarget.id, until: deferUntil, reason: deferReason.trim() });
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (!newTitle.trim()) {
      setCreateError("Defect title is required.");
      return;
    }
    const hrs = Number(newHours);
    createMut.mutate({
      title: newTitle.trim(),
      asset_uid: newAssetUid.trim() || null,
      class_code: newClassCode || null,
      source_type: newSource,
      severity: newSeverity,
      estimated_hours: Number.isFinite(hrs) && hrs > 0 ? hrs : null,
      description: newDesc.trim() || null,
    });
  };

  if (backlogQuery.isLoading && !backlogQuery.data) {
    return <LoadingState label="Loading defect backlog…" />;
  }
  if (backlogQuery.isError && !backlogQuery.data) {
    return (
      <ErrorState
        message={translateApiError(backlogQuery.error)}
        retry={() => {
          void backlogQuery.refetch();
        }}
      />
    );
  }

  const items = backlogQuery.data?.items ?? [];

  return (
    <div className="space-y-4">
      {syncNotice && <Alert variant="success">{syncNotice}</Alert>}
      {actionError && <Alert variant="error">{actionError}</Alert>}

      <Panel
        title="Closed-loop defect & deferral backlog"
        trailing={
          canManage ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => setCreateOpen(true)}>
                + Add Defect
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={syncMut.isPending}
                onClick={() => syncMut.mutate()}
              >
                {syncMut.isPending ? "Syncing…" : "Sync Field Defects"}
              </Button>
            </div>
          ) : undefined
        }
      >
        <div className="mb-4 grid gap-3 border-b border-dashed border-slate-800 pb-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor={statusId} className="section-label">
              Status
            </label>
            <select
              id={statusId}
              className="input"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as BacklogStatus | "all")}
            >
              <option value="all">All statuses</option>
              <option value="open">Open</option>
              <option value="deferred">Deferred</option>
              <option value="converted">Converted to WO</option>
              <option value="closed">Closed</option>
            </select>
          </div>

          <div>
            <label htmlFor={sourceId} className="section-label">
              Source
            </label>
            <select
              id={sourceId}
              className="input"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value as BacklogSourceType | "all")}
            >
              <option value="all">All sources</option>
              {(Object.keys(BACKLOG_SOURCE_LABELS) as BacklogSourceType[]).map((key) => (
                <option key={key} value={key}>
                  {BACKLOG_SOURCE_LABELS[key]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={sevId} className="section-label">
              Severity
            </label>
            <select
              id={sevId}
              className="input"
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value as BacklogSeverity | "all")}
            >
              <option value="all">All severities</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </div>

          <div>
            <label htmlFor={searchId} className="section-label">
              Search
            </label>
            <input
              id={searchId}
              type="search"
              className="input"
              placeholder="Asset UID, defect title…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {items.length === 0 ? (
          <EmptyState
            title="No defect backlog items found"
            hint="Run Sync Field Defects to pull seized valves, frozen services, PACP defects, and deferred PMs."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-dashed border-slate-800 text-slate-400">
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Defect & Asset
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Source
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Severity
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Aging
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Est. Hrs
                  </th>
                  <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                    Status
                  </th>
                  {canManage && (
                    <th className="py-2 font-mono text-[11px] uppercase tracking-wider">Actions</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-dashed divide-slate-800/80">
                {items.map((item) => {
                  const canAction = item.status === "open" || item.status === "deferred";
                  return (
                    <tr key={item.id} className="hover:bg-slate-900/50">
                      <td className="py-2.5 pr-3">
                        <p className="font-medium text-slate-100">{item.title}</p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2">
                          {item.asset_uid && (
                            <SafeAssetLink slug={tenantSlug} assetUid={item.asset_uid} />
                          )}
                          {item.class_code && (
                            <span className="font-mono text-[11px] text-slate-400">
                              {item.class_code}
                            </span>
                          )}
                        </div>
                        {item.description && (
                          <p className="mt-0.5 text-xs text-slate-400">{item.description}</p>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-300">
                        {BACKLOG_SOURCE_LABELS[item.source_type]}
                      </td>
                      <td className="py-2.5 pr-3">
                        <StatusPill tone={severityTone(item.severity)}>{item.severity}</StatusPill>
                      </td>
                      <td className="py-2.5 pr-3">
                        <StatusPill tone={agingTone(item.aging_days)}>
                          <span className="font-mono">{item.aging_days}d</span>
                        </StatusPill>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-300">
                        {item.estimated_hours !== null ? `${item.estimated_hours}h` : "—"}
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="flex flex-col items-start gap-1">
                          <StatusPill tone={backlogStatusTone(item.status)} dot>
                            {item.status}
                          </StatusPill>
                          {item.status === "deferred" && item.deferred_until && (
                            <span className="font-mono text-[11px] text-amber-200">
                              Until {formatDate(item.deferred_until)}
                            </span>
                          )}
                          {item.deferral_reason && (
                            <span className="text-xs text-slate-400">{item.deferral_reason}</span>
                          )}
                          {item.converted_wo_number && (
                            <SafeWoLink slug={tenantSlug} woNumber={item.converted_wo_number} />
                          )}
                        </div>
                      </td>
                      {canManage && (
                        <td className="py-2.5">
                          {canAction ? (
                            <div className="flex flex-wrap gap-1.5">
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => openDeferModal(item)}
                              >
                                Defer
                              </Button>
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={convertingId === item.id}
                                onClick={() => convertMut.mutate(item.id)}
                              >
                                {convertingId === item.id ? "Converting…" : "Convert to WO"}
                              </Button>
                            </div>
                          ) : (
                            <span className="font-mono text-xs text-slate-400">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* Defer Modal */}
      <Modal
        open={deferTarget !== null}
        onClose={() => setDeferTarget(null)}
        eyebrow="Defect deferral"
        title={deferTarget ? `Defer: ${deferTarget.title}` : "Defer defect"}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleDeferSubmit} className="space-y-3">
          {deferError && <Alert variant="error">{deferError}</Alert>}

          <div>
            <label htmlFor="defer-until-input" className="section-label">
              Defer until date
            </label>
            <input
              id="defer-until-input"
              data-autofocus
              type="date"
              required
              className="input font-mono"
              value={deferUntil}
              onChange={(e) => setDeferUntil(e.target.value)}
            />
          </div>

          <div>
            <label htmlFor="defer-reason-input" className="section-label">
              Deferral reason
            </label>
            <textarea
              id="defer-reason-input"
              rows={3}
              required
              className="input"
              placeholder="e.g. Awaiting spring frost thaw and road restoration permit."
              value={deferReason}
              onChange={(e) => setDeferReason(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setDeferTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={deferMut.isPending}>
              {deferMut.isPending ? "Saving…" : "Confirm deferral"}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Manual Defect Create Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        eyebrow="Defect backlog"
        title="Add backlog defect"
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleCreateSubmit} className="space-y-3">
          {createError && <Alert variant="error">{createError}</Alert>}

          <div>
            <label htmlFor="new-defect-title" className="section-label">
              Defect title
            </label>
            <input
              id="new-defect-title"
              data-autofocus
              type="text"
              required
              className="input"
              placeholder="e.g. Seized 200mm gate valve nut at Cedar & 3rd"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="new-defect-asset" className="section-label">
                Asset UID
              </label>
              <input
                id="new-defect-asset"
                type="text"
                className="input font-mono"
                placeholder="e.g. VLV-0042"
                value={newAssetUid}
                onChange={(e) => setNewAssetUid(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="new-defect-class" className="section-label">
                Asset class
              </label>
              <select
                id="new-defect-class"
                className="input"
                value={newClassCode}
                onChange={(e) => setNewClassCode(e.target.value)}
              >
                {PLANNER_ASSET_CLASSES.map((ac) => (
                  <option key={ac.code} value={ac.code}>
                    {ac.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="new-defect-source" className="section-label">
                Source type
              </label>
              <select
                id="new-defect-source"
                className="input"
                value={newSource}
                onChange={(e) => setNewSource(e.target.value as BacklogSourceType)}
              >
                {(Object.keys(BACKLOG_SOURCE_LABELS) as BacklogSourceType[]).map((key) => (
                  <option key={key} value={key}>
                    {BACKLOG_SOURCE_LABELS[key]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="new-defect-severity" className="section-label">
                Severity
              </label>
              <select
                id="new-defect-severity"
                className="input"
                value={newSeverity}
                onChange={(e) => setNewSeverity(e.target.value as BacklogSeverity)}
              >
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>

            <div>
              <label htmlFor="new-defect-hours" className="section-label">
                Est. hours
              </label>
              <input
                id="new-defect-hours"
                type="number"
                min={0.5}
                step="0.5"
                className="input font-mono"
                value={newHours}
                onChange={(e) => setNewHours(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label htmlFor="new-defect-desc" className="section-label">
              Notes
            </label>
            <textarea
              id="new-defect-desc"
              rows={2}
              className="input"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={createMut.isPending}>
              {createMut.isPending ? "Adding…" : "Add to backlog"}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// ============================================================================
// Tab 5: 90-Day Forecast & Deferred-PM Aging
// ============================================================================

function ForecastTab() {
  const [capacityOverride, setCapacityOverride] = useState("");
  const debouncedCapacity = useDebouncedValue(capacityOverride, 250);
  const capId = useId();

  const parsedCapacity = Number(debouncedCapacity);
  const query = useQuery({
    queryKey: [
      "planner",
      "forecast",
      {
        weeks: 13,
        weekly_capacity_hours:
          Number.isFinite(parsedCapacity) && parsedCapacity > 0 ? parsedCapacity : undefined,
      },
    ],
    queryFn: () =>
      getWorkloadForecast({
        weeks: 13,
        weekly_capacity_hours:
          Number.isFinite(parsedCapacity) && parsedCapacity > 0 ? parsedCapacity : undefined,
      }),
    placeholderData: keepPreviousData,
  });

  if (query.isLoading && !query.data) {
    return <LoadingState label="Loading 90-day crew workload forecast…" />;
  }
  if (query.isError && !query.data) {
    return (
      <ErrorState
        message={translateApiError(query.error)}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const data = query.data;
  const weeks = data?.weeks ?? [];
  const summary = data?.summary ?? {
    total_demand_hours: 0,
    total_capacity_hours: 0,
    avg_utilization_pct: 0,
    overloaded_weeks: 0,
    weekly_capacity_hours: 160,
  };
  const aging = data?.deferred_aging ?? {
    bucket_0_30: { count: 0, estimated_hours: 0 },
    bucket_31_90: { count: 0, estimated_hours: 0 },
    bucket_90_plus: { count: 0, estimated_hours: 0 },
    total_deferred: 0,
    total_deferred_hours: 0,
  };

  const maxBarHours = Math.max(
    summary.weekly_capacity_hours * 1.25,
    ...weeks.map((w) => Math.max(w.total_hours, w.capacity_hours)),
    1,
  );
  const capacityLinePct = Math.min(100, (summary.weekly_capacity_hours / maxBarHours) * 100);

  return (
    <div className="space-y-4">
      {/* Top 90-day KPI strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
          <p className="section-label">90-Day Demand</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-100">
            {summary.total_demand_hours.toFixed(0)}h
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">PM + scheduled + backlog</p>
        </div>

        <div className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
          <p className="section-label">90-Day Capacity</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-100">
            {summary.total_capacity_hours.toFixed(0)}h
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">
            {summary.weekly_capacity_hours}h / week baseline
          </p>
        </div>

        <div className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
          <p className="section-label">Avg Utilization</p>
          <p
            className={`mt-2 font-mono text-2xl font-semibold ${
              summary.avg_utilization_pct > 100
                ? "text-rose-200"
                : summary.avg_utilization_pct >= 85
                  ? "text-amber-200"
                  : "text-signal"
            }`}
          >
            {summary.avg_utilization_pct.toFixed(1)}%
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">Across 13-week horizon</p>
        </div>

        <div
          className={`rounded-md border p-4 ${
            summary.overloaded_weeks > 0
              ? "border-rose-500/40 bg-rose-500/5"
              : "border-slate-800 bg-slate-900/60"
          }`}
        >
          <p className="section-label">Overloaded Weeks</p>
          <p
            className={`mt-2 font-mono text-2xl font-semibold ${
              summary.overloaded_weeks > 0 ? "text-rose-200" : "text-emerald-200"
            }`}
          >
            {summary.overloaded_weeks} / {weeks.length || 13}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">Exceeding crew capacity</p>
        </div>
      </div>

      {/* Deferred-PM Aging Bucket Cards */}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-md border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-baseline justify-between">
            <p className="section-label">Deferred Aging · 0–30d</p>
            <StatusPill tone="neutral">0–30d</StatusPill>
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-100">
            {aging.bucket_0_30.count}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">
            {aging.bucket_0_30.estimated_hours.toFixed(1)} est. hrs deferred
          </p>
        </div>

        <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-4">
          <div className="flex items-baseline justify-between">
            <p className="section-label text-amber-200">Deferred Aging · 31–90d</p>
            <StatusPill tone="warning">31–90d</StatusPill>
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-amber-200">
            {aging.bucket_31_90.count}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">
            {aging.bucket_31_90.estimated_hours.toFixed(1)} est. hrs deferred
          </p>
        </div>

        <div className="rounded-md border border-rose-500/30 bg-rose-500/5 p-4">
          <div className="flex items-baseline justify-between">
            <p className="section-label text-rose-200">Deferred Aging · 90d+</p>
            <StatusPill tone="danger">90d+</StatusPill>
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-rose-200">
            {aging.bucket_90_plus.count}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-400">
            {aging.bucket_90_plus.estimated_hours.toFixed(1)} est. hrs deferred
          </p>
        </div>
      </div>

      {/* 13-week Workload vs Capacity Bar Chart */}
      <Panel
        title="13-week crew workload vs. capacity"
        trailing={
          <div className="flex items-center gap-2">
            <label htmlFor={capId} className="section-label">
              Weekly cap (h)
            </label>
            <input
              id={capId}
              type="number"
              min={10}
              step={10}
              placeholder={String(summary.weekly_capacity_hours)}
              className="w-24 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
              value={capacityOverride}
              onChange={(e) => setCapacityOverride(e.target.value)}
            />
          </div>
        }
      >
        {weeks.length === 0 ? (
          <EmptyState title="No forecast weeks returned" />
        ) : (
          <div className="space-y-4">
            {/* Legend */}
            <div className="flex flex-wrap items-center gap-4 font-mono text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-sm bg-signal/80" />
                Normal load (&lt;85%)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-sm bg-amber-400/80" />
                High load (85–100%)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-sm bg-rose-500/85" />
                Overloaded (&gt;100%)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block w-4 border-t border-dashed border-slate-300" />
                Capacity line ({summary.weekly_capacity_hours}h)
              </span>
            </div>

            {/* Vertical 13-week skyline chart */}
            <div
              role="img"
              aria-label={`13-week crew workload bar chart showing ${summary.overloaded_weeks} overloaded week(s) against ${summary.weekly_capacity_hours} hours weekly capacity`}
              className="relative rounded border border-slate-800 bg-slate-950/70 px-3 pb-3 pt-6"
            >
              <div className="relative h-52">
                {/* Horizontal dashed capacity reference line */}
                <div
                  className="pointer-events-none absolute inset-x-0 z-10 border-t border-dashed border-slate-300/70"
                  style={{ bottom: `${capacityLinePct}%` }}
                >
                  <span className="absolute -top-4 right-0 bg-slate-950/90 px-1 font-mono text-[10px] text-slate-300">
                    CAP {summary.weekly_capacity_hours}h
                  </span>
                </div>

                {/* 13 bars */}
                <div
                  className="grid h-full items-end gap-1.5"
                  style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }}
                >
                  {weeks.map((week) => {
                    const heightPct = Math.min(100, (week.total_hours / maxBarHours) * 100);
                    const isOver = week.overloaded || week.total_hours > week.capacity_hours;
                    const isHigh = !isOver && week.utilization_pct >= 85;
                    const barClass = isOver
                      ? "bg-rose-500/85 border-rose-400"
                      : isHigh
                        ? "bg-amber-400/80 border-amber-300"
                        : "bg-signal/70 border-signal";

                    return (
                      <div
                        key={week.week_start}
                        className="flex h-full flex-col items-center justify-end"
                      >
                        <span
                          className={`mb-1 font-mono text-[10px] ${
                            isOver ? "text-rose-200 font-semibold" : "text-slate-400"
                          }`}
                        >
                          {Math.round(week.total_hours)}h
                        </span>
                        <div
                          className={`w-full rounded-t border-t ${barClass}`}
                          style={{ height: `${Math.max(heightPct, 3)}%` }}
                          title={`${week.week_label}: ${week.total_hours}h / ${week.capacity_hours}h (${week.utilization_pct.toFixed(0)}%)`}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>

              <div
                className="mt-2 grid gap-1.5 border-t border-dashed border-slate-800 pt-2 text-center"
                style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }}
              >
                {weeks.map((week) => (
                  <span
                    key={week.week_start}
                    className={`truncate font-mono text-[10px] ${
                      week.overloaded ? "text-rose-200 font-semibold" : "text-slate-400"
                    }`}
                  >
                    {week.week_label}
                  </span>
                ))}
              </div>
            </div>

            {/* Accessible tabular breakdown */}
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-dashed border-slate-800 text-slate-400">
                    <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                      Week
                    </th>
                    <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                      PM Hrs
                    </th>
                    <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                      Scheduled
                    </th>
                    <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                      Backlog
                    </th>
                    <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                      Total / Cap
                    </th>
                    <th className="py-2 pr-3 font-mono text-[11px] uppercase tracking-wider">
                      Utilization
                    </th>
                    <th className="py-2 font-mono text-[11px] uppercase tracking-wider">Load</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-dashed divide-slate-800/80">
                  {weeks.map((week) => {
                    const isOver = week.overloaded || week.total_hours > week.capacity_hours;
                    const isHigh = !isOver && week.utilization_pct >= 85;
                    return (
                      <tr key={week.week_start} className="hover:bg-slate-900/50">
                        <td className="py-2 pr-3 font-mono text-xs text-slate-200">
                          {week.week_label}{" "}
                          <span className="text-slate-400">({formatDate(week.week_start)})</span>
                        </td>
                        <td className="py-2 pr-3 font-mono text-xs text-slate-300">
                          {week.pm_hours.toFixed(1)}h
                        </td>
                        <td className="py-2 pr-3 font-mono text-xs text-slate-300">
                          {week.scheduled_hours.toFixed(1)}h
                        </td>
                        <td className="py-2 pr-3 font-mono text-xs text-slate-300">
                          {week.backlog_hours.toFixed(1)}h
                        </td>
                        <td className="py-2 pr-3 font-mono text-xs text-slate-100">
                          {week.total_hours.toFixed(1)}h / {week.capacity_hours.toFixed(0)}h
                        </td>
                        <td className="py-2 pr-3 font-mono text-xs text-slate-200">
                          {week.utilization_pct.toFixed(0)}%
                        </td>
                        <td className="py-2">
                          <StatusPill tone={isOver ? "danger" : isHigh ? "warning" : "success"} dot>
                            {isOver ? "Overloaded" : isHigh ? "High" : "Balanced"}
                          </StatusPill>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}

// ============================================================================
// Tab 6: Multi-Year Inspection Programs
// ============================================================================

interface ProgramFormState {
  name: string;
  program_type: ProgramType;
  class_code: string;
  regulatory_framework: string;
  cycle_years: string;
  start_year: string;
  end_year: string;
  annual_budget: string;
  total_target_assets: string;
  inspected_in_cycle: string;
  status: ProgramStatus;
  notes: string;
}

function emptyProgramForm(): ProgramFormState {
  const year = new Date().getFullYear();
  return {
    name: "",
    program_type: "pacp_cctv",
    class_code: "SAN_MAIN",
    regulatory_framework: "O. Reg. 588/17",
    cycle_years: "5",
    start_year: String(year),
    end_year: String(year + 4),
    annual_budget: "180000",
    total_target_assets: "250",
    inspected_in_cycle: "0",
    status: "active",
    notes: "",
  };
}

function programToForm(prog: InspectionProgramRead): ProgramFormState {
  return {
    name: prog.name,
    program_type: prog.program_type,
    class_code: prog.class_code,
    regulatory_framework: prog.regulatory_framework ?? "",
    cycle_years: String(prog.cycle_years),
    start_year: String(prog.start_year),
    end_year: String(prog.end_year),
    annual_budget: prog.annual_budget !== null ? String(prog.annual_budget) : "",
    total_target_assets: String(prog.total_target_assets),
    inspected_in_cycle: String(prog.inspected_in_cycle),
    status: prog.status,
    notes: prog.notes ?? "",
  };
}

function ProgramsTab({ canManage }: { canManage: boolean }) {
  const queryClient = useQueryClient();
  const [typeFilter, setTypeFilter] = useState<ProgramType | "all">("all");
  const [statusFilter, setStatusFilter] = useState<ProgramStatus | "all">("all");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<InspectionProgramRead | null>(null);
  const [form, setForm] = useState<ProgramFormState>(emptyProgramForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<InspectionProgramRead | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const typeId = useId();
  const statusId = useId();

  const programsQuery = useQuery({
    queryKey: ["planner", "programs", { typeFilter, statusFilter }],
    queryFn: () =>
      listInspectionPrograms({
        program_type: typeFilter,
        status: statusFilter,
      }),
  });

  const createMut = useMutation({
    mutationFn: createInspectionProgram,
    onSuccess: (created) => {
      setModalOpen(false);
      setFormError(null);
      showToast({ tone: "success", message: `Created program "${created.name}".` });
      void queryClient.invalidateQueries({ queryKey: ["planner", "programs"] });
    },
    onError: (err) => setFormError(translateApiError(err)),
  });

  const updateMut = useMutation({
    mutationFn: ({
      id,
      input,
    }: {
      id: number;
      input: Parameters<typeof updateInspectionProgram>[1];
    }) => updateInspectionProgram(id, input),
    onSuccess: (updated) => {
      setModalOpen(false);
      setEditing(null);
      setFormError(null);
      showToast({ tone: "success", message: `Updated program "${updated.name}".` });
      void queryClient.invalidateQueries({ queryKey: ["planner", "programs"] });
    },
    onError: (err) => setFormError(translateApiError(err)),
  });

  const deleteMut = useMutation({
    mutationFn: deleteInspectionProgram,
    onSuccess: () => {
      const name = deleteTarget?.name ?? "program";
      setDeleteTarget(null);
      setDeleteError(null);
      showToast({ tone: "info", message: `Deleted "${name}".` });
      void queryClient.invalidateQueries({ queryKey: ["planner", "programs"] });
    },
    onError: (err) => setDeleteError(translateApiError(err)),
  });

  const openCreate = () => {
    setEditing(null);
    setForm(emptyProgramForm());
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (prog: InspectionProgramRead) => {
    setEditing(prog);
    setForm(programToForm(prog));
    setFormError(null);
    setModalOpen(true);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!form.name.trim()) {
      setFormError("Program name is required.");
      return;
    }
    const cycleYears = Number(form.cycle_years);
    const startYear = Number(form.start_year);
    const endYear = Number(form.end_year);
    const targetAssets = Number(form.total_target_assets);
    const inspected = Number(form.inspected_in_cycle);
    const budget = form.annual_budget.trim() === "" ? null : Number(form.annual_budget);

    if (!Number.isFinite(cycleYears) || cycleYears < 1) {
      setFormError("Cycle length must be at least 1 year.");
      return;
    }
    if (!Number.isFinite(startYear) || !Number.isFinite(endYear) || endYear < startYear) {
      setFormError("End year must be greater than or equal to start year.");
      return;
    }
    if (!Number.isFinite(targetAssets) || targetAssets < 1) {
      setFormError("Target assets count must be at least 1.");
      return;
    }

    const payload = {
      name: form.name.trim(),
      program_type: form.program_type,
      class_code: form.class_code,
      regulatory_framework: form.regulatory_framework || null,
      cycle_years: Math.round(cycleYears),
      start_year: Math.round(startYear),
      end_year: Math.round(endYear),
      annual_budget: budget !== null && Number.isFinite(budget) ? budget : null,
      total_target_assets: Math.round(targetAssets),
      inspected_in_cycle: Number.isFinite(inspected) && inspected >= 0 ? Math.round(inspected) : 0,
      status: form.status,
      notes: form.notes.trim() || null,
    };

    if (editing) {
      updateMut.mutate({ id: editing.id, input: payload });
    } else {
      createMut.mutate(payload);
    }
  };

  if (programsQuery.isLoading) return <LoadingState label="Loading multi-year programs…" />;
  if (programsQuery.isError) {
    return (
      <ErrorState
        message={translateApiError(programsQuery.error)}
        retry={() => {
          void programsQuery.refetch();
        }}
      />
    );
  }

  const programs = programsQuery.data?.items ?? [];

  return (
    <div className="space-y-4">
      <Panel
        title="Multi-year inspection & condition cycles"
        trailing={
          canManage ? (
            <Button variant="primary" size="sm" onClick={openCreate}>
              + New Program
            </Button>
          ) : undefined
        }
      >
        <div className="mb-4 grid gap-3 border-b border-dashed border-slate-800 pb-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor={typeId} className="section-label">
              Program type
            </label>
            <select
              id={typeId}
              className="input"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as ProgramType | "all")}
            >
              <option value="all">All program types</option>
              {(Object.keys(PROGRAM_TYPE_LABELS) as ProgramType[]).map((key) => (
                <option key={key} value={key}>
                  {PROGRAM_TYPE_LABELS[key]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={statusId} className="section-label">
              Status
            </label>
            <select
              id={statusId}
              className="input"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as ProgramStatus | "all")}
            >
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="planned">Planned</option>
              <option value="paused">Paused</option>
              <option value="completed">Completed</option>
            </select>
          </div>
        </div>

        {programs.length === 0 ? (
          <EmptyState
            title="No multi-year inspection programs yet"
            hint="Track 5-year PACP CCTV cycles, manhole condition assessments, and capital asset management targets."
            action={
              canManage ? (
                <Button variant="primary" size="sm" onClick={openCreate}>
                  + New Program
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {programs.map((prog) => {
              const pct =
                prog.total_target_assets > 0
                  ? Math.min(
                      100,
                      Math.round((prog.inspected_in_cycle / prog.total_target_assets) * 100),
                    )
                  : 0;
              const barColor =
                pct >= 100 ? "bg-emerald-400" : pct >= 50 ? "bg-signal" : "bg-amber-400";

              return (
                <article
                  key={prog.id}
                  className="rounded-md border border-slate-800 bg-slate-900/60 p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[11px] uppercase tracking-wider text-signal">
                          {PROGRAM_TYPE_LABELS[prog.program_type]}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          {prog.class_code}
                        </span>
                      </div>
                      <h3 className="mt-0.5 text-base font-semibold text-slate-100">{prog.name}</h3>
                    </div>
                    <StatusPill tone={programStatusTone(prog.status)} dot>
                      {prog.status}
                    </StatusPill>
                  </div>

                  <dl className="grid grid-cols-3 gap-2 border-y border-dashed border-slate-800 py-2.5">
                    <div>
                      <dt className="section-label">Cycle</dt>
                      <dd className="mt-0.5 font-mono text-xs text-slate-200">
                        {prog.start_year}–{prog.end_year} ({prog.cycle_years}yr)
                      </dd>
                    </div>
                    <div>
                      <dt className="section-label">Annual Budget</dt>
                      <dd className="mt-0.5 font-mono text-xs text-slate-200">
                        {formatCurrency(prog.annual_budget)}
                      </dd>
                    </div>
                    <div>
                      <dt className="section-label">Framework</dt>
                      <dd className="mt-0.5 font-mono text-xs text-slate-200">
                        {prog.regulatory_framework ?? "—"}
                      </dd>
                    </div>
                  </dl>

                  {/* Live cycle progress bar */}
                  <div className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="section-label">Cycle progress</span>
                      <span className="font-mono text-xs text-slate-200">
                        {prog.inspected_in_cycle} / {prog.total_target_assets} ({pct}%)
                      </span>
                    </div>
                    <div
                      role="progressbar"
                      aria-label={`${prog.name} progress`}
                      aria-valuenow={pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="h-2 w-full overflow-hidden rounded bg-slate-800"
                    >
                      <div className={`h-full ${barColor}`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>

                  {prog.notes && <p className="text-xs text-slate-400">{prog.notes}</p>}

                  {canManage && (
                    <div className="flex justify-end gap-2 pt-1">
                      <Button variant="secondary" size="sm" onClick={() => openEdit(prog)}>
                        Edit
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(prog);
                        }}
                      >
                        Delete
                      </Button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </Panel>

      {/* Create / Edit Program Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        eyebrow="Multi-year program"
        title={editing ? "Edit inspection program" : "New inspection program"}
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleSave} className="space-y-3">
          {formError && <Alert variant="error">{formError}</Alert>}

          <div>
            <label htmlFor="prog-name" className="section-label">
              Program name
            </label>
            <input
              id="prog-name"
              data-autofocus
              type="text"
              required
              className="input"
              placeholder="e.g. 5-Year Sanitary PACP CCTV Cycle"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="prog-type" className="section-label">
                Program type
              </label>
              <select
                id="prog-type"
                className="input"
                value={form.program_type}
                onChange={(e) =>
                  setForm((f) => ({ ...f, program_type: e.target.value as ProgramType }))
                }
              >
                {(Object.keys(PROGRAM_TYPE_LABELS) as ProgramType[]).map((key) => (
                  <option key={key} value={key}>
                    {PROGRAM_TYPE_LABELS[key]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="prog-class" className="section-label">
                Asset class
              </label>
              <select
                id="prog-class"
                className="input"
                value={form.class_code}
                onChange={(e) => setForm((f) => ({ ...f, class_code: e.target.value }))}
              >
                {PLANNER_ASSET_CLASSES.map((ac) => (
                  <option key={ac.code} value={ac.code}>
                    {ac.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="prog-status" className="section-label">
                Status
              </label>
              <select
                id="prog-status"
                className="input"
                value={form.status}
                onChange={(e) =>
                  setForm((f) => ({ ...f, status: e.target.value as ProgramStatus }))
                }
              >
                <option value="active">Active</option>
                <option value="planned">Planned</option>
                <option value="paused">Paused</option>
                <option value="completed">Completed</option>
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="prog-start" className="section-label">
                Start year
              </label>
              <input
                id="prog-start"
                type="number"
                required
                className="input font-mono"
                value={form.start_year}
                onChange={(e) => setForm((f) => ({ ...f, start_year: e.target.value }))}
              />
            </div>
            <div>
              <label htmlFor="prog-end" className="section-label">
                End year
              </label>
              <input
                id="prog-end"
                type="number"
                required
                className="input font-mono"
                value={form.end_year}
                onChange={(e) => setForm((f) => ({ ...f, end_year: e.target.value }))}
              />
            </div>
            <div>
              <label htmlFor="prog-cycle" className="section-label">
                Cycle (years)
              </label>
              <input
                id="prog-cycle"
                type="number"
                min={1}
                required
                className="input font-mono"
                value={form.cycle_years}
                onChange={(e) => setForm((f) => ({ ...f, cycle_years: e.target.value }))}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="prog-target" className="section-label">
                Target assets
              </label>
              <input
                id="prog-target"
                type="number"
                min={1}
                required
                className="input font-mono"
                value={form.total_target_assets}
                onChange={(e) => setForm((f) => ({ ...f, total_target_assets: e.target.value }))}
              />
            </div>
            <div>
              <label htmlFor="prog-inspected" className="section-label">
                Inspected in cycle
              </label>
              <input
                id="prog-inspected"
                type="number"
                min={0}
                required
                className="input font-mono"
                value={form.inspected_in_cycle}
                onChange={(e) => setForm((f) => ({ ...f, inspected_in_cycle: e.target.value }))}
              />
            </div>
            <div>
              <label htmlFor="prog-budget" className="section-label">
                Annual budget ($)
              </label>
              <input
                id="prog-budget"
                type="number"
                min={0}
                step={1000}
                className="input font-mono"
                value={form.annual_budget}
                onChange={(e) => setForm((f) => ({ ...f, annual_budget: e.target.value }))}
              />
            </div>
          </div>

          <div>
            <label htmlFor="prog-framework" className="section-label">
              Regulatory framework
            </label>
            <select
              id="prog-framework"
              className="input"
              value={form.regulatory_framework}
              onChange={(e) => setForm((f) => ({ ...f, regulatory_framework: e.target.value }))}
            >
              <option value="">None / General</option>
              {REGULATORY_FRAMEWORKS.map((fw) => (
                <option key={fw.value} value={fw.value}>
                  {fw.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="prog-notes" className="section-label">
              Scope & notes
            </label>
            <textarea
              id="prog-notes"
              rows={2}
              className="input"
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-dashed border-slate-800 pt-3">
            <Button variant="ghost" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={createMut.isPending || updateMut.isPending}
            >
              {createMut.isPending || updateMut.isPending
                ? "Saving…"
                : editing
                  ? "Save program"
                  : "Create program"}
            </Button>
          </div>
        </form>
      </Modal>

      {deleteTarget && (
        <ConfirmDialog
          title="Delete inspection program"
          message={
            <p>
              Delete multi-year program{" "}
              <span className="font-semibold text-slate-100">{deleteTarget.name}</span>? Existing
              completed inspections will remain untouched.
            </p>
          }
          confirmLabel="Delete program"
          busy={deleteMut.isPending}
          errorMessage={deleteError}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => deleteMut.mutate(deleteTarget.id)}
        />
      )}
    </div>
  );
}
