import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { RowActions } from "./RowActions";

function renderActions(onEdit = vi.fn(), onDelete = vi.fn()) {
  return render(
    <MemoryRouter>
      <div data-testid="table-container" className="overflow-hidden">
        <RowActions label="Asset HYD-001 actions">
          <RowActions.Link to="/demo/assets/HYD-001">View</RowActions.Link>
          <RowActions.Action onClick={onEdit}>Edit</RowActions.Action>
          <RowActions.Separator />
          <RowActions.Action onClick={onDelete} destructive>
            Delete
          </RowActions.Action>
        </RowActions>
      </div>
    </MemoryRouter>,
  );
}

describe("RowActions", () => {
  it("portals the dropdown menu to document.body with fixed positioning", async () => {
    const user = userEvent.setup();
    renderActions();

    const trigger = screen.getByRole("button", { name: "Asset HYD-001 actions" });
    expect(trigger.className).toContain("field-target");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(screen.queryByRole("menu")).toBeNull();

    await user.click(trigger);

    const menu = screen.getByRole("menu");
    const container = screen.getByTestId("table-container");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(menu.parentElement).toBe(document.body);
    expect(container.contains(menu)).toBe(false);
    expect(menu.style.position).toBe("fixed");
    expect(screen.getByRole("menuitem", { name: "View" }).className).toContain("field-target");
    expect(screen.getByRole("menuitem", { name: "Edit" }).className).toContain("field-target");
  });

  it("supports keyboard navigation (ArrowDown, ArrowUp, Home, End) and Escape focus return", async () => {
    const user = userEvent.setup();
    renderActions();

    const trigger = screen.getByRole("button", { name: "Asset HYD-001 actions" });
    await user.click(trigger);

    const viewItem = screen.getByRole("menuitem", { name: "View" });
    const editItem = screen.getByRole("menuitem", { name: "Edit" });
    const deleteItem = screen.getByRole("menuitem", { name: "Delete" });

    // First item receives focus on open
    expect(viewItem).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    expect(editItem).toHaveFocus();

    await user.keyboard("{End}");
    expect(deleteItem).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    expect(viewItem).toHaveFocus();

    await user.keyboard("{ArrowUp}");
    expect(deleteItem).toHaveFocus();

    await user.keyboard("{Home}");
    expect(viewItem).toHaveFocus();

    // Escape closes menu and restores focus to trigger
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("invokes action callback and closes menu on click", async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    renderActions(onEdit);

    await user.click(screen.getByRole("button", { name: "Asset HYD-001 actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));

    expect(onEdit).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes on window scroll and resize", async () => {
    const user = userEvent.setup();
    renderActions();

    const trigger = screen.getByRole("button", { name: "Asset HYD-001 actions" });
    await user.click(trigger);
    expect(screen.getByRole("menu")).toBeInTheDocument();

    fireEvent.scroll(window);
    expect(screen.queryByRole("menu")).toBeNull();

    await user.click(trigger);
    expect(screen.getByRole("menu")).toBeInTheDocument();

    fireEvent.resize(window);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("flips upward when opened near the bottom of the viewport", async () => {
    const user = userEvent.setup();
    const origInnerHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 600 });

    try {
      renderActions();
      const trigger = screen.getByRole("button", { name: "Asset HYD-001 actions" });
      vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
        top: 560,
        bottom: 588,
        left: 300,
        right: 330,
        width: 30,
        height: 28,
        x: 300,
        y: 560,
        toJSON: () => ({}),
      });

      await user.click(trigger);
      const menu = screen.getByRole("menu");
      const topPx = Number.parseFloat(menu.style.top);
      // Positioned above trigger.top (560)
      expect(topPx).toBeLessThan(560);
    } finally {
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: origInnerHeight,
      });
    }
  });
});
