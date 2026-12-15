import { useEffect, useState } from "react";

/**
 * Returns `value` after it has remained unchanged for `delayMs` milliseconds.
 * Useful for debouncing live search / filter inputs before feeding them into
 * TanStack Query keys so rapid typing never spams the API.
 */
export function useDebouncedValue<T>(value: T, delayMs = 250): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(id);
  }, [value, delayMs]);

  return debounced;
}
