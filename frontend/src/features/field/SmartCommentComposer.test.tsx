import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SmartCommentComposer } from "./SmartCommentComposer";

describe("SmartCommentComposer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (window as unknown as Record<string, unknown>).SpeechRecognition;
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
  });

  it("auto-synthesizes field notes from checked SOP steps, quick phrases, and materials", async () => {
    const user = userEvent.setup();
    render(
      <SmartCommentComposer
        woCategory="main_break"
        assetUid="MAIN-PINE-04"
        address="123 Pine St"
        checkedSteps={["Shut isolation valves", "Chlorinate repair sleeve"]}
        selectedMaterials={[
          { code: "CLAMP-6", description: '6" Repair Clamp', quantity: 1, unit: "ea" },
        ]}
      />,
    );

    const textarea = screen.getByLabelText("Smart Field Notes") as HTMLTextAreaElement;
    expect(textarea.value).toContain("MAIN-PINE-04 (123 Pine St)");
    expect(textarea.value).toContain("Shut isolation valves; Chlorinate repair sleeve");
    expect(textarea.value).toContain('1 ea 6" Repair Clamp (CLAMP-6)');

    await user.click(screen.getByRole("button", { name: /\+ Service restored/i }));
    expect(textarea.value).toContain("Service restored.");

    // Graceful fallback when SpeechRecognition is unavailable in jsdom.
    const voiceBtn = screen.getByRole("button", {
      name: /Voice dictation unavailable in this browser/i,
    });
    expect(voiceBtn).toBeDisabled();
    expect(
      screen.getByText(/Voice dictation is not supported in this browser/i),
    ).toBeInTheDocument();
  });

  it("appends voice dictation transcript when Web Speech API is available", async () => {
    const startMock = vi.fn();
    let instanceRef: {
      onresult: ((e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
      onend: (() => void) | null;
    } | null = null;

    class MockSpeechRecognition {
      continuous = false;
      interimResults = false;
      lang = "en-CA";
      onresult: ((e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null = null;
      onerror: ((e: { error?: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        startMock();
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        instanceRef = this;
        this.onresult?.({
          results: {
            length: 1,
            0: { 0: { transcript: "Curb box raised to grade" } },
          },
        });
        this.onend?.();
      }
      stop() {
        this.onend?.();
      }
    }

    (window as unknown as Record<string, unknown>).webkitSpeechRecognition = MockSpeechRecognition;

    const user = userEvent.setup();
    render(<SmartCommentComposer woCategory="repair" />);

    const dictateBtn = screen.getByRole("button", { name: "Start voice dictation" });
    expect(dictateBtn).not.toBeDisabled();

    await user.click(dictateBtn);
    expect(startMock).toHaveBeenCalledTimes(1);
    expect(instanceRef).not.toBeNull();
    expect(screen.getByLabelText("Smart Field Notes")).toHaveValue("Curb box raised to grade");
  });
});
