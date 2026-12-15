import { useEffect, useId, useRef, useState } from "react";
import { type GisAutocompleteHit, gisAutocomplete, publicGisAutocomplete } from "../lib/gisApi";

interface AddressLookupProps {
  value: string;
  onChange: (value: string) => void;
  onSelect: (hit: GisAutocompleteHit) => void;
  /** When set, uses the unauthenticated rate-limited public citizen portal endpoint. */
  publicSlug?: string;
  label?: string;
  placeholder?: string;
  id?: string;
  limit?: number;
  className?: string;
}

/**
 * Operations-console civic address & street autocomplete input.
 * Follows STYLE_GUIDE.md: dark slate surfaces, dashed slate-800 hairlines,
 * IBM Plex Mono metadata, signal-cyan hover affordance, zero drop shadows.
 */
export function AddressLookup({
  value,
  onChange,
  onSelect,
  publicSlug,
  label,
  placeholder = "e.g. 220 Algonquin Blvd E or Thériault Blvd",
  id,
  limit = 8,
  className,
}: AddressLookupProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const listboxId = `${inputId}-listbox`;
  const [hits, setHits] = useState<GisAutocompleteHit[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const blurTimerRef = useRef<number | null>(null);
  const skipNextFetchRef = useRef(false);

  useEffect(() => {
    return () => {
      if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (skipNextFetchRef.current) {
      skipNextFetchRef.current = false;
      return;
    }
    const trimmed = value.trim();
    if (trimmed.length < 2) {
      setHits([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const items = publicSlug
          ? await publicGisAutocomplete(publicSlug, trimmed, limit)
          : await gisAutocomplete(trimmed, limit);
        if (cancelled) return;
        setHits(items);
        setActiveIndex(0);
      } catch {
        if (!cancelled) setHits([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [value, publicSlug, limit]);

  function handleSelect(hit: GisAutocompleteHit) {
    skipNextFetchRef.current = true;
    onChange(hit.label);
    onSelect(hit);
    setOpen(false);
    setHits([]);
  }

  const isExpanded = open && hits.length > 0;
  const activeOptionId =
    isExpanded && hits[activeIndex] ? `${listboxId}-opt-${activeIndex}` : undefined;

  return (
    <div className={className ?? "w-full"}>
      {label && (
        <label htmlFor={inputId} className="block text-sm text-slate-200">
          {label}
        </label>
      )}
      <div className="relative">
        <input
          id={inputId}
          type="text"
          role="combobox"
          autoComplete="off"
          aria-autocomplete="list"
          aria-expanded={isExpanded}
          aria-controls={listboxId}
          aria-activedescendant={activeOptionId}
          aria-label={label ? undefined : "Street address lookup"}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
          }}
          onFocus={() => {
            if (hits.length > 0) setOpen(true);
          }}
          onBlur={() => {
            blurTimerRef.current = window.setTimeout(() => setOpen(false), 150);
          }}
          onKeyDown={(e) => {
            if (!isExpanded) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIndex((i) => Math.min(i + 1, hits.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIndex((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter" && hits[activeIndex]) {
              e.preventDefault();
              handleSelect(hits[activeIndex]);
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
          placeholder={placeholder}
          className="input min-h-[44px] px-3 py-2"
        />

        {loading && open && value.trim().length >= 2 && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[10px] uppercase tracking-wider text-slate-400"
          >
            Searching…
          </span>
        )}

        {isExpanded && (
          <div
            id={listboxId}
            role="listbox"
            className="console-panel absolute left-0 right-0 z-30 mt-1 max-h-72 overflow-y-auto bg-slate-950"
          >
            <div className="border-b border-dashed border-slate-800 px-3 py-1.5">
              <span className="section-label">Civic addresses &amp; streets</span>
            </div>
            <ul className="divide-y divide-dashed divide-slate-800">
              {hits.map((hit, idx) => {
                const selected = idx === activeIndex;
                const meta = [hit.community, hit.postal_code].filter(Boolean).join(" · ");
                return (
                  <li key={`${hit.kind}-${hit.id}`} role="presentation">
                    <button
                      id={`${listboxId}-opt-${idx}`}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelect(hit);
                      }}
                      onMouseEnter={() => setActiveIndex(idx)}
                      className={`group flex min-h-[44px] w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors ${
                        selected ? "bg-slate-900" : "hover:bg-slate-900/70"
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-slate-100">{hit.label}</span>
                        <span className="block truncate font-mono text-[11px] uppercase tracking-wider text-slate-400">
                          {meta || (hit.kind === "street" ? "Street centreline" : "Civic address")}
                        </span>
                      </span>
                      <span
                        aria-hidden="true"
                        className={`shrink-0 font-mono text-xs transition-colors ${
                          selected ? "text-signal" : "text-slate-500 group-hover:text-signal"
                        }`}
                      >
                        →
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
