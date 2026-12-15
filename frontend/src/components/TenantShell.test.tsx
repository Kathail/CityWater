import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { TenantShell } from "./TenantShell";

function renderShell(initialPath = "/acme/") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/:slug" element={<TenantShell />}>
            <Route index element={<div data-testid="home">home content</div>} />
            <Route path="map" element={<div data-testid="map">map content</div>} />
            <Route path="planner" element={<div data-testid="planner">planner content</div>} />
            <Route path="admin" element={<div data-testid="admin">admin content</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("TenantShell", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            user: {
              id: 1,
              user_uid: "u1",
              email: "a@acme.io",
              full_name: "Alice Admin",
              phone: null,
              is_active: true,
              last_login_at: null,
              created_at: "",
              updated_at: "",
              roles: [{ code: "admin", name: "Administrator" }],
            },
            tenant: {
              id: 1,
              name: "Acme Water",
              slug: "acme",
              settings: {},
              created_at: "",
              updated_at: "",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders the tenant header, nav, and outlet content", async () => {
    renderShell();
    // The tenant name renders in two places (mobile top bar + desktop
    // sidebar) — both are in the DOM under jsdom since media queries
    // don't gate the markup. Asserting >= 1 covers both.
    await waitFor(() => {
      expect(screen.getAllByText("Acme Water").length).toBeGreaterThan(0);
    });
    expect(screen.getByText(/Assets/)).toBeInTheDocument();
    expect(screen.getByText(/Home/)).toBeInTheDocument();
    expect(screen.getByText(/Dispatch/)).toBeInTheDocument();
    expect(screen.getByText(/Reports/)).toBeInTheDocument();
    expect(screen.getByTestId("home")).toBeInTheDocument();
    expect(screen.getByText("Alice Admin")).toBeInTheDocument();
  });

  it("hides Reports nav item from tech and intake roles", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            user: {
              id: 2,
              user_uid: "u2",
              email: "tech@acme.io",
              full_name: "Terry Tech",
              phone: null,
              is_active: true,
              last_login_at: null,
              created_at: "",
              updated_at: "",
              roles: [{ code: "tech", name: "Field Technician" }],
            },
            tenant: {
              id: 1,
              name: "Acme Water",
              slug: "acme",
              settings: {},
              created_at: "",
              updated_at: "",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    renderShell();
    await waitFor(() => {
      expect(screen.getByText("Terry Tech")).toBeInTheDocument();
    });
    expect(screen.queryByText(/^Reports$/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Planner$/)).not.toBeInTheDocument();
  });

  it("renders ShiftHeaderBar and opens the bottom thumb-zone dock when Field Mode is toggled", async () => {
    const store = new Map<string, string>();
    Object.defineProperty(window, "localStorage", {
      value: {
        get length() {
          return store.size;
        },
        clear: () => store.clear(),
        getItem: (k: string) => store.get(k) ?? null,
        key: (i: number) => Array.from(store.keys())[i] ?? null,
        removeItem: (k: string) => store.delete(k),
        setItem: (k: string, v: string) => store.set(k, String(v)),
      },
      configurable: true,
      writable: true,
    });
    document.documentElement.removeAttribute("data-field-mode");
    const user = userEvent.setup();

    renderShell();
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "Shift operations bar" })).toBeInTheDocument();
    });

    expect(
      screen.queryByRole("navigation", { name: "Field thumb-zone dock" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Enable iPad Field Mode/i }));

    expect(document.documentElement.getAttribute("data-field-mode")).toBe("true");
    expect(screen.getByRole("navigation", { name: "Field thumb-zone dock" })).toBeInTheDocument();

    store.clear();
    document.documentElement.removeAttribute("data-field-mode");
  });

  it("omits ShiftHeaderBar on back-office routes", async () => {
    renderShell("/acme/planner");
    await waitFor(() => {
      expect(screen.getByTestId("planner")).toBeInTheDocument();
    });
    expect(screen.queryByRole("region", { name: "Shift operations bar" })).not.toBeInTheDocument();
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();
  });

  it("hides AppFooter on /map while keeping ShiftHeaderBar", async () => {
    renderShell("/acme/map");
    await waitFor(() => {
      expect(screen.getByTestId("map")).toBeInTheDocument();
    });
    expect(screen.getByRole("region", { name: "Shift operations bar" })).toBeInTheDocument();
    expect(screen.queryByRole("contentinfo")).not.toBeInTheDocument();
  });

  it("shows DEMO Tour pill when demo tour is dismissed and reopens it on click", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            user: {
              id: 1,
              user_uid: "u1",
              email: "a@demo.io",
              full_name: "Demo Admin",
              phone: null,
              is_active: true,
              last_login_at: null,
              created_at: "",
              updated_at: "",
              roles: [{ code: "admin", name: "Administrator" }],
            },
            tenant: {
              id: 1,
              name: "City of Timmins (Demo)",
              slug: "demo",
              settings: {},
              created_at: "",
              updated_at: "",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const user = userEvent.setup();
    renderShell("/demo/");
    await waitFor(() => {
      expect(screen.getByRole("region", { name: "Guided demo workflows" })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /Dismiss guided tour/i }));
    expect(screen.queryByRole("region", { name: "Guided demo workflows" })).not.toBeInTheDocument();

    const reopenButtons = screen.getAllByRole("button", { name: /Reopen demo tour/i });
    expect(reopenButtons.length).toBeGreaterThan(0);

    await user.click(reopenButtons[0]);
    expect(screen.getByRole("region", { name: "Guided demo workflows" })).toBeInTheDocument();
    window.sessionStorage.clear();
  });
});
