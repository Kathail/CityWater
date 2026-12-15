import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CallerUpdateModal } from "./CallerUpdateModal";
import type { CallerNotification, IncomingQueueItem } from "./dispatchPanelTypes";

const SAMPLE_SR: IncomingQueueItem = {
  sr_number: "SR-2026-0042",
  category: "low_pressure",
  domain: "water",
  priority: "high",
  status: "triaged",
  reported_at: "2026-12-15T17:15:00Z",
  sla_target_minutes: 120,
  sla_due_at: "2026-12-15T19:15:00Z",
  sla_remaining_minutes: 90,
  sla_state: "ok",
  caller_name: "Jordan Patel",
  caller_phone: "+1-705-555-0188",
  caller_email: "jordan.patel@example.com",
  reported_address: "245 Pine St S",
  description: "Sudden pressure drop in basement.",
  location: { lat: 48.47, lng: -81.33 },
  nearest_crews: [
    {
      crew_id: 4,
      crew_name: "Water Crew A",
      status: "available",
      distance_km: 1.1,
    },
  ],
};

const SAMPLE_HISTORY: CallerNotification[] = [
  {
    id: 101,
    sr_number: "SR-2026-0042",
    channel: "sms",
    template_code: "received",
    recipient: "+1-705-555-0188",
    subject: null,
    body: "CityWater: Request SR-2026-0042 at 245 Pine St S has been received.",
    status: "sent",
    sent_at: "2026-12-15T17:20:00Z",
    sent_by_name: "Pat Dispatcher",
  },
  {
    id: 102,
    sr_number: "SR-2026-0042",
    channel: "email",
    template_code: "crew_en_route",
    recipient: "jordan.patel@example.com",
    subject: "Crew En Route — Service Request SR-2026-0042",
    body: "Water Crew A is on the way.",
    status: "delivered",
    sent_at: "2026-12-15T17:35:00Z",
    sent_by_name: "Pat Dispatcher",
  },
];

describe("CallerUpdateModal", () => {
  it("auto-fills SMS phone recipient, interpolates template chips, and submits SMS payload", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <CallerUpdateModal
        open={true}
        onClose={vi.fn()}
        serviceRequest={SAMPLE_SR}
        history={SAMPLE_HISTORY}
        onSubmit={onSubmit}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: /Notify Caller · SR-2026-0042/i });
    expect(dialog).toBeInTheDocument();

    const recipientInput = screen.getByLabelText("Recipient Phone");
    expect(recipientInput).toHaveValue("+1-705-555-0188");

    // Tap "Crew En Route" template chip and adjust ETA
    await user.click(screen.getByRole("button", { name: "Crew En Route" }));
    const etaInput = screen.getByLabelText("ETA (Minutes)");
    await user.clear(etaInput);
    await user.type(etaInput, "15");

    const preview = screen.getByLabelText("Message Preview") as HTMLTextAreaElement;
    expect(preview.value).toContain("Water Crew A");
    expect(preview.value).toContain("15 min");
    expect(preview.value).toContain("245 Pine St S");

    await user.click(screen.getByRole("button", { name: "Send SMS Update" }));

    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit).toHaveBeenCalledWith("SR-2026-0042", {
      channel: "sms",
      template_code: "crew_en_route",
      recipient: "+1-705-555-0188",
      body: preview.value,
      eta_minutes: 15,
      crew_name: "Water Crew A",
    });
  });

  it("toggles to Email, auto-fills caller email, renders subject, and submits Email payload", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <CallerUpdateModal
        open={true}
        onClose={vi.fn()}
        serviceRequest={SAMPLE_SR}
        onSubmit={onSubmit}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Email" }));

    const emailRecipient = screen.getByLabelText("Recipient Email");
    expect(emailRecipient).toHaveValue("jordan.patel@example.com");

    await user.click(screen.getByRole("button", { name: "Shutoff Notice" }));

    const subjectInput = screen.getByLabelText("Email Subject") as HTMLInputElement;
    expect(subjectInput.value).toContain("Shutoff Notice");
    expect(subjectInput.value).toContain("SR-2026-0042");

    const preview = screen.getByLabelText("Message Preview") as HTMLTextAreaElement;
    expect(preview.value).toContain("Hello Jordan Patel");
    expect(preview.value).toContain("shut off water service");

    await user.click(screen.getByRole("button", { name: "Send Email Update" }));

    expect(onSubmit).toHaveBeenCalledWith(
      "SR-2026-0042",
      expect.objectContaining({
        channel: "email",
        template_code: "shutoff_notice",
        recipient: "jordan.patel@example.com",
        subject: subjectInput.value,
      }),
    );
  });

  it("renders prior notification history with channel pills and validates missing recipient", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    render(
      <CallerUpdateModal
        open={true}
        onClose={vi.fn()}
        serviceRequest={{ ...SAMPLE_SR, caller_phone: null }}
        history={SAMPLE_HISTORY}
        onSubmit={onSubmit}
      />,
    );

    // Auto-selects email since phone is null; clear recipient to verify validation
    const emailRecipient = screen.getByLabelText("Recipient Email");
    await user.clear(emailRecipient);
    await user.click(screen.getByRole("button", { name: "Send Email Update" }));

    expect(screen.getByText("Caller email address is required.")).toBeInTheDocument();
    expect(emailRecipient).toHaveAttribute("aria-invalid", "true");
    expect(onSubmit).not.toHaveBeenCalled();

    // Verify notification history list
    const historyRegion = screen.getByRole("region", { name: "Notification History" });
    expect(within(historyRegion).getByText("2 sent")).toBeInTheDocument();
    expect(within(historyRegion).getByText("SMS")).toBeInTheDocument();
    expect(within(historyRegion).getByText("EMAIL")).toBeInTheDocument();
    expect(within(historyRegion).getAllByText(/Pat Dispatcher/i)).toHaveLength(2);
    expect(
      within(historyRegion).getByText("Crew En Route — Service Request SR-2026-0042"),
    ).toBeInTheDocument();
  });
});
