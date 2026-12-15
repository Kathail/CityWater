import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Modal } from "../../components/Modal";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { DOMAIN_DOT } from "../../lib/theme";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import {
  type ServiceAreaKind,
  type ServiceAreaRead,
  createServiceArea,
  deleteServiceArea,
  listAdminServiceAreas,
  updateServiceArea,
} from "./api";
import { extractPolygons, geometryStats, parseServiceAreaGeoJson } from "./serviceAreaGeoJson";

const KINDS: { value: ServiceAreaKind; label: string; defaultColor: string }[] = [
  { value: "maintenance", label: "Maintenance district", defaultColor: "#fbbf24" },
  { value: "water_system", label: "Water system", defaultColor: "#22d3ee" },
  { value: "sewer_system", label: "Sewer system", defaultColor: "#34d399" },
  { value: "storm_system", label: "Storm system", defaultColor: "#a78bfa" },
];

function PolygonPreviewSvg({
  geometry,
  color,
  width = 84,
  height = 48,
}: {
  geometry: Record<string, unknown> | null;
  color: string;
  width?: number;
  height?: number;
}) {
  const pathData = useMemo(() => {
    if (!geometry) return null;
    try {
      const polys = extractPolygons(geometry);
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const poly of polys) {
        for (const ring of poly) {
          for (const [x, y] of ring) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (!Number.isFinite(minX)) return null;
      const pad = 4;
      const spanX = Math.max(maxX - minX, 1e-6);
      const spanY = Math.max(maxY - minY, 1e-6);
      const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
      const offsetX = (width - spanX * scale) / 2;
      const offsetY = (height - spanY * scale) / 2;

      const dParts: string[] = [];
      for (const poly of polys) {
        for (const ring of poly) {
          ring.forEach(([x, y], idx) => {
            const sx = (offsetX + (x - minX) * scale).toFixed(1);
            const sy = (height - offsetY - (y - minY) * scale).toFixed(1);
            dParts.push(`${idx === 0 ? "M" : "L"}${sx},${sy}`);
          });
          dParts.push("Z");
        }
      }
      return dParts.join(" ");
    } catch {
      return null;
    }
  }, [geometry, width, height]);

  if (!pathData) {
    return (
      <div
        style={{ width, height }}
        className="flex items-center justify-center rounded border border-dashed border-slate-800 bg-slate-950/60 font-mono text-[10px] text-slate-400"
      >
        No geom
      </div>
    );
  }

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
      className="rounded border border-slate-800 bg-slate-950/80"
    >
      <path d={pathData} fill={color} fillOpacity={0.22} stroke={color} strokeWidth={1.5} />
    </svg>
  );
}

export function AdminServiceAreasPage() {
  const qc = useQueryClient();
  const [kindFilter, setKindFilter] = useState<string>("");
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<ServiceAreaRead | null>(null);
  const [deleting, setDeleting] = useState<ServiceAreaRead | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const areasQuery = useQuery({
    queryKey: ["admin", "service-areas"],
    queryFn: () => listAdminServiceAreas(true),
  });

  const allAreas = useMemo(() => areasQuery.data?.items ?? [], [areasQuery.data]);
  const areaNameById = useMemo(
    () => new Map(allAreas.map((a) => [a.id, `${a.name} (${a.code})`])),
    [allAreas],
  );

  const filteredAreas = useMemo(
    () => (kindFilter ? allAreas.filter((a) => a.kind === kindFilter) : allAreas),
    [allAreas, kindFilter],
  );

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["admin", "service-areas"] });
    qc.invalidateQueries({ queryKey: ["service-areas"] });
    qc.invalidateQueries({ queryKey: ["map-overlays"] });
  };

  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteServiceArea(id),
    onSuccess: () => {
      showToast({ message: `Service area "${deleting?.name ?? ""}" deleted.`, tone: "info" });
      setDeleting(null);
      setDeleteError(null);
      refresh();
    },
    onError: (err) => setDeleteError(translateApiError(err)),
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="section-label">Spatial Boundaries</p>
          <p className="mt-1 text-sm text-slate-300">
            Manage maintenance districts and water, sewer, or storm system polygons used for
            territory routing and map overlays.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="area-kind-filter" className="sr-only">
            Filter by area kind
          </label>
          <select
            id="area-kind-filter"
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value)}
            className="input mt-0 w-auto"
          >
            <option value="">All kinds ({allAreas.length})</option>
            {KINDS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
          <Button onClick={() => setCreateOpen(true)}>+ Add service area</Button>
        </div>
      </div>

      {areasQuery.isLoading && <LoadingState />}
      {areasQuery.isError && (
        <ErrorState message="Failed to load service areas." retry={() => areasQuery.refetch()} />
      )}
      {areasQuery.data && filteredAreas.length === 0 && (
        <EmptyState
          title="No service areas found"
          hint={
            kindFilter
              ? "No areas match this kind filter."
              : "Upload a GeoJSON polygon or draw a bounding box to define your first district."
          }
          action={<Button onClick={() => setCreateOpen(true)}>+ Add service area</Button>}
        />
      )}
      {areasQuery.data && filteredAreas.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-slate-800 bg-slate-900">
          <table className="w-full text-sm">
            <thead className="bg-slate-800/50 text-left text-xs uppercase text-slate-400">
              <tr>
                <th scope="col" className="px-3 py-2">
                  Preview
                </th>
                <th scope="col" className="px-3 py-2">
                  Code &amp; Name
                </th>
                <th scope="col" className="px-3 py-2">
                  Kind
                </th>
                <th scope="col" className="px-3 py-2">
                  Parent
                </th>
                <th scope="col" className="px-3 py-2">
                  Geometry
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {filteredAreas.map((area) => {
                const stats = geometryStats(area.geometry);
                const kindMeta = KINDS.find((k) => k.value === area.kind);
                const swatch = area.color ?? kindMeta?.defaultColor ?? "#67e8f9";
                return (
                  <tr key={area.id} className="align-middle hover:bg-slate-800/30">
                    <td className="px-3 py-2">
                      <PolygonPreviewSvg geometry={area.geometry} color={swatch} />
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-medium text-slate-100">{area.name}</div>
                      <div className="font-mono text-xs text-signal">{area.code}</div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <span className="inline-flex items-center gap-1.5 text-xs text-slate-200">
                        <span
                          aria-hidden="true"
                          className={`inline-block h-2 w-2 rounded-full ${DOMAIN_DOT[area.kind] ?? "bg-signal"}`}
                        />
                        {kindMeta?.label ?? area.kind}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-300">
                      {area.parent_id
                        ? (areaNameById.get(area.parent_id) ?? `#${area.parent_id}`)
                        : "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-slate-400">
                      {stats.polygons} poly · {stats.vertices} pts
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      <div className="inline-flex gap-1.5">
                        <Button size="sm" variant="ghost" onClick={() => setEditing(area)}>
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => {
                            setDeleteError(null);
                            setDeleting(area);
                          }}
                        >
                          Delete
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {createOpen && (
        <ServiceAreaFormModal
          allAreas={allAreas}
          onClose={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            refresh();
          }}
        />
      )}

      {editing && (
        <ServiceAreaFormModal
          area={editing}
          allAreas={allAreas}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title={`Delete service area "${deleting.name}"?`}
          message="This soft-deletes the polygon and removes it from future territory routing and map overlays."
          confirmLabel="Delete area"
          confirmVariant="danger"
          busy={deleteMutation.isPending}
          errorMessage={deleteError}
          onConfirm={() => deleteMutation.mutate(deleting.id)}
          onCancel={() => {
            setDeleting(null);
            setDeleteError(null);
          }}
        />
      )}
    </div>
  );
}

function ServiceAreaFormModal({
  area,
  allAreas,
  onClose,
  onSaved,
}: {
  area?: ServiceAreaRead;
  allAreas: ServiceAreaRead[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const isEdit = Boolean(area);
  const [code, setCode] = useState(area?.code ?? "");
  const [name, setName] = useState(area?.name ?? "");
  const [kind, setKind] = useState<ServiceAreaKind>(area?.kind ?? "maintenance");
  const [color, setColor] = useState(area?.color ?? "");
  const [parentId, setParentId] = useState(area?.parent_id ? String(area.parent_id) : "");
  const [geojsonText, setGeojsonText] = useState(
    area?.geometry ? JSON.stringify(area.geometry, null, 2) : "",
  );
  const [bboxOpen, setBboxOpen] = useState(false);
  const [minLon, setMinLon] = useState("-79.45");
  const [minLat, setMinLat] = useState("43.62");
  const [maxLon, setMaxLon] = useState("-79.35");
  const [maxLat, setMaxLat] = useState("43.68");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const preview = useMemo(() => {
    if (!geojsonText.trim()) return { geometry: null, error: null };
    try {
      const parsed = parseServiceAreaGeoJson(geojsonText);
      return { geometry: parsed.geometry as Record<string, unknown>, error: null };
    } catch (e) {
      return { geometry: null, error: e instanceof Error ? e.message : "Invalid GeoJSON" };
    }
  }, [geojsonText]);

  const parentChoices = useMemo(
    () => allAreas.filter((a) => !area || a.id !== area.id),
    [allAreas, area],
  );

  const mutation = useMutation({
    mutationFn: (geometry: Record<string, unknown> | undefined) => {
      const parsedParent = parentId ? Number.parseInt(parentId, 10) : null;
      const trimmedColor = color.trim() || null;
      if (area) {
        return updateServiceArea(area.id, {
          code: code.trim(),
          name: name.trim(),
          kind,
          color: trimmedColor,
          parent_id: parsedParent,
          ...(geometry ? { geometry } : {}),
        });
      }
      if (!geometry) {
        return Promise.reject(new Error("GeoJSON polygon geometry is required."));
      }
      return createServiceArea({
        code: code.trim(),
        name: name.trim(),
        kind,
        color: trimmedColor,
        parent_id: parsedParent,
        geometry,
      });
    },
    onSuccess: (saved) => {
      showToast({
        message: `Service area "${saved.name}" ${isEdit ? "updated" : "created"}.`,
        tone: "success",
      });
      onSaved();
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  function onFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === "string" ? reader.result : "";
      try {
        const parsed = parseServiceAreaGeoJson(text);
        setGeojsonText(JSON.stringify(parsed.geometry, null, 2));
        if (!code.trim() && parsed.suggestedCode) setCode(parsed.suggestedCode);
        if (!name.trim() && parsed.suggestedName) setName(parsed.suggestedName);
        setErrorMessage(null);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Could not parse GeoJSON file.");
      }
    };
    reader.onerror = () => setErrorMessage("Failed to read uploaded file.");
    reader.readAsText(file);
  }

  function applyBoundingBox() {
    const x1 = Number.parseFloat(minLon);
    const y1 = Number.parseFloat(minLat);
    const x2 = Number.parseFloat(maxLon);
    const y2 = Number.parseFloat(maxLat);
    if (![x1, y1, x2, y2].every(Number.isFinite)) {
      setErrorMessage("All bounding box coordinates must be valid numbers.");
      return;
    }
    if (x1 >= x2 || y1 >= y2) {
      setErrorMessage("Min coordinates must be less than max coordinates.");
      return;
    }
    if (x1 < -180 || x2 > 180 || y1 < -90 || y2 > 90) {
      setErrorMessage("Coordinates must be within WGS84 bounds (-180..180, -90..90).");
      return;
    }
    const poly = {
      type: "Polygon",
      coordinates: [
        [
          [x1, y1],
          [x2, y1],
          [x2, y2],
          [x1, y2],
          [x1, y1],
        ],
      ],
    };
    setGeojsonText(JSON.stringify(poly, null, 2));
    setErrorMessage(null);
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!code.trim() || !name.trim()) {
      setErrorMessage("Code and name are required.");
      return;
    }
    let parsedGeom: Record<string, unknown> | undefined;
    if (geojsonText.trim()) {
      try {
        parsedGeom = parseServiceAreaGeoJson(geojsonText).geometry as Record<string, unknown>;
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Invalid GeoJSON polygon.");
        return;
      }
    } else if (!isEdit) {
      setErrorMessage("Upload or paste a GeoJSON Polygon / MultiPolygon.");
      return;
    }
    setErrorMessage(null);
    mutation.mutate(parsedGeom);
  }

  const previewColor =
    color.trim() || KINDS.find((k) => k.value === kind)?.defaultColor || "#67e8f9";

  return (
    <Modal
      open
      onClose={onClose}
      title={isEdit ? `Edit service area · ${area?.code}` : "Add service area"}
      eyebrow="Spatial Boundary"
      maxWidthClass="max-w-2xl"
      dismissible={!mutation.isPending}
    >
      <form onSubmit={onSubmit} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="area-code" className="section-label block">
              Code
            </label>
            <input
              id="area-code"
              data-autofocus
              type="text"
              required
              maxLength={64}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="e.g. NORTH_MAINT"
              className="input font-mono"
            />
          </div>
          <div>
            <label htmlFor="area-name" className="section-label block">
              Name
            </label>
            <input
              id="area-name"
              type="text"
              required
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. North Maintenance District"
              className="input"
            />
          </div>
          <div>
            <label htmlFor="area-kind" className="section-label block">
              Kind
            </label>
            <select
              id="area-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as ServiceAreaKind)}
              className="input"
            >
              {KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="area-parent" className="section-label block">
              Parent area (optional)
            </label>
            <select
              id="area-parent"
              value={parentId}
              onChange={(e) => setParentId(e.target.value)}
              className="input"
            >
              <option value="">None (top-level)</option>
              {parentChoices.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name} ({p.code})
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="area-color" className="section-label block">
              Map overlay color (optional hex)
            </label>
            <div className="mt-1 flex items-center gap-2">
              <input
                type="color"
                aria-label="Pick map overlay color"
                value={/^#[0-9a-fA-F]{6}$/.test(color) ? color : previewColor}
                onChange={(e) => setColor(e.target.value)}
                className="h-9 w-12 cursor-pointer rounded border border-slate-700 bg-slate-900 p-1"
              />
              <input
                id="area-color"
                type="text"
                maxLength={16}
                value={color}
                onChange={(e) => setColor(e.target.value)}
                placeholder={previewColor}
                className="input mt-0 max-w-[10rem] font-mono"
              />
              {color && (
                <Button type="button" size="sm" variant="ghost" onClick={() => setColor("")}>
                  Reset
                </Button>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-2 border-t border-dashed border-slate-800 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="area-geojson" className="section-label">
              Polygon GeoJSON (WGS84)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <label className="btn-secondary btn-sm cursor-pointer">
                Upload .geojson
                <input
                  type="file"
                  accept=".geojson,.json,application/geo+json,application/json"
                  onChange={onFileUpload}
                  className="sr-only"
                />
              </label>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setBboxOpen((v) => !v)}
              >
                {bboxOpen ? "Hide bbox helper" : "Generate rectangle…"}
              </Button>
            </div>
          </div>

          {bboxOpen && (
            <div className="grid gap-2 rounded border border-slate-800 bg-slate-950/70 p-3 sm:grid-cols-5">
              <div>
                <label htmlFor="bbox-min-lon" className="section-label block">
                  Min lon
                </label>
                <input
                  id="bbox-min-lon"
                  type="number"
                  step="any"
                  value={minLon}
                  onChange={(e) => setMinLon(e.target.value)}
                  className="input font-mono text-xs"
                />
              </div>
              <div>
                <label htmlFor="bbox-min-lat" className="section-label block">
                  Min lat
                </label>
                <input
                  id="bbox-min-lat"
                  type="number"
                  step="any"
                  value={minLat}
                  onChange={(e) => setMinLat(e.target.value)}
                  className="input font-mono text-xs"
                />
              </div>
              <div>
                <label htmlFor="bbox-max-lon" className="section-label block">
                  Max lon
                </label>
                <input
                  id="bbox-max-lon"
                  type="number"
                  step="any"
                  value={maxLon}
                  onChange={(e) => setMaxLon(e.target.value)}
                  className="input font-mono text-xs"
                />
              </div>
              <div>
                <label htmlFor="bbox-max-lat" className="section-label block">
                  Max lat
                </label>
                <input
                  id="bbox-max-lat"
                  type="number"
                  step="any"
                  value={maxLat}
                  onChange={(e) => setMaxLat(e.target.value)}
                  className="input font-mono text-xs"
                />
              </div>
              <div className="flex items-end">
                <Button type="button" size="sm" variant="secondary" onClick={applyBoundingBox}>
                  Apply
                </Button>
              </div>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
            <textarea
              id="area-geojson"
              rows={6}
              value={geojsonText}
              onChange={(e) => setGeojsonText(e.target.value)}
              placeholder='{"type":"Polygon","coordinates":[[[-79.45,43.62],[-79.35,43.62],[-79.35,43.68],[-79.45,43.68],[-79.45,43.62]]]}'
              className="input mt-0 font-mono text-xs"
            />
            <div className="flex flex-col items-center justify-center gap-1">
              <PolygonPreviewSvg
                geometry={preview.geometry}
                color={previewColor}
                width={150}
                height={110}
              />
              <span className="font-mono text-[10px] text-slate-400">
                {preview.error
                  ? "Invalid GeoJSON"
                  : preview.geometry
                    ? `${geometryStats(preview.geometry).polygons} poly · ${geometryStats(preview.geometry).vertices} pts`
                    : "Preview"}
              </span>
            </div>
          </div>
          {preview.error && <p className="text-xs text-rose-300">{preview.error}</p>}
        </div>

        {errorMessage && <Alert>{errorMessage}</Alert>}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={mutation.isPending}>
            {mutation.isPending ? "Saving…" : isEdit ? "Save changes" : "Create area"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
