import { useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { formatDateTime } from "../../lib/format";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import type { DuplicateCandidate, SrCategory, SrDomain, SrPriority } from "./api";
import { useCreateServiceRequest } from "./hooks";

const CATEGORIES: { value: SrCategory; label: string }[] = [
  { value: "low_pressure", label: "Low pressure" },
  { value: "no_water", label: "No water" },
  { value: "sewer_backup", label: "Sewer backup" },
  { value: "flooding", label: "Flooding" },
  { value: "odour", label: "Odour" },
  { value: "damaged_asset", label: "Damaged asset" },
  { value: "discoloured_water", label: "Discoloured water" },
  { value: "water_quality", label: "Water quality" },
  { value: "other", label: "Other" },
];

const DOMAINS: { value: SrDomain; label: string }[] = [
  { value: "water", label: "Water" },
  { value: "sewer", label: "Sewer" },
  { value: "storm", label: "Storm" },
];

const PRIORITIES: SrPriority[] = ["low", "normal", "high", "emergency"];

interface Props {
  onClose: () => void;
  /** Prefill lon/lat (used when launched from a map right-click). */
  defaultCoords?: [number, number];
}

export function IntakeDialog({ onClose, defaultCoords }: Props) {
  const navigate = useNavigate();
  const { slug } = useParams<{ slug: string }>();
  const create = useCreateServiceRequest();

  const [form, setForm] = useState({
    category: "other" as SrCategory,
    domain: "water" as SrDomain,
    priority: "normal" as SrPriority,
    caller_name: "",
    caller_phone: "",
    caller_email: "",
    address: "",
    description: "",
    lon: defaultCoords ? defaultCoords[0].toFixed(6) : "",
    lat: defaultCoords ? defaultCoords[1].toFixed(6) : "",
  });
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicateCandidate[]>([]);
  const [createdSrNumber, setCreatedSrNumber] = useState<string | null>(null);

  function update<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMessage(null);

    const lon = form.lon.trim() ? Number(form.lon) : NaN;
    const lat = form.lat.trim() ? Number(form.lat) : NaN;
    const location =
      Number.isFinite(lon) && Number.isFinite(lat)
        ? ({ type: "Point", coordinates: [lon, lat] as [number, number] } as const)
        : undefined;

    try {
      const resp = await create.mutateAsync({
        category: form.category,
        domain: form.domain,
        priority: form.priority,
        caller_name: form.caller_name || undefined,
        caller_phone: form.caller_phone || undefined,
        caller_email: form.caller_email || undefined,
        reported_address: form.address || undefined,
        description: form.description || undefined,
        location,
      });
      const srNumber = resp?.service_request?.sr_number;
      if (!srNumber) {
        showToast({
          tone: "info",
          message: "Saved offline — service request will sync when you're back online.",
        });
        onClose();
        return;
      }
      const dupes = resp.duplicates ?? [];
      setCreatedSrNumber(srNumber);
      setDuplicates(dupes);
      if (dupes.length === 0) {
        // No warnings — go straight to detail
        navigate(`/${slug}/service-requests/${encodeURIComponent(srNumber)}`);
      }
    } catch (err) {
      if (err instanceof Error && err.name === "OfflineQueuedError") {
        showToast({
          tone: "info",
          message:
            err.message || "Saved offline — service request will sync when you're back online.",
        });
        onClose();
        return;
      }
      setErrorMessage(translateApiError(err));
    }
  }

  if (createdSrNumber && duplicates.length > 0) {
    return (
      <Modal
        open
        onClose={onClose}
        title={`Created ${createdSrNumber}`}
        maxWidthClass="max-w-xl"
      >
        <div className="space-y-3">
          <Alert variant="warning">
            Found {duplicates.length} possible duplicate
            {duplicates.length === 1 ? "" : "s"} within 100 m / 7 days. Review before dispatching.
          </Alert>
          <ul className="max-h-64 divide-y divide-slate-800 overflow-auto rounded border border-slate-800">
            {duplicates.map((d) => (
              <li key={d.sr_number} className="p-3 text-sm">
                <div className="flex items-center justify-between">
                  <span className="font-medium">{d.sr_number}</span>
                  <span className="text-xs text-slate-400">
                    {Math.round(d.distance_m)} m · {d.status}
                  </span>
                </div>
                <p className="text-xs text-slate-300">
                  {formatDateTime(d.reported_at)} · {d.category}
                </p>
                {d.description && (
                  <p className="mt-1 text-xs text-slate-200 line-clamp-2">{d.description}</p>
                )}
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            <Button
              onClick={() =>
                navigate(`/${slug}/service-requests/${encodeURIComponent(createdSrNumber)}`)
              }
            >
              Open new SR
            </Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="New service request"
      eyebrow={slug ? `Tenant: ${slug}` : undefined}
      maxWidthClass="max-w-xl"
      dismissible={!create.isPending}
    >
      <form onSubmit={onSubmit} className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Category" required>
            <select
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
              value={form.category}
              onChange={(e) => update("category", e.target.value as SrCategory)}
            >
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Domain" required>
            <select
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
              value={form.domain}
              onChange={(e) => update("domain", e.target.value as SrDomain)}
            >
              {DOMAINS.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Priority" required>
            <select
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
              value={form.priority}
              onChange={(e) => update("priority", e.target.value as SrPriority)}
            >
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Caller name">
            <input
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
              value={form.caller_name}
              onChange={(e) => update("caller_name", e.target.value)}
            />
          </Field>
          <Field label="Caller phone">
            <input
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
              value={form.caller_phone}
              onChange={(e) => update("caller_phone", e.target.value)}
            />
          </Field>
        </div>

        <Field label="Caller email">
          <input
            type="email"
            className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
            value={form.caller_email}
            onChange={(e) => update("caller_email", e.target.value)}
          />
        </Field>

        <Field label="Address">
          <input
            className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
            value={form.address}
            onChange={(e) => update("address", e.target.value)}
          />
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Longitude">
            <input
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
              value={form.lon}
              placeholder="-76.5"
              onChange={(e) => update("lon", e.target.value)}
            />
          </Field>
          <Field label="Latitude">
            <input
              className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
              value={form.lat}
              placeholder="39.3"
              onChange={(e) => update("lat", e.target.value)}
            />
          </Field>
        </div>

        <Field label="Description">
          <textarea
            className="mt-1 block w-full rounded border border-slate-700 px-2 py-1 text-sm"
            rows={3}
            value={form.description}
            onChange={(e) => update("description", e.target.value)}
          />
        </Field>

        {errorMessage && <Alert>{errorMessage}</Alert>}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={create.isPending}>
            {create.isPending ? "Saving…" : "Create"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="block text-sm">
      <span className="text-slate-200">
        {label}
        {required && (
          <span className="text-rose-400" aria-hidden="true">
            {" *"}
          </span>
        )}
      </span>
      <div className="mt-1">{children}</div>
    </label>
  );
}
