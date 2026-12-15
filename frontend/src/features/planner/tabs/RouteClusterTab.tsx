import { useId, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { Panel } from "../../../components/Panel";
import { EmptyState } from "../../../components/States";
import {
  PLANNER_ASSET_CLASSES,
  commitRouteClusters,
  previewRouteClusters,
  type ClusterAssetStatusFilter,
  type ClusterCommitResponse,
  type ClusterPreviewResponse,
  type RouteClusterCandidate,
} from "../../../lib/plannerApi";
import { showToast } from "../../../lib/toast";
import { translateApiError } from "../../../lib/translateApiError";
import { CLUSTER_COLORS, SafeWoLink } from "../plannerShared";

export function RouteClustersTab({
  canManage,
  tenantSlug,
}: {
  canManage: boolean;
  tenantSlug?: string;
}) {
  const queryClient = useQueryClient();
  const [classCode, setClassCode] = useState("WAT_HYD");
  const [statusFilter, setStatusFilter] = useState<ClusterAssetStatusFilter>("overdue");
  const [maxStops, setMaxStops] = useState("15");
  const [maxRadiusM, setMaxRadiusM] = useState("800");
  const [titlePrefix, setTitlePrefix] = useState("");
  const [priority, setPriority] = useState<"emergency" | "high" | "normal" | "low">("normal");
  const [scheduledFor, setScheduledFor] = useState("");

  const [preview, setPreview] = useState<ClusterPreviewResponse | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [focusedClusterId, setFocusedClusterId] = useState<string | null>(null);
  const [commitResult, setCommitResult] = useState<ClusterCommitResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const classId = useId();
  const statusId = useId();
  const stopsId = useId();
  const radiusId = useId();
  const prefixId = useId();
  const priorityId = useId();
  const schedId = useId();

  const previewMut = useMutation({
    mutationFn: previewRouteClusters,
    onSuccess: (res) => {
      setErrorMessage(null);
      setCommitResult(null);
      setPreview(res);
      setSelectedIds(new Set(res.clusters.map((c) => c.cluster_id)));
      setFocusedClusterId(res.clusters[0]?.cluster_id ?? null);
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  const commitMut = useMutation({
    mutationFn: commitRouteClusters,
    onSuccess: (res) => {
      setErrorMessage(null);
      setCommitResult(res);
      showToast({
        tone: "success",
        message: `Created ${res.created_count} multi-stop route work order(s).`,
      });
      void queryClient.invalidateQueries({ queryKey: ["planner", "compliance"] });
      void queryClient.invalidateQueries({ queryKey: ["planner", "forecast"] });
    },
    onError: (err) => setErrorMessage(translateApiError(err)),
  });

  const handlePreview = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedStops = Math.max(1, Number(maxStops) || 15);
    const parsedRadius = Math.max(50, Number(maxRadiusM) || 800);
    previewMut.mutate({
      class_code: classCode,
      status: statusFilter,
      max_stops: parsedStops,
      max_radius_m: parsedRadius,
    });
  };

  const toggleCluster = (clusterId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(clusterId)) next.delete(clusterId);
      else next.add(clusterId);
      return next;
    });
  };

  const selectedClusters = useMemo(
    () => (preview?.clusters ?? []).filter((c) => selectedIds.has(c.cluster_id)),
    [preview, selectedIds],
  );

  const selectedTotals = useMemo(() => {
    let stops = 0;
    let hours = 0;
    for (const c of selectedClusters) {
      stops += c.stop_count;
      hours += c.estimated_hours;
    }
    return { stops, hours };
  }, [selectedClusters]);

  const handleCommit = () => {
    if (selectedClusters.length === 0) return;
    commitMut.mutate({
      class_code: classCode,
      title_prefix: titlePrefix.trim() || undefined,
      priority,
      scheduled_for: scheduledFor || null,
      clusters: selectedClusters.map((c) => ({
        cluster_id: c.cluster_id,
        name: c.name,
        asset_uids: c.stops.map((s) => s.asset_uid),
        estimated_hours: c.estimated_hours,
      })),
    });
  };

  const hasClusters = Boolean(preview && preview.clusters.length > 0);

  return (
    <div className="space-y-4">
      <Panel title="Spatial batch cluster generator">
        <form onSubmit={handlePreview} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label htmlFor={classId} className="section-label">
                Class
              </label>
              <select
                id={classId}
                className="input"
                value={classCode}
                onChange={(e) => setClassCode(e.target.value)}
              >
                {PLANNER_ASSET_CLASSES.map((ac) => (
                  <option key={ac.code} value={ac.code}>
                    {ac.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor={statusId} className="section-label">
                Status
              </label>
              <select
                id={statusId}
                className="input"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as ClusterAssetStatusFilter)}
              >
                <option value="overdue">Overdue PM</option>
                <option value="due_quarter">Due This Quarter</option>
                <option value="active">Active Assets</option>
                <option value="all">All Statuses</option>
              </select>
            </div>

            <div>
              <label htmlFor={stopsId} className="section-label">
                Max Stops
              </label>
              <input
                id={stopsId}
                type="number"
                min={1}
                max={100}
                className="input font-mono"
                value={maxStops}
                onChange={(e) => setMaxStops(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor={radiusId} className="section-label">
                Max Radius (m)
              </label>
              <input
                id={radiusId}
                type="number"
                min={50}
                max={25000}
                step={50}
                className="input font-mono"
                value={maxRadiusM}
                onChange={(e) => setMaxRadiusM(e.target.value)}
              />
            </div>

            <div className="flex items-end">
              <Button
                type="submit"
                variant={hasClusters && canManage ? "secondary" : "primary"}
                className="w-full"
                disabled={previewMut.isPending}
              >
                {previewMut.isPending ? "Clustering…" : "Preview Clusters"}
              </Button>
            </div>
          </div>
        </form>
      </Panel>

      {errorMessage && <Alert variant="error">{errorMessage}</Alert>}

      {commitResult && (
        <Alert variant="success">
          <div className="space-y-1">
            <p className="font-medium">
              Committed {commitResult.created_count} multi-stop route work order(s):
            </p>
            <div className="flex flex-wrap gap-2">
              {commitResult.work_orders.map((wo) => (
                <span
                  key={wo.wo_number}
                  className="inline-flex items-center gap-1.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-xs"
                >
                  <SafeWoLink slug={tenantSlug} woNumber={wo.wo_number} />
                  <span className="text-slate-300">({wo.stop_count} stops)</span>
                </span>
              ))}
            </div>
          </div>
        </Alert>
      )}

      {!preview && !previewMut.isPending && (
        <Panel title="Spatial route preview">
          <EmptyState
            title="Configure parameters and run Preview Clusters"
            hint="PostGIS geographic clustering groups nearby assets into balanced crew routes before committing work orders."
          />
        </Panel>
      )}

      {preview && preview.clusters.length === 0 && (
        <Panel title="Spatial route preview">
          <EmptyState
            title="No candidate clusters found"
            hint="Try expanding Max Radius (m) or switching Status to include Due This Quarter or Active assets."
          />
        </Panel>
      )}

      {preview && preview.clusters.length > 0 && (
        <>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
            <Panel
              title="Spatial cluster map preview"
              trailing={
                <span className="font-mono text-xs text-slate-400">
                  {preview.clusters.length} cluster(s) · {preview.total_stops} stops
                </span>
              }
            >
              <ClusterSpatialSvg
                clusters={preview.clusters}
                selectedIds={selectedIds}
                focusedClusterId={focusedClusterId}
                onFocusCluster={setFocusedClusterId}
              />
            </Panel>

            <Panel
              title="Candidate route clusters"
              trailing={
                <div className="flex items-center gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setSelectedIds(new Set(preview.clusters.map((c) => c.cluster_id)))
                    }
                  >
                    Select all
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>
                    Clear
                  </Button>
                </div>
              }
            >
              <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                {preview.clusters.map((cluster, idx) => {
                  const color = CLUSTER_COLORS[idx % CLUSTER_COLORS.length];
                  const isSelected = selectedIds.has(cluster.cluster_id);
                  const isFocused = focusedClusterId === cluster.cluster_id;
                  return (
                    <div
                      key={cluster.cluster_id}
                      onMouseEnter={() => setFocusedClusterId(cluster.cluster_id)}
                      className={`rounded-md border p-3 transition-colors ${
                        isFocused
                          ? "border-signal/60 bg-slate-900"
                          : isSelected
                            ? "border-slate-700 bg-slate-900/70"
                            : "border-slate-800/80 bg-slate-950/40 opacity-75"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <label className="flex cursor-pointer items-start gap-2.5">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleCluster(cluster.cluster_id)}
                            aria-label={`Select ${cluster.name}`}
                            className="mt-0.5"
                          />
                          <div>
                            <div className="flex items-center gap-2">
                              <span
                                aria-hidden="true"
                                className="inline-block h-2.5 w-2.5 rounded-full"
                                style={{ backgroundColor: color }}
                              />
                              <span className="text-sm font-medium text-slate-100">
                                {cluster.name}
                              </span>
                            </div>
                            <p className="mt-0.5 font-mono text-xs text-slate-400">
                              {cluster.stop_count} stops · {cluster.estimated_hours.toFixed(1)} hrs
                              · {Math.round(cluster.radius_m)} m radius
                            </p>
                          </div>
                        </label>
                        <span className="font-mono text-[11px] text-slate-400">C{idx + 1}</span>
                      </div>

                      <div className="mt-2 flex flex-wrap gap-1">
                        {cluster.stops.slice(0, 6).map((stop) => (
                          <span
                            key={stop.asset_uid}
                            className="rounded border border-slate-800 bg-slate-950 px-1.5 py-0.5 font-mono text-[11px] text-slate-300"
                          >
                            {stop.asset_uid}
                          </span>
                        ))}
                        {cluster.stops.length > 6 && (
                          <span className="font-mono text-[11px] text-slate-400">
                            +{cluster.stops.length - 6} more
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </Panel>
          </div>

          {canManage && (
            <div className="rounded-md border border-signal/30 bg-signal/5 p-4 space-y-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor={prefixId} className="section-label">
                    Route title prefix
                  </label>
                  <input
                    id={prefixId}
                    type="text"
                    className="input"
                    placeholder="e.g. Spring Hydrant Flushing"
                    value={titlePrefix}
                    onChange={(e) => setTitlePrefix(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor={priorityId} className="section-label">
                    WO priority
                  </label>
                  <select
                    id={priorityId}
                    className="input"
                    value={priority}
                    onChange={(e) =>
                      setPriority(e.target.value as "emergency" | "high" | "normal" | "low")
                    }
                  >
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                    <option value="low">Low</option>
                    <option value="emergency">Emergency</option>
                  </select>
                </div>
                <div>
                  <label htmlFor={schedId} className="section-label">
                    Scheduled date
                  </label>
                  <input
                    id={schedId}
                    type="date"
                    className="input font-mono"
                    value={scheduledFor}
                    onChange={(e) => setScheduledFor(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-dashed border-signal/30 pt-3">
                <p className="font-mono text-xs text-slate-200">
                  {selectedClusters.length} selected · {selectedTotals.stops} stops ·{" "}
                  {selectedTotals.hours.toFixed(1)} est. hrs
                </p>
                <Button
                  variant="primary"
                  disabled={selectedClusters.length === 0 || commitMut.isPending}
                  onClick={handleCommit}
                >
                  {commitMut.isPending ? "Committing…" : "Commit Selected Routes"}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ClusterSpatialSvg({
  clusters,
  selectedIds,
  focusedClusterId,
  onFocusCluster,
}: {
  clusters: RouteClusterCandidate[];
  selectedIds: Set<string>;
  focusedClusterId: string | null;
  onFocusCluster: (id: string) => void;
}) {
  const width = 640;
  const height = 340;
  const pad = 36;

  const projection = useMemo(() => {
    const allPoints: Array<[number, number]> = [];
    for (const c of clusters) {
      allPoints.push(c.centroid);
      for (const s of c.stops) {
        allPoints.push([s.lng, s.lat]);
      }
    }
    if (allPoints.length === 0) {
      return {
        minLng: 0,
        maxLng: 1,
        minLat: 0,
        maxLat: 1,
        toXY: () => [width / 2, height / 2] as [number, number],
      };
    }
    let minLng = Infinity;
    let maxLng = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const [lng, lat] of allPoints) {
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    const spanLng = Math.max(maxLng - minLng, 0.002);
    const spanLat = Math.max(maxLat - minLat, 0.002);
    const toXY = (lng: number, lat: number): [number, number] => {
      const x = pad + ((lng - minLng) / spanLng) * (width - pad * 2);
      const y = height - pad - ((lat - minLat) / spanLat) * (height - pad * 2);
      return [x, y];
    };
    return { minLng, maxLng, minLat, maxLat, toXY };
  }, [clusters]);

  const focusedCluster = clusters.find((c) => c.cluster_id === focusedClusterId) ?? clusters[0];

  return (
    <div className="space-y-2">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`Spatial preview of ${clusters.length} clustered routes`}
        className="w-full rounded border border-slate-800 bg-slate-950"
      >
        {/* Subtle coordinate grid hairlines */}
        {[0.25, 0.5, 0.75].map((frac) => (
          <g key={frac}>
            <line
              x1={pad}
              x2={width - pad}
              y1={pad + frac * (height - pad * 2)}
              y2={pad + frac * (height - pad * 2)}
              stroke="#1e293b"
              strokeDasharray="4 4"
            />
            <line
              x1={pad + frac * (width - pad * 2)}
              x2={pad + frac * (width - pad * 2)}
              y1={pad}
              y2={height - pad}
              stroke="#1e293b"
              strokeDasharray="4 4"
            />
          </g>
        ))}

        {/* Cluster route paths, envelopes, and stops */}
        {clusters.map((cluster, idx) => {
          const color = CLUSTER_COLORS[idx % CLUSTER_COLORS.length];
          const isSelected = selectedIds.has(cluster.cluster_id);
          const isFocused = focusedClusterId === cluster.cluster_id;
          const opacity = isSelected ? 1 : 0.28;
          const [cx, cy] = projection.toXY(cluster.centroid[0], cluster.centroid[1]);

          const stopCoords = cluster.stops.map((s) => projection.toXY(s.lng, s.lat));
          let maxDistPx = 18;
          for (const [sx, sy] of stopCoords) {
            const d = Math.hypot(sx - cx, sy - cy);
            if (d + 10 > maxDistPx) maxDistPx = d + 10;
          }

          const polylinePoints = stopCoords
            .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
            .join(" ");

          return (
            <g
              key={cluster.cluster_id}
              opacity={opacity}
              onClick={() => onFocusCluster(cluster.cluster_id)}
              className="cursor-pointer"
            >
              <circle
                cx={cx}
                cy={cy}
                r={Math.min(maxDistPx, 110)}
                fill={color}
                fillOpacity={isFocused ? 0.14 : 0.06}
                stroke={color}
                strokeOpacity={isFocused ? 0.85 : 0.4}
                strokeWidth={isFocused ? 1.5 : 1}
                strokeDasharray="4 3"
              />
              {stopCoords.length > 1 && (
                <polyline
                  points={polylinePoints}
                  fill="none"
                  stroke={color}
                  strokeWidth={isFocused ? 2 : 1.25}
                  strokeOpacity={0.75}
                />
              )}
              {cluster.stops.map((stop, sIdx) => {
                const [sx, sy] = stopCoords[sIdx];
                return (
                  <circle
                    key={stop.asset_uid}
                    cx={sx}
                    cy={sy}
                    r={isFocused ? 5 : 4}
                    fill="#020617"
                    stroke={color}
                    strokeWidth={2}
                  >
                    <title>
                      {stop.asset_uid} ({cluster.name})
                    </title>
                  </circle>
                );
              })}
              <rect
                x={cx - 14}
                y={cy - 10}
                width={28}
                height={18}
                rx={3}
                fill="#0f172a"
                stroke={color}
                strokeWidth={1}
              />
              <text
                x={cx}
                y={cy + 3}
                textAnchor="middle"
                fill={color}
                fontSize={10}
                fontFamily="IBM Plex Mono, monospace"
                fontWeight={600}
              >
                C{idx + 1}
              </text>
            </g>
          );
        })}
      </svg>

      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-400">
        <span>
          Bounds: {Math.abs(projection.minLat).toFixed(4)}°{projection.minLat >= 0 ? "N" : "S"}–
          {Math.abs(projection.maxLat).toFixed(4)}°{projection.maxLat >= 0 ? "N" : "S"},{" "}
          {Math.abs(projection.minLng).toFixed(4)}°{projection.minLng >= 0 ? "E" : "W"}–
          {Math.abs(projection.maxLng).toFixed(4)}°{projection.maxLng >= 0 ? "E" : "W"}
        </span>
        {focusedCluster && (
          <span className="text-slate-200">
            Active: {focusedCluster.name} ({focusedCluster.stop_count} stops)
          </span>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// Tab 4: Closed-Loop Defect Backlog
// ============================================================================
