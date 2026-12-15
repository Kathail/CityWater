import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Modal } from "./Modal";

const originalOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");

function mockVisibleOffsetParent() {
  Object.defineProperty(HTMLElement.prototype, "offsetParent", {
    configurable: true,
    get() {
      return document.body;
    },
  });
}

afterEach(() => {
  if (originalOffsetParent) {
    Object.defineProperty(HTMLElement.prototype, "offsetParent", originalOffsetParent);
  } else {
    // @ts-expect-error cleanup test-only property override
    delete HTMLElement.prototype.offsetParent;
  }
});

describe("Modal", () => {
  it("renders nothing when closed and dialog semantics when open", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal open={false} onClose={onClose} title="Edit hydrant">
        <p>Body</p>
      </Modal>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    rerender(
      <Modal open={true} onClose={onClose} title="Edit hydrant" eyebrow="Assets">
        <p>Body</p>
      </Modal>,
    );
    const dialog = screen.getByRole("dialog", { name: "Edit hydrant" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog.className).toContain("max-h-[90dvh]");
    expect(screen.getByText("Assets")).toBeInTheDocument();
  });

  it("traps Tab and Shift+Tab inside focusable dialog controls", async () => {
    mockVisibleOffsetParent();
    const user = userEvent.setup();
    render(
      <Modal open={true} onClose={vi.fn()} title="Trap test">
        <button type="button" data-autofocus>
          First action
        </button>
        <button type="button">Second action</button>
      </Modal>,
    );

    const closeBtn = screen.getByRole("button", { name: "Close Trap test" });
    const firstBtn = screen.getByRole("button", { name: "First action" });
    const secondBtn = screen.getByRole("button", { name: "Second action" });

    // [data-autofocus] gets initial focus
    expect(firstBtn).toHaveFocus();

    // Tab forward: First -> Second -> wraps to Close (first focusable in DOM order)
    await user.tab();
    expect(secondBtn).toHaveFocus();

    await user.tab();
    expect(closeBtn).toHaveFocus();

    // Shift+Tab from first focusable wraps to last
    await user.tab({ shift: true });
    expect(secondBtn).toHaveFocus();
  });

  it("closes on Escape when dismissible and ignores Escape when not dismissible", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal open={true} onClose={onClose} title="Settings" dismissible={false}>
        <button type="button">Save</button>
      </Modal>,
    );

    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <Modal open={true} onClose={onClose} title="Settings" dismissible={true}>
        <button type="button">Save</button>
      </Modal>,
    );

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("preserves focus restoration when dismissible toggles during an in-flight submit", async () => {
    const user = userEvent.setup();

    function Harness() {
      const [open, setOpen] = useState(false);
      const [submitting, setSubmitting] = useState(false);

      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            Open dialog
          </button>
          <Modal
            open={open}
            onClose={() => setOpen(false)}
            title="Confirm action"
            dismissible={!submitting}
          >
            <input aria-label="Notes" data-autofocus />
            <button type="button" onClick={() => setSubmitting(true)}>
              Start submit
            </button>
            <button
              type="button"
              onClick={() => {
                setSubmitting(false);
                setOpen(false);
              }}
            >
              Finish submit
            </button>
          </Modal>
        </div>
      );
    }

    render(<Harness />);

    const trigger = screen.getByRole("button", { name: "Open dialog" });
    await user.click(trigger);
    expect(screen.getByRole("dialog", { name: "Confirm action" })).toBeInTheDocument();
    expect(screen.getByLabelText("Notes")).toHaveFocus();

    // Toggling dismissible to false must NOT overwrite previousFocusRef or reset focus
    const startBtn = screen.getByRole("button", { name: "Start submit" });
    await user.click(startBtn);
    expect(startBtn).toHaveFocus();

    // Escape should be ignored while submitting (dismissible=false)
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Confirm action" })).toBeInTheDocument();

    // Finishing submit closes the modal and restores focus to the original trigger
    await user.click(screen.getByRole("button", { name: "Finish submit" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("portals to document.body with print isolation markers and cleans up after nested modals close", () => {
    const { rerender, unmount } = render(
      <>
        <Modal open={true} onClose={vi.fn()} title="Primary modal">
          <p>Sheet content</p>
        </Modal>
        <Modal open={true} onClose={vi.fn()} title="Nested modal">
          <p>Confirm</p>
        </Modal>
      </>,
    );

    expect(document.body.getAttribute("data-print-modal")).toBe("true");
    const roots = document.body.querySelectorAll('[data-cw-modal-root="true"]');
    expect(roots).toHaveLength(2);
    expect(roots[0].parentElement).toBe(document.body);

    // Closing one modal keeps data-print-modal active while the other remains open
    rerender(
      <>
        <Modal open={true} onClose={vi.fn()} title="Primary modal">
          <p>Sheet content</p>
        </Modal>
        <Modal open={false} onClose={vi.fn()} title="Nested modal">
          <p>Confirm</p>
        </Modal>
      </>,
    );
    expect(document.body.getAttribute("data-print-modal")).toBe("true");

    // Closing the final modal removes data-print-modal
    unmount();
    expect(document.body.hasAttribute("data-print-modal")).toBe(false);
  });
});
