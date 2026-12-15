import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminTaskDefinitionDetailPage } from "./AdminTaskDefinitionDetailPage";

function renderBuilder(path = "/acme/admin/task-definitions/water.flush?version=2") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [{ path: "/:slug/admin/task-definitions/:code", element: <AdminTaskDefinitionDetailPage /> }],
    { initialEntries: [path] },
  );
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const DRAFT_TD = {
  id: 42,
  code: "water.flush",
  version: 2,
  status: "draft",
  title: "Hydrant Flush",
  summary: "Flush main dead-end",
  produces: "work_order",
  default_category: "flushing",
  default_priority: "normal",
  default_domain: "water",
  applies_to_classes: ["WAT_HYD"],
  triggers: [],
  prefill: {},
  form: [
    {
      id: "chlorine_mg_l",
      type: "number",
      label: "Chlorine residual",
      unit: "mg/L",
      required_for_complete: true,
    },
  ],
  canned_comments: ["Flushed clear."],
  smart_comments: [],
  procedure: {
    ppe: ["High-vis vest"],
    preconditions: [],
    steps: [{ n: 1, title: "Open hydrant slowly" }],
  },
  completion: {},
  spawns: [],
  clocks: [],
  lang: "en",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

describe("AdminTaskDefinitionDetailPage (Visual Builder)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("adds fields, previews live, saves draft, and activates version", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (
        url.includes("/api/v1/task-definitions/water.flush") &&
        (!init?.method || init.method === "GET")
      ) {
        return new Response(JSON.stringify(DRAFT_TD), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/task-definitions/42") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ ...DRAFT_TD, ...body }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/task-definitions/42/activate") && init?.method === "POST") {
        return new Response(JSON.stringify({ ...DRAFT_TD, status: "active" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderBuilder();

    await waitFor(() => {
      expect(screen.getByText("Hydrant Flush")).toBeInTheDocument();
    });

    // Add a new form field in the visual builder
    await userEvent.click(screen.getByRole("button", { name: /\+ Add field/i }));
    expect(screen.getByText(/Form Fields \(2\)/i)).toBeInTheDocument();

    // Switch to Live Preview tab and see both fields rendered interactively
    await userEvent.click(screen.getByRole("button", { name: /Live Preview/i }));
    expect(screen.getByText(/Interactive Form Preview/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Chlorine residual/i)).toBeInTheDocument();

    // Switch back and save draft
    await userEvent.click(screen.getByRole("button", { name: /Visual Builder/i }));
    await userEvent.click(screen.getByRole("button", { name: /Save draft/i }));

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([u, i]) => String(u).endsWith("/api/v1/task-definitions/42") && i?.method === "PATCH",
      );
      expect(patchCall).toBeTruthy();
      const body = JSON.parse(String(patchCall![1]!.body));
      expect(body.form).toHaveLength(2);
    });

    // Activate draft with confirmation
    await userEvent.click(screen.getByRole("button", { name: /Activate v2/i }));
    await userEvent.click(screen.getByRole("button", { name: /^Activate$/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, i]) =>
            String(u).endsWith("/api/v1/task-definitions/42/activate") && i?.method === "POST",
        ),
      ).toBe(true);
    });
  });
});
