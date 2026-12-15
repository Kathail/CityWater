import { dismissToast, useToasts, type Toast } from "../lib/toast";

const TONE_CLASSES: Record<NonNullable<Toast["tone"]>, string> = {
  info: "border-slate-700 bg-slate-900 text-slate-100",
  success: "border-emerald-500/40 bg-emerald-950/80 text-emerald-100",
  warning: "border-amber-500/40 bg-amber-950/85 text-amber-100",
  danger: "border-rose-500/40 bg-rose-950/80 text-rose-100",
};

const ACTION_CLASSES: Record<NonNullable<Toast["tone"]>, string> = {
  info: "border-signal/50 text-signal hover:bg-signal/15",
  success: "border-emerald-400/60 text-emerald-100 hover:bg-emerald-500/20",
  warning: "border-amber-400/60 text-amber-100 hover:bg-amber-500/20",
  danger: "border-rose-400/60 text-rose-100 hover:bg-rose-500/20",
};

export function ToastHost() {
  const items = useToasts();
  return (
    <div
      role="status"
      aria-live="polite"
      className="toast-host pointer-events-none fixed bottom-4 left-4 right-4 z-50 flex flex-col gap-2 sm:bottom-6 sm:left-auto sm:right-6 sm:w-full sm:max-w-sm"
    >
      {items.map((t) => {
        const tone = t.tone ?? "info";
        const action = t.action ?? (t.undo ? { label: "Undo", onClick: t.undo } : undefined);
        return (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-center gap-3 rounded-md border px-3 py-2 text-sm ${TONE_CLASSES[tone]}`}
          >
            <span className="flex-1">{t.message}</span>
            {action && (
              <button
                type="button"
                onClick={() => {
                  action.onClick();
                  dismissToast(t.id);
                }}
                className={`field-target inline-flex shrink-0 items-center justify-center rounded border px-2.5 py-1 font-mono text-xs font-medium uppercase tracking-wider transition-colors ${ACTION_CLASSES[tone]}`}
              >
                {action.label}
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => dismissToast(t.id)}
              className="field-target inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded text-slate-300 transition-colors hover:bg-slate-800/60 hover:text-slate-100 sm:min-h-9 sm:min-w-9"
            >
              <svg
                aria-hidden="true"
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.25"
                strokeLinecap="round"
                className="h-4 w-4"
              >
                <line x1="6" y1="6" x2="18" y2="18" />
                <line x1="18" y1="6" x2="6" y2="18" />
              </svg>
            </button>
          </div>
        );
      })}
    </div>
  );
}
