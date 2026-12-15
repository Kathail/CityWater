import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { translateApiError } from "../../lib/translateApiError";
import { importAssets, type AssetClassOut, type ImportResult } from "./api";

interface Props {
  onClose: () => void;
}

export function ImportDialog({ onClose }: Props) {
  const queryClient = useQueryClient();
  const cachedClasses = queryClient.getQueryData<AssetClassOut[]>(["asset-classes"]) ?? [];
  const [file, setFile] = useState<File | null>(null);
  const [onConflict, setOnConflict] = useState<"skip" | "update">("skip");
  const [defaultClassCode, setDefaultClassCode] = useState("");
  const [gpkgLayer, setGpkgLayer] = useState("");
  const [dryRun, setDryRun] = useState(false);
  const [lastWasDryRun, setLastWasDryRun] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isGpkg = !!file && file.name.toLowerCase().endsWith(".gpkg");

  const upload = useMutation<ImportResult, Error, boolean>({
    mutationFn: (isDryRun) => {
      if (!file) throw new Error("Pick a file first");
      return importAssets({
        file,
        on_conflict: onConflict,
        dry_run: isDryRun,
        default_class_code: defaultClassCode.trim() || undefined,
        layer: isGpkg && gpkgLayer.trim() ? gpkgLayer.trim() : undefined,
      });
    },
    onSuccess: (_data, isDryRun) => {
      setLastWasDryRun(isDryRun);
      if (!isDryRun) {
        queryClient.invalidateQueries({ queryKey: ["assets"] });
        queryClient.invalidateQueries({ queryKey: ["asset"] });
        queryClient.invalidateQueries({ queryKey: ["tile-layers"] });
        queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      }
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    upload.mutate(dryRun);
  }

  return (
    <Modal open onClose={onClose} title="Import assets" dismissible={!upload.isPending}>
      <form onSubmit={onSubmit} className="space-y-3">
        <p className="text-xs text-slate-400">
          CSV (Point-only), GeoJSON, zipped ESRI Shapefile (.zip), or GeoPackage (.gpkg) in WGS84
          (EPSG:4326). Max 10 MB.
        </p>

        <label className="block">
          <span className="text-xs text-slate-300">File</span>
          <input
            type="file"
            accept=".csv,.json,.geojson,.zip,.gpkg,application/geo+json,text/csv,application/zip,application/geopackage+sqlite3"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="mt-1 block w-full text-sm"
          />
        </label>

        <label className="block">
          <span className="text-xs text-slate-300">
            Default asset class (optional — for GIS layers without a{" "}
            <code className="font-mono">class_code</code> column)
          </span>
          <input
            type="text"
            list="import-asset-class-list"
            value={defaultClassCode}
            onChange={(e) => setDefaultClassCode(e.target.value)}
            placeholder="e.g. WAT_HYD"
            className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-sm font-mono text-slate-100"
          />
          {cachedClasses.length > 0 && (
            <datalist id="import-asset-class-list">
              {cachedClasses.map((ac) => (
                <option key={ac.code} value={ac.code}>
                  {ac.name} ({ac.geometry_type})
                </option>
              ))}
            </datalist>
          )}
        </label>

        {isGpkg && (
          <label className="block">
            <span className="text-xs text-slate-300">
              GeoPackage layer name (optional — defaults to first feature layer)
            </span>
            <input
              type="text"
              value={gpkgLayer}
              onChange={(e) => setGpkgLayer(e.target.value)}
              placeholder="e.g. hydrants"
              className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-sm font-mono text-slate-100"
            />
          </label>
        )}

        <div className="flex flex-col gap-3 sm:flex-row sm:gap-4">
          <label className="block flex-1">
            <span className="text-xs text-slate-300">If asset_uid already exists</span>
            <select
              value={onConflict}
              onChange={(e) => setOnConflict(e.target.value as "skip" | "update")}
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm bg-slate-900"
            >
              <option value="skip">Skip (default)</option>
              <option value="update">Update existing</option>
            </select>
          </label>
          <label className="flex items-end gap-2 text-sm pb-1">
            <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
            <span>Dry run (validate only)</span>
          </label>
        </div>

        {errorMessage && <Alert>{errorMessage}</Alert>}

        {upload.data && (
          <div className="rounded border border-slate-800 bg-slate-800/50 p-3 space-y-2">
            <p className="text-sm font-medium text-slate-100">
              {lastWasDryRun ? "Dry-run result" : "Import complete"}
            </p>
            <ul className="text-sm text-slate-200">
              <li>Created: {upload.data.summary.created}</li>
              <li>Updated: {upload.data.summary.updated}</li>
              <li>Skipped: {upload.data.summary.skipped}</li>
              <li>Failed: {upload.data.summary.failed}</li>
            </ul>
            {upload.data.errors.length > 0 && (
              <details className="text-xs">
                <summary className="cursor-pointer text-slate-300 hover:text-slate-100">
                  {upload.data.errors.length} error
                  {upload.data.errors.length === 1 ? "" : "s"} — show
                </summary>
                <ul className="mt-2 space-y-1 max-h-40 overflow-auto">
                  {upload.data.errors.map((e, i) => (
                    <li key={i} className="text-slate-200">
                      <span className="font-mono text-slate-400">row {e.row}</span> —{" "}
                      <span className="font-mono">{e.code}</span>: {e.message}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            {upload.data ? "Close" : "Cancel"}
          </Button>
          {upload.data && lastWasDryRun && (
            <Button
              type="button"
              disabled={!file || upload.isPending}
              onClick={() => {
                setErrorMessage(null);
                setDryRun(false);
                upload.mutate(false);
              }}
            >
              {upload.isPending ? "Importing…" : "Run real import"}
            </Button>
          )}
          {!upload.data && (
            <Button type="submit" disabled={!file || upload.isPending}>
              {upload.isPending ? "Uploading…" : dryRun ? "Run dry-run" : "Import"}
            </Button>
          )}
        </div>
      </form>
    </Modal>
  );
}
