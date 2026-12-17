import { useQueryClient } from "@tanstack/react-query";
import { type ChangeEvent, useId, useRef, useState } from "react";
import { Alert } from "../../components/Alert";
import { StatusPill } from "../../components/StatusPill";
import { isOfflineQueuedError } from "../../lib/apiClient";
import {
  type PhotoStage,
  type StampedPhotoMetadata,
  buildStampedPhotoFilename,
  normalizeFieldPhotoFile,
  uploadStampedFieldPhoto,
} from "../../lib/fieldOpsApi";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import type { Attachment } from "../work-orders/api";

export interface CapturedFieldPhoto {
  metadata: StampedPhotoMetadata;
  attachment: Attachment | null;
  queuedOffline: boolean;
}

export interface FieldCameraButtonProps {
  woNumber: string;
  assetUid?: string | null;
  address?: string | null;
  /** Optional pre-resolved GPS coordinates; if omitted, best-effort browser geolocation is used. */
  coords?: { lat: number; lng: number } | null;
  disabled?: boolean;
  onCaptured?: (result: CapturedFieldPhoto) => void;
}

function getBestEffortCoords(): Promise<{ lat: number; lng: number } | null> {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 3000, maximumAge: 60_000 },
    );
  });
}

/**
 * Gloved-hand 44px+ Before / After camera capture control.
 *
 * Uses `<input type="file" accept="image/*" capture="environment">`,
 * auto-stamps GPS coordinates, street address, and asset ID onto the upload,
 * and submits directly to the existing WO photo attachment API (automatically
 * queueing offline in IndexedDB via `apiClient` when connectivity drops).
 */
export function FieldCameraButton({
  woNumber,
  assetUid,
  address,
  coords,
  disabled = false,
  onCaptured,
}: FieldCameraButtonProps) {
  const queryClient = useQueryClient();
  const beforeInputRef = useRef<HTMLInputElement>(null);
  const afterInputRef = useRef<HTMLInputElement>(null);
  const beforeId = useId();
  const afterId = useId();

  const [uploadingStage, setUploadingStage] = useState<PhotoStage | null>(null);
  const [captured, setCaptured] = useState<CapturedFieldPhoto[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function handleFileSelect(stage: PhotoStage, e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Reset input immediately so repeated shots of the same stage trigger onChange.
    e.target.value = "";
    if (!file) return;

    setErrorMessage(null);
    setUploadingStage(stage);
    const preparedFile = await normalizeFieldPhotoFile(file);
    const resolvedCoords = coords ?? (await getBestEffortCoords());
    const capturedAt = new Date();
    const { metadata: previewMeta } = buildStampedPhotoFilename({
      file: preparedFile,
      stage,
      assetUid,
      address,
      coords: resolvedCoords,
      capturedAt,
    });

    try {
      const { attachment, metadata } = await uploadStampedFieldPhoto({
        woNumber,
        file: preparedFile,
        stage,
        assetUid,
        address,
        coords: resolvedCoords,
        capturedAt,
      });
      const entry: CapturedFieldPhoto = {
        metadata,
        attachment,
        queuedOffline: false,
      };
      setCaptured((prev) => [entry, ...prev]);
      queryClient.invalidateQueries({ queryKey: ["work-order", woNumber] });
      onCaptured?.(entry);
      showToast({
        tone: "success",
        message: `${stage === "before" ? "Before" : "After"} photo uploaded (${metadata.filename}).`,
      });
    } catch (err) {
      if (isOfflineQueuedError(err)) {
        const entry: CapturedFieldPhoto = {
          metadata: previewMeta,
          attachment: null,
          queuedOffline: true,
        };
        setCaptured((prev) => [entry, ...prev]);
        onCaptured?.(entry);
        showToast({
          tone: "info",
          message: `${stage === "before" ? "Before" : "After"} photo queued offline: will upload on reconnect.`,
        });
      } else {
        const msg = translateApiError(err);
        setErrorMessage(msg);
        showToast({ tone: "danger", message: msg });
      }
    } finally {
      setUploadingStage(null);
    }
  }

  const busy = uploadingStage !== null;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="section-label">Before / After Site Photos</p>
        {(assetUid || address) && (
          <span className="font-mono text-[11px] text-slate-400">
            Auto-stamp: {[assetUid, address].filter(Boolean).join(" · ")}
          </span>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <input
          ref={beforeInputRef}
          id={beforeId}
          type="file"
          accept="image/*"
          capture="environment"
          aria-label="Capture before photo"
          className="sr-only"
          disabled={disabled || busy}
          onChange={(e) => void handleFileSelect("before", e)}
        />
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => beforeInputRef.current?.click()}
          className="field-target btn-secondary min-h-11 flex-1 sm:flex-none"
        >
          <span aria-hidden="true" className="font-mono text-xs text-signal">
            [CAM]
          </span>
          <span>{uploadingStage === "before" ? "Uploading Before…" : "Before Photo"}</span>
        </button>

        <input
          ref={afterInputRef}
          id={afterId}
          type="file"
          accept="image/*"
          capture="environment"
          aria-label="Capture after photo"
          className="sr-only"
          disabled={disabled || busy}
          onChange={(e) => void handleFileSelect("after", e)}
        />
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => afterInputRef.current?.click()}
          className="field-target btn-secondary min-h-11 flex-1 sm:flex-none"
        >
          <span aria-hidden="true" className="font-mono text-xs text-emerald-300">
            [CAM]
          </span>
          <span>{uploadingStage === "after" ? "Uploading After…" : "After Photo"}</span>
        </button>
      </div>

      {errorMessage && <Alert variant="error">{errorMessage}</Alert>}

      {captured.length > 0 && (
        <ul className="space-y-1.5" aria-label="Captured photos this stop">
          {captured.map((item) => (
            <li
              key={`${item.metadata.filename}-${item.metadata.capturedAt}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-200"
            >
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <StatusPill tone={item.metadata.stage === "before" ? "info" : "success"}>
                  {item.metadata.stage}
                </StatusPill>
                <span className="truncate font-mono text-[11px] text-slate-200">
                  {item.metadata.filename}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-slate-400">
                {item.metadata.coords && (
                  <span>
                    GPS {item.metadata.coords.lat.toFixed(4)}, {item.metadata.coords.lng.toFixed(4)}
                  </span>
                )}
                {item.queuedOffline && <StatusPill tone="warning">Queued Offline</StatusPill>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
