import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminAssetClassesPage } from "./AdminAssetClassesPage";

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: "/", element: <AdminAssetClassesPage /> }], {
    initialEntries: ["/"],
  });
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("AdminAssetClassesPage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("supports visual field customization and reset-to-default for a tenant class", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/v1/asset-classes") && (!init?.method || init.method === "GET")) {
        return new Response(
          JSON.stringify([
            {
              code: "WAT_HYD",
              domain: "water",
              name: "Fire Hydrant",
              geometry_type: "Point",
              attribute_schema: { type: "object", properties: {} },
              default_criticality: 3,
              icon: "hydrant",
              color: "#ef4444",
              is_active: true,
              is_customized: true,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/v1/asset-classes/WAT_HYD") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            code: "WAT_HYD",
            domain: "water",
            geometry_type: "Point",
            icon: "hydrant",
            ...body,
            is_customized: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/v1/asset-classes/WAT_HYD/override") && init?.method === "DELETE") {
        return new Response(
          JSON.stringify({
            code: "WAT_HYD",
            domain: "water",
            name: "Fire Hydrant",
            geometry_type: "Point",
            attribute_schema: { type: "object", properties: {} },
            default_criticality: 3,
            icon: "hydrant",
            color: "#ef4444",
            is_active: true,
            is_customized: false,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderPage();

    await waitFor(() => {
      expect(screen.getByText("Fire Hydrant")).toBeInTheDocument();
    });
    expect(screen.getByText("Customized")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Fire Hydrant/i }));
    await userEvent.click(screen.getByRole("button", { name: /\+ Add attribute field/i }));

    await userEvent.type(screen.getByLabelText("Field key 1"), "bonnet_color");
    await userEvent.type(screen.getByLabelText("Field choices 1"), "blue, green");
    await userEvent.click(screen.getByRole("button", { name: /Save customization/i }));

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([u, i]) => String(u).endsWith("/api/v1/asset-classes/WAT_HYD") && i?.method === "PATCH",
      );
      expect(patchCall).toBeTruthy();
      const sent = JSON.parse(String(patchCall![1]!.body));
      expect(sent.attribute_schema.properties.bonnet_color).toEqual({
        type: "string",
        enum: ["blue", "green"],
      });
    });

    // Reset to default triggers DELETE /override after confirmation
    await userEvent.click(screen.getByRole("button", { name: /^Reset to default$/i }));
    await userEvent.click(
      screen.getAllByRole("button", { name: /^Reset to default$/i }).slice(-1)[0],
    );
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, i]) =>
            String(u).endsWith("/api/v1/asset-classes/WAT_HYD/override") && i?.method === "DELETE",
        ),
      ).toBe(true);
    });
  });
});
