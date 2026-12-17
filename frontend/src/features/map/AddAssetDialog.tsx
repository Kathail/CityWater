import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { isOfflineQueuedError } from "../../lib/apiClient";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import { useAssetClasses } from "../assets/hooks";
import { createAsset, type AssetOut } from "../assets/api";

interface Props {
  /** Click coordinates [lon, lat] to populate the asset's geometry */
  coords: [number, number];
  onClose: () => void;
  onCreated: (asset: AssetOut) => void;
}

export function AddAssetDialog({ coords, onClose, onCreated }: Props) {
  const classesQuery = useAssetClasses();
  const queryClient = useQueryClient();
  const [classCode, setClassCode] = useState("");
  const [material, setMaterial] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const pointClasses = (classesQuery.data ?? []).filter(
    (c) => c.geometry_type === "Point" && c.is_active,
  );

  const create = useMutation<AssetOut, Error>({
    mutationFn: () =>
      createAsset({
        class_code: classCode,
        geometry: { type: "Point", coordinates: coords },
        material: material || undefined,
      }),
    onSuccess: (asset) => {
      queryClient.invalidateQueries({ queryKey: ["assets"] });
      queryClient.invalidateQueries({ queryKey: ["tile-layers"] });
      onCreated(asset);
    },
    onError: (err) => {
      if (isOfflineQueuedError(err)) {
        showToast({
          tone: "info",
          message: "Asset creation saved offline: will sync when you reconnect.",
        });
        onClose();
        return;
      }
      setErrorMessage(translateApiError(err));
    },
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!classCode) {
      setErrorMessage("Pick a class");
      return;
    }
    setErrorMessage(null);
    create.mutate();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Add asset here"
      eyebrow={`${coords[0].toFixed(5)}, ${coords[1].toFixed(5)}`}
      maxWidthClass="max-w-md"
    >
      <form onSubmit={onSubmit} className="space-y-3">
        <label className="block">
          <span className="text-xs text-slate-300">Asset class</span>
          <select
            data-autofocus
            value={classCode}
            onChange={(e) => setClassCode(e.target.value)}
            required
            className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-sm text-slate-100"
          >
            <option value="">Pick a class…</option>
            {pointClasses.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name} ({c.code})
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs text-slate-400">
            Map creates Point assets only. Lines/polygons via API for now.
          </span>
        </label>

        <label className="block">
          <span className="text-xs text-slate-300">Material (optional)</span>
          <input
            value={material}
            onChange={(e) => setMaterial(e.target.value)}
            className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-sm text-slate-100"
          />
        </label>

        {errorMessage && <Alert>{errorMessage}</Alert>}

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={create.isPending}>
            {create.isPending ? "Creating…" : "Create asset"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
