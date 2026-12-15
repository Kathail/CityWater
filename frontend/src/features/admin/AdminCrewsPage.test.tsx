import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminCrewsPage } from "./AdminCrewsPage";

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AdminCrewsPage />
    </QueryClientProvider>,
  );
}

describe("AdminCrewsPage", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const u = typeof url === "string" ? url : (url as Request).url;
        if (u.startsWith("/api/v1/crews") && (!init?.method || init.method === "GET")) {
          return new Response(
            JSON.stringify([
              {
                id: 10,
                name: "Water Distribution A",
                lead_user_id: 1,
                lead_user_name: "Alex Lead",
                is_active: true,
                members: [
                  {
                    id: 2,
                    user_uid: "USR-2",
                    full_name: "Taylor Tech",
                    email: "taylor@acme.io",
                    employee_number: "1042",
                    is_active: true,
                  },
                ],
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u.startsWith("/api/v1/users")) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 1,
                  user_uid: "USR-1",
                  email: "alex@acme.io",
                  full_name: "Alex Lead",
                  phone: null,
                  employee_number: "1001",
                  title: "Lead",
                  default_area_id: null,
                  notify_on_assignment: true,
                  is_active: true,
                  last_login_at: null,
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                  roles: [{ code: "supervisor", name: "Supervisor" }],
                },
                {
                  id: 2,
                  user_uid: "USR-2",
                  email: "taylor@acme.io",
                  full_name: "Taylor Tech",
                  phone: null,
                  employee_number: "1042",
                  title: "Operator",
                  default_area_id: null,
                  notify_on_assignment: true,
                  is_active: true,
                  last_login_at: null,
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                  roles: [{ code: "tech", name: "Field tech" }],
                },
              ],
              page: 1,
              page_size: 200,
              total: 2,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u === "/api/v1/crews" && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              id: 11,
              name: "Sewer Jetting",
              lead_user_id: null,
              lead_user_name: null,
              is_active: true,
              members: [],
            }),
            { status: 201, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u === "/api/v1/crews/10/members" && init?.method === "PUT") {
          return new Response(
            JSON.stringify({
              id: 10,
              name: "Water Distribution A",
              lead_user_id: 1,
              lead_user_name: "Alex Lead",
              is_active: true,
              members: [],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists crews with lead and members and opens create/roster modals", async () => {
    const user = userEvent.setup();
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("Water Distribution A")).toBeInTheDocument();
    });
    expect(screen.getByText("Alex Lead")).toBeInTheDocument();
    expect(screen.getByText(/Taylor Tech/)).toBeInTheDocument();

    // Create crew
    await user.click(screen.getByRole("button", { name: /\+ create crew/i }));
    await user.type(screen.getByLabelText(/crew name/i), "Sewer Jetting");
    await user.click(screen.getByRole("button", { name: /^create crew$/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // Manage members
    await user.click(screen.getByRole("button", { name: /members \(1\)/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /save roster/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });
});
