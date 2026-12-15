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

const TABS: { id: DashTab; label: string }[] = [
  { id: "supervisor", label: "Supervisor" },
  { id: "crew", label: "Field crew" },
  { id: "manager", label: "Manager" },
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
      className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-md border border-slate-800 bg-slate-900/50 p-1"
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
            className={`relative inline-flex min-h-[34px] shrink-0 items-center gap-2 rounded px-3 py-1 text-[13px] font-medium transition-colors ${
              selected
                ? "bg-slate-950 text-slate-100 ring-1 ring-signal/35"
                : "text-slate-400 hover:bg-slate-800/40 hover:text-slate-200"
            }`}
          >
            {selected && (
              <span aria-hidden className="inline-block h-1.5 w-1.5 rounded-full bg-signal" />
            )}
            <span>{t.label}</span>
          </button>
        );
      })}
    </div>
  );
}
