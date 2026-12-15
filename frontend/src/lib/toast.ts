import { useSyncExternalStore } from "react";

/**
 * Module-level toast store. Anywhere in the tree can call `showToast()`
 * — there's no React provider to wire up. The single ToastHost mounted
 * at the app root subscribes to the store and renders.
 *
 * Used in place of confirm dialogs for reversible actions ("close this
 * SR", "mark complete"). Instant feedback + a 4s window to undo is
 * faster than a modal, less rude than no confirmation, and matches
 * what every modern app does.
 */

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export const DEFAULT_TOAST_TTL_MS = 4000;
export const REVERSIBLE_TOAST_TTL_MS = 8000;

export interface Toast {
  id: number;
  message: string;
  /** Optional action button (e.g. `{ label: "Undo", onClick }`).
   * Reversible toasts auto-dismiss after 8 seconds by default unless
   * `ttl` is explicitly overridden. */
  action?: ToastAction;
  /** Shorthand for `{ label: "Undo", onClick }` kept for backwards compatibility. */
  undo?: () => void;
  /** Style. "info" is the default; "success" tints emerald; "warning" tints amber. */
  tone?: "info" | "success" | "warning" | "danger";
  /** Total time to live, ms. Defaults to 8000 when `action` or `undo` is set, else 4000. */
  ttl?: number;
}

type Listener = () => void;

let counter = 0;
let toasts: Toast[] = [];
const listeners = new Set<Listener>();
const timers = new Map<number, number>();

function emit() {
  for (const l of listeners) l();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): Toast[] {
  return toasts;
}

export function showToast(toast: Omit<Toast, "id">): number {
  const id = ++counter;
  const defaultTtl = toast.action || toast.undo ? REVERSIBLE_TOAST_TTL_MS : DEFAULT_TOAST_TTL_MS;
  const t: Toast = { id, ttl: defaultTtl, tone: "info", ...toast };
  toasts = [...toasts, t];
  emit();
  if (t.ttl) {
    const timerId = window.setTimeout(() => dismissToast(id), t.ttl);
    timers.set(id, timerId);
  }
  return id;
}

export function dismissToast(id: number) {
  const timerId = timers.get(id);
  if (timerId !== undefined) {
    window.clearTimeout(timerId);
    timers.delete(id);
  }
  const next = toasts.filter((t) => t.id !== id);
  if (next.length === toasts.length) return;
  toasts = next;
  emit();
}

export function clearToasts() {
  for (const timerId of timers.values()) {
    window.clearTimeout(timerId);
  }
  timers.clear();
  if (toasts.length === 0) return;
  toasts = [];
  emit();
}

export function useToasts(): Toast[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
