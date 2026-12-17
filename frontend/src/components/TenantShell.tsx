import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import {
  Link,
  Navigate,
  NavLink,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import { logout } from "../features/auth/api";
import { useAuth } from "../features/auth/useAuth";
import { type DashboardNavCounts, getDashboardNavCounts } from "../features/dashboard/api";
import {
  FieldModeProvider,
  GpsDistrictBanner,
  ShiftHeaderBar,
  useFieldMode,
} from "../features/field";
import { clearSessionCaches } from "../lib/offline/sessionCleanup";
import { AppFooter } from "./AppFooter";
import { CommandPalette } from "./CommandPalette";
import { ConflictDrawer } from "./ConflictDrawer";
import { DemoGuideStrip } from "./DemoGuideStrip";
import { Logo } from "./Logo";
import { OfflineBanner } from "./OfflineBanner";

const OPERATIONAL_FIELD_PREFIXES = [
  "/dispatch",
  "/map",
  "/work-orders",
  "/service-requests",
  "/inspections",
  "/assets",
];

function stripTenantPrefix(pathname: string, encodedSlug: string): string {
  const prefix = `/${encodedSlug}`;
  if (pathname === prefix || pathname === `${prefix}/`) return "/";
  return pathname.startsWith(`${prefix}/`) ? pathname.slice(prefix.length) : pathname;
}

function matchesRoutePrefix(rest: string, prefix: string): boolean {
  return rest === prefix || rest.startsWith(`${prefix}/`);
}

function isOperationalFieldRoute(pathname: string, encodedSlug: string): boolean {
  const rest = stripTenantPrefix(pathname, encodedSlug);
  if (rest === "/") return true;
  return OPERATIONAL_FIELD_PREFIXES.some((prefix) => matchesRoutePrefix(rest, prefix));
}

function isMapWorkspaceRoute(pathname: string, encodedSlug: string): boolean {
  const rest = stripTenantPrefix(pathname, encodedSlug);
  return matchesRoutePrefix(rest, "/map") || matchesRoutePrefix(rest, "/dispatch");
}

function detectApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

const DEMO_TOUR_DISMISS_KEY = "citywater.demoGuide.dismissed";

function readDemoTourDismissed(): boolean {
  try {
    return window.sessionStorage.getItem(DEMO_TOUR_DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

function writeDemoTourDismissed(dismissed: boolean): void {
  try {
    if (dismissed) {
      window.sessionStorage.setItem(DEMO_TOUR_DISMISS_KEY, "1");
    } else {
      window.sessionStorage.removeItem(DEMO_TOUR_DISMISS_KEY);
    }
  } catch {
    // Ignore storage errors in private browsing or restricted contexts.
  }
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/**
 * App shell for an authenticated tenant.
 *
 * Responsive layout:
 *  - ≥ md (768px): fixed left sidebar (224px) + outlet column.
 *  - < md: top bar with hamburger + logo; nav slides in as a sheet
 *    from the left over a backdrop. Closing on Esc, on backdrop tap,
 *    and on every route change so a tap-to-navigate doesn't leave
 *    the drawer open over the page.
 */
export function TenantShell() {
  const { user, tenant } = useAuth();
  return (
    <FieldModeProvider tenantSlug={tenant?.slug} userId={user?.id}>
      <TenantShellContent />
    </FieldModeProvider>
  );
}

function TenantShellContent() {
  const { user, tenant } = useAuth();
  const { fieldMode } = useFieldMode();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams();
  const [conflictsOpen, setConflictsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [gpsCheckNonce, setGpsCheckNonce] = useState(0);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [demoDismissed, setDemoDismissed] = useState<boolean>(readDemoTourDismissed);
  const mobileNavId = useId();
  const hamburgerRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const closeDrawerBtnRef = useRef<HTMLButtonElement>(null);

  // Live count badges for the nav, polled every 60s.
  // `enabled: !!user && !!tenant` keeps this query from
  // firing before the auth state resolves (and before the early
  // return below), which would otherwise trip
  // react-hooks/rules-of-hooks.
  const navCounts = useQuery<DashboardNavCounts, Error>({
    queryKey: ["nav-counts", tenant?.slug, user?.id],
    queryFn: getDashboardNavCounts,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    retry: false,
    enabled: !!user && !!tenant,
  });

  const signOut = useMutation({
    mutationFn: logout,
    onSettled: async () => {
      // Purge client-side tenant caches + queries even if network logout fails
      // so shared field tablets never leak data across sessions.
      await clearSessionCaches();
      queryClient.clear();
      navigate("/login", { replace: true });
    },
  });

  // Close the mobile drawer whenever the route changes — otherwise a
  // tap on a nav link leaves the sheet hovering over the new page.
  useEffect(() => {
    setNavOpen(false);
  }, [location.pathname]);

  // Global Cmd+K / Ctrl+K shortcut for the command palette.
  useEffect(() => {
    function onGlobalKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, []);

  // Mobile nav drawer accessibility: scroll lock, initial focus, Escape close,
  // Tab/Shift+Tab focus trap, and focus restoration to the hamburger button.
  useEffect(() => {
    if (!navOpen) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    (closeDrawerBtnRef.current ?? drawerRef.current)?.focus();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        setNavOpen(false);
        return;
      }
      if (e.key !== "Tab" || !drawerRef.current) return;

      const focusables = Array.from(
        drawerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);

      if (focusables.length === 0) {
        e.preventDefault();
        drawerRef.current.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (e.shiftKey) {
        if (active === first || !drawerRef.current.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !drawerRef.current.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    }

    window.addEventListener("keydown", onKeyDown, true);
    const trigger = hamburgerRef.current;
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.body.style.overflow = prevOverflow;
      if (trigger && trigger.isConnected) {
        trigger.focus();
      }
    };
  }, [navOpen]);

  if (!user || !tenant) return null;

  const slug = tenant.slug;
  const encodedSlug = encodeURIComponent(slug);
  const isDemo = tenant.slug === "demo";

  // If the URL slug doesn't match the session tenant, redirect to the
  // session's tenant home rather than rendering chrome that lies about
  // the active tenant. AGENTS.md: tenant scope is derived from the
  // authenticated session, never the URL.
  const urlSlug = (params as { slug?: string }).slug;
  if (urlSlug && urlSlug !== slug) {
    return <Navigate to={`/${encodedSlug}/`} replace />;
  }
  const isAdmin = user.roles.some((r) => r.code === "admin");
  const isReadonly = user.roles.some((r) => r.code === "readonly");
  // Supervisors + admins see the planning surface (Operators, Day
  // roster). Tech/intake/readonly hit a 403 on the backend if they
  // open those pages, so we hide them from the nav.
  const canPlan = isAdmin || user.roles.some((r) => r.code === "supervisor");
  // Reports endpoints allow admin, supervisor, and readonly (matches
  // backend reports.py). Hide from tech/intake roles.
  const canViewReports = isAdmin || user.roles.some((r) => r.code === "supervisor") || isReadonly;
  const canViewDispatch =
    isAdmin || user.roles.some((r) => r.code === "supervisor" || r.code === "tech") || isReadonly;
  const canMutateField =
    isAdmin || user.roles.some((r) => r.code === "supervisor" || r.code === "tech");
  const canExportTimesheet =
    isAdmin || user.roles.some((r) => r.code === "supervisor" || r.code === "tech") || isReadonly;

  const showFieldChrome = canMutateField && isOperationalFieldRoute(location.pathname, encodedSlug);
  const isMapWorkspace = isMapWorkspaceRoute(location.pathname, encodedSlug);
  const shortcutLabel = detectApplePlatform() ? "⌘K" : "Ctrl K";

  const handleDismissDemo = () => {
    writeDemoTourDismissed(true);
    setDemoDismissed(true);
  };

  const handleReopenDemo = () => {
    writeDemoTourDismissed(false);
    setDemoDismissed(false);
  };

  const woOpen = navCounts.data?.wo_open ?? null;
  const srNew = navCounts.data?.sr_new ?? null;

  // Operations-console nav: signal-cyan rail on active, monospace
  // section labels for grouping. Tighter padding than before so more
  // links fit without scroll on small screens.
  const navLink = (to: string, label: string, count: number | null = null) => (
    <NavLink
      to={to}
      end={to === `/${encodedSlug}/`}
      className={({ isActive }) =>
        `relative flex min-h-10 items-center gap-2 rounded-sm px-3 py-1 text-[13px] transition-colors md:min-h-0 ${
          isActive
            ? "bg-signal/10 text-signal"
            : "text-slate-300 hover:bg-slate-900 hover:text-slate-100"
        }`
      }
    >
      {({ isActive }) => (
        <>
          {isActive && (
            <span
              aria-hidden
              className="absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-r-sm bg-signal"
            />
          )}
          <span className="flex-1">{label}</span>
          {count !== null && count > 0 && (
            <span
              className={`font-mono text-[10px] tabular-nums ${
                isActive ? "text-signal/80" : "text-slate-400"
              }`}
            >
              {count}
            </span>
          )}
        </>
      )}
    </NavLink>
  );

  // Sidebar body — the same content is mounted in two places (mobile
  // drawer + desktop fixed sidebar) so we extract it. Three groups:
  //
  //  · Operations — daily-use stuff: dashboard, the live map, the
  //    queues that drive the day (work orders / service requests /
  //    inspections / assets).
  //  · Plan       — lower-frequency planning + analysis: schedules
  //    and reports.
  //  · Admin      — settings (role-gated).
  //
  // User identity + sign-out used to live at the bottom of the
  // sidebar; both moved into <AppFooter> so the sidebar is just nav.
  // Tenant name + slug at the top now opens a small <TenantMenu>
  // dropdown instead of being a plain home link — keeps "switch
  // tenant / settings / sign out" reachable without crowding the nav.
  const sidebarBody = (
    <>
      <TenantMenu
        tenant={tenant}
        slug={slug}
        encodedSlug={encodedSlug}
        isAdmin={isAdmin}
        signOut={() => signOut.mutate()}
        signOutPending={signOut.isPending}
      />

      <button
        type="button"
        onClick={() => {
          setNavOpen(false);
          setSearchOpen(true);
        }}
        aria-label="Open quick search"
        className="mt-3 flex w-full items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-xs text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-950 hover:text-slate-100"
      >
        <span className="truncate">Search…</span>
        <kbd className="rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
          {shortcutLabel}
        </kbd>
      </button>

      {isDemo && demoDismissed && (
        <button
          type="button"
          onClick={() => {
            setNavOpen(false);
            handleReopenDemo();
          }}
          aria-label="Reopen demo tour"
          className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded border border-signal/40 bg-signal/10 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.18em] text-signal transition-colors hover:bg-signal/20"
        >
          <span>DEMO</span>
          <span aria-hidden="true" className="text-slate-500">
            ·
          </span>
          <span>Tour</span>
        </button>
      )}

      <p className="section-label mb-1.5 mt-4 px-3">Operations</p>
      <nav aria-label="Operations" className="flex flex-col gap-0">
        {navLink(`/${encodedSlug}/`, "Home")}
        {canViewDispatch && navLink(`/${encodedSlug}/dispatch`, "Dispatch")}
        {navLink(`/${encodedSlug}/map`, "Map")}
        {navLink(`/${encodedSlug}/work-orders`, "Work orders", woOpen)}
        {navLink(`/${encodedSlug}/service-requests`, "Service requests", srNew)}
        {navLink(`/${encodedSlug}/inspections`, "Inspections")}
        {navLink(`/${encodedSlug}/assets`, "Assets")}
      </nav>

      <p className="section-label mb-1.5 mt-4 px-3">Plan</p>
      <nav aria-label="Planning" className="flex flex-col gap-0">
        {(canPlan || isReadonly) && navLink(`/${encodedSlug}/planner`, "Planner")}
        {canPlan && navLink(`/${encodedSlug}/operators`, "Operators")}
        {canPlan && navLink(`/${encodedSlug}/planning`, "Day roster")}
        {navLink(`/${encodedSlug}/schedules`, "Schedules")}
        {canViewReports && navLink(`/${encodedSlug}/reports`, "Reports")}
      </nav>

      <p className="section-label mb-1.5 mt-4 px-3">You</p>
      <nav aria-label="Account" className="flex flex-col gap-0">
        {navLink(`/${encodedSlug}/profile`, "Profile")}
      </nav>

      {isAdmin && (
        <>
          <p className="section-label mb-1.5 mt-4 px-3">Admin</p>
          <nav aria-label="Admin" className="flex flex-col gap-0">
            {navLink(`/${encodedSlug}/admin`, "Settings")}
          </nav>
        </>
      )}
    </>
  );

  return (
    <div
      className={`${
        isMapWorkspace ? "h-dvh overflow-hidden" : "min-h-screen"
      } flex flex-col bg-slate-950 text-slate-100`}
    >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-slate-900 focus:px-3 focus:py-2 focus:text-sm focus:text-signal focus:ring-2 focus:ring-signal"
      >
        Skip to main content
      </a>
      {isDemo && tenant && (
        <DemoGuideStrip
          slug={tenant.slug}
          dismissed={demoDismissed}
          onDismiss={handleDismissDemo}
        />
      )}

      {/* Mobile / Field Mode top bar — always shown in Field Mode or below md breakpoint. */}
      <header
        className={`items-center justify-between gap-3 border-b border-slate-800 bg-slate-900 px-3 py-2 print:hidden ${
          fieldMode ? "flex" : "flex md:hidden"
        }`}
      >
        <button
          ref={hamburgerRef}
          type="button"
          onClick={() => setNavOpen(true)}
          aria-label="Open navigation"
          aria-expanded={navOpen}
          aria-controls={mobileNavId}
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded p-2 text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100"
        >
          <svg
            aria-hidden="true"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            className="h-5 w-5"
          >
            <line x1="3" y1="6" x2="21" y2="6" />
            <line x1="3" y1="12" x2="21" y2="12" />
            <line x1="3" y1="18" x2="21" y2="18" />
          </svg>
        </button>
        <Link to={`/${encodedSlug}/`} className="flex min-w-0 items-center gap-2">
          <Logo size={26} className="shrink-0" />
          <span className="truncate text-sm font-semibold text-slate-100">{tenant.name}</span>
        </Link>
        <div className="flex items-center gap-1">
          {isDemo && demoDismissed && (
            <button
              type="button"
              onClick={handleReopenDemo}
              aria-label="Reopen demo tour"
              className="inline-flex min-h-9 items-center gap-1 rounded border border-signal/40 bg-signal/10 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.18em] text-signal transition-colors hover:bg-signal/20"
            >
              <span>DEMO</span>
              <span aria-hidden="true" className="text-slate-500">
                ·
              </span>
              <span>Tour</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            aria-label="Open quick search"
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded p-2 text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100"
          >
            <svg
              aria-hidden="true"
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              className="h-5 w-5"
            >
              <circle cx="11" cy="11" r="7" />
              <line x1="20" y1="20" x2="16.65" y2="16.65" />
            </svg>
          </button>
        </div>
      </header>

      <div className="flex flex-1 min-h-0">
        {/* Desktop / Laptop sidebar — collapsed in iPad Field Mode in favour of the thumb-zone dock + drawer. */}
        <aside
          className={
            fieldMode
              ? "hidden"
              : "hidden w-52 shrink-0 flex-col border-r border-slate-800 bg-slate-900 p-4 md:flex xl:w-56"
          }
        >
          {sidebarBody}
        </aside>

        {/* Mobile / Field Mode drawer */}
        {navOpen && (
          <div
            id={mobileNavId}
            className={fieldMode ? "fixed inset-0 z-40" : "fixed inset-0 z-40 md:hidden"}
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
          >
            <div
              className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm"
              onClick={() => setNavOpen(false)}
              aria-hidden="true"
            />
            <aside
              ref={drawerRef}
              tabIndex={-1}
              className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col overflow-y-auto border-r border-slate-800 bg-slate-900 p-4 outline-none"
            >
              <button
                ref={closeDrawerBtnRef}
                type="button"
                onClick={() => setNavOpen(false)}
                aria-label="Close navigation"
                className="mb-2 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center self-end rounded p-2 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
              >
                <svg
                  aria-hidden="true"
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  className="h-5 w-5"
                >
                  <line x1="6" y1="6" x2="18" y2="18" />
                  <line x1="6" y1="18" x2="18" y2="6" />
                </svg>
              </button>
              {sidebarBody}
            </aside>
          </div>
        )}

        <main
          id="main-content"
          tabIndex={-1}
          className={`flex flex-1 min-h-0 flex-col ${
            isMapWorkspace ? "overflow-hidden" : "overflow-auto"
          } bg-slate-950 outline-none print:overflow-visible ${
            fieldMode ? "field-main-pad print:pb-0" : ""
          }`}
        >
          {showFieldChrome && (
            <>
              <ShiftHeaderBar
                canMutateProfile={canMutateField}
                canExportTimesheet={canExportTimesheet}
                onRequestGpsCheck={() => setGpsCheckNonce((n) => n + 1)}
                gpsLoading={gpsLoading}
              />
              <GpsDistrictBanner checkNonce={gpsCheckNonce} onLoadingChange={setGpsLoading} />
            </>
          )}
          <OfflineBanner onOpenConflicts={() => setConflictsOpen(true)} />
          <div className="relative flex flex-1 min-h-0 flex-col">
            <Outlet />
          </div>
        </main>
      </div>

      {fieldMode && (
        <nav
          aria-label="Field thumb-zone dock"
          className="field-thumb-dock fixed inset-x-0 bottom-0 z-30 border-t border-slate-800 bg-slate-900/95 backdrop-blur-sm"
        >
          <div className="grid grid-cols-5 gap-1 px-2 py-1.5">
            <NavLink
              to={`/${encodedSlug}/map`}
              className={({ isActive }) =>
                `field-target-lg flex min-h-[52px] flex-col items-center justify-center rounded border px-1 py-1.5 font-mono text-[11px] uppercase tracking-wider transition-colors ${
                  isActive
                    ? "border-signal/60 bg-signal/15 text-signal"
                    : "border-transparent text-slate-300 hover:bg-slate-800 hover:text-slate-100"
                }`
              }
            >
              <span>Map</span>
            </NavLink>
            <NavLink
              to={`/${encodedSlug}/work-orders`}
              className={({ isActive }) =>
                `field-target-lg flex min-h-[52px] flex-col items-center justify-center rounded border px-1 py-1.5 font-mono text-[11px] uppercase tracking-wider transition-colors ${
                  isActive
                    ? "border-signal/60 bg-signal/15 text-signal"
                    : "border-transparent text-slate-300 hover:bg-slate-800 hover:text-slate-100"
                }`
              }
            >
              <span>WOs</span>
              {woOpen !== null && woOpen > 0 && (
                <span className="text-[10px] tabular-nums text-signal">{woOpen}</span>
              )}
            </NavLink>
            <NavLink
              to={`/${encodedSlug}/service-requests`}
              className={({ isActive }) =>
                `field-target-lg flex min-h-[52px] flex-col items-center justify-center rounded border px-1 py-1.5 font-mono text-[11px] uppercase tracking-wider transition-colors ${
                  isActive
                    ? "border-signal/60 bg-signal/15 text-signal"
                    : "border-transparent text-slate-300 hover:bg-slate-800 hover:text-slate-100"
                }`
              }
            >
              <span>SRs</span>
              {srNew !== null && srNew > 0 && (
                <span className="text-[10px] tabular-nums text-amber-300">{srNew}</span>
              )}
            </NavLink>
            <NavLink
              to={`/${encodedSlug}/inspections`}
              className={({ isActive }) =>
                `field-target-lg flex min-h-[52px] flex-col items-center justify-center rounded border px-1 py-1.5 font-mono text-[11px] uppercase tracking-wider transition-colors ${
                  isActive
                    ? "border-signal/60 bg-signal/15 text-signal"
                    : "border-transparent text-slate-300 hover:bg-slate-800 hover:text-slate-100"
                }`
              }
            >
              <span>Inspect</span>
            </NavLink>
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="Open quick search from field dock"
              className="field-target-lg flex min-h-[52px] flex-col items-center justify-center rounded border border-transparent px-1 py-1.5 font-mono text-[11px] uppercase tracking-wider text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100"
            >
              <span>Search</span>
            </button>
          </div>
        </nav>
      )}

      {!fieldMode && !isMapWorkspace && (
        <AppFooter user={user} tenant={tenant} fieldMode={fieldMode} />
      )}

      {conflictsOpen && <ConflictDrawer onClose={() => setConflictsOpen(false)} />}
      <CommandPalette
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        encodedSlug={encodedSlug}
        isAdmin={isAdmin}
        canPlan={canPlan}
        canViewReports={canViewReports}
        canViewDispatch={canViewDispatch}
      />
    </div>
  );
}

/**
 * Tenant header at the top of the sidebar. Click → opens a small
 * dropdown with the tenant name (read-only — multi-tenant per user
 * isn't a feature today, so no actual switcher), a Settings link
 * (admin only), and Sign out.
 *
 * This replaces the previous plain-Link header that double-acted as
 * the home shortcut. Home moved into the Operations nav group below
 * so it's surfaced as an explicit option.
 */
function TenantMenu({
  tenant,
  slug,
  encodedSlug,
  isAdmin,
  signOut,
  signOutPending,
}: {
  tenant: { name: string; slug: string };
  slug: string;
  encodedSlug: string;
  isAdmin: boolean;
  signOut: () => void;
  signOutPending: boolean;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close on outside click + Escape; support ArrowUp/ArrowDown/Home/End navigation.
  useEffect(() => {
    if (!open) return;
    const items = () =>
      Array.from(
        menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [],
      );
    items()[0]?.focus();

    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      const list = items();
      if (list.length === 0) return;
      const idx = list.indexOf(document.activeElement as HTMLElement);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        list[(idx + 1) % list.length]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        list[(idx - 1 + list.length) % list.length]?.focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        list[0]?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        list[list.length - 1]?.focus();
      }
    }
    function onClick(e: MouseEvent) {
      const tgt = e.target as HTMLElement | null;
      if (!tgt?.closest?.("[data-tenant-menu]")) setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  return (
    <div className="relative" data-tenant-menu>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`flex w-full items-center gap-2.5 rounded border border-transparent px-2 py-2 text-left transition-colors ${
          open ? "border-slate-800 bg-slate-900" : "hover:bg-slate-900"
        }`}
        title={tenant.name}
      >
        <Logo size={28} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <span className="block line-clamp-1 break-words text-[13px] font-semibold leading-tight text-slate-100">
            {tenant.name}
          </span>
          <span className="block section-label-signal">/{slug}</span>
        </div>
        <svg
          aria-hidden
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`}
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded border border-slate-800 bg-slate-950"
        >
          <div className="border-b border-dashed border-slate-800 px-3 py-2">
            <p className="section-label">Tenant</p>
            <p className="text-[12px] text-slate-200 truncate">{tenant.name}</p>
          </div>
          {isAdmin && (
            <Link
              to={`/${encodedSlug}/admin`}
              role="menuitem"
              onClick={() => setOpen(false)}
              className="block px-3 py-1.5 text-[12px] text-slate-300 hover:bg-slate-900 hover:text-slate-100"
            >
              Settings
            </Link>
          )}
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              signOut();
            }}
            role="menuitem"
            disabled={signOutPending}
            className="block w-full px-3 py-1.5 text-left text-[12px] text-slate-300 hover:bg-slate-900 hover:text-rose-200 disabled:cursor-not-allowed disabled:text-slate-500"
          >
            {signOutPending ? "Signing out…" : "Sign out"}
          </button>
        </div>
      )}
    </div>
  );
}
