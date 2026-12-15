import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { getActiveSessionOwner } from "./offline/sessionOwner";

export interface StateSerializer<T> {
  serialize: (v: T) => string;
  deserialize: (s: string) => T;
}

/**
 * Compute a tenant-scoped localStorage key so UI preferences (map layers,
 * list filters, expanded panels) never bleed across tenants on shared
 * devices. Uses `tenantPrefix` when supplied, otherwise falls back to the
 * active authenticated tenant slug.
 */
export function scopedStorageKey(key: string, tenantPrefix?: string): string {
  const scope = tenantPrefix ?? getActiveSessionOwner()?.tenantSlug;
  return scope ? `${scope}::${key}` : key;
}

function readStoredValue<T>(storageKey: string, initial: T, serializer?: StateSerializer<T>): T {
  if (typeof window === "undefined") return initial;
  try {
    const stored = window.localStorage.getItem(storageKey);
    if (stored === null) return initial;
    return serializer ? serializer.deserialize(stored) : (JSON.parse(stored) as T);
  } catch {
    return initial;
  }
}

/**
 * `useState` that mirrors itself into tenant-scoped localStorage so user
 * toggles survive a refresh or cold-start visit without leaking across
 * tenants. Falls back to the supplied initial value on first render or
 * when the stored payload can't be deserialized.
 *
 * Set/Map need explicit (de)serializers because JSON.stringify drops
 * their entries — see `setSerde` below for the idiomatic helper.
 */
export function usePersistedState<T>(
  key: string,
  initial: T,
  serializer?: StateSerializer<T>,
  tenantPrefix?: string,
): [T, Dispatch<SetStateAction<T>>] {
  const storageKey = scopedStorageKey(key, tenantPrefix);
  const serializerRef = useRef(serializer);
  serializerRef.current = serializer;
  const initialRef = useRef(initial);
  initialRef.current = initial;

  const [value, setValue] = useState<T>(() => readStoredValue(storageKey, initial, serializer));

  const prevKeyRef = useRef(storageKey);
  // Skip the first run — value === initial (or freshly read), nothing to
  // persist. Without this, the very first render writes the initial value over
  // a stored value the constructor *just chose to ignore* on a deserialize error.
  const skipNextWriteRef = useRef(true);

  useEffect(() => {
    if (prevKeyRef.current !== storageKey) {
      prevKeyRef.current = storageKey;
      // Load the new key's stored value into state instead of clobbering the
      // new key with the previous key/tenant's in-memory value.
      const next = readStoredValue(storageKey, initialRef.current, serializerRef.current);
      if (!Object.is(value, next)) {
        skipNextWriteRef.current = true;
        setValue(next);
      }
      return;
    }

    if (skipNextWriteRef.current) {
      skipNextWriteRef.current = false;
      return;
    }

    try {
      const ser = serializerRef.current;
      const s = ser ? ser.serialize(value) : JSON.stringify(value);
      window.localStorage.setItem(storageKey, s);
    } catch {
      // Quota exceeded, private mode, etc. The in-memory state is still
      // authoritative — silently drop the persistence write.
    }
  }, [storageKey, value]);

  return [value, setValue];
}

/** Idiomatic Set<string> serde for usePersistedState. */
export const setSerde = {
  serialize: (s: Set<string>) => JSON.stringify([...s]),
  deserialize: (s: string) => new Set<string>(JSON.parse(s) as string[]),
};
