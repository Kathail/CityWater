import { useState } from "react";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import { formatLength, type UnitSystem } from "../../lib/units";

export interface PipeDefectObservation {
  distance_m: string | number;
  code: string;
  remarks?: string;
  clock_from?: number;
  clock_to?: number;
  joint?: boolean;
  continuous?: boolean;
  severity?: number;
}

interface Props {
  observations: PipeDefectObservation[];
  lengthSurveyedM?: string | number | null;
  lengthTotalM?: string | number | null;
  upstreamMh?: string | null;
  downstreamMh?: string | null;
  units?: UnitSystem;
}

function severityColor(severity?: number): string {
  if (severity === undefined || severity === null) return "#94a3b8";
  if (severity >= 4) return "#fb7185"; // rose-400
  if (severity === 3) return "#f59e0b"; // amber-500
  return "#67e8f9"; // signal cyan
}

function severityTone(severity?: number): PillTone {
  if (severity === undefined || severity === null) return "neutral";
  if (severity >= 4) return "danger";
  if (severity === 3) return "warning";
  return "info";
}

export function PipeDefectDiagram({
  observations,
  lengthSurveyedM,
  lengthTotalM,
  upstreamMh,
  downstreamMh,
  units = "metric",
}: Props) {
  const [selectedIdx, setSelectedIdx] = useState<number | null>(observations.length > 0 ? 0 : null);

  const sorted = [...observations].sort((a, b) => Number(a.distance_m) - Number(b.distance_m));
  const maxObsDist = sorted.reduce((acc, o) => Math.max(acc, Number(o.distance_m) || 0), 0);
  const declaredLen = Math.max(Number(lengthTotalM) || 0, Number(lengthSurveyedM) || 0);
  const pipeLength = Math.max(declaredLen, maxObsDist, 1);

  const width = 680;
  const height = 152;
  const leftX = 54;
  const rightX = width - 54;
  const span = rightX - leftX;
  const barrelY = 78;
  const barrelH = 26;

  const xForDist = (distM: number) =>
    leftX + (Math.max(0, Math.min(distM, pipeLength)) / pipeLength) * span;

  const tickCount = 4;
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) => (pipeLength * i) / tickCount);

  const selected =
    selectedIdx !== null && selectedIdx >= 0 && selectedIdx < sorted.length
      ? sorted[selectedIdx]
      : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="section-label">Linear pipe defect schematic</p>
        <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-slate-400">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-rose-400" />
            Grade 4–5
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-amber-400" />
            Grade 3
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-signal" />
            Grade 1–2
          </span>
        </div>
      </div>

      <div className="overflow-x-auto rounded border border-slate-800 bg-slate-950/70 p-2">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`Linear pipe defect diagram with ${sorted.length} observation${sorted.length === 1 ? "" : "s"}`}
          className="min-w-[480px] w-full"
        >
          {/* Upstream & downstream manhole shafts */}
          <rect
            x={leftX - 18}
            y={barrelY - 12}
            width={18}
            height={barrelH + 24}
            rx={2}
            fill="#0f172a"
            stroke="#475569"
            strokeWidth={1.5}
          />
          <rect
            x={rightX}
            y={barrelY - 12}
            width={18}
            height={barrelH + 24}
            rx={2}
            fill="#0f172a"
            stroke="#475569"
            strokeWidth={1.5}
          />
          <text
            x={leftX - 9}
            y={barrelY - 18}
            textAnchor="middle"
            className="fill-slate-400 font-mono text-[9px]"
          >
            {upstreamMh || "US MH"}
          </text>
          <text
            x={rightX + 9}
            y={barrelY - 18}
            textAnchor="middle"
            className="fill-slate-400 font-mono text-[9px]"
          >
            {downstreamMh || "DS MH"}
          </text>

          {/* Pipe barrel */}
          <rect
            x={leftX}
            y={barrelY}
            width={span}
            height={barrelH}
            fill="#0f172a"
            stroke="#334155"
            strokeWidth={1.5}
          />
          {/* Pipe centerline */}
          <line
            x1={leftX}
            y1={barrelY + barrelH / 2}
            x2={rightX}
            y2={barrelY + barrelH / 2}
            stroke="#1e293b"
            strokeDasharray="4 4"
            strokeWidth={1}
          />

          {/* Distance ruler ticks */}
          {ticks.map((dist, idx) => {
            const x = xForDist(dist);
            return (
              <g key={idx}>
                <line
                  x1={x}
                  y1={barrelY + barrelH + 4}
                  x2={x}
                  y2={barrelY + barrelH + 10}
                  stroke="#475569"
                  strokeWidth={1}
                />
                <text
                  x={x}
                  y={barrelY + barrelH + 24}
                  textAnchor="middle"
                  className="fill-slate-400 font-mono text-[10px]"
                >
                  {formatLength(dist, units)}
                </text>
              </g>
            );
          })}

          {/* Observation markers */}
          {sorted.map((o, idx) => {
            const dist = Number(o.distance_m) || 0;
            const cx = xForDist(dist);
            const color = severityColor(o.severity);
            const isSelected = idx === selectedIdx;
            const labelY = idx % 2 === 0 ? barrelY - 22 : barrelY - 36;
            return (
              <g
                key={`${o.code}-${dist}-${idx}`}
                role="button"
                tabIndex={0}
                aria-label={`${o.code} at ${formatLength(dist, units)}${o.severity ? `, grade ${o.severity}` : ""}`}
                onClick={() => setSelectedIdx(idx)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelectedIdx(idx);
                  }
                }}
                className="cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-signal"
              >
                <line
                  x1={cx}
                  y1={labelY + 4}
                  x2={cx}
                  y2={barrelY + barrelH}
                  stroke={color}
                  strokeWidth={isSelected ? 2 : 1.25}
                  strokeOpacity={isSelected ? 1 : 0.7}
                />
                <circle
                  cx={cx}
                  cy={barrelY + barrelH / 2}
                  r={isSelected ? 6 : 4.5}
                  fill={color}
                  stroke="#020617"
                  strokeWidth={1.5}
                />
                <text
                  x={cx}
                  y={labelY}
                  textAnchor="middle"
                  fill={isSelected ? "#f8fafc" : color}
                  className="font-mono text-[10px] font-semibold"
                >
                  {o.code}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {selected && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono font-semibold text-signal">{selected.code}</span>
            <span className="font-mono text-slate-300">
              @ {formatLength(Number(selected.distance_m) || 0, units)}
            </span>
            {selected.severity !== undefined && selected.severity !== null && (
              <StatusPill tone={severityTone(selected.severity)}>
                Grade {selected.severity}
              </StatusPill>
            )}
            {selected.clock_from && selected.clock_to && (
              <span className="font-mono text-slate-400">
                clock {selected.clock_from}→{selected.clock_to}
              </span>
            )}
            {selected.joint && <StatusPill tone="muted">Joint</StatusPill>}
            {selected.continuous && <StatusPill tone="muted">Continuous</StatusPill>}
          </div>
          {selected.remarks && <p className="text-slate-300">{selected.remarks}</p>}
        </div>
      )}
    </div>
  );
}
