import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserRouter,
  createRoutesFromElements,
  isRouteErrorResponse,
  Navigate,
  Route,
  RouterProvider,
  useRouteError,
} from "react-router-dom";
import { Button } from "./components/Button";
import { ErrorBoundary } from "./components/ErrorBoundary";
const TenantShell = lazy(() =>
  import("./components/TenantShell").then((m) => ({ default: m.TenantShell })),
);
import { DemoLoginPage } from "./features/auth/DemoLoginPage";
import { LoginPage } from "./features/auth/LoginPage";
import { RegisterTenantPage } from "./features/auth/RegisterTenantPage";
import { RequireAuth } from "./features/auth/RequireAuth";
import { clearSessionCaches } from "./lib/offline";

// Lazy-load feature routes so /login stays light and MapLibre stays isolated
// in its own chunk.
const AcceptInvitationPage = lazy(() =>
  import("./features/admin/AcceptInvitationPage").then((m) => ({
    default: m.AcceptInvitationPage,
  })),
);
const AdminAssetClassesPage = lazy(() =>
  import("./features/admin/AdminAssetClassesPage").then((m) => ({
    default: m.AdminAssetClassesPage,
  })),
);
const AdminAuditLogPage = lazy(() =>
  import("./features/admin/AdminAuditLogPage").then((m) => ({
    default: m.AdminAuditLogPage,
  })),
);
const AdminContractorsPage = lazy(() =>
  import("./features/admin/AdminContractorsPage").then((m) => ({
    default: m.AdminContractorsPage,
  })),
);
const AdminCrewsPage = lazy(() =>
  import("./features/admin/AdminCrewsPage").then((m) => ({
    default: m.AdminCrewsPage,
  })),
);
const AdminInvitationsPage = lazy(() =>
  import("./features/admin/AdminInvitationsPage").then((m) => ({
    default: m.AdminInvitationsPage,
  })),
);
const AdminLayout = lazy(() =>
  import("./features/admin/AdminLayout").then((m) => ({ default: m.AdminLayout })),
);
const AdminServiceAreasPage = lazy(() =>
  import("./features/admin/AdminServiceAreasPage").then((m) => ({
    default: m.AdminServiceAreasPage,
  })),
);
const AdminTaskDefinitionDetailPage = lazy(() =>
  import("./features/admin/AdminTaskDefinitionDetailPage").then((m) => ({
    default: m.AdminTaskDefinitionDetailPage,
  })),
);
const AdminTenantPage = lazy(() =>
  import("./features/admin/AdminTenantPage").then((m) => ({ default: m.AdminTenantPage })),
);
const AdminUsersPage = lazy(() =>
  import("./features/admin/AdminUsersPage").then((m) => ({ default: m.AdminUsersPage })),
);
const AdminWoTemplatesPage = lazy(() =>
  import("./features/admin/AdminWoTemplatesPage").then((m) => ({
    default: m.AdminWoTemplatesPage,
  })),
);
const AssetDetailPage = lazy(() =>
  import("./features/assets/AssetDetailPage").then((m) => ({ default: m.AssetDetailPage })),
);
const AssetListPage = lazy(() =>
  import("./features/assets/AssetListPage").then((m) => ({ default: m.AssetListPage })),
);
const TenantHomePage = lazy(() =>
  import("./features/auth/TenantHomePage").then((m) => ({ default: m.TenantHomePage })),
);
const DispatcherPage = lazy(() =>
  import("./features/dispatch/DispatcherPage").then((m) => ({ default: m.DispatcherPage })),
);
const InspectionDetailPage = lazy(() =>
  import("./features/inspections/InspectionDetailPage").then((m) => ({
    default: m.InspectionDetailPage,
  })),
);
const InspectionListPage = lazy(() =>
  import("./features/inspections/InspectionListPage").then((m) => ({
    default: m.InspectionListPage,
  })),
);
const MapPage = lazy(() => import("./features/map").then((m) => ({ default: m.MapPage })));
const OperatorsPage = lazy(() =>
  import("./features/operators/OperatorsPage").then((m) => ({ default: m.OperatorsPage })),
);
const PlannerWorkspacePage = lazy(() =>
  import("./features/planner").then((m) => ({ default: m.PlannerWorkspacePage })),
);
const PlanningPage = lazy(() =>
  import("./features/planning/PlanningPage").then((m) => ({ default: m.PlanningPage })),
);
const ProfilePage = lazy(() =>
  import("./features/profile/ProfilePage").then((m) => ({ default: m.ProfilePage })),
);
const PublicReportPage = lazy(() =>
  import("./features/public/PublicReportPage").then((m) => ({ default: m.PublicReportPage })),
);
const ReportDetailPage = lazy(() =>
  import("./features/reports/ReportDetailPage").then((m) => ({ default: m.ReportDetailPage })),
);
const ReportsPage = lazy(() =>
  import("./features/reports/ReportsPage").then((m) => ({ default: m.ReportsPage })),
);
const SchedulesPage = lazy(() =>
  import("./features/schedules/SchedulesPage").then((m) => ({ default: m.SchedulesPage })),
);
const ServiceRequestDetailPage = lazy(() =>
  import("./features/service-requests/ServiceRequestDetailPage").then((m) => ({
    default: m.ServiceRequestDetailPage,
  })),
);
const ServiceRequestListPage = lazy(() =>
  import("./features/service-requests/ServiceRequestListPage").then((m) => ({
    default: m.ServiceRequestListPage,
  })),
);
const TaskCatalog = lazy(() =>
  import("./features/tasks/TaskCatalog").then((m) => ({ default: m.TaskCatalog })),
);
const WorkOrderDetailPage = lazy(() =>
  import("./features/work-orders/WorkOrderDetailPage").then((m) => ({
    default: m.WorkOrderDetailPage,
  })),
);
const WorkOrderListPage = lazy(() =>
  import("./features/work-orders/WorkOrderListPage").then((m) => ({
    default: m.WorkOrderListPage,
  })),
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false, staleTime: 30_000 },
  },
});

function RouteFallback({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex min-h-[12rem] items-center justify-center text-sm text-slate-400">
      {label}
    </div>
  );
}

function MapFallback() {
  return (
    <div className="absolute inset-0 flex items-center justify-center text-slate-400">
      Loading map…
    </div>
  );
}

function lazyElement(node: ReactNode, fallback?: ReactNode) {
  return <Suspense fallback={fallback ?? <RouteFallback />}>{node}</Suspense>;
}

const PUBLIC_AUTH_PREFIXES = ["/login", "/try-demo", "/register", "/accept-invitation"];

function titleForPath(pathname: string): string {
  if (pathname === "/login") return "Sign in · CityWater";
  if (pathname === "/try-demo") return "Demo · CityWater";
  if (pathname === "/register") return "Register tenant · CityWater";
  if (pathname.startsWith("/accept-invitation")) return "Accept invitation · CityWater";

  const segments = pathname.split("/").filter(Boolean);
  const section = segments[1];
  const titles: Record<string, string> = {
    dispatch: "Dispatch",
    map: "Map",
    assets: "Assets",
    "work-orders": "Work orders",
    inspections: "Inspections",
    "service-requests": "Service requests",
    reports: "Reports",
    schedules: "Schedules",
    planner: "Maintenance planner",
    planning: "Day roster",
    operators: "Operators",
    profile: "Profile",
    admin: "Admin",
  };
  if (!section) return "Dashboard · CityWater";
  return `${titles[section] ?? "Console"} · CityWater`;
}

function isChunkLoadError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === "ChunkLoadError") return true;
  return /loading chunk|dynamically imported module|importing a module script failed|failed to fetch dynamically imported module/i.test(
    err.message,
  );
}

function RouteErrorElement() {
  const error = useRouteError();
  const chunkError = isChunkLoadError(error);

  let title = "Something went wrong";
  let description =
    "An unexpected navigation error interrupted this view. Reload the console or return to the home screen to continue.";

  if (chunkError) {
    title = "Update available: reload required";
    description =
      "A newer version of CityWater was deployed or a view script failed to load. Reload the console to continue.";
  } else if (isRouteErrorResponse(error)) {
    title = `${error.status} ${error.statusText || "Error"}`;
    description =
      "This view could not be displayed. Reload the console or return to the home screen.";
  }

  return (
    <main className="relative flex min-h-screen items-center justify-center bg-slate-950 p-6 text-slate-100">
      <div aria-hidden="true" className="dot-grid-bg" />
      <section
        role="alert"
        className="relative z-10 w-full max-w-md space-y-4 rounded-md border border-slate-800 bg-slate-900 p-6"
      >
        <div className="border-b border-dashed border-slate-800 pb-3">
          <p className="section-label-signal">CityWater · Recovery</p>
          <h1 className="mt-1 text-lg font-semibold tracking-tight text-slate-100">{title}</h1>
        </div>
        <p className="text-sm text-slate-300">{description}</p>
        <div className="flex flex-wrap gap-2 pt-1">
          <Button type="button" onClick={() => window.location.reload()}>
            Reload
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              window.location.assign("/");
            }}
          >
            Back to home
          </Button>
        </div>
      </section>
    </main>
  );
}

// React Router v7 data router (required for `useBlocker` in <UnsavedChangesGuard>).
const router = createBrowserRouter(
  createRoutesFromElements(
    <Route errorElement={<RouteErrorElement />}>
      <Route path="/login" element={<LoginPage />} />
      {/* /try-demo (not /demo): the seeded tenant's slug is "demo", so
          mounting the auto-login page at /demo would collide with /:slug.
          Worse, redirecting /demo → /try-demo would also catch the post-
          login navigate("/demo/"), trapping visitors in a redirect loop
          until the rate limiter blocked them. The path here must not
          equal any tenant slug. */}
      <Route path="/try-demo" element={<DemoLoginPage />} />
      <Route path="/register" element={<RegisterTenantPage />} />
      <Route path="/accept-invitation/:token" element={lazyElement(<AcceptInvitationPage />)} />
      <Route path="/:slug/report" element={lazyElement(<PublicReportPage />)} />
      <Route
        path="/:slug"
        errorElement={<RouteErrorElement />}
        element={<RequireAuth>{lazyElement(<TenantShell />)}</RequireAuth>}
      >
        <Route index element={lazyElement(<TenantHomePage />)} />
        <Route path="dispatch" element={lazyElement(<DispatcherPage />)} />
        <Route path="assets" element={lazyElement(<AssetListPage />)} />
        <Route path="assets/:uid" element={lazyElement(<AssetDetailPage />)} />
        <Route path="work-orders" element={lazyElement(<WorkOrderListPage />)} />
        <Route path="work-orders/:wo" element={lazyElement(<WorkOrderDetailPage />)} />
        <Route path="inspections" element={lazyElement(<InspectionListPage />)} />
        <Route path="inspections/:n" element={lazyElement(<InspectionDetailPage />)} />
        <Route path="service-requests" element={lazyElement(<ServiceRequestListPage />)} />
        <Route path="service-requests/:sr" element={lazyElement(<ServiceRequestDetailPage />)} />
        <Route path="reports" element={lazyElement(<ReportsPage />)} />
        <Route path="reports/:reportSlug" element={lazyElement(<ReportDetailPage />)} />
        <Route path="schedules" element={lazyElement(<SchedulesPage />)} />
        <Route path="planner" element={lazyElement(<PlannerWorkspacePage />)} />
        <Route path="planning" element={lazyElement(<PlanningPage />)} />
        <Route path="operators" element={lazyElement(<OperatorsPage />)} />
        <Route path="profile" element={lazyElement(<ProfilePage />)} />
        <Route path="admin" element={lazyElement(<AdminLayout />)}>
          <Route index element={lazyElement(<AdminUsersPage />)} />
          <Route path="users" element={lazyElement(<AdminUsersPage />)} />
          <Route path="invitations" element={lazyElement(<AdminInvitationsPage />)} />
          <Route path="crews" element={lazyElement(<AdminCrewsPage />)} />
          <Route path="contractors" element={lazyElement(<AdminContractorsPage />)} />
          <Route path="service-areas" element={lazyElement(<AdminServiceAreasPage />)} />
          <Route path="wo-templates" element={lazyElement(<AdminWoTemplatesPage />)} />
          <Route path="tenant" element={lazyElement(<AdminTenantPage />)} />
          <Route path="asset-classes" element={lazyElement(<AdminAssetClassesPage />)} />
          <Route path="task-definitions" element={lazyElement(<TaskCatalog />)} />
          <Route
            path="task-definitions/:code"
            element={lazyElement(<AdminTaskDefinitionDetailPage />)}
          />
          <Route path="audit-log" element={lazyElement(<AdminAuditLogPage />)} />
        </Route>
        <Route path="map" element={lazyElement(<MapPage />, <MapFallback />)} />
      </Route>
      <Route path="/" element={<Navigate to="/login" replace />} />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Route>,
  ),
);

function useDocumentTitleSync() {
  useEffect(() => {
    document.title = titleForPath(router.state.location.pathname);
    return router.subscribe((state) => {
      document.title = titleForPath(state.location.pathname);
    });
  }, []);
}

export function App() {
  useDocumentTitleSync();
  const [applySwUpdate, setApplySwUpdate] = useState<(() => void) | null>(null);

  useEffect(() => {
    let handlingUnauthorized = false;

    function onUnauthorized() {
      if (handlingUnauthorized) return;
      const pathname = router.state.location.pathname;
      if (PUBLIC_AUTH_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
        return;
      }
      handlingUnauthorized = true;
      // Preserve owner-scoped offline mutations on 401 session expiry so field
      // operators don't lose queued shift work when re-authenticating as the
      // same user (other users can never view or replay them).
      void clearSessionCaches({ keepMutations: true }).finally(() => {
        queryClient.clear();
        void router.navigate("/login", { replace: true });
        handlingUnauthorized = false;
      });
    }

    function onQueueReplayed() {
      void queryClient.invalidateQueries();
    }

    function onSwUpdate(e: Event) {
      const detail = (e as CustomEvent<{ apply: () => void }>).detail;
      if (detail?.apply) setApplySwUpdate(() => detail.apply);
    }

    window.addEventListener("citywater:unauthorized", onUnauthorized);
    window.addEventListener("citywater:queue-replayed", onQueueReplayed);
    window.addEventListener("citywater:sw-update", onSwUpdate);
    return () => {
      window.removeEventListener("citywater:unauthorized", onUnauthorized);
      window.removeEventListener("citywater:queue-replayed", onQueueReplayed);
      window.removeEventListener("citywater:sw-update", onSwUpdate);
    };
  }, []);

  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
        <div
          role="status"
          aria-live="polite"
          className={
            applySwUpdate
              ? "fixed bottom-20 left-4 right-4 z-50 flex flex-wrap items-center gap-3 rounded-md border border-signal/40 bg-slate-900 px-3 py-2 text-sm text-slate-100 sm:bottom-6 sm:left-6 sm:right-auto sm:max-w-sm"
              : "sr-only"
          }
        >
          {applySwUpdate && (
            <>
              <span className="flex-1">A new version of CityWater is ready.</span>
              <div className="flex items-center gap-2">
                <Button size="sm" onClick={() => applySwUpdate()}>
                  Reload
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setApplySwUpdate(null)}>
                  Later
                </Button>
              </div>
            </>
          )}
        </div>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
