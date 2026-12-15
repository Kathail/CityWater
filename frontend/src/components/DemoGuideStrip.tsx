import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiJson } from "../lib/apiClient";
import { listWatermainBreakReports, watermainBreakReportPdfUrl } from "../lib/incidentReportsApi";
import { showToast } from "../lib/toast";

const DISMISS_STORAGE_KEY = "citywater.demoGuide.dismissed";

interface AssetLookupPage {
  items: Array<{ asset_uid: string }>;
}

function readDemoTourDismissed(): boolean {
  try {
    return window.sessionStorage.getItem(DISMISS_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeDemoTourDismissed(dismissed: boolean): void {
  try {
    if (dismissed) {
      window.sessionStorage.setItem(DISMISS_STORAGE_KEY, "1");
    } else {
      window.sessionStorage.removeItem(DISMISS_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in private browsing or restricted contexts.
  }
}

export interface DemoGuideStripProps {
  slug: string;
  dismissed?: boolean;
  onDismiss?: () => void;
}

/**
 * Slim, dismissible demo bar shown ONLY on the public `/try-demo` sandbox
 * tenant (`slug === "demo"`), combining the sandbox notice (`DEMO · Resets
 * nightly`), 1-click Quick Tour entry points into flagship Timmins
 * workflows, and a return link to `citywater.ca`.
 */
export function DemoGuideStrip({
  slug,
  dismissed: controlledDismissed,
  onDismiss,
}: DemoGuideStripProps) {
  const navigate = useNavigate();
  const [internalDismissed, setInternalDismissed] = useState<boolean>(readDemoTourDismissed);
  const [busyAction, setBusyAction] = useState<"isolate" | "sewer" | "pdf" | null>(null);

  const dismissed = controlledDismissed ?? internalDismissed;

  if (dismissed) {
    return null;
  }

  const encSlug = encodeURIComponent(slug);

  const handleIsolate = async () => {
    setBusyAction("isolate");
    try {
      const res = await apiJson<AssetLookupPage>("/api/v1/assets?class=WAT_MAIN&page_size=1");
      const uid = res.items[0]?.asset_uid;
      if (uid) {
        navigate(`/${encSlug}/map?isolate=${encodeURIComponent(uid)}`);
      } else {
        navigate(`/${encSlug}/map`);
      }
    } catch {
      navigate(`/${encSlug}/map`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSewerTrace = async () => {
    setBusyAction("sewer");
    try {
      let res = await apiJson<AssetLookupPage>("/api/v1/assets?class=SAN_MAIN&page_size=1");
      let uid = res.items[0]?.asset_uid;
      if (!uid) {
        res = await apiJson<AssetLookupPage>("/api/v1/assets?class=SEW_MAIN&page_size=1");
        uid = res.items[0]?.asset_uid;
      }
      if (uid) {
        navigate(`/${encSlug}/map?sewer_trace=${encodeURIComponent(uid)}`);
      } else {
        navigate(`/${encSlug}/map`);
      }
    } catch {
      navigate(`/${encSlug}/map`);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePreviewBreakPdf = async () => {
    setBusyAction("pdf");
    // Open tab synchronously inside click gesture so Safari/Edge/iPad popup blockers allow it.
    const previewTab = window.open("", "_blank");
    try {
      const res = await listWatermainBreakReports();
      const reportNumber = res.items[0]?.report_number;
      if (reportNumber) {
        const pdfUrl = watermainBreakReportPdfUrl(reportNumber);
        if (previewTab && !previewTab.closed) {
          previewTab.opener = null;
          previewTab.location.href = pdfUrl;
        } else {
          window.open(pdfUrl, "_blank", "noopener,noreferrer");
        }
        showToast({ message: `Opened ${reportNumber} PDF preview`, tone: "info" });
      } else {
        if (previewTab && !previewTab.closed) previewTab.close();
        navigate(`/${encSlug}/reports`);
      }
    } catch {
      if (previewTab && !previewTab.closed) previewTab.close();
      navigate(`/${encSlug}/reports`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDismiss = () => {
    writeDemoTourDismissed(true);
    setInternalDismissed(true);
    onDismiss?.();
  };

  return (
    <div
      role="region"
      aria-label="Guided demo workflows"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/95 px-4 py-2 text-xs print:hidden"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.2em] text-signal">
          <span>DEMO</span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span className="text-slate-300">Resets nightly</span>
        </span>
        <span aria-hidden="true" className="hidden text-slate-700 sm:inline">
          |
        </span>
        <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-slate-400">
          Quick Tour
        </span>
        <button
          type="button"
          disabled={busyAction !== null}
          onClick={handleIsolate}
          className="field-target inline-flex min-h-8 items-center rounded border border-signal/50 bg-signal/15 px-2.5 py-1 text-xs font-medium text-signal transition-colors hover:bg-signal/25 disabled:opacity-50"
        >
          {busyAction === "isolate" ? "Opening isolation…" : "Try: Isolate a Watermain Break"}
        </button>
        <button
          type="button"
          disabled={busyAction !== null}
          onClick={handleSewerTrace}
          className="field-target inline-flex min-h-8 items-center rounded border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:text-white disabled:opacity-50"
        >
          {busyAction === "sewer" ? "Tracing manholes…" : "Try: Find Sewer Jetting Manholes"}
        </button>
        <button
          type="button"
          disabled={busyAction !== null}
          onClick={handlePreviewBreakPdf}
          className="field-target inline-flex min-h-8 items-center rounded border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:text-white disabled:opacity-50"
        >
          {busyAction === "pdf" ? "Opening PDF…" : "Try: Preview a Break Report PDF"}
        </button>
      </div>
      <div className="flex items-center gap-3">
        <a
          href="https://citywater.ca"
          className="font-mono text-[10px] uppercase tracking-[0.18em] text-signal hover:text-cyan-100 hover:underline"
        >
          ← citywater.ca
        </a>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss guided tour"
          className="field-target inline-flex min-h-8 items-center rounded px-2 py-1 text-xs text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
