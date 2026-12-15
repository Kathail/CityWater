import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Button } from "../../components/Button";
import { exportAssetsUrl } from "./api";

export function ExportButton() {
  const [search] = useSearchParams();
  const [open, setOpen] = useState(false);
  const [includeFilters, setIncludeFilters] = useState(true);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    function onClickOutside(e: MouseEvent) {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        !triggerRef.current?.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClickOutside);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClickOutside);
    };
  }, [open]);

  const filters = includeFilters
    ? {
        class: search.get("class") ?? undefined,
        domain: search.get("domain") ?? undefined,
        status: search.get("status") ?? undefined,
        q: search.get("q") ?? undefined,
        bbox: search.get("bbox") ?? undefined,
      }
    : {};

  return (
    <div className="relative">
      <Button
        ref={triggerRef}
        variant="ghost"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        Export…
      </Button>
      {open && (
        <div
          ref={popoverRef}
          role="region"
          aria-label="Export options"
          className="absolute left-0 sm:left-auto sm:right-0 mt-1 w-64 max-w-[calc(100vw-2rem)] rounded-md border border-slate-700 bg-slate-900 z-20 p-3 space-y-2"
        >
          <label className="flex items-center gap-2 text-xs text-slate-200">
            <input
              type="checkbox"
              checked={includeFilters}
              onChange={(e) => setIncludeFilters(e.target.checked)}
            />
            Apply current filters
          </label>
          {/* Anchors (not <Button>) so the browser's download handler runs. */}
          <div className="flex gap-2">
            <a
              href={exportAssetsUrl("csv", filters)}
              download
              className="btn-primary flex-1 text-center"
            >
              CSV
            </a>
            <a
              href={exportAssetsUrl("geojson", filters)}
              download
              className="btn-secondary flex-1 text-center"
            >
              GeoJSON
            </a>
          </div>
          <p className="text-xs text-slate-400">
            CSV is Point-only. Lines/polygons round-trip via GeoJSON.
          </p>
        </div>
      )}
    </div>
  );
}
