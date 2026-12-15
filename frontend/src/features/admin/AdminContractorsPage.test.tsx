import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminContractorsPage } from "./AdminContractorsPage";

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AdminContractorsPage />
    </QueryClientProvider>,
  );
}

const SAMPLE_CONTRACTOR = {
  id: 42,
  name: "Northern Paving Ltd.",
  trade: "paving",
  contact_name: "Sam Foreman",
  phone: "705-555-0140",
  email: "dispatch@northernpaving.ca",
  active_po_number: "PO-2026-0412",
  contract_ref: "RFP-2026-PAVING",
  notes: "Spring asphalt & curb restoration",
  is_active: true,
  created_at: "2026-05-01T10:00:00Z",
  updated_at: "2026-05-01T10:00:00Z",
};

describe("AdminContractorsPage", () => {
  let fetchMock: ReturnType<
    typeof vi.fn<[url: string | URL | Request, init?: RequestInit], Promise<Response>>
  >;

  beforeEach(() => {
    fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = typeof url === "string" ? url : (url as Request).url;
      if (u.startsWith("/api/v1/auth/me")) {
        return new Response(
          JSON.stringify({
            user: { id: 1, roles: [{ code: "admin", name: "Admin" }] },
            tenant: { slug: "timmins", name: "City of Timmins" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.startsWith("/api/v1/contractors") && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ items: [SAMPLE_CONTRACTOR], total: 1 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u === "/api/v1/contractors" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            ...SAMPLE_CONTRACTOR,
            id: 43,
            name: body.name,
            trade: body.trade,
            active_po_number: body.active_po_number ?? null,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u === "/api/v1/contractors/42" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ ...SAMPLE_CONTRACTOR, ...body }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u === "/api/v1/contractors/42" && init?.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists contractors, creates a new contractor, and deactivates/deletes", async () => {
    const user = userEvent.setup();
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("Northern Paving Ltd.")).toBeInTheDocument();
    });
    expect(screen.getByText("PO-2026-0412")).toBeInTheDocument();
    expect(screen.getByText("Sam Foreman")).toBeInTheDocument();

    // Create new contractor
    await user.click(screen.getByRole("button", { name: /\+ add contractor/i }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/company name/i), "Timmins Hydrovac Inc.");
    await user.selectOptions(within(dialog).getByLabelText(/^trade$/i), "hydrovac");
    await user.type(within(dialog).getByLabelText(/active po number/i), "PO-2026-0888");
    await user.click(within(dialog).getByRole("button", { name: /^add contractor$/i }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    const postCall = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/v1/contractors" && init?.method === "POST",
    );
    expect(postCall).toBeDefined();
    expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
      name: "Timmins Hydrovac Inc.",
      trade: "hydrovac",
      active_po_number: "PO-2026-0888",
    });

    // Deactivate contractor
    await user.click(screen.getByRole("button", { name: /^deactivate$/i }));
    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u) === "/api/v1/contractors/42" && init?.method === "PATCH",
      );
      expect(patchCall).toBeDefined();
      expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({ is_active: false });
    });

    // Delete contractor via confirmation modal
    await user.click(screen.getByRole("button", { name: /^delete$/i }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /remove contractor/i }));
    await waitFor(() => {
      const delCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u) === "/api/v1/contractors/42" && init?.method === "DELETE",
      );
      expect(delCall).toBeDefined();
    });
  });

  it("hides mutating controls for readonly users", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        const u = typeof url === "string" ? url : (url as Request).url;
        if (u.startsWith("/api/v1/auth/me")) {
          return new Response(
            JSON.stringify({
              user: { id: 9, roles: [{ code: "readonly", name: "Read-only" }] },
              tenant: { slug: "timmins", name: "City of Timmins" },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ items: [SAMPLE_CONTRACTOR], total: 1 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Northern Paving Ltd.")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /\+ add contractor/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^delete$/i })).not.toBeInTheDocument();
  });
});
