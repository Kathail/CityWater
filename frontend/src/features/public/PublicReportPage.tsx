import { useMutation, useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { AddressLookup } from "../../components/AddressLookup";
import { Button } from "../../components/Button";
import { Logo } from "../../components/Logo";
import { ErrorState, LoadingState } from "../../components/States";
import { StatusPill, type PillTone } from "../../components/StatusPill";
import { formatDateTime } from "../../lib/format";
import { publicGisReverse } from "../../lib/gisApi";
import { showToast } from "../../lib/toast";

interface PublicCategory {
  code: string;
  label: string;
  domain: string;
}

interface PortalInfo {
  slug: string;
  name: string;
  categories: PublicCategory[];
}

interface PublicReceipt {
  sr_number: string;
  category: string;
  domain: string;
  status: string;
  reported_at: string;
}

interface PublicStatus {
  sr_number: string;
  category: string;
  domain: string;
  status: string;
  reported_at: string;
  updated_at: string;
  closed_at: string | null;
  closure_reason: string | null;
  work_order_status: string | null;
}

async function fetchPublicJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const text = await resp.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!resp.ok) {
    const msg =
      (data as { error?: { message?: string } } | null)?.error?.message ||
      `Request failed (${resp.status})`;
    throw new Error(msg);
  }
  return data as T;
}

const STATUS_TONE: Record<string, PillTone> = {
  new: "info",
  triaged: "warning",
  dispatched: "info",
  closed: "success",
  duplicate: "muted",
};

const PROGRESS_STEPS = [
  { key: "new", label: "Received" },
  { key: "triaged", label: "Reviewed" },
  { key: "dispatched", label: "Crew dispatched" },
  { key: "closed", label: "Resolved" },
] as const;

function stepIndexForStatus(status: string): number {
  if (status === "closed" || status === "duplicate") return 3;
  if (status === "dispatched") return 2;
  if (status === "triaged") return 1;
  return 0;
}

export function PublicReportPage() {
  const { slug = "" } = useParams<{ slug: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTicket = searchParams.get("ticket") ?? "";
  const [mode, setMode] = useState<"report" | "track">(initialTicket ? "track" : "report");

  // Report form state
  const [category, setCategory] = useState("no_water");
  const [description, setDescription] = useState("");
  const [address, setAddress] = useState("");
  const [coords, setCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [gpsStatus, setGpsStatus] = useState<string | null>(null);
  const [callerName, setCallerName] = useState("");
  const [callerPhone, setCallerPhone] = useState("");
  const [callerEmail, setCallerEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [receipt, setReceipt] = useState<PublicReceipt | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Status tracker state
  const [ticketInput, setTicketInput] = useState(initialTicket);
  const [activeTicket, setActiveTicket] = useState(initialTicket);

  const infoQuery = useQuery<PortalInfo, Error>({
    queryKey: ["public-portal-info", slug],
    queryFn: () => fetchPublicJson<PortalInfo>(`/api/v1/public/${encodeURIComponent(slug)}/info`),
    enabled: !!slug,
    retry: false,
  });

  const statusQuery = useQuery<PublicStatus, Error>({
    queryKey: ["public-portal-status", slug, activeTicket],
    queryFn: () =>
      fetchPublicJson<PublicStatus>(
        `/api/v1/public/${encodeURIComponent(slug)}/requests/${encodeURIComponent(activeTicket)}`,
      ),
    enabled: !!slug && !!activeTicket && mode === "track",
    retry: false,
  });

  const submitMutation = useMutation<PublicReceipt, Error, void>({
    mutationFn: () =>
      fetchPublicJson<PublicReceipt>(`/api/v1/public/${encodeURIComponent(slug)}/requests`, {
        method: "POST",
        body: JSON.stringify({
          category,
          description: description.trim(),
          reported_address: address.trim() || null,
          lat: coords?.lat ?? null,
          lon: coords?.lon ?? null,
          caller_name: callerName.trim() || null,
          caller_phone: callerPhone.trim() || null,
          caller_email: callerEmail.trim() || null,
          website: website || null,
        }),
      }),
    onSuccess: (created) => {
      setReceipt(created);
      setSubmitError(null);
      setDescription("");
    },
    onError: (err) => setSubmitError(err.message),
  });

  function captureGps() {
    if (!navigator.geolocation) {
      setGpsStatus("Geolocation is not supported by this browser.");
      return;
    }
    setGpsStatus("Locating…");
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lon = Number(pos.coords.longitude.toFixed(6));
        setCoords({ lat, lon });
        setGpsStatus("GPS pin attached.");
        const rev = await publicGisReverse(slug, lat, lon);
        if (rev) {
          const snapped = rev.community
            ? `${rev.full_address}, ${rev.community}`
            : rev.full_address;
          setAddress(snapped);
          setGpsStatus(`GPS pin matched to ${snapped} (${Math.round(rev.dist_m)} m).`);
        }
      },
      () => {
        setGpsStatus("Could not read GPS location. Enter the street address instead.");
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  function handleReportSubmit(e: FormEvent) {
    e.preventDefault();
    if (description.trim().length < 5) {
      setSubmitError("Please describe the issue (at least 5 characters).");
      return;
    }
    setSubmitError(null);
    submitMutation.mutate();
  }

  function handleLookupSubmit(e: FormEvent) {
    e.preventDefault();
    const cleaned = ticketInput.trim().toUpperCase();
    if (!cleaned) return;
    setActiveTicket(cleaned);
    setSearchParams({ ticket: cleaned });
  }

  if (infoQuery.isLoading) {
    return (
      <main className="min-h-screen bg-slate-950 p-6 text-slate-100">
        <div className="mx-auto max-w-xl pt-12">
          <LoadingState />
        </div>
      </main>
    );
  }

  if (infoQuery.isError || !infoQuery.data) {
    return (
      <main className="min-h-screen bg-slate-950 p-6 text-slate-100">
        <div className="mx-auto max-w-xl pt-12">
          <ErrorState message={infoQuery.error?.message || "Citizen reporting portal not found."} />
        </div>
      </main>
    );
  }

  const portal = infoQuery.data;

  return (
    <main className="relative min-h-screen bg-slate-950 px-4 py-8 text-slate-100 sm:py-12">
      <div aria-hidden="true" className="dot-grid-bg" />
      <div className="relative z-10 mx-auto max-w-xl space-y-6">
        <header className="space-y-2 border-b border-dashed border-slate-800 pb-4">
          <div className="flex items-center justify-between gap-3">
            <Logo />
            <span className="font-mono text-xs uppercase tracking-wider text-slate-400">
              Resident Portal
            </span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">{portal.name}</h1>
          <p className="text-sm text-slate-400">
            Report water, sewer, or stormwater issues directly to utility operations, or check the
            status of an existing ticket.
          </p>
        </header>

        <div className="flex gap-2" role="tablist" aria-label="Citizen portal mode">
          <Button
            type="button"
            role="tab"
            aria-selected={mode === "report"}
            variant={mode === "report" ? "primary" : "secondary"}
            onClick={() => setMode("report")}
          >
            Report an issue
          </Button>
          <Button
            type="button"
            role="tab"
            aria-selected={mode === "track"}
            variant={mode === "track" ? "primary" : "secondary"}
            onClick={() => setMode("track")}
          >
            Check ticket status
          </Button>
        </div>

        {mode === "report" ? (
          receipt ? (
            <section className="rounded-md border border-emerald-500/40 bg-slate-900 p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-slate-100">Report received</h2>
                <StatusPill tone="info">{receipt.status}</StatusPill>
              </div>
              <p className="text-sm text-slate-300">
                Thank you. Your ticket has been logged with {portal.name}. Save your reference
                number to check progress:
              </p>
              <div className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950 px-4 py-3">
                <span className="font-mono text-lg font-semibold text-signal">
                  {receipt.sr_number}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    void navigator.clipboard?.writeText(receipt.sr_number);
                    showToast({ message: "Ticket number copied.", tone: "success" });
                  }}
                >
                  Copy
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  onClick={() => {
                    setTicketInput(receipt.sr_number);
                    setActiveTicket(receipt.sr_number);
                    setSearchParams({ ticket: receipt.sr_number });
                    setMode("track");
                  }}
                >
                  Track this ticket
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setReceipt(null);
                    setAddress("");
                    setCoords(null);
                    setGpsStatus(null);
                  }}
                >
                  Submit another report
                </Button>
              </div>
            </section>
          ) : (
            <form
              onSubmit={handleReportSubmit}
              className="rounded-md border border-slate-800 bg-slate-900 p-5 space-y-4"
            >
              {/* Anti-spam honeypot */}
              <div className="hidden" aria-hidden="true">
                <label>
                  Website
                  <input
                    type="text"
                    tabIndex={-1}
                    autoComplete="off"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                  />
                </label>
              </div>

              <label className="block text-sm">
                <span className="text-slate-200">Issue type</span>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
                >
                  {portal.categories.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-sm">
                <span className="text-slate-200">Description</span>
                <textarea
                  required
                  minLength={5}
                  maxLength={2000}
                  rows={4}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe what you see (e.g., water surfacing near curb, blocked catch basin, low pressure since 7 AM)…"
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-400"
                />
              </label>

              <div className="space-y-2">
                <AddressLookup
                  value={address}
                  onChange={setAddress}
                  onSelect={(hit) => {
                    setCoords({ lat: hit.lat, lon: hit.lng });
                    setGpsStatus(
                      hit.community
                        ? `Matched ${hit.label}, ${hit.community}`
                        : `Matched ${hit.label}`,
                    );
                  }}
                  publicSlug={slug}
                  label="Street address or nearest intersection"
                  placeholder="e.g. 220 Algonquin Blvd E or Thériault Blvd"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" size="sm" variant="secondary" onClick={captureGps}>
                    Use my GPS location
                  </Button>
                  {coords && (
                    <span className="font-mono text-xs text-signal">
                      Pin: {coords.lat}, {coords.lon}
                    </span>
                  )}
                  {coords && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setCoords(null);
                        setGpsStatus(null);
                      }}
                    >
                      Clear pin
                    </Button>
                  )}
                  {gpsStatus && <span className="text-xs text-slate-400">{gpsStatus}</span>}
                </div>
              </div>

              <fieldset className="space-y-3 border-t border-slate-800 pt-3">
                <legend className="text-xs font-mono uppercase tracking-wider text-slate-400">
                  Contact details (optional — kept private for follow-up)
                </legend>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block text-sm">
                    <span className="text-xs text-slate-300">Your name</span>
                    <input
                      type="text"
                      maxLength={120}
                      value={callerName}
                      onChange={(e) => setCallerName(e.target.value)}
                      className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100"
                    />
                  </label>
                  <label className="block text-sm">
                    <span className="text-xs text-slate-300">Phone number</span>
                    <input
                      type="tel"
                      maxLength={40}
                      value={callerPhone}
                      onChange={(e) => setCallerPhone(e.target.value)}
                      className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100"
                    />
                  </label>
                  <label className="block text-sm sm:col-span-2">
                    <span className="text-xs text-slate-300">Email</span>
                    <input
                      type="email"
                      maxLength={200}
                      value={callerEmail}
                      onChange={(e) => setCallerEmail(e.target.value)}
                      className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100"
                    />
                  </label>
                </div>
              </fieldset>

              {submitError && <Alert>{submitError}</Alert>}

              <div className="flex justify-end">
                <Button type="submit" disabled={submitMutation.isPending}>
                  {submitMutation.isPending ? "Submitting…" : "Submit report"}
                </Button>
              </div>
            </form>
          )
        ) : (
          <section className="rounded-md border border-slate-800 bg-slate-900 p-5 space-y-4">
            <form onSubmit={handleLookupSubmit} className="flex flex-wrap gap-2">
              <label className="flex-1 min-w-[200px]">
                <span className="sr-only">Service request ticket number</span>
                <input
                  type="text"
                  value={ticketInput}
                  onChange={(e) => setTicketInput(e.target.value)}
                  placeholder="Enter ticket number (e.g. SR-2026-0001)"
                  className="block w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 placeholder-slate-400"
                />
              </label>
              <Button type="submit">Check status</Button>
            </form>

            {statusQuery.isLoading && <LoadingState />}
            {statusQuery.isError && <Alert>{statusQuery.error.message}</Alert>}

            {statusQuery.data && (
              <div className="space-y-4 border-t border-slate-800 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-mono text-sm font-semibold text-signal">
                      {statusQuery.data.sr_number}
                    </p>
                    <p className="text-xs text-slate-400">
                      {statusQuery.data.category.replace(/_/g, " ")} · {statusQuery.data.domain}
                    </p>
                  </div>
                  <StatusPill tone={STATUS_TONE[statusQuery.data.status] ?? "muted"}>
                    {statusQuery.data.status}
                  </StatusPill>
                </div>

                <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Ticket progress">
                  {PROGRESS_STEPS.map((st, idx) => {
                    const currentIdx = stepIndexForStatus(statusQuery.data!.status);
                    const done = idx <= currentIdx;
                    return (
                      <li
                        key={st.key}
                        className={`rounded border px-2.5 py-2 text-xs ${
                          done
                            ? "border-signal/50 bg-signal/10 text-slate-100"
                            : "border-slate-800 bg-slate-950/60 text-slate-400"
                        }`}
                      >
                        <span className="font-mono">{idx + 1}.</span> {st.label}
                      </li>
                    );
                  })}
                </ol>

                <dl className="grid grid-cols-1 gap-2 text-xs text-slate-300 sm:grid-cols-2">
                  <div>
                    <dt className="text-slate-400">Reported</dt>
                    <dd>{formatDateTime(statusQuery.data.reported_at)}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Last updated</dt>
                    <dd>{formatDateTime(statusQuery.data.updated_at)}</dd>
                  </div>
                  {statusQuery.data.work_order_status && (
                    <div>
                      <dt className="text-slate-400">Field crew status</dt>
                      <dd className="capitalize">
                        {statusQuery.data.work_order_status.replace(/_/g, " ")}
                      </dd>
                    </div>
                  )}
                  {statusQuery.data.closed_at && (
                    <div>
                      <dt className="text-slate-400">Closed</dt>
                      <dd>{formatDateTime(statusQuery.data.closed_at)}</dd>
                    </div>
                  )}
                </dl>
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
