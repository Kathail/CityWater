import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserRouter,
  createRoutesFromElements,
  Navigate,
  Route,
  RouterProvider,
} from "react-router-dom";
import { Button } from "./components/Button";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { TenantShell } from "./components/TenantShell";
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
const AdminInvitationsPage = lazy(() =>
  import("./features/admin/AdminInvitationsPage").then((m) => ({
    default: m.AdminInvitationsPage,
  })),
);
const AdminLayout = lazy(() =>
  import("./features/admin/AdminLayout").then((m) => ({ default: m.AdminLayout })),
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
const AssetDetailPage = lazy(() =>
  import("./features/assets/AssetDetailPage").then((m) => ({ default: m.AssetDetailPage })),
);
const AssetListPage = lazy(() =>
  import("./features/assets/AssetListPage").then((m) => ({ default: m.AssetListPage })),
);
const TenantHomePage = lazy(() =>
  import("./features/auth/TenantHomePage").then((m) => ({ default: m.TenantHomePage })),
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
const PlanningPage = lazy(() =>
  import("./features/planning/PlanningPage").then((m) => ({ default: m.PlanningPage })),
);
const ProfilePage = lazy(() =>
  import("./features/profile/ProfilePage").then((m) => ({ default: m.ProfilePage })),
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
    queries: { retry: false, refetchOnWindowFocus: false },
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
    map: "Map",
    assets: "Assets",
    "work-orders": "Work orders",
    inspections: "Inspections",
    "service-requests": "Service requests",
    reports: "Reports",
    schedules: "Schedules",
    planning: "Day roster",
    operators: "Operators",
    profile: "Profile",
    admin: "Admin",
  };
  if (!section) return "Dashboard · CityWater";
  return `${titles[section] ?? "Console"} · CityWater`;
}

// Data router (v6.4+). Required for `useBlocker` (used by
// <UnsavedChangesGuard>); also opts into the v7 behaviour flags so
// future upgrades are noisy in dev, not silent in prod.
const router = createBrowserRouter(
  createRoutesFromElements(
    <>
      <Route path="/login" element={<LoginPage />} />
      {/* /try-demo (not /demo) — the seeded tenant's slug is "demo", so
          mounting the auto-login page at /demo would collide with /:slug.
          Worse, redirecting /demo → /try-demo would also catch the post-
          login navigate("/demo/"), trapping visitors in a redirect loop
          until the rate limiter blocked them. The path here must not
          equal any tenant slug. */}
      <Route path="/try-demo" element={<DemoLoginPage />} />
      <Route path="/register" element={<RegisterTenantPage />} />
      <Route path="/accept-invitation/:token" element={lazyElement(<AcceptInvitationPage />)} />
      <Route
        path="/:slug"
        element={
          <RequireAuth>
            <TenantShell />
          </RequireAuth>
        }
      >
        <Route index element={lazyElement(<TenantHomePage />)} />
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
        <Route path="planning" element={lazyElement(<PlanningPage />)} />
        <Route path="operators" element={lazyElement(<OperatorsPage />)} />
        <Route path="profile" element={lazyElement(<ProfilePage />)} />
        <Route path="admin" element={lazyElement(<AdminLayout />)}>
          <Route index element={lazyElement(<AdminUsersPage />)} />
          <Route path="users" element={lazyElement(<AdminUsersPage />)} />
          <Route path="invitations" element={lazyElement(<AdminInvitationsPage />)} />
          <Route path="tenant" element={lazyElement(<AdminTenantPage />)} />
          <Route path="asset-classes" element={lazyElement(<AdminAssetClassesPage />)} />
          <Route path="task-definitions" element={lazyElement(<TaskCatalog />)} />
          <Route
            path="task-definitions/:code"
            element={lazyElement(<AdminTaskDefinitionDetailPage />)}
          />
        </Route>
        <Route path="map" element={lazyElement(<MapPage />, <MapFallback />)} />
      </Route>
      <Route path="/" element={<Navigate to="/login" replace />} />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </>,
  ),
  {
    future: {
      v7_relativeSplatPath: true,
    },
  },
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
      void clearSessionCaches().finally(() => {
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
        {applySwUpdate && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-4 left-4 z-50 flex items-center gap-3 rounded-md border border-signal/40 bg-slate-900 px-3 py-2 text-sm text-slate-100 sm:bottom-6 sm:left-6"
          >
            <span>A new version of CityWater is ready.</span>
            <Button size="sm" onClick={() => applySwUpdate()}>
              Reload
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setApplySwUpdate(null)}>
              Later
            </Button>
          </div>
        )}
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
