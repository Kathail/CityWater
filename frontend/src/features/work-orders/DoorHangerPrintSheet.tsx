import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { StatusPill } from "../../components/StatusPill";
import {
  assetDoorHangerPdfUrl,
  createDoorHangerPacket,
  woDoorHangerPdfUrl,
  type DoorHangerAddressRow,
  type DoorHangerCriticalFacility,
  type DoorHangerPacket,
  type DoorHangerValve,
} from "../../lib/incidentReportsApi";
import { formatDateTime } from "../../lib/format";
import { translateApiError } from "../../lib/translateApiError";
import type { WorkOrderDetail } from "./api";

interface Props {
  wo: WorkOrderDetail;
  open: boolean;
  onClose: () => void;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function extractFallbackPacket(wo: WorkOrderDetail): DoorHangerPacket {
  const isolation = asRecord(wo.attrs?.isolation) ?? asRecord(wo.attrs?.door_hanger);

  const valvesFromAssets: DoorHangerValve[] = wo.assets
    .filter((a) => a.role === "isolated_by" || a.class_code.toLowerCase().includes("valve"))
    .map((a) => ({
      asset_uid: a.asset_uid,
      address: a.address_cached,
      tie_notes: a.notes ?? null,
    }));

  const rawValves = Array.isArray(isolation?.valves_closed)
    ? (isolation.valves_closed as Array<Record<string, unknown>>)
    : Array.isArray(isolation?.valves)
      ? (isolation.valves as Array<Record<string, unknown>>)
      : [];

  const valves_closed: DoorHangerValve[] =
    rawValves.length > 0
      ? rawValves.map((v) => ({
          asset_uid: String(v.asset_uid ?? v.uid ?? "VALVE"),
          street: typeof v.street === "string" ? v.street : null,
          address: typeof v.address === "string" ? v.address : null,
          tie_notes: typeof v.tie_notes === "string" ? v.tie_notes : null,
          turns: typeof v.turns === "number" || typeof v.turns === "string" ? v.turns : null,
          diameter_mm:
            typeof v.diameter_mm === "number" || typeof v.diameter_mm === "string"
              ? v.diameter_mm
              : null,
          status: typeof v.status === "string" ? v.status : null,
        }))
      : valvesFromAssets;

  const rawCritical = Array.isArray(isolation?.critical_facilities)
    ? (isolation.critical_facilities as Array<Record<string, unknown>>)
    : [];
  const critical_facilities: DoorHangerCriticalFacility[] = rawCritical.map((c) => ({
    address: String(c.address ?? ""),
    name: typeof c.name === "string" ? c.name : null,
    tag:
      typeof c.tag === "string"
        ? c.tag
        : typeof c.critical_tag === "string"
          ? c.critical_tag
          : null,
    occupancy_type: typeof c.occupancy_type === "string" ? c.occupancy_type : null,
    units: typeof c.units === "number" ? c.units : null,
  }));

  const rawAddresses = Array.isArray(isolation?.addresses)
    ? (isolation.addresses as Array<Record<string, unknown>>)
    : Array.isArray(isolation?.affected_addresses)
      ? (isolation.affected_addresses as Array<Record<string, unknown>>)
      : [];

  const addresses: DoorHangerAddressRow[] =
    rawAddresses.length > 0
      ? rawAddresses.map((row) => ({
          address: String(row.address ?? row.civic_address ?? ""),
          unit_count: typeof row.unit_count === "number" ? row.unit_count : null,
          estimated_occupants:
            typeof row.estimated_occupants === "number" ? row.estimated_occupants : null,
          occupancy_type: typeof row.occupancy_type === "string" ? row.occupancy_type : null,
          critical_facility: Boolean(row.critical_facility || row.critical_tag),
          critical_tag: typeof row.critical_tag === "string" ? row.critical_tag : null,
          curb_stop_tie_notes:
            typeof row.curb_stop_tie_notes === "string" ? row.curb_stop_tie_notes : null,
        }))
      : wo.assets
          .filter((a) => a.address_cached && a.role !== "isolated_by")
          .map((a) => ({
            address: a.address_cached!,
            curb_stop_tie_notes: a.notes ?? null,
          }));

  const outOfServiceHydrants = Array.isArray(isolation?.out_of_service_hydrants)
    ? (isolation.out_of_service_hydrants as unknown[]).map((h) => String(h))
    : [];

  return {
    wo_number: wo.wo_number,
    asset_uid: wo.asset_uid,
    title: wo.title,
    isolated_block:
      typeof isolation?.isolated_block === "string"
        ? isolation.isolated_block
        : (wo.assets.find((a) => a.address_cached)?.address_cached ?? wo.title),
    district:
      typeof isolation?.district === "string"
        ? isolation.district
        : wo.areas.map((a) => a.name).join(", ") || null,
    generated_at: new Date().toISOString(),
    estimated_people_affected:
      typeof isolation?.estimated_people_affected === "number"
        ? isolation.estimated_people_affected
        : null,
    buildings_affected:
      typeof isolation?.buildings_affected === "number"
        ? isolation.buildings_affected
        : addresses.length || null,
    units_affected: typeof isolation?.units_affected === "number" ? isolation.units_affected : null,
    out_of_service_hydrants: outOfServiceHydrants,
    valves_closed,
    critical_facilities,
    addresses,
  };
}

export function DoorHangerPrintSheet({ wo, open, onClose }: Props) {
  const [checkedAddresses, setCheckedAddresses] = useState<Set<string>>(() => new Set());

  const packetQuery = useQuery({
    queryKey: ["door-hanger-packet", wo.wo_number, wo.asset_uid],
    queryFn: () =>
      createDoorHangerPacket({
        wo_number: wo.wo_number,
        asset_uid: wo.asset_uid,
        save_snapshot: false,
      }),
    enabled: open,
    retry: false,
  });

  const fallback = useMemo(() => extractFallbackPacket(wo), [wo]);
  const packet: DoorHangerPacket = packetQuery.data ?? fallback;

  function toggleDelivered(addrKey: string) {
    setCheckedAddresses((prev) => {
      const next = new Set(prev);
      if (next.has(addrKey)) next.delete(addrKey);
      else next.add(addrKey);
      return next;
    });
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Door-Hanger Truck Sheet"
      eyebrow={`${wo.wo_number} · Printable Field Packet`}
      maxWidthClass="max-w-4xl"
    >
      <div className="space-y-4 print:bg-white print:text-slate-950">
        {/* Screen-only toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/60 px-3 py-2 print:hidden">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
            <span>
              Ready for truck clipboard printing (high-contrast black-on-white print layout).
            </span>
            {packetQuery.isFetching && (
              <span className="font-mono text-[11px] uppercase tracking-wider text-signal">
                Syncing server packet…
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={woDoorHangerPdfUrl(wo.wo_number)}
              download
              className="btn-secondary btn-sm"
              aria-label={`Download server door-hanger PDF for ${wo.wo_number}`}
            >
              Download Server PDF
            </a>
            {wo.asset_uid && (
              <a
                href={assetDoorHangerPdfUrl(wo.asset_uid)}
                download
                className="btn-ghost btn-sm"
                aria-label={`Download asset door-hanger PDF for ${wo.asset_uid}`}
              >
                Asset PDF
              </a>
            )}
            <Button type="button" size="sm" variant="primary" onClick={() => window.print()}>
              Print Truck Sheet
            </Button>
          </div>
        </div>

        {packetQuery.isError && (
          <div className="print:hidden">
            <Alert>
              Could not fetch live door-hanger packet from server (
              {translateApiError(packetQuery.error)}). Displaying work order isolation snapshot.
            </Alert>
          </div>
        )}

        {/* Printable Sheet Body */}
        <article
          aria-label="Printable door-hanger truck sheet"
          className="space-y-4 rounded-md border border-slate-800 bg-slate-950/40 p-4 print:border-slate-300 print:bg-white print:p-0 print:text-black"
        >
          {/* Header & Isolated Block Summary */}
          <header className="flex flex-wrap items-start justify-between gap-3 border-b border-dashed border-slate-800 pb-3 print:border-slate-400">
            <div>
              <p className="section-label print:text-slate-700">
                WATER SHUTOFF · DOOR-HANGER TRUCK SHEET
              </p>
              <h3 className="mt-0.5 text-lg font-semibold text-slate-100 print:text-black">
                {packet.isolated_block ?? wo.title}
              </h3>
              <p className="mt-0.5 font-mono text-xs text-slate-400 print:text-slate-700">
                WO: {wo.wo_number}
                {packet.asset_uid ? ` · Asset: ${packet.asset_uid}` : ""}
                {packet.district ? ` · District: ${packet.district}` : ""}
              </p>
            </div>
            <div className="text-right font-mono text-xs text-slate-400 print:text-slate-700">
              <div>
                Generated: {formatDateTime(packet.generated_at ?? new Date().toISOString())}
              </div>
              <div>
                Delivered: {checkedAddresses.size} / {packet.addresses.length}
              </div>
            </div>
          </header>

          {/* KPI Strip */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded border border-slate-800 bg-slate-900/60 p-2.5 print:border-slate-300 print:bg-white">
              <p className="section-label print:text-slate-700">Est. People</p>
              <p className="mt-0.5 font-mono text-lg font-semibold text-slate-100 print:text-black">
                {packet.estimated_people_affected ?? "—"}
              </p>
            </div>
            <div className="rounded border border-slate-800 bg-slate-900/60 p-2.5 print:border-slate-300 print:bg-white">
              <p className="section-label print:text-slate-700">Addresses / Units</p>
              <p className="mt-0.5 font-mono text-lg font-semibold text-slate-100 print:text-black">
                {packet.addresses.length}
                {packet.units_affected ? ` (${packet.units_affected}u)` : ""}
              </p>
            </div>
            <div className="rounded border border-slate-800 bg-slate-900/60 p-2.5 print:border-slate-300 print:bg-white">
              <p className="section-label print:text-slate-700">Valves Closed</p>
              <p className="mt-0.5 font-mono text-lg font-semibold text-slate-100 print:text-black">
                {packet.valves_closed.length}
              </p>
            </div>
            <div className="rounded border border-slate-800 bg-slate-900/60 p-2.5 print:border-slate-300 print:bg-white">
              <p className="section-label print:text-slate-700">Hydrants OOS</p>
              <p className="mt-0.5 font-mono text-lg font-semibold text-slate-100 print:text-black">
                {packet.out_of_service_hydrants?.length ?? 0}
              </p>
            </div>
          </div>

          {/* Critical Facilities Alert */}
          {packet.critical_facilities.length > 0 && (
            <section
              role="alert"
              className="rounded border border-rose-500/50 bg-rose-500/10 p-3 print:border-2 print:border-black print:bg-white"
            >
              <div className="flex items-center gap-2">
                <StatusPill tone="danger" dot>
                  Critical Facilities Alert
                </StatusPill>
                <span className="text-xs font-medium text-rose-200 print:text-black">
                  Notify immediately before closing valves
                </span>
              </div>
              <ul className="mt-2 space-y-1 text-sm text-rose-100 print:text-black">
                {packet.critical_facilities.map((cf, i) => (
                  <li key={`${cf.address}-${i}`} className="flex flex-wrap items-baseline gap-2">
                    <span className="font-semibold">{cf.name ?? cf.address}</span>
                    {cf.name && <span className="font-mono text-xs">{cf.address}</span>}
                    {cf.tag && (
                      <span className="rounded border border-rose-400/50 px-1.5 py-0.5 font-mono text-[10px] uppercase print:border-black">
                        {cf.tag}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Out-of-Service Hydrants */}
          {packet.out_of_service_hydrants && packet.out_of_service_hydrants.length > 0 && (
            <section className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 print:border-slate-400 print:bg-white print:text-black">
              <span className="font-mono uppercase tracking-wider">
                Out-of-Service Hydrants (Notify Fire Dept):{" "}
              </span>
              <span className="font-mono font-semibold">
                {packet.out_of_service_hydrants.join(", ")}
              </span>
            </section>
          )}

          {/* Valves Closed with Tie Notes */}
          <section className="space-y-2">
            <h4 className="section-label-strong print:text-black">
              Valves Closed &amp; Digital Tie Notes
            </h4>
            {packet.valves_closed.length === 0 ? (
              <p className="text-xs text-slate-400 print:text-slate-700">
                No isolation valves attached to this work order yet.
              </p>
            ) : (
              <div className="overflow-x-auto rounded border border-slate-800 print:border-slate-400">
                <table className="w-full text-xs">
                  <thead className="bg-slate-900 text-left uppercase text-slate-400 print:bg-slate-100 print:text-black">
                    <tr>
                      <th scope="col" className="px-2.5 py-2">
                        Valve UID
                      </th>
                      <th scope="col" className="px-2.5 py-2">
                        Location
                      </th>
                      <th scope="col" className="px-2.5 py-2">
                        Size / Turns
                      </th>
                      <th scope="col" className="px-2.5 py-2">
                        Tie Notes
                      </th>
                      <th scope="col" className="px-2.5 py-2 text-center">
                        Closed
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 print:divide-slate-300">
                    {packet.valves_closed.map((v) => (
                      <tr key={v.asset_uid}>
                        <td className="px-2.5 py-2 font-mono font-medium text-slate-100 print:text-black">
                          {v.asset_uid}
                        </td>
                        <td className="px-2.5 py-2 text-slate-200 print:text-black">
                          {v.address ?? v.street ?? "—"}
                        </td>
                        <td className="px-2.5 py-2 font-mono text-slate-300 print:text-black">
                          {[
                            v.diameter_mm ? `${v.diameter_mm}mm` : null,
                            v.turns ? `${v.turns} turns` : null,
                          ]
                            .filter(Boolean)
                            .join(" · ") || "—"}
                        </td>
                        <td className="px-2.5 py-2 font-mono text-slate-200 print:text-black">
                          {v.tie_notes ?? "—"}
                        </td>
                        <td className="px-2.5 py-2 text-center font-mono">
                          <span
                            aria-hidden="true"
                            className="inline-block h-4 w-4 rounded-sm border border-slate-500 print:border-black"
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Numbered Civic-Address Door-Hanger Checklist */}
          <section className="space-y-2">
            <h4 className="section-label-strong print:text-black">
              Numbered Civic-Address Door-Hanger Checklist
            </h4>
            {packet.addresses.length === 0 ? (
              <p className="text-xs text-slate-400 print:text-slate-700">
                No affected civic addresses listed yet. Run an ORO Valve Isolation on the map or
                download the server PDF after attaching affected addresses.
              </p>
            ) : (
              <div className="overflow-x-auto rounded border border-slate-800 print:border-slate-400">
                <table className="w-full text-xs">
                  <thead className="bg-slate-900 text-left uppercase text-slate-400 print:bg-slate-100 print:text-black">
                    <tr>
                      <th scope="col" className="w-10 px-2.5 py-2">
                        #
                      </th>
                      <th scope="col" className="w-16 px-2.5 py-2 text-center">
                        Hung
                      </th>
                      <th scope="col" className="px-2.5 py-2">
                        Civic Address
                      </th>
                      <th scope="col" className="px-2.5 py-2">
                        Units / Occupancy
                      </th>
                      <th scope="col" className="px-2.5 py-2">
                        Curb Stop Tie Notes
                      </th>
                      <th scope="col" className="w-28 px-2.5 py-2">
                        Time / Initials
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 print:divide-slate-300">
                    {packet.addresses.map((row, idx) => {
                      const key = `${idx}-${row.address}`;
                      const checked = checkedAddresses.has(key);
                      return (
                        <tr key={key} className="align-middle">
                          <td className="px-2.5 py-2 font-mono text-slate-400 print:text-black">
                            {idx + 1}
                          </td>
                          <td className="px-2.5 py-2 text-center">
                            <input
                              type="checkbox"
                              aria-label={`Door hanger delivered to ${row.address}`}
                              checked={checked}
                              onChange={() => toggleDelivered(key)}
                              className="h-4 w-4 print:hidden"
                            />
                            <span
                              aria-hidden="true"
                              className="hidden h-4 w-4 rounded-sm border border-black print:inline-block"
                            />
                          </td>
                          <td className="px-2.5 py-2 font-medium text-slate-100 print:text-black">
                            <span>{row.address}</span>
                            {(row.critical_facility || row.critical_tag) && (
                              <span className="ml-2 rounded border border-rose-500/50 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] uppercase text-rose-200 print:border-black print:bg-white print:text-black">
                                {row.critical_tag ?? "CRITICAL"}
                              </span>
                            )}
                          </td>
                          <td className="px-2.5 py-2 text-slate-300 print:text-black">
                            {[
                              row.unit_count
                                ? `${row.unit_count} unit${row.unit_count === 1 ? "" : "s"}`
                                : null,
                              row.occupancy_type,
                            ]
                              .filter(Boolean)
                              .join(" · ") || "—"}
                          </td>
                          <td className="px-2.5 py-2 font-mono text-slate-300 print:text-black">
                            {row.curb_stop_tie_notes ?? "—"}
                          </td>
                          <td className="px-2.5 py-2 font-mono text-slate-400 print:text-black">
                            {checked ? "Done" : "__________"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </article>
      </div>
    </Modal>
  );
}
