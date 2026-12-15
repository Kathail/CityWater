import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Alert } from "../../components/Alert";
import {
  MATERIAL_PRESETS_QUERY_KEY,
  type MaterialPreset,
  listMaterialPresets,
} from "../../lib/fieldOpsApi";
import { translateApiError } from "../../lib/translateApiError";
import type { WoCategory } from "../work-orders/api";

export interface TruckStockChipsProps {
  /** Optional WO category used to query & prioritize matching material presets. */
  category?: WoCategory;
  /** Optional utility domain hint to prioritize domain-relevant chips. */
  domain?: "water" | "sewer" | "storm";
  /** Optional asset class hint (e.g. "MH", "HYD", "CURB_STOP"). */
  assetClassCode?: string | null;
  /** Controlled selection map of `preset.code -> quantity`. */
  selected: Record<string, number>;
  /** Fires whenever quantities change; also passes the loaded preset list. */
  onChange: (next: Record<string, number>, presets: MaterialPreset[]) => void;
  /** Optional pre-loaded presets (skips fetch when supplied). */
  presets?: MaterialPreset[];
  disabled?: boolean;
}

const DOMAIN_KEYWORDS: Record<"water" | "sewer" | "storm", RegExp> = {
  water: /clamp|curb|valve|hydrant|main|corp|saddle|copper|sleeve|gasket|meter|water/i,
  sewer: /manhole|mh|cover|ring|riser|sewer|pvc|fernco|coupl|cleanout|cast|grade/i,
  storm: /catch|basin|grate|cb|storm|culvert|cover|ring|riser|concrete/i,
};

function parseDefaultQty(raw: string): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function scorePresetRelevance(
  preset: MaterialPreset,
  category?: WoCategory,
  domain?: "water" | "sewer" | "storm",
  assetClassCode?: string | null,
): number {
  let score = 0;
  if (category && preset.work_categories.includes(category)) {
    score += 4;
  }
  const haystack = `${preset.code} ${preset.description}`;
  if (domain && DOMAIN_KEYWORDS[domain].test(haystack)) {
    score += 3;
  }
  if (assetClassCode) {
    const token = assetClassCode.replace(/[_-]+/g, " ").trim().toLowerCase();
    if (token && haystack.toLowerCase().includes(token)) {
      score += 2;
    }
  }
  return score;
}

/**
 * Context-aware 44px+ touch-target Truck-Stock Material Chips loaded from
 * `/api/v1/material-presets`. Designed for gloved-hand 1-tap logging.
 */
export function TruckStockChips({
  category,
  domain,
  assetClassCode,
  selected,
  onChange,
  presets: providedPresets,
  disabled = false,
}: TruckStockChipsProps) {
  const [showAll, setShowAll] = useState(false);

  const presetsQuery = useQuery<MaterialPreset[], Error>({
    queryKey: [...MATERIAL_PRESETS_QUERY_KEY, showAll ? "all" : (category ?? "all")],
    queryFn: () => listMaterialPresets(showAll || !category ? undefined : { category }),
    staleTime: 300_000,
    enabled: providedPresets === undefined,
  });

  const allPresets = useMemo(
    () => providedPresets ?? presetsQuery.data ?? [],
    [providedPresets, presetsQuery.data],
  );

  const sortedPresets = useMemo(() => {
    const copy = [...allPresets];
    copy.sort((a, b) => {
      const diff =
        scorePresetRelevance(b, category, domain, assetClassCode) -
        scorePresetRelevance(a, category, domain, assetClassCode);
      if (diff !== 0) return diff;
      return a.code.localeCompare(b.code);
    });
    return copy;
  }, [allPresets, category, domain, assetClassCode]);

  const selectedCount = useMemo(
    () => Object.values(selected).reduce((acc, qty) => acc + (qty > 0 ? 1 : 0), 0),
    [selected],
  );

  function incrementPreset(preset: MaterialPreset) {
    if (disabled) return;
    const current = selected[preset.code] ?? 0;
    const step = current === 0 ? parseDefaultQty(preset.default_qty) : 1;
    const next = { ...selected, [preset.code]: Number((current + step).toFixed(2)) };
    onChange(next, allPresets);
  }

  function decrementPreset(preset: MaterialPreset) {
    if (disabled) return;
    const current = selected[preset.code] ?? 0;
    const nextQty = Number((current - 1).toFixed(2));
    const next = { ...selected };
    if (nextQty <= 0) {
      delete next[preset.code];
    } else {
      next[preset.code] = nextQty;
    }
    onChange(next, allPresets);
  }

  function clearAll() {
    if (disabled) return;
    onChange({}, allPresets);
  }

  return (
    <div className="space-y-2" aria-label="Truck-stock material chips">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <p className="section-label">Truck-Stock Materials</p>
          {selectedCount > 0 && (
            <span className="font-mono text-[11px] text-signal">{selectedCount} selected</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {category && providedPresets === undefined && (
            <button
              type="button"
              onClick={() => setShowAll((prev) => !prev)}
              className="field-target min-h-11 rounded border border-slate-800 px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider text-slate-300 hover:border-slate-700 hover:text-slate-100"
            >
              {showAll ? "Filter by WO" : "All Stock"}
            </button>
          )}
          {selectedCount > 0 && (
            <button
              type="button"
              onClick={clearAll}
              disabled={disabled}
              className="field-target min-h-11 rounded border border-slate-800 px-2.5 py-1 font-mono text-[11px] uppercase tracking-wider text-slate-400 hover:border-rose-500/40 hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {presetsQuery.isLoading && providedPresets === undefined && (
        <p className="font-mono text-xs text-slate-400">Loading truck stock…</p>
      )}

      {presetsQuery.isError && providedPresets === undefined && (
        <Alert variant="warning">{translateApiError(presetsQuery.error)}</Alert>
      )}

      {!presetsQuery.isLoading && sortedPresets.length === 0 && !presetsQuery.isError && (
        <p className="text-xs text-slate-400">
          No truck-stock presets configured for this work type yet.
        </p>
      )}

      {sortedPresets.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {sortedPresets.map((preset) => {
            const qty = selected[preset.code] ?? 0;
            const isSelected = qty > 0;
            return (
              <div
                key={preset.code}
                className={`inline-flex items-stretch overflow-hidden rounded border transition-colors ${
                  isSelected
                    ? "border-signal/60 bg-signal/15 text-cyan-100"
                    : "border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-600"
                }`}
              >
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => incrementPreset(preset)}
                  aria-pressed={isSelected}
                  aria-label={`Add ${preset.description}${isSelected ? `, currently ${qty}${preset.unit ? ` ${preset.unit}` : ""}` : ""}`}
                  className="field-target flex min-h-11 items-center gap-2 px-3 py-2 text-left text-sm disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="font-mono text-[11px] uppercase tracking-wide text-slate-400">
                    {preset.code}
                  </span>
                  <span className="font-medium text-slate-100">{preset.description}</span>
                  {isSelected && (
                    <span className="rounded bg-signal/20 px-1.5 py-0.5 font-mono text-xs font-semibold text-signal">
                      ×{qty}
                      {preset.unit ? ` ${preset.unit}` : ""}
                    </span>
                  )}
                </button>
                {isSelected && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => decrementPreset(preset)}
                    aria-label={`Remove one ${preset.description}`}
                    className="field-target flex min-h-11 min-w-11 items-center justify-center border-l border-signal/30 px-2 font-mono text-base text-signal hover:bg-signal/25 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    −
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
