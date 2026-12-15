import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FieldModeProvider } from "./FieldModeContext";
import { fieldModeStorageKey, useFieldMode } from "./useFieldMode";

function Probe() {
  const ctx = useFieldMode();
  return (
    <div>
      <span data-testid="field-mode">{String(ctx.fieldMode)}</span>
      <span data-testid="coarse">{String(ctx.isCoarsePointer)}</span>
      <span data-testid="tier">{ctx.deviceTier}</span>
      <span data-testid="viewport">{ctx.viewportTier}</span>
      <button type="button" onClick={ctx.toggleFieldMode}>
        Toggle Field Mode
      </button>
      <button type="button" onClick={() => ctx.setFieldMode(null)}>
        Reset Auto
      </button>
    </div>
  );
}

function mockMatchMedia(matches: boolean) {
  const listeners = new Set<(e: MediaQueryListEvent) => void>();
  const mql = {
    matches,
    media: "(pointer: coarse)",
    onchange: null,
    addEventListener: vi.fn((_evt: string, fn: (e: MediaQueryListEvent) => void) => {
      listeners.add(fn);
    }),
    removeEventListener: vi.fn((_evt: string, fn: (e: MediaQueryListEvent) => void) => {
      listeners.delete(fn);
    }),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation(() => mql),
  );
  return { mql, listeners };
}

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

describe("FieldModeContext", () => {
  beforeEach(() => {
    Object.defineProperty(window, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    document.documentElement.removeAttribute("data-field-mode");
    document.documentElement.removeAttribute("data-device-tier");
    Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage?.clear?.();
    document.documentElement.removeAttribute("data-field-mode");
    document.documentElement.removeAttribute("data-device-tier");
  });

  it("auto-enables Field Mode on coarse-pointer devices and stamps data-field-mode on html", () => {
    mockMatchMedia(true);

    render(
      <FieldModeProvider tenantSlug="timmins" userId={7}>
        <Probe />
      </FieldModeProvider>,
    );

    expect(screen.getByTestId("field-mode")).toHaveTextContent("true");
    expect(screen.getByTestId("coarse")).toHaveTextContent("true");
    expect(screen.getByTestId("tier")).toHaveTextContent("field");
    expect(document.documentElement.getAttribute("data-field-mode")).toBe("true");
    expect(document.documentElement.getAttribute("data-device-tier")).toBe("field");
  });

  it("detects desktop (>=1280px) and laptop (1024-1279px) tiers on fine-pointer devices", () => {
    mockMatchMedia(false);
    Object.defineProperty(window, "innerWidth", { value: 1150, configurable: true });

    render(
      <FieldModeProvider tenantSlug="timmins" userId={7}>
        <Probe />
      </FieldModeProvider>,
    );

    expect(screen.getByTestId("field-mode")).toHaveTextContent("false");
    expect(screen.getByTestId("viewport")).toHaveTextContent("laptop");
    expect(screen.getByTestId("tier")).toHaveTextContent("laptop");
    expect(document.documentElement.hasAttribute("data-field-mode")).toBe(false);
    expect(document.documentElement.getAttribute("data-device-tier")).toBe("laptop");
  });

  it("persists manual 1-tap toggle scoped per (tenantSlug, userId)", async () => {
    mockMatchMedia(false);
    const user = userEvent.setup();

    const { rerender } = render(
      <FieldModeProvider tenantSlug="timmins" userId={7}>
        <Probe />
      </FieldModeProvider>,
    );

    expect(screen.getByTestId("field-mode")).toHaveTextContent("false");
    await user.click(screen.getByRole("button", { name: "Toggle Field Mode" }));

    expect(screen.getByTestId("field-mode")).toHaveTextContent("true");
    expect(document.documentElement.getAttribute("data-field-mode")).toBe("true");
    expect(window.localStorage.getItem(fieldModeStorageKey("timmins", 7))).toBe("on");

    // Different user on the same tablet must not inherit user 7's override.
    rerender(
      <FieldModeProvider tenantSlug="timmins" userId={99}>
        <Probe />
      </FieldModeProvider>,
    );
    expect(screen.getByTestId("field-mode")).toHaveTextContent("false");
    expect(document.documentElement.hasAttribute("data-field-mode")).toBe(false);
  });
});
