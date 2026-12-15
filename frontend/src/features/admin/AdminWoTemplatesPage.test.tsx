import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminWoTemplatesPage } from "./AdminWoTemplatesPage";

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AdminWoTemplatesPage />
    </QueryClientProvider>,
  );
}

describe("AdminWoTemplatesPage", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const u = typeof url === "string" ? url : (url as Request).url;
        if (u === "/api/v1/wo-templates" && (!init?.method || init.method === "GET")) {
          return new Response(
            JSON.stringify([
              {
                id: 5,
                name: "Hydrant Flush SOP",
                category: "flushing",
                default_priority: "normal",
                applies_to_classes: ["WAT_HYD"],
                task_template: [{ title: "Open hydrant slowly", sequence: 1 }],
                instructions: "Check residual chlorine.",
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u === "/api/v1/asset-classes") {
          return new Response(
            JSON.stringify([
              {
                code: "WAT_HYD",
                domain: "water",
                name: "Hydrant",
                geometry_type: "POINT",
                attribute_schema: {},
                default_criticality: 3,
                icon: null,
                color: null,
                is_active: true,
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u === "/api/v1/wo-templates" && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              id: 6,
              name: "Valve Turn",
              category: "flushing",
              default_priority: "normal",
              applies_to_classes: [],
              task_template: [{ title: "Count turns", sequence: 1 }],
              instructions: null,
            }),
            { status: 201, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u === "/api/v1/wo-templates/5" && init?.method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        return new Response("not found", { status: 404 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders templates, creates a new blueprint, and confirms delete", async () => {
    const user = userEvent.setup();
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("Hydrant Flush SOP")).toBeInTheDocument();
    });
    expect(screen.getByText("1 step")).toBeInTheDocument();

    // Create template
    await user.click(screen.getByRole("button", { name: /\+ create template/i }));
    await user.type(screen.getByLabelText(/template name/i), "Valve Turn");
    await user.type(screen.getByLabelText(/task 1 title/i), "Count turns");
    await user.click(screen.getByRole("button", { name: /^create template$/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // Delete via confirm dialog
    await user.click(screen.getByRole("button", { name: /^delete$/i }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^delete template$/i }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });
  });
});
