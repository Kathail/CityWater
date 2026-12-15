import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Dash } from "../../components/Dash";
import { Modal } from "../../components/Modal";
import { StatusPill } from "../../components/StatusPill";
import { isOfflineQueuedError } from "../../lib/apiClient";
import {
  getLocateRequestPacket,
  locateRequestPdfUrl,
  saveLocateRequestPacket,
  type LocateRequestPacket,
} from "../../lib/incidentReportsApi";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import type { WorkOrderDetail } from "./api";

interface Props {
  wo: WorkOrderDetail;
  open: boolean;
  onClose: () => void;
  readOnly: boolean;
}

function formatCoords(
  coords: LocateRequestPacket["coordinates"],
  fallbackLocation: Record<string, unknown> | null,
): string | null {
  if (Array.isArray(coords) && coords.length >= 2) {
    return `${Number(coords[1]).toFixed(5)}, ${Number(coords[0]).toFixed(5)}`;
  }
  if (coords && typeof coords === "object" && "lat" in coords && "lon" in coords) {
    return `${Number(coords.lat).toFixed(5)}, ${Number(coords.lon).toFixed(5)}`;
  }
  if (
    fallbackLocation &&
    Array.isArray(fallbackLocation.coordinates) &&
    fallbackLocation.coordinates.length >= 2
  ) {
    const [lon, lat] = fallbackLocation.coordinates as [number, number];
    return `${Number(lat).toFixed(5)}, ${Number(lon).toFixed(5)}`;
  }
  return null;
}

function buildFallbackPlainText(wo: WorkOrderDetail, packet?: LocateRequestPacket): string {
  const provider = packet?.provider || "Ontario One Call / 811";
  const address =
    packet?.address ||
    wo.assets.find((a) => a.address_cached)?.address_cached ||
    "See GPS coordinates";
  const district = packet?.district || wo.areas.map((a) => a.name).join(", ") || "—";
  const coords = formatCoords(packet?.coordinates ?? null, wo.location) || "—";
  const depth =
    packet?.excavation_depth_m !== undefined && packet?.excavation_depth_m !== null
      ? `${packet.excavation_depth_m} m`
      : "2.4 m (standard water/sewer bury depth)";
  const urgency =
    packet?.urgency || (wo.priority === "emergency" ? "EMERGENCY (2-hour response)" : "Standard");
  const lines = [
    `LOCATE REQUEST — ${provider.toUpperCase()}`,
    `Work Order: ${wo.wo_number}`,
    `Urgency: ${urgency}`,
    `Civic Address / Location: ${address}`,
    ...(packet?.cross_street ? [`Nearest Cross Street: ${packet.cross_street}`] : []),
    `District / Service Area: ${district}`,
    `Primary Asset: ${packet?.asset_uid ?? wo.asset_uid ?? "—"}`,
    `Coordinates (Lat, Lon): ${coords}`,
    `Work Type: ${packet?.excavation_type ?? wo.category.replace(/_/g, " ")}`,
    `Estimated Depth: ${depth}`,
    `Description: ${packet?.work_description ?? wo.description ?? wo.title}`,
  ];
  if (packet?.contact_name || packet?.contact_phone) {
    lines.push(
      `Site Contact: ${[packet.contact_name, packet.contact_phone].filter(Boolean).join(" · ")}`,
    );
  }
  return lines.join("\n");
}

export function LocateRequestModal({ wo, open, onClose, readOnly }: Props) {
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);
  const [provider, setProvider] = useState("Ontario One Call");
  const [ticketNumber, setTicketNumber] = useState("");
  const [depthMeters, setDepthMeters] = useState("");
  const [notes, setNotes] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [linkedDone, setLinkedDone] = useState(false);

  const ids = {
    provider: useId(),
    ticket: useId(),
    depth: useId(),
    notes: useId(),
  };

  const packetQuery = useQuery({
    queryKey: ["work-order", wo.wo_number, "locate-request"],
    queryFn: () => getLocateRequestPacket(wo.wo_number),
    enabled: open,
  });

  const packet = packetQuery.data;

  const plainText = useMemo(() => {
    if (packet?.plain_text && packet.plain_text.trim()) return packet.plain_text;
    return buildFallbackPlainText(wo, packet);
  }, [wo, packet]);

  const coordsLabel = formatCoords(packet?.coordinates ?? null, wo.location);
  const addressLabel =
    packet?.address ?? wo.assets.find((a) => a.address_cached)?.address_cached ?? null;
  const districtLabel = packet?.district ?? (wo.areas.map((a) => a.name).join(", ") || null);
  const isEmergency =
    wo.priority === "emergency" || (packet?.urgency ?? "").toLowerCase().includes("emergency");

  const saveAndLink = useMutation({
    mutationFn: () =>
      saveLocateRequestPacket(wo.wo_number, {
        provider: provider.trim() || "Ontario One Call",
        ticket_number: ticketNumber.trim() || null,
        excavation_depth_m: depthMeters.trim() ? Number.parseFloat(depthMeters) : null,
        notes: notes.trim() || null,
      }),
    onSuccess: () => {
      setSaveError(null);
      setLinkedDone(true);
      void qc.invalidateQueries({ queryKey: ["work-order", wo.wo_number] });
      void qc.invalidateQueries({ queryKey: ["work-order", wo.wo_number, "locate-request"] });
      void qc.invalidateQueries({ queryKey: ["work-orders"] });
      showToast({
        tone: "success",
        message: "Locate request saved and linked to 811 clearance gate.",
      });
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        showToast({ tone: "info", message: err.message });
        onClose();
        return;
      }
      setSaveError(translateApiError(err));
    },
  });

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(plainText);
      setCopied(true);
      showToast({ tone: "info", message: "Locate request copied to clipboard." });
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      showToast({
        tone: "danger",
        message: "Could not access clipboard. Select and copy the text manually.",
      });
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Locate Request Packet · ${wo.wo_number}`}
      eyebrow="Ontario One Call / 811"
      maxWidthClass="max-w-2xl"
      dismissible={!saveAndLink.isPending}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={isEmergency ? "danger" : "info"} dot>
              {isEmergency ? "Emergency Locate" : "Standard Locate"}
            </StatusPill>
            {linkedDone && (
              <StatusPill tone="success" dot>
                Linked to 811 Gate
              </StatusPill>
            )}
          </div>
          {packetQuery.isFetching && (
            <span className="font-mono text-[11px] uppercase tracking-wider text-slate-400">
              Auto-filling from GIS…
            </span>
          )}
        </div>

        {packetQuery.isError && (
          <Alert>
            Server locate packet preview unavailable ({translateApiError(packetQuery.error)}).
            Showing work order &amp; GIS fallback details below.
          </Alert>
        )}

        <dl className="grid grid-cols-1 gap-3 rounded-md border border-slate-800 bg-slate-950/60 p-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="section-label">Civic address / street</dt>
            <dd className="mt-0.5 text-slate-100">{addressLabel ?? <Dash />}</dd>
          </div>
          <div>
            <dt className="section-label">District / cross street</dt>
            <dd className="mt-0.5 text-slate-200">
              {[districtLabel, packet?.cross_street].filter(Boolean).join(" · ") || <Dash />}
            </dd>
          </div>
          <div>
            <dt className="section-label">Primary asset</dt>
            <dd className="mt-0.5 font-mono text-xs text-slate-100">
              {packet?.asset_uid ?? wo.asset_uid ?? <Dash />}
            </dd>
          </div>
          <div>
            <dt className="section-label">Coordinates (Lat, Lon)</dt>
            <dd className="mt-0.5 font-mono text-xs text-slate-200">{coordsLabel ?? <Dash />}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="section-label">Excavation scope</dt>
            <dd className="mt-0.5 text-slate-200">
              {packet?.work_description ?? wo.description ?? wo.title}
            </dd>
          </div>
        </dl>

        {!readOnly && (
          <div className="grid grid-cols-1 gap-3 rounded-md border border-dashed border-slate-800 bg-slate-900/60 p-3 sm:grid-cols-3">
            <div>
              <label htmlFor={ids.provider} className="section-label block">
                Provider
              </label>
              <select
                id={ids.provider}
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                className="input"
              >
                <option value="Ontario One Call">Ontario One Call</option>
                <option value="811">811</option>
                <option value="Info-Excavation">Info-Excavation</option>
              </select>
            </div>
            <div>
              <label htmlFor={ids.ticket} className="section-label block">
                Ticket # (optional)
              </label>
              <input
                id={ids.ticket}
                type="text"
                maxLength={64}
                value={ticketNumber}
                onChange={(e) => setTicketNumber(e.target.value)}
                placeholder="ON1C-2026-…"
                className="input font-mono"
              />
            </div>
            <div>
              <label htmlFor={ids.depth} className="section-label block">
                Excavation depth (m)
              </label>
              <input
                id={ids.depth}
                type="number"
                min="0"
                step="0.1"
                value={depthMeters}
                onChange={(e) => setDepthMeters(e.target.value)}
                placeholder="2.4"
                className="input font-mono"
              />
            </div>
            <div className="sm:col-span-3">
              <label htmlFor={ids.notes} className="section-label block">
                Locate instructions (optional)
              </label>
              <input
                id={ids.notes}
                type="text"
                maxLength={500}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Mark both sides of street + boulevards 10m each way…"
                className="input"
              />
            </div>
          </div>
        )}

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <p className="section-label">Copy-ready portal summary</p>
            <Button type="button" size="sm" variant="secondary" onClick={() => void handleCopy()}>
              {copied ? "Copied!" : "Copy Plain Text"}
            </Button>
          </div>
          <pre
            aria-label="Locate request plain text"
            className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-slate-800 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-200"
          >
            {plainText}
          </pre>
        </div>

        {saveError && <Alert>{saveError}</Alert>}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-dashed border-slate-800 pt-3">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saveAndLink.isPending}>
            Close
          </Button>
          <a
            href={locateRequestPdfUrl(wo.wo_number)}
            download
            className="btn-secondary"
            aria-label={`Download locate request PDF for ${wo.wo_number}`}
          >
            Download PDF
          </a>
          {!readOnly && (
            <Button
              type="button"
              variant="primary"
              disabled={saveAndLink.isPending}
              onClick={() => {
                setSaveError(null);
                saveAndLink.mutate();
              }}
            >
              {saveAndLink.isPending ? "Saving…" : "Save & Link to 811 Clearance Gate"}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
