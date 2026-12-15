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

export interface Toast {
  id: number;
  message: string;
  /** When set, the toast renders an "Undo" button that calls this. The
   * caller is responsible for actually unwinding the action — typically
   * by deferring the network commit until the toast expires (cleanest)
   * OR by firing a compensating mutation on undo. */
  undo?: () => void;
  /** Style. "info" is the default; "success" tints emerald. */
  tone?: "info" | "success" | "danger";
  /** Total time to live, ms. Default 4000. */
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
  const t: Toast = { id, ttl: 4000, tone: "info", ...toast };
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

export function useToasts(): Toast[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
