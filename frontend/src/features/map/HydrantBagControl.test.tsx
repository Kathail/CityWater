import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastHost } from "../../components/Toast";
import { clearToasts } from "../../lib/toast";
import { HydrantBagControl } from "./HydrantBagControl";

describe("HydrantBagControl", () => {
  beforeEach(() => {
    clearToasts();
  });

  afterEach(() => {
    clearToasts();
    vi.unstubAllGlobals();
  });

  it("bags hydrant out of service in 1 tap with Fire Dept timestamp and Undo toast", async () => {
    const user = userEvent.setup();
    const calls: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : (input as Request).url;
        calls.push(url);
        if (url === "/api/v1/assets/WAT-HYD-015/bag") {
          return new Response(
            JSON.stringify({
              asset_uid: "WAT-HYD-015",
              class_code: "WAT_HYD",
              status: "out_of_service",
              bagged: true,
              bag_status: {
                bagged: true,
                reason: "Out of service",
                fire_dept_notified: true,
                fire_dept_notified_at: "2026-12-15T16:10:00Z",
              },
              attrs: { bagged: true },
              tie_notes: null,
              updated_at: "2026-12-15T16:10:00Z",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url === "/api/v1/assets/WAT-HYD-015/unbag") {
          return new Response(
            JSON.stringify({
              asset_uid: "WAT-HYD-015",
              class_code: "WAT_HYD",
              status: "active",
              bagged: false,
              bag_status: {
                bagged: false,
                fire_dept_return_notified_at: "2026-12-15T16:11:00Z",
              },
              attrs: { bagged: false },
              tie_notes: null,
              updated_at: "2026-12-15T16:11:00Z",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    );

    const onUpdated = vi.fn();
    const qc = new QueryClient();

    render(
      <QueryClientProvider client={qc}>
        <HydrantBagControl assetUid="WAT-HYD-015" bagged={false} canEdit onUpdated={onUpdated} />
        <ToastHost />
      </QueryClientProvider>,
    );

    expect(screen.getByText("In Service")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /bag out of service/i }));

    await waitFor(() => {
      expect(onUpdated).toHaveBeenCalledTimes(1);
    });
    expect(calls).toContain("/api/v1/assets/WAT-HYD-015/bag");
    expect(screen.getByText(/bagged out of service/i)).toBeInTheDocument();

    // Clicking Undo unbags immediately
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => {
      expect(calls).toContain("/api/v1/assets/WAT-HYD-015/unbag");
    });
  });
});
