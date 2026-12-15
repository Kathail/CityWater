import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { ErrorState, LoadingState } from "../../components/States";
import { UnsavedChangesGuard } from "../../components/UnsavedChangesGuard";
import { translateApiError } from "../../lib/translateApiError";
import { type TenantRead, getTenant, updateTenant } from "./api";

const inputClass =
  "mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-sm text-slate-100";

const UNITS_OPTIONS = ["imperial", "metric"];
const LOCALES = ["en-US", "en-CA", "en-GB", "es-ES", "fr-FR"];

export function AdminTenantPage() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ["admin", "tenant"], queryFn: getTenant });

  const [name, setName] = useState("");
  const [locale, setLocale] = useState("en-US");
  const [units, setUnits] = useState("imperial");
  const [logoUrl, setLogoUrl] = useState("");
  const [portalEnabled, setPortalEnabled] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  const baselineSettings = (query.data?.settings ?? {}) as Record<string, unknown>;
  const baselineName = query.data?.name ?? "";
  const baselineLocale =
    typeof baselineSettings.locale === "string" ? baselineSettings.locale : "en-US";
  const baselineUnits =
    typeof baselineSettings.units === "string" ? baselineSettings.units : "imperial";
  const baselineLogoUrl =
    typeof baselineSettings.logo_url === "string" ? baselineSettings.logo_url : "";
  const baselinePortalEnabled = baselineSettings.citizen_portal_enabled !== false;

  const dirty =
    !!query.data &&
    (name !== baselineName ||
      locale !== baselineLocale ||
      units !== baselineUnits ||
      logoUrl !== baselineLogoUrl ||
      portalEnabled !== baselinePortalEnabled);

  useEffect(() => {
    if (query.data) {
      setName(baselineName);
      setLocale(baselineLocale);
      setUnits(baselineUnits);
      setLogoUrl(baselineLogoUrl);
      setPortalEnabled(baselinePortalEnabled);
    }
  }, [
    query.data,
    baselineName,
    baselineLocale,
    baselineUnits,
    baselineLogoUrl,
    baselinePortalEnabled,
  ]);

  const save = useMutation<TenantRead, Error>({
    mutationFn: () =>
      updateTenant({
        name,
        settings: {
          ...(query.data?.settings ?? {}),
          locale,
          units,
          logo_url: logoUrl || null,
          citizen_portal_enabled: portalEnabled,
        },
      }),
    onSuccess: (t) => {
      qc.setQueryData(["admin", "tenant"], t);
      qc.invalidateQueries({ queryKey: ["me"] });
      setSavedAt(new Date().toLocaleTimeString());
      setErrorMessage(null);
    },
    onError: (e) => setErrorMessage(translateApiError(e)),
  });

  if (query.isLoading) return <LoadingState />;
  if (query.isError)
    return <ErrorState message="Failed to load tenant." retry={() => query.refetch()} />;

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!dirty) return;
    setSavedAt(null);
    save.mutate();
  }

  function onLogoFileSelect(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!["image/png", "image/jpeg"].includes(file.type)) {
      setErrorMessage("PDF report logo must be a PNG or JPEG image.");
      return;
    }
    if (file.size > 256 * 1024) {
      setErrorMessage("Logo file must be 256 KB or smaller.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setLogoUrl(reader.result);
        setErrorMessage(null);
      }
    };
    reader.onerror = () => setErrorMessage("Could not read logo file.");
    reader.readAsDataURL(file);
  }

  return (
    <form
      onSubmit={onSubmit}
      className="max-w-xl space-y-4 rounded-md border border-slate-800 bg-slate-900 p-4 text-sm"
    >
      <UnsavedChangesGuard
        dirty={dirty}
        title="Discard tenant settings?"
        message="You have unsaved changes to your organization settings. Leave the page and lose them?"
      />
      <label className="block">
        <span className="text-slate-200">Tenant name</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          className={inputClass}
        />
      </label>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label>
          <span className="text-slate-200">Locale</span>
          <select value={locale} onChange={(e) => setLocale(e.target.value)} className={inputClass}>
            {LOCALES.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="text-slate-200">Units</span>
          <select value={units} onChange={(e) => setUnits(e.target.value)} className={inputClass}>
            {UNITS_OPTIONS.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="space-y-2">
        <label className="block">
          <span className="text-slate-200">Report logo (PNG/JPEG data URI or HTTPS URL)</span>
          <input
            type="text"
            value={logoUrl}
            onChange={(e) => setLogoUrl(e.target.value)}
            placeholder="https://example.com/logo.png or upload below"
            className={inputClass}
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <label className="btn-secondary btn-sm cursor-pointer">
            Upload PNG/JPEG (≤256 KB)
            <input
              type="file"
              accept="image/png,image/jpeg"
              onChange={onLogoFileSelect}
              className="sr-only"
            />
          </label>
          {logoUrl && (
            <Button type="button" size="sm" variant="ghost" onClick={() => setLogoUrl("")}>
              Clear logo
            </Button>
          )}
        </div>
        {logoUrl.startsWith("data:image/") && (
          <div className="inline-flex rounded border border-slate-800 bg-white p-2">
            <img src={logoUrl} alt="Tenant report logo preview" className="max-h-10 max-w-44" />
          </div>
        )}
      </div>

      <div className="space-y-2 border-t border-slate-800 pt-3">
        <label className="flex items-center gap-2 text-sm text-slate-200">
          <input
            type="checkbox"
            checked={portalEnabled}
            onChange={(e) => setPortalEnabled(e.target.checked)}
          />
          <span>Enable public citizen issue reporting portal</span>
        </label>
        {query.data?.slug && (
          <p className="text-xs text-slate-400">
            Public portal URL:{" "}
            <a
              href={`/${encodeURIComponent(query.data.slug)}/report`}
              target="_blank"
              rel="noreferrer"
              className="font-mono text-signal hover:underline"
            >
              /{query.data.slug}/report
            </a>
          </p>
        )}
      </div>

      <p className="text-xs text-slate-400">
        Slug <code className="rounded bg-slate-800 px-1">/{query.data?.slug}</code> is fixed for v1.
        Reach out to support to rename.
      </p>

      {errorMessage && <Alert>{errorMessage}</Alert>}
      {savedAt && <Alert variant="success">Saved at {savedAt}.</Alert>}

      <div className="flex justify-end">
        <Button type="submit" disabled={save.isPending || !dirty}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}
