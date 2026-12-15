import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FieldModeProvider } from "./FieldModeContext";
import { ShiftHeaderBar } from "./ShiftHeaderBar";

const BASE_PROFILE = {
  user_uid: "u-op-1",
  full_name: "Marc Tremblay",
  employee_number: "1042",
  assigned_vehicle: "TRK-412",
  home_crew_id: 2,
  home_crew_name: "Water Distribution A",
  default_labor_code: "WATER-OP",
  shift_pattern: "day",
  spare_vehicle: null,
  spare_vehicle_date: null,
  active_vehicle: "TRK-412",
  using_spare_vehicle: false,
};

function renderBar(props?: Partial<Parameters<typeof ShiftHeaderBar>[0]>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <FieldModeProvider tenantSlug="timmins" userId={1}>
        <ShiftHeaderBar {...props} />
      </FieldModeProvider>
    </QueryClientProvider>,
  );
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe("ShiftHeaderBar", () => {
  beforeEach(() => {
    Object.defineProperty(window, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    document.documentElement.removeAttribute("data-field-mode");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage?.clear?.();
    document.documentElement.removeAttribute("data-field-mode");
  });

  it("displays active truck and swaps to a spare truck via modal", async () => {
    const updatedProfile = {
      ...BASE_PROFILE,
      spare_vehicle: "SPARE-01",
      spare_vehicle_date: "2026-12-15",
      active_vehicle: "SPARE-01",
      using_spare_vehicle: true,
    };

    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/field/me/profile" && (!init?.method || init.method === "GET")) {
        return Promise.resolve(
          new Response(JSON.stringify(BASE_PROFILE), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url === "/api/v1/field/me/profile" && init?.method === "PATCH") {
        return Promise.resolve(
          new Response(JSON.stringify(updatedProfile), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    renderBar();

    await waitFor(() => {
      expect(screen.getByText("TRK-412")).toBeInTheDocument();
    });
    expect(screen.getByText(/TAP TO SWAP/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Active truck TRK-412/i }));
    expect(screen.getByRole("dialog", { name: "Swap Spare Truck" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "SPARE-01" }));
    await user.click(screen.getByRole("button", { name: "Activate Spare Truck" }));

    await waitFor(() => {
      expect(screen.getByText("SPARE SPARE-01")).toBeInTheDocument();
    });

    const patchCall = fetchMock.mock.calls.find(
      ([u, init]) => u === "/api/v1/field/me/profile" && init?.method === "PATCH",
    );
    expect(patchCall).toBeDefined();
    expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({ spare_vehicle: "SPARE-01" });
  });

  it("toggles Field Mode and triggers shift timesheet CSV/PDF export", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/v1/field/me/profile") {
        return Promise.resolve(
          new Response(JSON.stringify(BASE_PROFILE), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url.startsWith("/api/v1/reports/shift-timesheet")) {
        return Promise.resolve(
          new Response("Date,Operator,Hours\n2026-12-15,Marc,8.0\n", {
            status: 200,
            headers: {
              "Content-Type": "text/csv",
              "Content-Disposition": 'attachment; filename="shift-timesheet-2026-12-15.csv"',
            },
          }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const createObjectUrl = vi.fn(() => "blob:mock-timesheet");
    const revokeObjectUrl = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: createObjectUrl,
      revokeObjectURL: revokeObjectUrl,
    });

    const user = userEvent.setup();
    renderBar();

    await waitFor(() => {
      expect(screen.getByText("TRK-412")).toBeInTheDocument();
    });

    const toggleBtn = screen.getByRole("button", { name: /Enable iPad Field Mode/i });
    await user.click(toggleBtn);
    expect(document.documentElement.getAttribute("data-field-mode")).toBe("true");
    expect(screen.getByRole("button", { name: /Disable iPad Field Mode/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(screen.getByRole("button", { name: /End Shift & Export Timesheet/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u]) =>
            typeof u === "string" &&
            u.startsWith("/api/v1/reports/shift-timesheet?") &&
            u.includes("format=csv") &&
            u.includes("user_uid=u-op-1"),
        ),
      ).toBe(true);
    });
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:mock-timesheet");
  });
});
