import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSerde, usePersistedState } from "./persistedState";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe("usePersistedState", () => {
  let storage: Storage;

  beforeEach(() => {
    storage = createMemoryStorage();
    Object.defineProperty(window, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads the new key's stored value when tenantPrefix changes without clobbering it", () => {
    storage.setItem("tenant-a::map.layersOpen", JSON.stringify(false));
    storage.setItem("tenant-b::map.layersOpen", JSON.stringify(true));

    const { result, rerender } = renderHook(
      ({ tenant }: { tenant: string }) =>
        usePersistedState("map.layersOpen", true, undefined, tenant),
      { initialProps: { tenant: "tenant-a" } },
    );

    expect(result.current[0]).toBe(false);

    // Switch tenant from tenant-a to tenant-b — must read tenant-b's `true`
    // and NOT overwrite tenant-b's storage with tenant-a's `false`.
    rerender({ tenant: "tenant-b" });

    expect(result.current[0]).toBe(true);
    expect(storage.getItem("tenant-b::map.layersOpen")).toBe("true");
    expect(storage.getItem("tenant-a::map.layersOpen")).toBe("false");

    // Updating tenant-b persists to tenant-b only.
    act(() => {
      result.current[1](false);
    });
    expect(storage.getItem("tenant-b::map.layersOpen")).toBe("false");
  });

  it("falls back to initial value on key switch when new key is unset and still persists later updates", () => {
    storage.setItem("tenant-a::sort", JSON.stringify("desc"));

    const { result, rerender } = renderHook(
      ({ tenant }: { tenant: string }) => usePersistedState("sort", "asc", undefined, tenant),
      { initialProps: { tenant: "tenant-a" } },
    );

    expect(result.current[0]).toBe("desc");

    rerender({ tenant: "tenant-b" });
    expect(result.current[0]).toBe("asc");
    // Unset key was NOT clobbered with tenant-a's value or initial value.
    expect(storage.getItem("tenant-b::sort")).toBeNull();

    // Subsequent edit writes cleanly to tenant-b.
    act(() => {
      result.current[1]("custom");
    });
    expect(storage.getItem("tenant-b::sort")).toBe(JSON.stringify("custom"));
  });

  it("does not trigger redundant localStorage writes when given inline serializer objects", () => {
    const setItemSpy = vi.spyOn(storage, "setItem");

    const { result, rerender } = renderHook(
      ({ tick }: { tick: number }) => {
        void tick;
        return usePersistedState(
          "map.classes",
          new Set<string>(["HYD"]),
          {
            serialize: (s) => setSerde.serialize(s),
            deserialize: (raw) => setSerde.deserialize(raw),
          },
          "acme",
        );
      },
      { initialProps: { tick: 0 } },
    );

    expect(setItemSpy).not.toHaveBeenCalled();

    // Re-rendering with a brand-new inline serializer object must NOT write.
    rerender({ tick: 1 });
    rerender({ tick: 2 });
    expect(setItemSpy).not.toHaveBeenCalled();

    // Mutating state writes once with the serializer.
    act(() => {
      result.current[1](new Set(["HYD", "VALVE"]));
    });
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(storage.getItem("acme::map.classes")).toBe(JSON.stringify(["HYD", "VALVE"]));
  });
});
