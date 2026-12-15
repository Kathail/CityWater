import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { StatusPill } from "../../components/StatusPill";
import { isOfflineQueuedError } from "../../lib/apiClient";
import {
  type MaterialPreset,
  type StampedPhotoMetadata,
  downloadShiftTimesheet,
  quickCompleteWoAsset,
} from "../../lib/fieldOpsApi";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import type { WoCategory, WorkOrderDetail } from "../work-orders/api";
import { FieldCameraButton } from "./FieldCameraButton";
import { SmartCommentComposer } from "./SmartCommentComposer";
import { TruckStockChips } from "./TruckStockChips";
import type { SelectedMaterialSummary } from "./smartCommentUtils";
import { useFieldMode } from "./useFieldMode";

export interface QuickCloseoutBarProps {
  woNumber: string;
  woCategory?: WoCategory;
  domain?: "water" | "sewer" | "storm";
  assetUid?: string | null;
  assetClassCode?: string | null;
  address?: string | null;
  /** Checked SOP step titles from the work order checklist / procedure runner. */
  checkedSteps?: string[];
  /** Optional task_data fields to merge on quick-complete. */
  taskData?: Record<string, unknown>;
  /** Disable write actions for completed/cancelled WOs or readonly roles. */
  readOnly?: boolean;
  /** Operator user_uid for shift timesheet export. */
  userUid?: string;
  /** Optional preloaded truck-stock presets (handy for tests or pre-fetched views). */
  materialPresets?: MaterialPreset[];
  /** Called after stop quick-complete succeeds (online or queued offline). */
  onCompleted?: (detail: WorkOrderDetail | null, queuedOffline: boolean) => void;
  /** Called whenever a Before/After field photo is captured. */
  onPhotoCaptured?: (meta: StampedPhotoMetadata, queuedOffline: boolean) => void;
}

/**
 * 1-Tap Field Closeout Bar designed for `WorkOrderDetailPage.tsx`.
 *
 * Combines `TruckStockChips`, `FieldCameraButton`, `SmartCommentComposer`,
 * 1-tap `Quick Complete Stop`, and 1-click `End Shift & Export Timesheet`
 * into a thumb-zone-friendly operations-console panel.
 */
export function QuickCloseoutBar({
  woNumber,
  woCategory,
  domain,
  assetUid,
  assetClassCode,
  address,
  checkedSteps = [],
  taskData,
  readOnly = false,
  userUid,
  materialPresets,
  onCompleted,
  onPhotoCaptured,
}: QuickCloseoutBarProps) {
  const queryClient = useQueryClient();
  const { fieldMode } = useFieldMode();

  const [selectedQtyByCode, setSelectedQtyByCode] = useState<Record<string, number>>({});
  const [knownPresets, setKnownPresets] = useState<MaterialPreset[]>(materialPresets ?? []);
  const [notes, setNotes] = useState("");
  const [photoCount, setPhotoCount] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<"csv" | "pdf" | null>(null);

  const selectedMaterialSummaries = useMemo<SelectedMaterialSummary[]>(() => {
    const byCode = new Map((materialPresets ?? knownPresets).map((p) => [p.code, p]));
    const list: SelectedMaterialSummary[] = [];
    for (const [code, quantity] of Object.entries(selectedQtyByCode)) {
      if (quantity <= 0) continue;
      const preset = byCode.get(code);
      list.push({
        code,
        description: preset?.description ?? code,
        quantity,
        unit: preset?.unit ?? null,
      });
    }
    return list;
  }, [selectedQtyByCode, materialPresets, knownPresets]);

  const completeMutation = useMutation({
    mutationFn: async () => {
      if (!assetUid) {
        throw new Error("Select a stop asset before quick-completing.");
      }
      const presetCodes = Object.entries(selectedQtyByCode)
        .filter(([, qty]) => qty > 0)
        .map(([code]) => code);
      const presetQuantities: Record<string, string> = {};
      for (const code of presetCodes) {
        presetQuantities[code] = String(selectedQtyByCode[code]);
      }
      return quickCompleteWoAsset(woNumber, assetUid, {
        notes: notes.trim() || null,
        task_data: taskData ?? null,
        preset_codes: presetCodes,
        preset_quantities: presetQuantities,
      });
    },
    onSuccess: (updatedWo) => {
      setErrorMessage(null);
      setSelectedQtyByCode({});
      setNotes("");
      queryClient.invalidateQueries({ queryKey: ["work-order", woNumber] });
      onCompleted?.(updatedWo, false);
      showToast({
        tone: "success",
        message: `Stop ${assetUid ?? ""} completed on ${woNumber}.`,
      });
    },
    onError: (err: Error) => {
      if (isOfflineQueuedError(err)) {
        setErrorMessage(null);
        setSelectedQtyByCode({});
        setNotes("");
        onCompleted?.(null, true);
        showToast({
          tone: "info",
          message: `Stop ${assetUid ?? ""} completion queued offline — will sync on reconnect.`,
        });
        return;
      }
      const msg = translateApiError(err);
      setErrorMessage(msg);
      showToast({ tone: "danger", message: msg });
    },
  });

  async function handleExportTimesheet(format: "csv" | "pdf") {
    setExportingFormat(format);
    try {
      const { filename } = await downloadShiftTimesheet(format, { user_uid: userUid });
      showToast({
        tone: "success",
        message: `Shift timesheet exported (${filename}).`,
      });
    } catch (err) {
      showToast({ tone: "danger", message: translateApiError(err) });
    } finally {
      setExportingFormat(null);
    }
  }

  return (
    <section
      aria-label="Field quick closeout"
      className={`console-panel ${fieldMode ? "border-signal/35" : ""}`}
    >
      <div className="console-panel-header">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <h2 className="section-label-strong">Field Quick Closeout</h2>
          {assetUid && <StatusPill tone="info">{assetUid}</StatusPill>}
          {address && <span className="truncate font-mono text-xs text-slate-400">{address}</span>}
        </div>
        <div className="flex items-center gap-2 font-mono text-[11px] text-slate-400">
          {selectedMaterialSummaries.length > 0 && (
            <span>{selectedMaterialSummaries.length} mat</span>
          )}
          {photoCount > 0 && <span>{photoCount} photo</span>}
        </div>
      </div>

      <div className="space-y-4 p-4">
        <TruckStockChips
          category={woCategory}
          domain={domain}
          assetClassCode={assetClassCode}
          selected={selectedQtyByCode}
          presets={materialPresets}
          disabled={readOnly || completeMutation.isPending}
          onChange={(next, loaded) => {
            setSelectedQtyByCode(next);
            if (loaded.length > 0) setKnownPresets(loaded);
          }}
        />

        <div className="border-t border-dashed border-slate-800 pt-4">
          <FieldCameraButton
            woNumber={woNumber}
            assetUid={assetUid}
            address={address}
            disabled={readOnly || completeMutation.isPending}
            onCaptured={(result) => {
              setPhotoCount((c) => c + 1);
              onPhotoCaptured?.(result.metadata, result.queuedOffline);
            }}
          />
        </div>

        <div className="border-t border-dashed border-slate-800 pt-4">
          <SmartCommentComposer
            woCategory={woCategory}
            assetUid={assetUid}
            address={address}
            checkedSteps={checkedSteps}
            selectedMaterials={selectedMaterialSummaries}
            value={notes}
            onChange={setNotes}
            disabled={readOnly || completeMutation.isPending}
          />
        </div>

        {errorMessage && <Alert variant="error">{errorMessage}</Alert>}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-slate-800 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              disabled={exportingFormat !== null}
              onClick={() => void handleExportTimesheet("csv")}
              className="field-target min-h-11 font-mono text-xs"
            >
              {exportingFormat === "csv" ? "Exporting…" : "End Shift & Export Timesheet"}
            </Button>
            <Button
              variant="ghost"
              disabled={exportingFormat !== null}
              aria-label="Export shift timesheet as PDF"
              onClick={() => void handleExportTimesheet("pdf")}
              className="field-target min-h-11 font-mono text-xs uppercase"
            >
              {exportingFormat === "pdf" ? "PDF…" : "PDF"}
            </Button>
          </div>

          <Button
            variant="primary"
            disabled={readOnly || !assetUid || completeMutation.isPending}
            onClick={() => completeMutation.mutate()}
            className="field-target min-h-12 px-5 text-sm font-semibold"
          >
            {completeMutation.isPending
              ? "Completing Stop…"
              : assetUid
                ? `Quick Complete ${assetUid}`
                : "Quick Complete Stop"}
          </Button>
        </div>
      </div>
    </section>
  );
}
