import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { StatusPill } from "../../components/StatusPill";
import {
  getAddressServices,
  type GisAddressServicesResponse,
  type GisServiceLateral,
  updateServiceLateral,
} from "../../lib/gisApi";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";

interface Props {
  addressId: number;
  fallbackAddress?: string | null;
  canEditTieNotes?: boolean;
  canCreateWo?: boolean;
  onClose: () => void;
  onSelectAssetUid?: (assetUid: string) => void;
  onRunIsolation?: (assetUid: string) => void;
  onRunSewerTrace?: (assetUid: string) => void;
  onCreateWorkOrder?: (coords: [number, number], addressLabel: string) => void;
  onLateralUpdated?: () => void;
}

export function HouseServicePanel({
  addressId,
  fallbackAddress,
  canEditTieNotes = false,
  canCreateWo = false,
  onClose,
  onSelectAssetUid,
  onRunIsolation,
  onRunSewerTrace,
  onCreateWorkOrder,
  onLateralUpdated,
}: Props) {
  const queryClient = useQueryClient();
  const queryKey = ["gis-address-services", addressId] as const;

  const servicesQuery = useQuery<GisAddressServicesResponse, Error>({
    queryKey,
    queryFn: () => getAddressServices(addressId),
    staleTime: 30_000,
  });

  const data = servicesQuery.data;
  const address = data?.address;
  const laterals = data?.laterals ?? [];
  const waterLateral = laterals.find((l) => l.service_type === "water") ?? null;
  const sewerLateral = laterals.find((l) => l.service_type === "sewer") ?? null;

  const coords: [number, number] | null =
    address?.geometry?.type === "Point" && address.geometry.coordinates.length >= 2
      ? [address.geometry.coordinates[0], address.geometry.coordinates[1]]
      : null;

  const title = address?.full_address ?? fallbackAddress ?? `Address #${addressId}`;
  const eyebrow = address?.community ? `${address.community} · SERVICE` : "HOUSE SERVICE";

  function handleCopyCoords() {
    if (!coords) return;
    const formatted = `${coords[1].toFixed(6)}, ${coords[0].toFixed(6)}`;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(formatted);
    }
    showToast({ tone: "info", message: `Copied coordinates (${formatted}).` });
  }

  return (
    <aside
      className="absolute inset-x-2 bottom-2 z-20 max-h-[65vh] overflow-y-auto rounded-md border border-slate-700 bg-slate-900/95 p-4 backdrop-blur md:inset-x-auto md:bottom-auto md:right-4 md:top-16 md:max-h-[calc(100%-5rem)] md:w-96 md:overflow-y-auto"
      role="region"
      aria-label="House water and sewer service console"
    >
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="section-label">{eyebrow}</p>
          <h3 className="mt-0.5 text-base font-semibold tracking-tight text-slate-100">{title}</h3>
          {address?.postal_code && (
            <p className="font-mono text-[11px] uppercase tracking-wider text-slate-400">
              {address.postal_code}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="field-target flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded border border-slate-700 bg-slate-950/70 text-slate-300 transition-colors hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100"
        >
          <svg
            aria-hidden="true"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.25"
            strokeLinecap="round"
            className="h-4 w-4"
          >
            <line x1="6" y1="6" x2="18" y2="18" />
            <line x1="18" y1="6" x2="6" y2="18" />
          </svg>
        </button>
      </header>

      {servicesQuery.isLoading && (
        <p className="mt-3 font-mono text-xs text-slate-400">Loading service laterals…</p>
      )}

      {servicesQuery.isError && (
        <div className="mt-3">
          <Alert>{translateApiError(servicesQuery.error)}</Alert>
        </div>
      )}

      {address && (
        <div className="mt-3 space-y-3">
          {address.critical_facility_tag && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-100"
            >
              <span className="font-mono text-[11px] uppercase tracking-wider text-amber-200">
                Critical facility
              </span>
              <StatusPill tone="warning">
                {address.critical_facility_tag.replace(/_/g, " ")}
              </StatusPill>
            </div>
          )}

          <dl className="grid grid-cols-3 gap-2 rounded border border-slate-800 bg-slate-950/60 p-2.5 text-center">
            <div>
              <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                Occupancy
              </dt>
              <dd className="mt-0.5 truncate text-xs font-medium capitalize text-slate-200">
                {address.occupancy_type.replace(/_/g, " ")}
              </dd>
            </div>
            <div>
              <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                Units
              </dt>
              <dd className="mt-0.5 font-mono text-sm font-semibold text-slate-100 tabular-nums">
                {address.unit_count}
              </dd>
            </div>
            <div>
              <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                Est. People
              </dt>
              <dd className="mt-0.5 font-mono text-sm font-semibold text-slate-100 tabular-nums">
                {address.estimated_occupants}
              </dd>
            </div>
          </dl>

          {/* 3-Button Smart Action Strip - strictly one #67e8f9 primary CTA */}
          <div
            role="group"
            aria-label="House quick actions"
            className="grid grid-cols-3 gap-1.5 border-y border-dashed border-slate-800 py-2.5"
          >
            {waterLateral?.main_asset_uid && onRunIsolation ? (
              <Button
                size="sm"
                variant="primary"
                className="w-full"
                onClick={() => onRunIsolation(waterLateral.main_asset_uid!)}
              >
                Isolate
              </Button>
            ) : canCreateWo && coords && onCreateWorkOrder ? (
              <Button
                size="sm"
                variant="primary"
                className="w-full"
                onClick={() => onCreateWorkOrder(coords, title)}
              >
                New WO
              </Button>
            ) : (
              <Button size="sm" variant="primary" className="w-full" onClick={handleCopyCoords}>
                Copy GPS
              </Button>
            )}

            {sewerLateral?.main_asset_uid && onRunSewerTrace ? (
              <Button
                size="sm"
                variant="secondary"
                className="w-full"
                onClick={() => onRunSewerTrace(sewerLateral.main_asset_uid!)}
              >
                Sewer Trace
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                className="w-full"
                disabled={!waterLateral?.main_asset_uid || !onSelectAssetUid}
                onClick={() =>
                  waterLateral?.main_asset_uid && onSelectAssetUid?.(waterLateral.main_asset_uid)
                }
              >
                Water Main
              </Button>
            )}

            {canCreateWo && coords && onCreateWorkOrder && waterLateral?.main_asset_uid ? (
              <Button
                size="sm"
                variant="ghost"
                className="w-full"
                onClick={() => onCreateWorkOrder(coords, title)}
              >
                New WO
              </Button>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                className="w-full"
                disabled={!coords}
                onClick={handleCopyCoords}
              >
                Copy GPS
              </Button>
            )}
          </div>

          <div className="space-y-3">
            {laterals.length === 0 ? (
              <p className="rounded border border-dashed border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-400">
                No water or sewer service laterals linked to this civic address yet.
              </p>
            ) : (
              laterals.map((lat) => (
                <LateralCard
                  key={lat.id}
                  lateral={lat}
                  canEditTieNotes={canEditTieNotes}
                  onSelectAssetUid={onSelectAssetUid}
                  onSaved={async () => {
                    await queryClient.invalidateQueries({ queryKey });
                    onLateralUpdated?.();
                  }}
                />
              ))
            )}
          </div>
        </div>
      )}
    </aside>
  );
}

function LateralCard({
  lateral,
  canEditTieNotes,
  onSelectAssetUid,
  onSaved,
}: {
  lateral: GisServiceLateral;
  canEditTieNotes: boolean;
  onSelectAssetUid?: (assetUid: string) => void;
  onSaved: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(lateral.tie_notes ?? "");
  const [saveError, setSaveError] = useState<string | null>(null);

  const isWater = lateral.service_type === "water";
  const fixtureLabel = isWater ? "Curb Stop Tie Notes" : "Cleanout Tie Notes";
  const heading = isWater ? "Water Service · Curb Stop" : "Sewer Service · Cleanout";
  const inputId = `lateral-tie-notes-${lateral.id}`;

  const saveMutation = useMutation({
    mutationFn: (nextTieNotes: string | null) =>
      updateServiceLateral(lateral.id, { tie_notes: nextTieNotes }),
    onSuccess: async (updated, nextTieNotes) => {
      const previousValue = lateral.tie_notes ?? null;
      setEditing(false);
      setSaveError(null);
      await onSaved();
      if (previousValue !== nextTieNotes) {
        showToast({
          tone: "success",
          message: `Saved ${isWater ? "curb stop" : "cleanout"} tie notes.`,
          action: {
            label: "Undo",
            onClick: () => {
              void updateServiceLateral(updated.id, { tie_notes: previousValue })
                .then(() => onSaved())
                .then(() =>
                  showToast({
                    tone: "info",
                    message: `Reverted ${isWater ? "curb stop" : "cleanout"} tie notes.`,
                  }),
                )
                .catch((err) => showToast({ tone: "danger", message: translateApiError(err) }));
            },
          },
        });
      }
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        setEditing(false);
        setSaveError(null);
        showToast({
          tone: "info",
          message: `Saved ${isWater ? "curb stop" : "cleanout"} tie notes offline: will sync when you reconnect.`,
        });
        return;
      }
      setSaveError(translateApiError(err));
    },
  });

  function beginEdit() {
    setDraft(lateral.tie_notes ?? "");
    setSaveError(null);
    setEditing(true);
  }

  function handleSave() {
    const trimmed = draft.trim();
    saveMutation.mutate(trimmed ? trimmed : null);
  }

  return (
    <section className="rounded border border-slate-800 bg-slate-950/60 p-3">
      <div className="flex items-center justify-between gap-2 border-b border-dashed border-slate-800 pb-2">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={`inline-block h-2 w-2 rounded-full ${
              isWater ? "bg-cyan-400" : "bg-emerald-400"
            }`}
          />
          <h4 className="section-label-strong">{heading}</h4>
        </div>
        <StatusPill tone={lateral.status === "active" ? "success" : "neutral"}>
          {lateral.status}
        </StatusPill>
      </div>

      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <div>
          <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
            Material / Size
          </dt>
          <dd className="font-mono text-slate-200">
            {[lateral.material, lateral.diameter_mm ? `${lateral.diameter_mm}mm` : null]
              .filter(Boolean)
              .join(" · ") || "—"}
          </dd>
        </div>
        <div>
          <dt className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
            Connected Main
          </dt>
          <dd>
            {lateral.main_asset_uid ? (
              onSelectAssetUid ? (
                <button
                  type="button"
                  onClick={() => onSelectAssetUid(lateral.main_asset_uid!)}
                  className="font-mono text-signal hover:text-cyan-100 hover:underline"
                >
                  {lateral.main_asset_uid}
                </button>
              ) : (
                <span className="font-mono text-slate-200">{lateral.main_asset_uid}</span>
              )
            ) : (
              <span className="font-mono text-slate-400">Unlinked</span>
            )}
          </dd>
        </div>
      </dl>

      <div className="mt-2.5 border-t border-dashed border-slate-800 pt-2">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={editing ? inputId : undefined}
            className="font-mono text-[10px] uppercase tracking-wider text-slate-400"
          >
            {fixtureLabel}
          </label>
          {canEditTieNotes && !editing && (
            <button
              type="button"
              onClick={beginEdit}
              className="field-target inline-flex min-h-11 items-center rounded px-2 font-mono text-[10px] uppercase tracking-wider text-signal hover:bg-slate-800/70 hover:text-cyan-100"
            >
              Edit
            </button>
          )}
        </div>

        {editing ? (
          <div className="mt-1.5 space-y-2">
            <textarea
              id={inputId}
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={
                isWater
                  ? "e.g. 4.2m S of N lot line, 1.8m E of sidewalk edge"
                  : "e.g. Cleanout 2.1m W of driveway apron, depth 1.9m"
              }
              className="input mt-0 font-mono text-xs"
            />
            {saveError && <Alert>{saveError}</Alert>}
            <div className="flex items-center justify-end gap-1.5">
              <Button
                size="sm"
                variant="ghost"
                disabled={saveMutation.isPending}
                onClick={() => {
                  setEditing(false);
                  setSaveError(null);
                }}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={saveMutation.isPending}
                onClick={handleSave}
              >
                {saveMutation.isPending ? "Saving…" : "Save tie notes"}
              </Button>
            </div>
          </div>
        ) : (
          <p className="mt-1 whitespace-pre-wrap rounded border border-slate-800/80 bg-slate-900/70 px-2 py-1.5 font-mono text-xs text-slate-200">
            {lateral.tie_notes ? (
              lateral.tie_notes
            ) : (
              <span className="text-slate-400">No tie notes recorded.</span>
            )}
          </p>
        )}
      </div>
    </section>
  );
}
