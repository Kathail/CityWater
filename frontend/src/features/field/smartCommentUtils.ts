import type { WoCategory } from "../work-orders/api";

export interface SelectedMaterialSummary {
  code: string;
  description: string;
  quantity: number;
  unit?: string | null;
}

export interface SynthesizeFieldNoteInput {
  assetUid?: string | null;
  address?: string | null;
  checkedSteps?: string[];
  selectedPhrases?: string[];
  selectedMaterials?: SelectedMaterialSummary[];
}

export const QUICK_PHRASES_BY_CATEGORY: Record<WoCategory, readonly string[]> = {
  main_break: [
    "Isolated main",
    "Excavated and exposed leak",
    "Repair clamp installed",
    "Flushed and disinfected",
    "Service restored",
    "Paving restoration required",
  ],
  flushing: [
    "Flushed until clear",
    "Chlorine residual verified",
    "Hydrant drained and winterized",
    "Static pressure normal",
    "No discolouration observed",
  ],
  valve_exercise: [
    "Exercised full turns",
    "Valve box cleaned",
    "Operating nut in good condition",
    "Packing leak noted",
    "Valve box buried or needs raise",
  ],
  cleaning: [
    "Jetted main clear",
    "Grease and roots cleared",
    "Flow restored to normal",
    "Setup and check manholes inspected",
    "Recommend CCTV follow-up",
  ],
  inspection: [
    "Inspection completed",
    "No defects found",
    "Minor wear noted",
    "Follow-up work order recommended",
  ],
  investigation: [
    "Investigated on site",
    "Confirmed municipal side",
    "Confirmed private side",
    "Spoke with resident",
  ],
  repair: [
    "Repair completed",
    "Tested under pressure",
    "Backfilled and compacted",
    "Site made safe",
  ],
  install: [
    "Installed per specification",
    "Pressure tested",
    "Tie measurements recorded",
    "Backfilled and restored",
  ],
  other: [
    "Work completed on site",
    "Tested and verified",
    "Site left clean and safe",
    "Follow-up required",
  ],
};

export function getQuickPhrasesForCategory(category?: WoCategory): readonly string[] {
  if (!category) return QUICK_PHRASES_BY_CATEGORY.other;
  return QUICK_PHRASES_BY_CATEGORY[category] ?? QUICK_PHRASES_BY_CATEGORY.other;
}

function ensureSentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * Pure note synthesizer combining asset context, checked SOP procedure steps,
 * tapped work-type quick phrases, and logged truck-stock materials into a clean
 * editable operations note with zero typing required.
 */
export function synthesizeFieldNote(input: SynthesizeFieldNoteInput): string {
  const segments: string[] = [];

  const assetLabel = [
    input.assetUid?.trim(),
    input.address?.trim() ? `(${input.address.trim()})` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const steps = (input.checkedSteps ?? []).map((s) => s.trim()).filter(Boolean);
  const phrases = (input.selectedPhrases ?? []).map((p) => p.trim()).filter(Boolean);
  const materials = (input.selectedMaterials ?? []).filter((m) => m.quantity > 0);

  if (steps.length > 0) {
    segments.push(ensureSentence(`Completed SOP: ${steps.join("; ")}`));
  }

  if (phrases.length > 0) {
    segments.push(ensureSentence(phrases.join("; ")));
  }

  if (materials.length > 0) {
    const matParts = materials.map((m) => {
      const unitPart = m.unit ? ` ${m.unit}` : "";
      return `${m.quantity}${unitPart} ${m.description} (${m.code})`;
    });
    segments.push(ensureSentence(`Materials used: ${matParts.join(", ")}`));
  }

  if (segments.length === 0) return "";
  if (assetLabel) {
    return `${assetLabel} — ${segments.join(" ")}`;
  }
  return segments.join(" ");
}
