import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { DispatchHandoffItem, DispatchOperatorOption } from "./dispatchPanelTypes";
import { ShiftHandoffPanel } from "./ShiftHandoffPanel";

const OPERATORS: DispatchOperatorOption[] = [
  { id: 7, full_name: "Casey OnCall", role: "supervisor" },
  { id: 9, full_name: "Morgan Field", role: "operator" },
];

const SAMPLE_ENTRIES: DispatchHandoffItem[] = [
  {
    id: 1,
    entry_type: "shift_handoff",
    severity: "info",
    shift_label: "Day → Afternoon",
    summary: "All pressure zones nominal. Valve V-204 scheduled for afternoon exercise.",
    on_call_user_id: null,
    on_call_user_name: null,
    linked_sr_number: null,
    linked_wo_number: "WO-2026-0110",
    created_by_name: "Sam Dayshift",
    created_at: "2026-12-15T15:00:00Z",
    acknowledged_by_name: "Taylor Supervisor",
    acknowledged_at: "2026-12-15T15:10:00Z",
  },
  {
    id: 2,
    entry_type: "on_call_escalation",
    severity: "urgent",
    shift_label: "After-Hours On-Call",
    summary: "Main break at Cedar St N requires vac truck standby after 19:00.",
    on_call_user_id: 7,
    on_call_user_name: "Casey OnCall",
    linked_sr_number: "SR-2026-0042",
    linked_wo_number: "WO-2026-0118",
    created_by_name: "Pat Dispatcher",
    created_at: "2026-12-15T17:45:00Z",
    acknowledged_by_name: null,
    acknowledged_at: null,
  },
];

describe("ShiftHandoffPanel", () => {
  it("submits a new shift handoff and an on-call escalation with operator and linked codes", async () => {
    const user = userEvent.setup();
    const onCreateEntry = vi.fn().mockResolvedValue(undefined);

    render(
      <ShiftHandoffPanel
        entries={SAMPLE_ENTRIES}
        operators={OPERATORS}
        onCreateEntry={onCreateEntry}
        onAcknowledge={vi.fn()}
      />,
    );

    // 1. Toggle to On-Call Escalation & Urgent severity
    await user.click(screen.getByRole("button", { name: "On-Call Escalation" }));
    expect(screen.getByLabelText("Shift Label")).toHaveValue("After-Hours On-Call");

    await user.click(screen.getByRole("button", { name: "Urgent" }));
    await user.selectOptions(screen.getByLabelText("On-Call Operator (Optional)"), "7");
    await user.type(screen.getByLabelText("Linked SR Code (Optional)"), "sr-2026-0099");
    await user.type(screen.getByLabelText("Linked WO Code (Optional)"), "wo-2026-0201");
    await user.type(
      screen.getByLabelText("Handoff Summary"),
      "Booster station alarm triggered; on-call alerted.",
    );

    await user.click(screen.getByRole("button", { name: "Log On-Call Escalation" }));

    expect(onCreateEntry).toHaveBeenCalledOnce();
    expect(onCreateEntry).toHaveBeenCalledWith({
      entry_type: "on_call_escalation",
      severity: "urgent",
      shift_label: "After-Hours On-Call",
      summary: "Booster station alarm triggered; on-call alerted.",
      on_call_user_id: 7,
      linked_sr_number: "SR-2026-0099",
      linked_wo_number: "WO-2026-0201",
    });

    // Summary and linked codes reset after successful submission
    expect(screen.getByLabelText("Handoff Summary")).toHaveValue("");
    expect(screen.getByLabelText("Linked SR Code (Optional)")).toHaveValue("");
  });

  it("displays unacknowledged count, linked badges, and triggers 1-click Acknowledge", async () => {
    const user = userEvent.setup();
    const onAcknowledge = vi.fn();

    render(
      <ShiftHandoffPanel
        entries={SAMPLE_ENTRIES}
        operators={OPERATORS}
        canAcknowledge={true}
        onCreateEntry={vi.fn()}
        onAcknowledge={onAcknowledge}
      />,
    );

    expect(screen.getByText("1 unacknowledged")).toBeInTheDocument();

    const list = screen.getByRole("list", { name: "Shift handoff and escalation log" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);

    // Newest entry first (id 2)
    expect(within(items[0]).getByText("SR-2026-0042")).toBeInTheDocument();
    expect(within(items[0]).getByText("WO-2026-0118")).toBeInTheDocument();
    expect(within(items[0]).getByText(/Casey OnCall/)).toBeInTheDocument();

    await user.click(within(items[0]).getByRole("button", { name: "Acknowledge" }));
    expect(onAcknowledge).toHaveBeenCalledWith(2);

    // Older entry (id 1) is already acknowledged
    expect(within(items[1]).getByText("Acknowledged")).toBeInTheDocument();
    expect(within(items[1]).getByText(/by Taylor Supervisor/)).toBeInTheDocument();
  });

  it("validates required summary and respects readOnly / canAcknowledge gating", async () => {
    const user = userEvent.setup();
    const onCreateEntry = vi.fn();

    const { rerender } = render(
      <ShiftHandoffPanel
        entries={SAMPLE_ENTRIES}
        canAcknowledge={false}
        onCreateEntry={onCreateEntry}
        onAcknowledge={vi.fn()}
      />,
    );

    // Empty summary blocks submit with accessible error
    await user.click(screen.getByRole("button", { name: "Log Shift Handoff" }));
    expect(screen.getByText("Handoff summary is required.")).toBeInTheDocument();
    expect(screen.getByLabelText("Handoff Summary")).toHaveAttribute("aria-invalid", "true");
    expect(onCreateEntry).not.toHaveBeenCalled();

    // Non-supervisor cannot click Acknowledge
    expect(screen.queryByRole("button", { name: "Acknowledge" })).toBeNull();
    const list = screen.getByRole("list", { name: "Shift handoff and escalation log" });
    expect(within(list).getByText("Unacknowledged")).toBeInTheDocument();

    // Readonly hides the composer completely
    rerender(
      <ShiftHandoffPanel
        entries={SAMPLE_ENTRIES}
        readOnly={true}
        onCreateEntry={onCreateEntry}
        onAcknowledge={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText("Handoff Summary")).toBeNull();
    expect(screen.queryByRole("button", { name: "Acknowledge" })).toBeNull();
  });
});
