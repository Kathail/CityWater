/**
 * Shared client connectivity state that reconciles unreliable `navigator.onLine`
 * heuristics against live HTTP responses and `/healthz` probes.
 *
 * Browsers on Linux, VPNs, corporate proxies, or headless/virtual adapters can
 * report `navigator.onLine === false` even while API and `/healthz` requests
 * succeed. Conversely, "lie-fi" connections report `navigator.onLine === true`
 * while requests fail with network `TypeError`s.
 *
 * Rules:
 *  - Default to reachable (`true`) so page load never flashes a false `OFFLINE`
 *    banner before verifying connectivity.
 *  - Any HTTP response from `/api/v1/*` or `/healthz` confirms connectivity
 *    (`reportNetworkSuccess`).
 *  - A live network `TypeError` (`reportNetworkFailure`) or a failed `/healthz`
 *    probe (`probeConnectivity`) marks the client offline.
 */

export type NetworkListener = (reachable: boolean) => void;

const PROBE_TIMEOUT_MS = 4_000;

let reachable = true;
const listeners = new Set<NetworkListener>();
let inFlightProbe: Promise<boolean> | null = null;

function setReachable(next: boolean): void {
  if (reachable === next) return;
  reachable = next;
  for (const fn of listeners) {
    fn(reachable);
  }
}

export function getNetworkReachable(): boolean {
  return reachable;
}

export function subscribeNetworkStatus(listener: NetworkListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Record that a live HTTP response was received from the backend. */
export function reportNetworkSuccess(): void {
  setReachable(true);
}

/** Record that a live backend request failed with a network error. */
export function reportNetworkFailure(): void {
  setReachable(false);
}

/**
 * Lightweight `/healthz` reachability probe used to verify `navigator.onLine === false`
 * or `window` `"offline"` events before raising an offline banner.
 *
 * Deduplicates concurrent probes so rapid network flaps never flood `/healthz`.
 */
export function probeConnectivity(): Promise<boolean> {
  if (inFlightProbe) return inFlightProbe;

  if (typeof fetch !== "function") {
    const fallbackOnline = typeof navigator === "undefined" || navigator.onLine !== false;
    setReachable(fallbackOnline);
    return Promise.resolve(fallbackOnline);
  }

  const run = async (): Promise<boolean> => {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timeoutId =
      controller && typeof window !== "undefined"
        ? window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
        : null;
    try {
      await fetch("/healthz", {
        credentials: "omit",
        cache: "no-store",
        signal: controller?.signal,
      });
      // Any HTTP response (even non-2xx) proves the client has network connectivity
      // to the server; backend health errors are surfaced separately in AppFooter.
      setReachable(true);
      return true;
    } catch {
      setReachable(false);
      return false;
    } finally {
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
    }
  };

  inFlightProbe = run().finally(() => {
    inFlightProbe = null;
  });
  return inFlightProbe;
}

/** Reset module state for deterministic unit tests. */
export function _resetNetworkStatusForTests(initialReachable = true): void {
  reachable = initialReachable;
  inFlightProbe = null;
  listeners.clear();
}
