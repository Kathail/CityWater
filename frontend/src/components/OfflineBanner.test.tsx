import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetDBForTests,
  _resetNetworkStatusForTests,
  clearMutations,
  reportNetworkFailure,
  reportNetworkSuccess,
  setActiveSessionOwner,
} from "../lib/offline";
import { OfflineBanner } from "./OfflineBanner";

describe("OfflineBanner", () => {
  beforeEach(async () => {
    _resetNetworkStatusForTests(true);
    setActiveSessionOwner(null);
    await clearMutations().catch(() => {});
    _resetDBForTests();
  });

  afterEach(() => {
    _resetNetworkStatusForTests(true);
    setActiveSessionOwner(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("does NOT show OFFLINE when navigator.onLine is falsely false on load while /healthz succeeds", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ db: "ok", version: "1.0.0", environment: "production" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(<OfflineBanner onOpenConflicts={vi.fn()} />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/healthz",
        expect.objectContaining({ credentials: "omit", cache: "no-store" }),
      );
    });

    expect(screen.queryByText(/offline/i)).not.toBeInTheDocument();
  });

  it("shows OFFLINE when navigator.onLine is false and /healthz probe fails with a network error", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    render(<OfflineBanner onOpenConflicts={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText(/offline/i)).toBeInTheDocument();
    });
  });

  it("does NOT flash OFFLINE on a spurious window offline event when /healthz still succeeds", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ db: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(<OfflineBanner onOpenConflicts={vi.fn()} />);
    expect(screen.queryByText(/offline/i)).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new Event("offline"));
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText(/offline/i)).not.toBeInTheDocument();
  });

  it("shows OFFLINE on live network failure and clears automatically when live traffic succeeds", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);

    render(<OfflineBanner onOpenConflicts={vi.fn()} />);
    await waitFor(() => {
      expect(screen.queryByText(/offline/i)).not.toBeInTheDocument();
    });

    act(() => {
      reportNetworkFailure();
    });
    expect(screen.getByText(/offline/i)).toBeInTheDocument();

    act(() => {
      reportNetworkSuccess();
    });
    expect(screen.queryByText(/offline/i)).not.toBeInTheDocument();
  });
});
