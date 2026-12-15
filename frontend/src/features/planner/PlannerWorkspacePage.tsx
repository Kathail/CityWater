import { Suspense, lazy, useEffect, useState } from "react";
import { PageHeader } from "../../components/PageHeader";
import { LoadingState } from "../../components/States";
import { StatusPill } from "../../components/StatusPill";
import { useAuth } from "../auth/useAuth";

const ComplianceTab = lazy(() =>
  import("./tabs/ComplianceTab").then((m) => ({ default: m.ComplianceTab })),
);
const PmRulesTab = lazy(() =>
  import("./tabs/PmRulesTab").then((m) => ({ default: m.PmRulesTab })),
);
const RouteClustersTab = lazy(() =>
  import("./tabs/RouteClusterTab").then((m) => ({ default: m.RouteClustersTab })),
);
const DefectBacklogTab = lazy(() =>
  import("./tabs/DefectBacklogTab").then((m) => ({ default: m.DefectBacklogTab })),
);
const ForecastTab = lazy(() =>
  import("./tabs/WorkloadForecastTab").then((m) => ({ default: m.ForecastTab })),
);
const ProgramsTab = lazy(() =>
  import("./tabs/InspectionProgramsTab").then((m) => ({ default: m.ProgramsTab })),
);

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

export function PlannerWorkspacePage() {
  const { user, tenant } = useAuth();
  const [activeTab, setActiveTab] = useState<PlannerTabId>("compliance");

  // Only admins and supervisors may mutate PM rules, commit clustered routes,
  // sync/defer/convert backlog defects, or edit multi-year programs.
  // Readonly and field tech users receive a clean read-only view.
  const canManage = Boolean(user?.roles.some((r) => r.code === "admin" || r.code === "supervisor"));
  const tenantSlug = tenant?.slug;

  useEffect(() => {
    void import("./tabs/PmRulesTab");
    void import("./tabs/RouteClusterTab");
    void import("./tabs/DefectBacklogTab");
    void import("./tabs/WorkloadForecastTab");
    void import("./tabs/InspectionProgramsTab");
  }, []);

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
        <Suspense fallback={<LoadingState label="Loading planner tab..." />}>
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
        </Suspense>
      </div>
    </div>
  );
}
