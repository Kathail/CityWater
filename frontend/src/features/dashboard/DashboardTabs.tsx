import { useRef } from "react";

/**
 * Segmented tab control for switching dashboard "lens": supervisor,
 * field crew, manager. The shape is the same in all three; the
 * components inside each column adapt their content.
 *
 * Visual: monospace label + a small numeric badge for what's relevant
 * to that lens. No bottom border / no underline - the active tab uses
 * a soft signal-cyan inner ring instead, which sits more quietly with
 * the operations-console aesthetic than the usual underline.
 */

export type DashTab = "supervisor" | "crew" | "manager";

const TABS: { id: DashTab; label: string; sub: string }[] = [
  { id: "supervisor", label: "Supervisor", sub: "Triage" },
  { id: "crew", label: "Field crew", sub: "Your day" },
  { id: "manager", label: "Manager", sub: "Trends" },
];

interface Props {
  active: DashTab;
  onChange: (next: DashTab) => void;
}

export function DashboardTabs({ active, onChange }: Props) {
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  function onKeyDown(e: React.KeyboardEvent, idx: number) {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % TABS.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = TABS.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    onChange(TABS[nextIdx].id);
    tabRefs.current[nextIdx]?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label="Dashboard lens"
      className="inline-flex max-w-full items-stretch gap-0 overflow-x-auto rounded-md border border-slate-800 bg-slate-900/40 p-1"
    >
      {TABS.map((t, idx) => {
        const selected = t.id === active;
        return (
          <button
            key={t.id}
            id={`dash-tab-${t.id}`}
            ref={(el) => {
              tabRefs.current[idx] = el;
            }}
            type="button"
            role="tab"
            tabIndex={selected ? 0 : -1}
            aria-selected={selected}
            aria-controls={`dash-tabpanel-${t.id}`}
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => onKeyDown(e, idx)}
            className={`group relative flex shrink-0 flex-col items-start rounded px-4 py-1.5 text-left transition-colors ${
              selected
                ? "bg-slate-950 text-slate-100 ring-1 ring-signal/30"
                : "text-slate-400 hover:bg-slate-800/40 hover:text-slate-200"
            }`}
          >
            {selected && (
              <span
                aria-hidden
                className="absolute left-2 top-1/2 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-signal"
              />
            )}
            <span
              className={`font-mono text-[11px] uppercase tracking-[0.18em] ${
                selected ? "pl-3 text-signal" : "text-slate-400"
              }`}
            >
              {t.sub}
            </span>
            <span
              className={`text-[13px] font-medium ${
                selected ? "pl-3 text-slate-100" : "text-slate-300"
              }`}
            >
              {t.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
