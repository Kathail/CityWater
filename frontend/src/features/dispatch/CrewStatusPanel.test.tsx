import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { DispatchCrew } from "../../lib/dispatchApi";
import { CrewStatusPanel } from "./CrewStatusPanel";

const SAMPLE_CREWS: DispatchCrew[] = [
  {
    id: 101,
    name: "Water Crew Alpha",
    lead_user_id: 7,
    lead_name: "Jordan Pike",
    is_active: true,
    dispatch_status: "available",
    equipment_kits: ["vac_truck", "valve_turner"],
    location: { type: "Point", coordinates: [-81.3305, 48.4758] },
    location_updated_at: "2026-12-15T17:00:00Z",
    active_work_order_id: null,
    active_wo_number: null,
    active_wo_title: null,
    member_count: 3,
    clocked_in_count: 3,
    vehicles: ["TRK-14", "VAC-02"],
    service_area_name: "Timmins Core",
  },
  {
    id: 102,
    name: "Sewer Jetting Unit",
    lead_user_id: 9,
    lead_name: "Sam Chen",
    is_active: true,
    dispatch_status: "on_site",
    equipment_kits: ["jetter", "cctv_van"],
    location: { type: "Point", coordinates: [-81.318, 48.482] },
    location_updated_at: "2026-12-15T17:10:00Z",
    active_work_order_id: 55,
    active_wo_number: "WO-2026-0042",
    active_wo_title: "Cedar St Sewer Backup",
    member_count: 2,
    clocked_in_count: 2,
    vehicles: ["JET-01"],
    service_area_name: "South Porcupine",
  },
];

describe("CrewStatusPanel", () => {
  it("renders crew cards with status pills, vehicles, member counts, and active WO links", () => {
    render(
      <MemoryRouter>
        <CrewStatusPanel
          crews={SAMPLE_CREWS}
          slug="timmins"
          canMutate={true}
          onUpdateCrew={vi.fn()}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("Water Crew Alpha")).toBeInTheDocument();
    expect(screen.getByText("Sewer Jetting Unit")).toBeInTheDocument();
    expect(screen.getByText("3/3 clocked in")).toBeInTheDocument();
    expect(screen.getByText("TRK-14")).toBeInTheDocument();
    expect(screen.getByText("VAC-02")).toBeInTheDocument();

    const woLink = screen.getByRole("link", { name: "WO-2026-0042" });
    expect(woLink).toHaveAttribute("href", "/timmins/work-orders/WO-2026-0042");
  });

  it("switches crew dispatch status in 1 tap", async () => {
    const user = userEvent.setup();
    const onUpdateCrew = vi.fn();

    render(
      <MemoryRouter>
        <CrewStatusPanel
          crews={SAMPLE_CREWS}
          slug="timmins"
          canMutate={true}
          onUpdateCrew={onUpdateCrew}
        />
      </MemoryRouter>,
    );

    const statusGroup = screen.getByRole("group", {
      name: "Dispatch status for Water Crew Alpha",
    });
    const enRouteBtn = within(statusGroup).getByRole("button", { name: "En Route" });
    await user.click(enRouteBtn);

    expect(onUpdateCrew).toHaveBeenCalledTimes(1);
    expect(onUpdateCrew).toHaveBeenCalledWith(101, { dispatch_status: "en_route" });
  });

  it("toggles equipment kits on and off", async () => {
    const user = userEvent.setup();
    const onUpdateCrew = vi.fn();

    render(
      <MemoryRouter>
        <CrewStatusPanel
          crews={SAMPLE_CREWS}
          slug="timmins"
          canMutate={true}
          onUpdateCrew={onUpdateCrew}
        />
      </MemoryRouter>,
    );

    const kitGroup = screen.getByRole("group", {
      name: "Equipment kits for Water Crew Alpha",
    });

    // Add hydrant_kit
    await user.click(within(kitGroup).getByRole("button", { name: /Hydrant Kit/i }));
    expect(onUpdateCrew).toHaveBeenLastCalledWith(101, {
      equipment_kits: ["vac_truck", "valve_turner", "hydrant_kit"],
    });

    // Remove vac_truck
    await user.click(within(kitGroup).getByRole("button", { name: /Vac Truck/i }));
    expect(onUpdateCrew).toHaveBeenLastCalledWith(101, {
      equipment_kits: ["valve_turner"],
    });
  });

  it("filters crews by dispatch status and calls onSelectCrew when Locate is clicked", async () => {
    const user = userEvent.setup();
    const onSelectCrew = vi.fn();

    render(
      <MemoryRouter>
        <CrewStatusPanel
          crews={SAMPLE_CREWS}
          slug="timmins"
          canMutate={true}
          onSelectCrew={onSelectCrew}
          onUpdateCrew={vi.fn()}
        />
      </MemoryRouter>,
    );

    const filterGroup = screen.getByRole("group", {
      name: "Filter crews by dispatch status",
    });
    await user.click(within(filterGroup).getByRole("button", { name: /On Site/i }));

    expect(screen.queryByText("Water Crew Alpha")).not.toBeInTheDocument();
    expect(screen.getByText("Sewer Jetting Unit")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Locate Sewer Jetting Unit on map" }));
    expect(onSelectCrew).toHaveBeenCalledWith(SAMPLE_CREWS[1]);
  });

  it("disables status and equipment toggles for read-only users", () => {
    render(
      <MemoryRouter>
        <CrewStatusPanel
          crews={SAMPLE_CREWS}
          slug="timmins"
          canMutate={false}
          onUpdateCrew={vi.fn()}
        />
      </MemoryRouter>,
    );

    const statusGroup = screen.getByRole("group", {
      name: "Dispatch status for Water Crew Alpha",
    });
    for (const btn of within(statusGroup).getAllByRole("button")) {
      expect(btn).toBeDisabled();
    }

    const kitGroup = screen.getByRole("group", {
      name: "Equipment kits for Water Crew Alpha",
    });
    for (const btn of within(kitGroup).getAllByRole("button")) {
      expect(btn).toBeDisabled();
    }
  });
});
