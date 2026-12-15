import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { StatusPill } from "../../components/StatusPill";
import type { WoCategory } from "../work-orders/api";
import {
  type SelectedMaterialSummary,
  getQuickPhrasesForCategory,
  synthesizeFieldNote,
} from "./smartCommentUtils";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export interface SmartCommentComposerProps {
  woCategory?: WoCategory;
  assetUid?: string | null;
  address?: string | null;
  /** Checked SOP step titles from the work order's task list. */
  checkedSteps?: string[];
  /** Selected truck-stock materials to summarize in the synthesized note. */
  selectedMaterials?: SelectedMaterialSummary[];
  /** Controlled note value. When omitted, component manages internal state. */
  value?: string;
  onChange?: (next: string) => void;
  /** Optional submit callback; renders a primary submit button when provided. */
  onSubmit?: (note: string) => void | Promise<void>;
  submitLabel?: string;
  submitting?: boolean;
  disabled?: boolean;
}

/**
 * Zero-Typing Smart Comment Composer.
 *
 * Auto-synthesizes clean, editable field notes from checked SOP steps,
 * work-type quick-phrase pills, and asset/material context, paired with a
 * 44px Web Speech API voice-dictation button (with clean graceful fallback).
 */
export function SmartCommentComposer({
  woCategory,
  assetUid,
  address,
  checkedSteps = [],
  selectedMaterials = [],
  value,
  onChange,
  onSubmit,
  submitLabel = "Save Note",
  submitting = false,
  disabled = false,
}: SmartCommentComposerProps) {
  const textareaId = useId();
  const [internalText, setInternalText] = useState("");
  const [selectedPhrases, setSelectedPhrases] = useState<string[]>([]);
  const [manualEdited, setManualEdited] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);

  const isControlled = value !== undefined;
  const noteText = isControlled ? value : internalText;

  const speechCtor = useMemo(() => getSpeechRecognitionCtor(), []);
  const speechSupported = speechCtor !== null;

  const phrases = useMemo(() => getQuickPhrasesForCategory(woCategory), [woCategory]);

  const synthesized = useMemo(
    () =>
      synthesizeFieldNote({
        assetUid,
        address,
        checkedSteps,
        selectedPhrases,
        selectedMaterials,
      }),
    [assetUid, address, checkedSteps, selectedPhrases, selectedMaterials],
  );

  function updateNote(next: string) {
    if (!isControlled) setInternalText(next);
    onChange?.(next);
  }

  // Keep the note auto-synced from selections unless the operator manually edited text.
  useEffect(() => {
    if (manualEdited) return;
    if (synthesized !== noteText) {
      if (!isControlled) setInternalText(synthesized);
      onChange?.(synthesized);
    }
  }, [synthesized, manualEdited, noteText, isControlled, onChange]);

  // Stop speech recognition cleanly on unmount.
  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore stop errors if already ended.
      }
      recognitionRef.current = null;
    };
  }, []);

  function togglePhrase(phrase: string) {
    if (disabled) return;
    setSelectedPhrases((prev) =>
      prev.includes(phrase) ? prev.filter((item) => item !== phrase) : [...prev, phrase],
    );
  }

  function handleApplySynthesized() {
    setManualEdited(false);
    updateNote(synthesized);
  }

  function handleClear() {
    setSelectedPhrases([]);
    setManualEdited(false);
    updateNote("");
  }

  function handleToggleDictation() {
    if (!speechCtor || disabled) return;
    setVoiceError(null);

    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }

    try {
      const recognition = new speechCtor();
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.lang = "en-CA";

      recognition.onresult = (event) => {
        const chunks: string[] = [];
        for (let i = 0; i < event.results.length; i += 1) {
          const item = event.results[i];
          const text = item?.[0]?.transcript?.trim();
          if (text) chunks.push(text);
        }
        const transcript = chunks.join(" ").trim();
        if (transcript) {
          setManualEdited(true);
          const merged = noteText.trim() ? `${noteText.trim()} ${transcript}` : transcript;
          updateNote(merged);
        }
      };

      recognition.onerror = (event) => {
        setIsListening(false);
        const code = event.error ?? "unknown";
        if (code === "not-allowed") {
          setVoiceError("Microphone access denied: allow mic permission to use dictation.");
        } else if (code !== "aborted") {
          setVoiceError(`Voice dictation stopped (${code}).`);
        }
      };

      recognition.onend = () => {
        setIsListening(false);
        recognitionRef.current = null;
      };

      recognitionRef.current = recognition;
      setIsListening(true);
      recognition.start();
    } catch {
      setIsListening(false);
      setVoiceError("Could not start voice dictation on this device.");
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    if (!onSubmit || !noteText.trim() || disabled || submitting) return;
    void onSubmit(noteText.trim());
  }

  const content = (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <label htmlFor={textareaId} className="section-label">
            Smart Field Notes
          </label>
          {checkedSteps.length > 0 && (
            <StatusPill tone="success">
              {checkedSteps.length} SOP step{checkedSteps.length === 1 ? "" : "s"}
            </StatusPill>
          )}
          {isListening && (
            <StatusPill tone="info" dot>
              Listening…
            </StatusPill>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {manualEdited && synthesized && (
            <button
              type="button"
              onClick={handleApplySynthesized}
              className="field-target min-h-11 rounded border border-signal/40 bg-signal/10 px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider text-signal hover:bg-signal/20"
            >
              Sync from pills
            </button>
          )}
          <button
            type="button"
            disabled={disabled || !speechSupported}
            onClick={handleToggleDictation}
            aria-pressed={speechSupported ? isListening : undefined}
            aria-label={
              !speechSupported
                ? "Voice dictation unavailable in this browser"
                : isListening
                  ? "Stop voice dictation"
                  : "Start voice dictation"
            }
            title={
              speechSupported
                ? "Dictate field notes by voice"
                : "Voice dictation is not supported in this browser"
            }
            className={`field-target inline-flex min-h-11 items-center gap-1.5 rounded border px-3 py-1.5 font-mono text-xs uppercase tracking-wider transition-colors ${
              !speechSupported
                ? "cursor-not-allowed border-slate-800 bg-slate-900/50 text-slate-400"
                : isListening
                  ? "border-rose-500/60 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                  : "border-slate-700 bg-slate-900 text-slate-200 hover:border-signal/50 hover:text-signal"
            }`}
          >
            <span aria-hidden="true">{isListening ? "■" : "●"}</span>
            <span>
              {!speechSupported ? "Voice N/A" : isListening ? "Stop Dictation" : "Dictate"}
            </span>
          </button>
        </div>
      </div>

      {/* Work-type quick-phrase pills */}
      <div className="flex flex-wrap gap-2" role="group" aria-label="Quick field note phrases">
        {phrases.map((phrase) => {
          const active = selectedPhrases.includes(phrase);
          return (
            <button
              key={phrase}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              onClick={() => togglePhrase(phrase)}
              className={`field-target min-h-11 rounded-full border px-3 py-1.5 text-left text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                active
                  ? "border-signal bg-signal/15 text-cyan-100"
                  : "border-slate-700 bg-slate-900 text-slate-200 hover:border-signal/40 hover:bg-slate-800"
              }`}
            >
              {active ? `✓ ${phrase}` : `+ ${phrase}`}
            </button>
          );
        })}
      </div>

      <textarea
        id={textareaId}
        rows={3}
        disabled={disabled}
        value={noteText}
        onChange={(e) => {
          setManualEdited(true);
          updateNote(e.target.value);
        }}
        placeholder="Tap quick phrases or SOP steps above to auto-build field notes, or dictate by voice…"
        className="input min-h-[88px] w-full px-3 py-2 text-sm text-slate-100 placeholder-slate-400"
      />

      {!speechSupported && (
        <p className="text-xs text-slate-400">
          Voice dictation is not supported in this browser; use quick phrases or keyboard input.
        </p>
      )}

      {voiceError && <Alert variant="warning">{voiceError}</Alert>}

      <div className="flex flex-wrap items-center justify-between gap-2">
        {noteText.trim() ? (
          <button
            type="button"
            onClick={handleClear}
            disabled={disabled}
            className="field-target min-h-11 rounded border border-slate-800 px-3 py-1.5 font-mono text-xs uppercase tracking-wider text-slate-400 hover:border-rose-500/40 hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Clear Note
          </button>
        ) : (
          <span className="font-mono text-[11px] text-slate-400">
            Auto-synthesized notes remain fully editable.
          </span>
        )}

        {onSubmit && (
          <Button
            type="submit"
            disabled={disabled || submitting || !noteText.trim()}
            className="field-target min-h-11"
          >
            {submitting ? "Saving…" : submitLabel}
          </Button>
        )}
      </div>
    </div>
  );

  if (onSubmit) {
    return <form onSubmit={handleFormSubmit}>{content}</form>;
  }
  return content;
}
