import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ErrorState, LoadingState } from "../../components/States";
import { StatusPill } from "../../components/StatusPill";
import { UnsavedChangesGuard } from "../../components/UnsavedChangesGuard";
import { showToast } from "../../lib/toast";
import { translateApiError } from "../../lib/translateApiError";
import {
  type AssetClassRead,
  listAssetClasses,
  resetAssetClassOverride,
  updateAssetClass,
} from "./api";

interface VisualPropRow {
  key: string;
  type: "string" | "number" | "integer" | "boolean";
  title: string;
  enumCsv: string;
  required: boolean;
}

function schemaToVisualRows(schema: Record<string, unknown>): VisualPropRow[] {
  const props =
    schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
      ? (schema.properties as Record<string, Record<string, unknown>>)
      : {};
  const reqSet = new Set(
    Array.isArray(schema.required) ? schema.required.map((v) => String(v)) : [],
  );
  return Object.entries(props).map(([key, def]) => {
    const rawType = typeof def?.type === "string" ? def.type : "string";
    const type: VisualPropRow["type"] =
      rawType === "number" || rawType === "integer" || rawType === "boolean" ? rawType : "string";
    const enumCsv = Array.isArray(def?.enum) ? def.enum.map(String).join(", ") : "";
    return {
      key,
      type,
      title: typeof def?.title === "string" ? def.title : "",
      enumCsv,
      required: reqSet.has(key),
    };
  });
}

function visualRowsToSchema(
  rows: VisualPropRow[],
  baseSchema: Record<string, unknown>,
): Record<string, unknown> {
  const properties: Record<string, Record<string, unknown>> = {};
  const required: string[] = [];
  for (const row of rows) {
    const cleanKey = row.key.trim();
    if (!cleanKey) continue;
    const def: Record<string, unknown> = { type: row.type };
    if (row.title.trim()) def.title = row.title.trim();
    const choices = row.enumCsv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (choices.length > 0 && row.type === "string") {
      def.enum = choices;
    }
    properties[cleanKey] = def;
    if (row.required) required.push(cleanKey);
  }
  const out: Record<string, unknown> = {
    ...baseSchema,
    type: "object",
    properties,
  };
  if (required.length > 0) {
    out.required = required;
  } else {
    delete out.required;
  }
  return out;
}

export function AdminAssetClassesPage() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["asset-classes"],
    queryFn: listAssetClasses,
  });

  const [selected, setSelected] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [color, setColor] = useState("");
  const [defaultCrit, setDefaultCrit] = useState<string>("");
  const [isActive, setIsActive] = useState(true);
  const [editorMode, setEditorMode] = useState<"visual" | "json">("visual");
  const [visualRows, setVisualRows] = useState<VisualPropRow[]>([]);
  const [schemaText, setSchemaText] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const current = query.data?.find((ac) => ac.code === selected) ?? null;

  useEffect(() => {
    if (current) {
      setName(current.name);
      setColor(current.color ?? "");
      setDefaultCrit(
        current.default_criticality != null ? String(current.default_criticality) : "",
      );
      setIsActive(current.is_active);
      setSchemaText(JSON.stringify(current.attribute_schema ?? {}, null, 2));
      setVisualRows(schemaToVisualRows(current.attribute_schema ?? {}));
      setErrorMessage(null);
      setSavedAt(null);
    }
  }, [current]);

  const effectiveSchemaJson = useMemo(() => {
    if (!current) return "";
    if (editorMode === "json") return schemaText;
    return JSON.stringify(visualRowsToSchema(visualRows, current.attribute_schema ?? {}), null, 2);
  }, [current, editorMode, schemaText, visualRows]);

  const baselineSchemaJson = current ? JSON.stringify(current.attribute_schema ?? {}, null, 2) : "";

  const dirty =
    !!current &&
    (name !== current.name ||
      color !== (current.color ?? "") ||
      defaultCrit !==
        (current.default_criticality != null ? String(current.default_criticality) : "") ||
      isActive !== current.is_active ||
      effectiveSchemaJson !== baselineSchemaJson);

  const save = useMutation<
    AssetClassRead,
    Error,
    {
      name: string;
      color: string | null;
      default_criticality: number | null;
      is_active: boolean;
      attribute_schema: Record<string, unknown>;
    }
  >({
    mutationFn: (payload) => {
      if (!current) throw new Error("no class selected");
      return updateAssetClass(current.code, payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["asset-classes"] });
      qc.invalidateQueries({ queryKey: ["tile-layers"] });
      setSavedAt(new Date().toLocaleTimeString());
      setErrorMessage(null);
      showToast({ message: "Tenant customization saved.", tone: "success" });
    },
    onError: (e) => setErrorMessage(translateApiError(e)),
  });

  const resetOverride = useMutation<AssetClassRead, Error, void>({
    mutationFn: () => {
      if (!current) throw new Error("no class selected");
      return resetAssetClassOverride(current.code);
    },
    onSuccess: () => {
      setConfirmReset(false);
      qc.invalidateQueries({ queryKey: ["asset-classes"] });
      qc.invalidateQueries({ queryKey: ["tile-layers"] });
      showToast({ message: "Reverted to catalog defaults.", tone: "info" });
    },
    onError: (e) => setErrorMessage(translateApiError(e)),
  });

  function switchMode(next: "visual" | "json") {
    if (!current || next === editorMode) return;
    if (next === "json") {
      setSchemaText(
        JSON.stringify(visualRowsToSchema(visualRows, current.attribute_schema ?? {}), null, 2),
      );
      setEditorMode("json");
      setErrorMessage(null);
    } else {
      try {
        const parsed = JSON.parse(schemaText);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          setErrorMessage("Schema must be a JSON object before switching to visual mode.");
          return;
        }
        setVisualRows(schemaToVisualRows(parsed as Record<string, unknown>));
        setEditorMode("visual");
        setErrorMessage(null);
      } catch (e) {
        setErrorMessage(`JSON parse error: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  function handleSave() {
    if (!current) return;
    if (!name.trim()) {
      setErrorMessage("Display name is required.");
      return;
    }
    let parsedSchema: Record<string, unknown>;
    if (editorMode === "json") {
      try {
        const parsed = JSON.parse(schemaText);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          setErrorMessage("Schema must be a JSON object.");
          return;
        }
        parsedSchema = parsed as Record<string, unknown>;
      } catch (e) {
        setErrorMessage(`JSON parse error: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
    } else {
      parsedSchema = visualRowsToSchema(visualRows, current.attribute_schema ?? {});
    }

    const critNum = defaultCrit ? Number(defaultCrit) : null;
    if (critNum !== null && (Number.isNaN(critNum) || critNum < 1 || critNum > 5)) {
      setErrorMessage("Default criticality must be between 1 and 5.");
      return;
    }

    setErrorMessage(null);
    save.mutate({
      name: name.trim(),
      color: color.trim() || null,
      default_criticality: critNum,
      is_active: isActive,
      attribute_schema: parsedSchema,
    });
  }

  if (query.isLoading) return <LoadingState />;
  if (query.isError)
    return <ErrorState message="Failed to load asset classes." retry={() => query.refetch()} />;

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
      <UnsavedChangesGuard
        dirty={dirty}
        title="Discard class customizations?"
        message="You have unsaved changes to this asset class. Leave the page and lose them?"
      />
      <aside className="md:col-span-4 max-h-[75vh] overflow-auto rounded border border-slate-800 bg-slate-900">
        <ul className="divide-y divide-slate-800 text-sm">
          {query.data?.map((ac) => (
            <li key={ac.code}>
              <button
                type="button"
                onClick={() => setSelected(ac.code)}
                className={`w-full px-3 py-2 text-left transition-colors ${
                  selected === ac.code
                    ? "bg-signal/15 font-medium ring-1 ring-signal/30"
                    : "hover:bg-slate-800/60"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-slate-400">{ac.code}</span>
                  {ac.is_customized && <StatusPill tone="info">Customized</StatusPill>}
                </div>
                <div className="flex items-center gap-2 mt-0.5">
                  {ac.color && (
                    <span
                      className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-slate-700"
                      style={{ backgroundColor: ac.color }}
                      aria-hidden="true"
                    />
                  )}
                  <span className="text-slate-100">{ac.name}</span>
                </div>
                <div className="text-xs text-slate-400">
                  {ac.domain} · {ac.geometry_type}
                </div>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="md:col-span-8 space-y-4 rounded border border-slate-800 bg-slate-900 p-4">
        {!current ? (
          <p className="text-sm text-slate-400">
            Pick an asset class on the left to customize its display settings and custom attribute
            schema for your utility. Customizations are isolated to your tenant.
          </p>
        ) : (
          <>
            <header className="flex flex-wrap items-start justify-between gap-2 border-b border-dashed border-slate-800 pb-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-medium text-slate-100">{current.name}</h2>
                  {current.is_customized && <StatusPill tone="info">Customized</StatusPill>}
                </div>
                <p className="text-xs text-slate-400">
                  {current.code} · {current.domain} · {current.geometry_type} (tenant
                  copy-on-customize)
                </p>
              </div>
              {current.is_customized && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setConfirmReset(true)}
                  disabled={resetOverride.isPending}
                >
                  Reset to default
                </Button>
              )}
            </header>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-sm">
                <span className="text-xs text-slate-300">Display name</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
                />
              </label>

              <label className="block text-sm">
                <span className="text-xs text-slate-300">Map color (hex)</span>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    type="color"
                    aria-label="Pick map color"
                    value={/^#[0-9a-fA-F]{6}$/.test(color) ? color : "#67e8f9"}
                    onChange={(e) => setColor(e.target.value)}
                    className="h-8 w-10 cursor-pointer rounded border border-slate-700 bg-slate-950 p-0.5"
                  />
                  <input
                    type="text"
                    value={color}
                    onChange={(e) => setColor(e.target.value)}
                    placeholder="#0ea5e9"
                    className="block flex-1 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-sm text-slate-100"
                  />
                </div>
              </label>

              <label className="block text-sm">
                <span className="text-xs text-slate-300">Default criticality (1–5)</span>
                <select
                  value={defaultCrit}
                  onChange={(e) => setDefaultCrit(e.target.value)}
                  className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-100"
                >
                  <option value="">None</option>
                  <option value="1">1 - Low</option>
                  <option value="2">2 - Moderate</option>
                  <option value="3">3 - Elevated</option>
                  <option value="4">4 - High</option>
                  <option value="5">5 - Critical</option>
                </select>
              </label>

              <label className="flex items-end gap-2 pb-1.5 text-sm text-slate-200">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                />
                <span>Active for this tenant</span>
              </label>
            </div>

            <div className="space-y-2 border-t border-slate-800 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-mono uppercase tracking-wider text-slate-400">
                  Custom attribute schema
                </span>
                <div className="flex gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant={editorMode === "visual" ? "primary" : "ghost"}
                    onClick={() => switchMode("visual")}
                  >
                    Visual fields
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={editorMode === "json" ? "primary" : "ghost"}
                    onClick={() => switchMode("json")}
                  >
                    Raw JSON
                  </Button>
                </div>
              </div>

              {editorMode === "visual" ? (
                <div className="space-y-2">
                  {visualRows.length === 0 ? (
                    <p className="text-xs text-slate-400">
                      No custom attributes defined yet. Add fields below to enforce structured
                      utility-specific metadata on assets of this class.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {visualRows.map((row, idx) => (
                        <div
                          key={idx}
                          className="grid grid-cols-1 gap-2 rounded border border-slate-800 bg-slate-950/60 p-2.5 sm:grid-cols-12"
                        >
                          <input
                            type="text"
                            aria-label={`Field key ${idx + 1}`}
                            placeholder="field_key"
                            value={row.key}
                            onChange={(e) =>
                              setVisualRows((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                              )
                            }
                            className="sm:col-span-3 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                          />
                          <select
                            aria-label={`Field type ${idx + 1}`}
                            value={row.type}
                            onChange={(e) =>
                              setVisualRows((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? { ...r, type: e.target.value as VisualPropRow["type"] }
                                    : r,
                                ),
                              )
                            }
                            className="sm:col-span-2 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                          >
                            <option value="string">string</option>
                            <option value="number">number</option>
                            <option value="integer">integer</option>
                            <option value="boolean">boolean</option>
                          </select>
                          <input
                            type="text"
                            aria-label={`Field choices ${idx + 1}`}
                            placeholder={
                              row.type === "string"
                                ? "Choices (comma-separated, optional)"
                                : "Label (optional)"
                            }
                            value={row.type === "string" ? row.enumCsv : row.title}
                            onChange={(e) =>
                              setVisualRows((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? row.type === "string"
                                      ? { ...r, enumCsv: e.target.value }
                                      : { ...r, title: e.target.value }
                                    : r,
                                ),
                              )
                            }
                            className="sm:col-span-4 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                          />
                          <label className="sm:col-span-2 flex items-center gap-1.5 text-xs text-slate-300">
                            <input
                              type="checkbox"
                              checked={row.required}
                              onChange={(e) =>
                                setVisualRows((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, required: e.target.checked } : r,
                                  ),
                                )
                              }
                            />
                            Required
                          </label>
                          <div className="sm:col-span-1 flex justify-end">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={`Remove field ${row.key || idx + 1}`}
                              onClick={() =>
                                setVisualRows((prev) => prev.filter((_, i) => i !== idx))
                              }
                            >
                              <svg
                                aria-hidden="true"
                                xmlns="http://www.w3.org/2000/svg"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.25"
                                strokeLinecap="round"
                                className="h-3.5 w-3.5"
                              >
                                <line x1="6" y1="6" x2="18" y2="18" />
                                <line x1="18" y1="6" x2="6" y2="18" />
                              </svg>
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      setVisualRows((prev) => [
                        ...prev,
                        { key: "", type: "string", title: "", enumCsv: "", required: false },
                      ])
                    }
                  >
                    + Add attribute field
                  </Button>
                </div>
              ) : (
                <label className="block text-sm">
                  <span className="text-slate-200">attribute_schema (JSON Schema 2020-12)</span>
                  <textarea
                    value={schemaText}
                    onChange={(e) => setSchemaText(e.target.value)}
                    rows={14}
                    spellCheck={false}
                    className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
                  />
                </label>
              )}

              <p className="text-xs text-slate-400">
                Validated against JSON Schema 2020-12 and enforced on asset creation, updates, and
                imports for your tenant only.
              </p>
            </div>

            {errorMessage && <Alert>{errorMessage}</Alert>}
            {savedAt && <Alert variant="success">Saved at {savedAt}.</Alert>}

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setName(current.name);
                  setColor(current.color ?? "");
                  setDefaultCrit(
                    current.default_criticality != null ? String(current.default_criticality) : "",
                  );
                  setIsActive(current.is_active);
                  setSchemaText(baselineSchemaJson);
                  setVisualRows(schemaToVisualRows(current.attribute_schema ?? {}));
                  setErrorMessage(null);
                }}
                disabled={!dirty}
              >
                Discard
              </Button>
              <Button type="button" onClick={handleSave} disabled={save.isPending || !dirty}>
                {save.isPending ? "Saving…" : "Save customization"}
              </Button>
            </div>
          </>
        )}
      </section>

      {confirmReset && (
        <ConfirmDialog
          title="Reset asset class to defaults?"
          message={`Remove your tenant customization for ${current?.code ?? ""}? Display name, map color, and attribute schema will revert to the global catalog defaults.`}
          confirmLabel="Reset to default"
          confirmVariant="danger"
          busy={resetOverride.isPending}
          onCancel={() => setConfirmReset(false)}
          onConfirm={() => resetOverride.mutate()}
        />
      )}
    </div>
  );
}
