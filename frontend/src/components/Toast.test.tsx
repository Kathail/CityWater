import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearToasts, REVERSIBLE_TOAST_TTL_MS, showToast } from "../lib/toast";
import { ToastHost } from "./Toast";

describe("ToastHost & toast store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearToasts();
  });

  afterEach(() => {
    clearToasts();
    vi.useRealTimers();
  });

  it("renders an Undo action button and auto-dismisses after 8 seconds by default for reversible actions", () => {
    const onUndo = vi.fn();
    render(<ToastHost />);

    act(() => {
      showToast({
        tone: "warning",
        message: "HYD-001 bagged out of service.",
        action: { label: "Undo", onClick: onUndo },
      });
    });

    expect(screen.getByText("HYD-001 bagged out of service.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();

    // Still visible after 4s (standard toast TTL) and 7.9s
    act(() => {
      vi.advanceTimersByTime(REVERSIBLE_TOAST_TTL_MS - 100);
    });
    expect(screen.getByText("HYD-001 bagged out of service.")).toBeInTheDocument();

    // Dismissed once 8 seconds elapse
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.queryByText("HYD-001 bagged out of service.")).not.toBeInTheDocument();
    expect(onUndo).not.toHaveBeenCalled();
  });

  it("invokes the action callback and dismisses immediately when clicked", () => {
    const onUndo = vi.fn();
    render(<ToastHost />);

    act(() => {
      showToast({
        tone: "success",
        message: "Saved tie notes.",
        action: { label: "Undo", onClick: onUndo },
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Saved tie notes.")).not.toBeInTheDocument();
  });

  it("keeps backwards compatibility with the legacy undo prop", () => {
    const undo = vi.fn();
    render(<ToastHost />);

    act(() => {
      showToast({ message: "Closed SR-001", undo });
    });

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it("applies field-mode dock offset hook and field-target classes to Undo and Dismiss controls", () => {
    const { unmount } = render(<ToastHost />);

    act(() => {
      showToast({
        message: "Valve closed.",
        action: { label: "Undo", onClick: vi.fn() },
      });
    });

    expect(screen.getByRole("status").className).toContain("toast-host");
    expect(screen.getByRole("button", { name: "Undo" }).className).toContain("field-target");
    expect(screen.getByRole("button", { name: "Dismiss" }).className).toContain("field-target");
    unmount();
  });
});
