/**
 * Service worker registration with a non-blocking update callback.
 *
 * Uses `workbox-window` directly against the `/sw.js` emitted by
 * `vite-plugin-pwa` so production builds bundle a real SW registration
 * while dev and Vitest (`import.meta.env.PROD === false`) skip it cleanly.
 */
import { Workbox } from "workbox-window";
import { drainQueue } from "./queue";
import { getActiveSessionOwner } from "./sessionOwner";

export function registerServiceWorker(onUpdate: (apply: () => void) => void): void {
  if (typeof window === "undefined") return;
  if (!("serviceWorker" in navigator)) return;

  if (import.meta.env.PROD) {
    const wb = new Workbox("/sw.js", { scope: "/" });
    wb.addEventListener("waiting", () => {
      onUpdate(() => {
        wb.addEventListener("controlling", () => {
          window.location.reload();
        });
        wb.messageSkipWaiting();
      });
    });
    void wb.register().catch(() => {
      /* no SW in this environment — fine */
    });
  }

  // Drain any persisted offline mutations on cold start if already online and
  // authenticated (RequireAuth also triggers drainQueue once /auth/me resolves).
  if (navigator.onLine && getActiveSessionOwner()) {
    void drainQueue();
  }

  // Drain the queue when the network comes back.
  window.addEventListener("online", () => {
    void drainQueue();
  });
}
