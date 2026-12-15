import { dismissToast, useToasts, type Toast } from "../lib/toast";

const TONE_CLASSES: Record<NonNullable<Toast["tone"]>, string> = {
  info: "border-slate-700 bg-slate-900 text-slate-100",
  success: "border-emerald-500/40 bg-emerald-950/80 text-emerald-100",
  danger: "border-rose-500/40 bg-rose-950/80 text-rose-100",
};

const UNDO_BORDER_CLASSES: Record<NonNullable<Toast["tone"]>, string> = {
  info: "border-slate-500",
  success: "border-emerald-400/60",
  danger: "border-rose-400/60",
};

export function ToastHost() {
  const items = useToasts();
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-4 left-4 right-4 z-50 flex flex-col gap-2 sm:bottom-6 sm:left-auto sm:right-6 sm:w-full sm:max-w-sm"
    >
      {items.map((t) => {
        const tone = t.tone ?? "info";
        return (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-center gap-3 rounded-md border px-3 py-2 text-sm ${TONE_CLASSES[tone]}`}
          >
            <span className="flex-1">{t.message}</span>
            {t.undo && (
              <button
                type="button"
                onClick={() => {
                  t.undo?.();
                  dismissToast(t.id);
                }}
                className={`rounded border ${UNDO_BORDER_CLASSES[tone]} px-2 py-0.5 text-xs font-medium hover:bg-white/5`}
              >
                Undo
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => dismissToast(t.id)}
              className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-800/60 hover:text-slate-100 sm:min-h-8 sm:min-w-8"
            >
              <span aria-hidden="true">✕</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
