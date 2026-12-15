import { useQuery } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Dash } from "../../components/Dash";
import { Panel } from "../../components/Panel";
import { EmptyState, ErrorState, LoadingState } from "../../components/States";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import { formatDateTime } from "../../lib/format";
import {
  buildMapReplayUrl,
  listSewerBackupReports,
  listWatermainBreakReports,
  sewerBackupListDownloadUrl,
  sewerBackupReportPdfUrl,
  watermainBreakListDownloadUrl,
  watermainBreakReportPdfUrl,
  type IncidentReport,
} from "../../lib/incidentReportsApi";
import { translateApiError } from "../../lib/translateApiError";
import { downloadUrl } from "./api";
import { useReport } from "./hooks";

export type ReportsHubTab =
  | "catalog"
  | "watermain-breaks"
  | "sewer-backups"
  | "maintenance-rollup"
  | "shift-timesheet";

function statusTone(status: string): PillTone {
  if (status === "finalized") return "success";
  if (status === "draft") return "warning";
  return "neutral";
}

function mecpTone(cat: string | null | undefined): PillTone {
  if (!cat) return "neutral";
  const lower = cat.toLowerCase();
  if (lower.includes("2")) return "danger";
  if (lower.includes("1")) return "info";
  return "neutral";
}

function formatCode(val: string | null | undefined): string {
  if (!val) return "—";
  return val.replace(/_/g, " ");
}

function normalizeReports(data: unknown): IncidentReport[] {
  if (!data || typeof data !== "object") return [];
  const obj = data as { items?: unknown };
  return Array.isArray(obj.items) ? (obj.items as IncidentReport[]) : [];
}

/* -------------------------------------------------------------------------- */
/* Watermain Breaks & Sewer Backups Incident Report Tables                    */
/* -------------------------------------------------------------------------- */

export function IncidentReportsPanel({
  slug,
  kind,
  searchFilter,
}: {
  slug: string;
  kind: "watermain_break" | "sewer_backup";
  searchFilter: string;
}) {
  const encSlug = encodeURIComponent(slug);
  const isWater = kind === "watermain_break";
  const [statusFilter, setStatusFilter] = useState<string>("");
  const statusId = useId();

  const query = useQuery({
    queryKey: ["incident-reports", kind, { status: statusFilter || undefined }],
    queryFn: () =>
      isWater
        ? listWatermainBreakReports({ status: statusFilter || undefined })
        : listSewerBackupReports({ status: statusFilter || undefined }),
  });

  const allItems = useMemo(() => normalizeReports(query.data), [query.data]);
  const filtered = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter((r) =>
      [
        r.report_number,
        r.wo_number,
        r.asset_uid,
        r.address,
        r.district,
        r.mecp_category,
        r.break_type,
        r.responsibility,
        r.blockage_cause,
        r.notes,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [allItems, searchFilter]);

  const listCsvUrl = isWater
    ? watermainBreakListDownloadUrl("csv")
    : sewerBackupListDownloadUrl("csv");
  const listPdfUrl = isWater
    ? watermainBreakListDownloadUrl("pdf")
    : sewerBackupListDownloadUrl("pdf");

  return (
    <Panel
      title={isWater ? "Watermain Break Reports (MECP / AWWA)" : "Sewer Backup & Clearing Reports"}
      trailing={
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={statusId} className="sr-only">
            Filter by report status
          </label>
          <select
            id={statusId}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
          >
            <option value="">All statuses</option>
            <option value="finalized">Finalized</option>
            <option value="draft">Draft</option>
          </select>
          <a
            href={listCsvUrl}
            download
            className="btn-ghost btn-sm"
            aria-label={`Download ${isWater ? "watermain break" : "sewer backup"} reports as CSV`}
          >
            Export CSV
          </a>
          <a
            href={listPdfUrl}
            download
            className="btn-secondary btn-sm"
            aria-label={`Download ${isWater ? "watermain break" : "sewer backup"} reports as PDF`}
          >
            Export PDF
          </a>
        </div>
      }
    >
      {query.isLoading && <LoadingState label="Loading incident reports…" />}
      {query.isError && (
        <ErrorState message={translateApiError(query.error)} retry={() => query.refetch()} />
      )}
      {query.data && filtered.length === 0 && (
        <EmptyState
          title={isWater ? "No watermain break reports yet" : "No sewer backup reports yet"}
          hint="Open any break or sewer backup work order and launch the Post-Incident Report Review drawer to auto-populate and finalize a report."
        />
      )}
      {query.data && filtered.length > 0 && (
        <div className="overflow-x-auto rounded border border-slate-800 bg-slate-900">
          <table className="w-full text-sm">
            <thead className="bg-slate-800/50 text-left text-xs uppercase text-slate-400">
              <tr>
                <th scope="col" className="px-3 py-2">
                  Report #
                </th>
                <th scope="col" className="px-3 py-2">
                  Status
                </th>
                <th scope="col" className="px-3 py-2">
                  {isWater ? "MECP / Break" : "Responsibility / Cause"}
                </th>
                <th scope="col" className="px-3 py-2">
                  Location / Asset
                </th>
                <th scope="col" className="px-3 py-2">
                  Work Order
                </th>
                <th scope="col" className="px-3 py-2">
                  Updated
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  Replay &amp; Export
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {filtered.map((r) => {
                const replayMode = isWater ? "isolate" : "sewer_trace";
                const pdfUrl = isWater
                  ? watermainBreakReportPdfUrl(r.report_number)
                  : sewerBackupReportPdfUrl(r.report_number);
                return (
                  <tr key={r.report_number} className="align-top hover:bg-slate-800/30">
                    <td className="px-3 py-2.5 font-mono text-xs font-medium text-slate-100">
                      {r.report_number}
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusPill tone={statusTone(r.status)} dot>
                        {r.status}
                      </StatusPill>
                    </td>
                    <td className="px-3 py-2.5">
                      {isWater ? (
                        <div className="space-y-1">
                          <StatusPill tone={mecpTone(r.mecp_category)}>
                            {formatCode(r.mecp_category ?? "uncategorized")}
                          </StatusPill>
                          <div className="text-xs capitalize text-slate-300">
                            {formatCode(r.break_type)}
                            {r.repair_method ? ` · ${formatCode(r.repair_method)}` : ""}
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <StatusPill
                            tone={r.responsibility === "municipal_main" ? "warning" : "neutral"}
                          >
                            {formatCode(r.responsibility ?? "undetermined")}
                          </StatusPill>
                          <div className="text-xs capitalize text-slate-300">
                            {formatCode(r.blockage_cause)}
                            {r.jetting_passes ? ` · ${r.jetting_passes} passes` : ""}
                          </div>
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="text-slate-200">{r.address ?? r.district ?? <Dash />}</div>
                      {r.asset_uid && (
                        <Link
                          to={`/${encSlug}/assets/${encodeURIComponent(r.asset_uid)}`}
                          className="font-mono text-xs text-slate-400 hover:text-signal hover:underline"
                        >
                          {r.asset_uid}
                        </Link>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      {r.wo_number ? (
                        <Link
                          to={`/${encSlug}/work-orders/${encodeURIComponent(r.wo_number)}`}
                          className="font-mono text-xs text-signal hover:underline"
                        >
                          {r.wo_number}
                        </Link>
                      ) : (
                        <Dash />
                      )}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-400">
                      {formatDateTime(r.finalized_at ?? r.updated_at ?? r.created_at) || <Dash />}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-1.5">
                        {r.asset_uid && (
                          <Link
                            to={buildMapReplayUrl(slug, r.asset_uid, replayMode)}
                            className="btn-secondary btn-sm"
                            aria-label={`Replay ${r.report_number} on map`}
                          >
                            Replay on Map
                          </Link>
                        )}
                        <a
                          href={pdfUrl}
                          download
                          className="btn-ghost btn-sm"
                          aria-label={`Download PDF for ${r.report_number}`}
                        >
                          PDF
                        </a>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/* -------------------------------------------------------------------------- */
/* Maintenance Rollup (Internal vs. Contracted Spend)                         */
/* -------------------------------------------------------------------------- */

export function MaintenanceRollupPanel({ slug }: { slug: string }) {
  const encSlug = encodeURIComponent(slug);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [domain, setDomain] = useState("");
  const ids = { from: useId(), to: useId(), domain: useId() };

  const params = useMemo(() => {
    const out: Record<string, string> = {};
    if (dateFrom) out.from = dateFrom;
    if (dateTo) out.to = dateTo;
    if (domain) out.domain = domain;
    return out;
  }, [dateFrom, dateTo, domain]);

  const report = useReport("maintenance-summary", params);

  const totals = useMemo(() => {
    const rows = report.data?.rows ?? [];
    let internalWos = 0;
    let contractedWos = 0;
    let internalHours = 0;
    let internalMat = 0;
    let contractedSpend = 0;
    let totalSpend = 0;
    for (const row of rows) {
      internalWos += Number(row[2] ?? 0);
      contractedWos += Number(row[3] ?? 0);
      internalHours += Number(row[4] ?? 0);
      internalMat += Number(row[5] ?? 0);
      const invoiced = Number(row[7] ?? 0);
      const quoted = Number(row[6] ?? 0);
      contractedSpend += invoiced > 0 ? invoiced : quoted;
      totalSpend += Number(row[8] ?? 0);
    }
    return { internalWos, contractedWos, internalHours, internalMat, contractedSpend, totalSpend };
  }, [report.data]);

  return (
    <Panel
      title="Maintenance & Operations Spend Rollup"
      trailing={
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={downloadUrl("maintenance-summary", "csv", params)}
            download
            className="btn-ghost btn-sm"
            aria-label="Download maintenance rollup as CSV"
          >
            CSV
          </a>
          <a
            href={downloadUrl("maintenance-summary", "pdf", params)}
            download
            className="btn-secondary btn-sm"
            aria-label="Download maintenance rollup as PDF"
          >
            PDF
          </a>
          <Link to={`/${encSlug}/reports/maintenance-summary`} className="btn-primary btn-sm">
            Full view
          </Link>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <div>
            <label htmlFor={ids.from} className="section-label block">
              From
            </label>
            <input
              id={ids.from}
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="input"
            />
          </div>
          <div>
            <label htmlFor={ids.to} className="section-label block">
              To
            </label>
            <input
              id={ids.to}
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="input"
            />
          </div>
          <div>
            <label htmlFor={ids.domain} className="section-label block">
              System
            </label>
            <select
              id={ids.domain}
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              className="input"
            >
              <option value="">All systems</option>
              <option value="water">Water</option>
              <option value="sewer">Sewer</option>
              <option value="storm">Storm</option>
            </select>
          </div>
        </div>

        {report.isLoading && <LoadingState label="Computing spend rollup…" />}
        {report.isError && (
          <ErrorState message={translateApiError(report.error)} retry={() => report.refetch()} />
        )}

        {report.data && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded border border-slate-800 bg-slate-900/60 p-3">
                <p className="section-label">Internal WOs / Hrs</p>
                <p className="mt-1 font-mono text-lg font-semibold text-slate-100">
                  {totals.internalWos}{" "}
                  <span className="text-xs font-normal text-slate-400">
                    ({totals.internalHours.toFixed(1)} h)
                  </span>
                </p>
              </div>
              <div className="rounded border border-slate-800 bg-slate-900/60 p-3">
                <p className="section-label">Contracted WOs</p>
                <p className="mt-1 font-mono text-lg font-semibold text-slate-100">
                  {totals.contractedWos}
                </p>
              </div>
              <div className="rounded border border-slate-800 bg-slate-900/60 p-3">
                <p className="section-label">Internal Materials</p>
                <p className="mt-1 font-mono text-lg font-semibold text-slate-100">
                  ${totals.internalMat.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                </p>
              </div>
              <div className="rounded border border-slate-800 bg-slate-900/60 p-3">
                <p className="section-label">Total Spend</p>
                <p className="mt-1 font-mono text-lg font-semibold text-signal">
                  ${totals.totalSpend.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                </p>
              </div>
            </div>

            <div className="overflow-x-auto rounded border border-slate-800 bg-slate-900">
              <table className="w-full text-sm">
                <thead className="bg-slate-800/50 text-left text-xs uppercase text-slate-400">
                  <tr>
                    {report.data.headers.map((h) => (
                      <th key={h} scope="col" className="px-3 py-2">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {report.data.rows.map((row, idx) => (
                    <tr key={idx} className="hover:bg-slate-800/30">
                      {row.map((cell, j) => (
                        <td key={j} className={`px-3 py-2 ${j >= 2 ? "font-mono text-xs" : ""}`}>
                          {cell === null || cell === "" ? "—" : String(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {report.data.rows.length === 0 && (
                    <tr>
                      <td
                        colSpan={report.data.headers.length}
                        className="p-6 text-center text-slate-400"
                      >
                        No maintenance spend recorded for the selected range.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}

/* -------------------------------------------------------------------------- */
/* Shift Timesheet (CBA Hours, Vehicles & Premiums)                           */
/* -------------------------------------------------------------------------- */

export function ShiftTimesheetPanel({ slug }: { slug: string }) {
  const encSlug = encodeURIComponent(slug);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [userUid, setUserUid] = useState("");
  const ids = { from: useId(), to: useId(), userUid: useId() };

  const params = useMemo(() => {
    const out: Record<string, string> = {};
    if (dateFrom) out.from = dateFrom;
    if (dateTo) out.to = dateTo;
    if (userUid.trim()) out.user_uid = userUid.trim();
    return out;
  }, [dateFrom, dateTo, userUid]);

  const report = useReport("shift-timesheet", params);

  return (
    <Panel
      title="Operator Shift Timesheet (CBA Pay & Vehicle Hours)"
      trailing={
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={downloadUrl("shift-timesheet", "csv", params)}
            download
            className="btn-ghost btn-sm"
            aria-label="Download shift timesheet as CSV"
          >
            CSV
          </a>
          <a
            href={downloadUrl("shift-timesheet", "pdf", params)}
            download
            className="btn-secondary btn-sm"
            aria-label="Download shift timesheet as PDF"
          >
            PDF
          </a>
          <Link to={`/${encSlug}/reports/shift-timesheet`} className="btn-primary btn-sm">
            Full view
          </Link>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <div>
            <label htmlFor={ids.from} className="section-label block">
              From
            </label>
            <input
              id={ids.from}
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="input"
            />
          </div>
          <div>
            <label htmlFor={ids.to} className="section-label block">
              To
            </label>
            <input
              id={ids.to}
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="input"
            />
          </div>
          <div>
            <label htmlFor={ids.userUid} className="section-label block">
              Operator UID (optional)
            </label>
            <input
              id={ids.userUid}
              type="text"
              value={userUid}
              onChange={(e) => setUserUid(e.target.value)}
              placeholder="e.g. USR-0001"
              className="input font-mono"
            />
          </div>
        </div>

        {report.isLoading && <LoadingState label="Computing shift timesheets…" />}
        {report.isError && (
          <ErrorState message={translateApiError(report.error)} retry={() => report.refetch()} />
        )}

        {report.data && (
          <div className="overflow-x-auto rounded border border-slate-800 bg-slate-900">
            <table className="w-full text-sm">
              <thead className="bg-slate-800/50 text-left text-xs uppercase text-slate-400">
                <tr>
                  {report.data.headers.map((h) => (
                    <th key={h} scope="col" className="px-3 py-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {report.data.rows.map((row, idx) => (
                  <tr key={idx} className="hover:bg-slate-800/30">
                    {row.map((cell, j) => (
                      <td
                        key={j}
                        className={`px-3 py-2 ${j === 0 || j >= 2 ? "font-mono text-xs" : ""}`}
                      >
                        {cell === null || cell === "" ? "—" : String(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
                {report.data.rows.length === 0 && (
                  <tr>
                    <td
                      colSpan={report.data.headers.length}
                      className="p-6 text-center text-slate-400"
                    >
                      No shift hours logged for the selected range.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Panel>
  );
}
