import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useFieldMode } from "../field/useFieldMode";
import type { ServiceAreaFeatureProps, TileLayerDescriptor } from "./api";
import { BASEMAP_OPTIONS, type BasemapId } from "./basemap";
import { getLayerZoomHint, MAP_PRESETS, type MapPresetId } from "./mapStyles";

interface Props {
  layers: TileLayerDescriptor[];
  visibleClasses: Set<string>;
  onToggle: (classCode: string, visible: boolean) => void;
  basemap: BasemapId;
  onBasemapChange: (id: BasemapId) => void;
  showWos?: boolean;
  showSrs?: boolean;
  showHydrantFlow?: boolean;
  showServices?: boolean;
  onToggleWos?: (v: boolean) => void;
  onToggleSrs?: (v: boolean) => void;
  onToggleHydrantFlow?: (v: boolean) => void;
  onToggleServices?: (v: boolean) => void;
  woCount?: number;
  srCount?: number;
  hydrantFlowCount?: number;
  serviceAreas?: GeoJSON.Feature<GeoJSON.MultiPolygon | GeoJSON.Polygon, ServiceAreaFeatureProps>[];
  areaKindsVisible?: Set<string>;
  onToggleAreaKind?: (kind: string, on: boolean) => void;
  /** Whether the panel is open. On mobile it slides over the map when
   * open and is off-screen otherwise. On desktop it's a left rail
   * when open and slides off-screen when closed (the operator has a
   * "Layers" toggle button to bring it back). */
  open?: boolean;
  /** Called from the panel's close button (chevron on desktop, ✕ on
   * mobile) and from the backdrop tap on mobile. */
  onClose?: () => void;
  activePreset?: MapPresetId | null;
  onSelectPreset?: (preset: MapPresetId) => void;
}

export function LayerPanel({
  layers,
  visibleClasses,
  onToggle,
  basemap,
  onBasemapChange,
  showWos = true,
  showSrs = true,
  showHydrantFlow = false,
  showServices = true,
  onToggleWos,
  onToggleSrs,
  onToggleHydrantFlow,
  onToggleServices,
  woCount = 0,
  srCount = 0,
  hydrantFlowCount = 0,
  serviceAreas = [],
  areaKindsVisible,
  onToggleAreaKind,
  open = true,
  onClose,
  activePreset,
  onSelectPreset,
}: Props) {
  const asideRef = useRef<HTMLElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const { fieldMode } = useFieldMode();
  const [collapsedDomains, setCollapsedDomains] = useState<Set<string>>(() => new Set());
  const [isDrawerViewport, setIsDrawerViewport] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 1279px)").matches
      : false,
  );
  const isOverlayDrawer = isDrawerViewport || fieldMode;

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 1279px)");
    const onChange = () => setIsDrawerViewport(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Overlay drawer WCAG focus trap & Escape handler (<1280px or Field Mode)
  useEffect(() => {
    if (!isOverlayDrawer || !open) return;
    const FOCUSABLE =
      'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    (closeBtnRef.current ?? asideRef.current)?.focus();

    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose?.();
        return;
      }
      if (e.key !== "Tab") return;
      const root = asideRef.current;
      if (!root) return;
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => !el.hasAttribute("disabled") && el.offsetParent !== null,
      );
      if (focusables.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first || !root.contains(document.activeElement)) {
          e.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !root.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    }

    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (previouslyFocused?.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [isOverlayDrawer, open, onClose]);

  // Sync the HTML `inert` attribute imperatively (React 18 lacks native
  // boolean `inert` JSX typing) so off-screen checkboxes are never keyboard-
  // focusable while the panel is collapsed.
  useEffect(() => {
    const el = asideRef.current;
    if (!el) return;
    if (!open) {
      el.setAttribute("inert", "");
    } else {
      el.removeAttribute("inert");
    }
  }, [open]);

  const areasByKind = useMemo(
    () =>
      serviceAreas.reduce<
        Record<
          string,
          GeoJSON.Feature<GeoJSON.MultiPolygon | GeoJSON.Polygon, ServiceAreaFeatureProps>[]
        >
      >((acc, f) => {
        const k = f.properties.area_kind;
        (acc[k] ??= []).push(f);
        return acc;
      }, {}),
    [serviceAreas],
  );
  const AREA_KIND_LABELS: Record<string, string> = {
    maintenance: "Maintenance districts",
    water_system: "Water systems",
    sewer_system: "Wastewater systems",
    storm_system: "Storm drainage",
  };
  const byDomain = layers.reduce<Record<string, TileLayerDescriptor[]>>((acc, l) => {
    (acc[l.domain] ??= []).push(l);
    return acc;
  }, {});
  const domains: { id: string; label: string }[] = [
    { id: "water", label: "Water" },
    { id: "sewer", label: "Sewer" },
    { id: "storm", label: "Storm" },
  ];

  return (
    <>
      {/* Backdrop on mobile when the drawer is open. Desktop never
          renders this because the aside is in normal document flow
          when shown. (The aside also lays itself out as fixed on
          mobile via Tailwind responsive variants.) */}
      {open && (
        <div
          className={`fixed inset-0 z-20 bg-slate-950/70 backdrop-blur-sm ${fieldMode ? "" : "xl:hidden"}`}
          onClick={onClose}
          aria-hidden="true"
        />
      )}
      <aside
        ref={asideRef}
        role={isOverlayDrawer && open ? "dialog" : undefined}
        aria-modal={isOverlayDrawer && open ? true : undefined}
        aria-label={isOverlayDrawer && open ? "Map layers" : undefined}
        className={`w-72 max-w-[85vw] shrink-0 border-r border-slate-800 bg-slate-950/90 backdrop-blur fixed inset-y-0 left-0 z-30 overflow-y-auto transition-transform duration-200 ${
          fieldMode ? "" : "xl:relative xl:z-auto xl:h-full"
        } ${
          open
            ? "translate-x-0"
            : `-translate-x-full pointer-events-none invisible overflow-hidden ${
                fieldMode ? "" : "xl:hidden"
              }`
        }`}
        aria-hidden={!open}
      >
        {/* Sticky panel header: close button lives inside the sticky header
            so scrolling down long layer lists never covers it. */}
        <header className="sticky top-0 z-10 flex items-center justify-between border-b border-dashed border-slate-800 bg-slate-950/95 px-4 py-2.5 backdrop-blur">
          <p className="section-label-strong">Layers</p>
          {onClose && (
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              aria-label="Hide layers panel"
              className="field-target flex min-h-11 min-w-11 items-center justify-center rounded border border-transparent text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-signal"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className="h-4 w-4"
                aria-hidden="true"
              >
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>
          )}
        </header>

        {onSelectPreset && (
          <Section title="Quick view">
            <div className="grid grid-cols-5 gap-1" role="group" aria-label="Quick view presets">
              {MAP_PRESETS.map((p) => {
                const isActive = activePreset === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    title={p.description}
                    aria-pressed={isActive}
                    onClick={() => onSelectPreset(p.id)}
                    className={`rounded border px-1 py-1.5 text-center font-mono text-[10px] uppercase tracking-wider transition-colors ${
                      isActive
                        ? "border-signal/60 bg-signal/15 text-signal"
                        : "border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-700 hover:text-slate-100"
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </Section>
        )}

        <Section title="Basemap">
          <select
            value={basemap}
            onChange={(e) => onBasemapChange(e.target.value as BasemapId)}
            className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100 focus-visible:border-signal"
            aria-label="Basemap"
          >
            {BASEMAP_OPTIONS.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </select>
        </Section>

        <Section title="Operational">
          <ul className="space-y-0.5">
            <ToggleRow
              checked={showWos}
              onChange={(v) => onToggleWos?.(v)}
              label="Open work orders"
              count={woCount}
              ariaLabel="Toggle open work orders"
              swatch={
                <span
                  aria-hidden
                  className="inline-block h-2.5 w-2.5 rounded-full border-2 border-signal"
                />
              }
            />
            <ToggleRow
              checked={showSrs}
              onChange={(v) => onToggleSrs?.(v)}
              label="Active service requests"
              count={srCount}
              ariaLabel="Toggle active service requests"
              swatch={
                <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-full bg-amber-400" />
              }
            />
            {onToggleHydrantFlow && (
              <>
                <ToggleRow
                  checked={showHydrantFlow}
                  onChange={(v) => onToggleHydrantFlow(v)}
                  label="NFPA 291 hydrant flow"
                  count={hydrantFlowCount}
                  ariaLabel="Toggle NFPA 291 hydrant flow layer"
                  swatch={
                    <span
                      aria-hidden
                      className="inline-block h-2.5 w-2.5 rounded-full bg-blue-500 ring-1 ring-white/60"
                    />
                  }
                />
                {showHydrantFlow && (
                  <li className="ml-6 mt-1 list-none space-y-1 border-l border-dashed border-slate-800 pl-3 font-mono text-[10px] text-slate-400">
                    <div className="flex items-center gap-1.5">
                      <span className="inline-block h-2 w-2 rounded-full bg-blue-500" />
                      <span>AA · ≥1,500 GPM</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="inline-block h-2 w-2 rounded-full bg-emerald-500" />
                      <span>A · 1,000–1,499 GPM</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="inline-block h-2 w-2 rounded-full bg-orange-500" />
                      <span>B · 500–999 GPM</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="inline-block h-2 w-2 rounded-full bg-red-500" />
                      <span>C · &lt;500 GPM</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="inline-block h-2 w-2 rounded-full bg-slate-500" />
                      <span>Untested</span>
                    </div>
                  </li>
                )}
              </>
            )}
            {onToggleServices && (
              <ToggleRow
                checked={showServices}
                onChange={(v) => onToggleServices(v)}
                label="House laterals & civic points"
                tail={
                  <span className="rounded border border-slate-800 px-1 py-0.5 text-[9px] uppercase text-slate-400">
                    z15+
                  </span>
                }
                ariaLabel="Toggle house laterals and civic address points"
                swatch={
                  <span
                    aria-hidden
                    className="inline-block h-2.5 w-2.5 rounded-full border border-emerald-400 bg-sky-400"
                  />
                }
              />
            )}
          </ul>
        </Section>

        {Object.keys(areasByKind).length > 0 && areaKindsVisible !== undefined && (
          <Section title="Service areas">
            <ul className="space-y-0.5">
              {Object.entries(areasByKind).map(([kind, features]) => {
                const checked = areaKindsVisible.has(kind);
                const sample = features[0]?.properties.color ?? "#475569";
                // ToggleRow returns its own <li>, so don't wrap it in
                // another <li>. The nested "individual area names"
                // sub-list when checked is rendered as a sibling <li>
                // for valid HTML.
                return (
                  <Fragment key={kind}>
                    <ToggleRow
                      checked={checked}
                      onChange={(v) => onToggleAreaKind?.(kind, v)}
                      label={AREA_KIND_LABELS[kind] ?? kind}
                      count={features.length}
                      ariaLabel={`Toggle ${AREA_KIND_LABELS[kind] ?? kind}`}
                      swatch={
                        <span
                          aria-hidden
                          className="inline-block h-2.5 w-2.5 rounded-sm border-2 border-dashed"
                          style={{ borderColor: sample, backgroundColor: `${sample}33` }}
                        />
                      }
                    />
                    {checked && features.length > 1 && (
                      <li className="ml-6 mt-0.5 list-none border-l border-dashed border-slate-800 pl-3">
                        <ul className="space-y-0.5">
                          {features.map((f) => (
                            <li
                              key={f.properties.id}
                              className="flex items-center gap-1.5 text-[11px] text-slate-400"
                            >
                              <span
                                className="inline-block h-1.5 w-1.5 rounded-full"
                                style={{ backgroundColor: f.properties.color ?? "#475569" }}
                              />
                              {f.properties.name}
                            </li>
                          ))}
                        </ul>
                      </li>
                    )}
                  </Fragment>
                );
              })}
            </ul>
          </Section>
        )}

        {domains.map((d) => {
          const ls = byDomain[d.id] ?? [];
          if (ls.length === 0) return null;
          const activeCount = ls.filter((l) => visibleClasses.has(l.class_code)).length;
          const allOn = activeCount === ls.length;
          const allOff = activeCount === 0;
          const collapsed = collapsedDomains.has(d.id);
          return (
            <Section
              key={d.id}
              title={d.label}
              titleButton={
                <button
                  type="button"
                  aria-expanded={!collapsed}
                  onClick={() =>
                    setCollapsedDomains((prev) => {
                      const next = new Set(prev);
                      if (next.has(d.id)) next.delete(d.id);
                      else next.add(d.id);
                      return next;
                    })
                  }
                  className="flex items-center gap-1.5 text-left transition-colors hover:text-slate-200"
                >
                  <span className="section-label">{d.label}</span>
                  <span className="font-mono text-[10px] tabular-nums text-slate-400">
                    {activeCount}/{ls.length}
                  </span>
                  <span aria-hidden className="text-[10px] text-slate-400">
                    {collapsed ? "▸" : "▾"}
                  </span>
                </button>
              }
              trailing={
                <span className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.18em]">
                  <button
                    type="button"
                    onClick={() => ls.forEach((l) => onToggle(l.class_code, true))}
                    disabled={allOn}
                    aria-label={`Show all ${d.label} layers`}
                    className="rounded px-1.5 py-1 text-slate-400 transition-colors hover:text-signal disabled:cursor-not-allowed disabled:text-slate-600 disabled:hover:text-slate-600"
                  >
                    All
                  </button>
                  <span className="text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  <button
                    type="button"
                    onClick={() => ls.forEach((l) => onToggle(l.class_code, false))}
                    disabled={allOff}
                    aria-label={`Hide all ${d.label} layers`}
                    className="rounded px-1.5 py-1 text-slate-400 transition-colors hover:text-signal disabled:cursor-not-allowed disabled:text-slate-600 disabled:hover:text-slate-600"
                  >
                    None
                  </button>
                </span>
              }
            >
              {!collapsed && (
                <ul className="space-y-0.5">
                  {ls.map((l) => {
                    const checked = visibleClasses.has(l.class_code);
                    const zoomHint = getLayerZoomHint(l.class_code, l.geometry_type);
                    return (
                      <ToggleRow
                        key={l.class_code}
                        checked={checked}
                        onChange={(v) => onToggle(l.class_code, v)}
                        label={l.name}
                        ariaLabel={`Toggle ${l.name}`}
                        swatch={
                          <span
                            aria-hidden
                            className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm"
                            style={{ backgroundColor: l.color ?? "#888" }}
                          />
                        }
                        tail={
                          <span className="ml-auto flex shrink-0 items-center gap-1.5 font-mono text-[10px] uppercase tracking-wide text-slate-400">
                            {zoomHint && (
                              <span
                                title={`Appears at zoom ${zoomHint}`}
                                className="rounded bg-slate-800/80 px-1 py-0.5 text-[9px] text-slate-400"
                              >
                                {zoomHint}
                              </span>
                            )}
                            <span>{l.class_code}</span>
                          </span>
                        }
                      />
                    );
                  })}
                </ul>
              )}
            </Section>
          );
        })}
      </aside>
    </>
  );
}

/**
 * Section frame - hairline-dotted rule + section-label heading +
 * optional trailing content (e.g. the All/None mini-toggles on
 * domain sections). Keeps the LayerPanel's grouping uniform with
 * the rest of the operations console.
 */
function Section({
  title,
  titleButton,
  trailing,
  children,
}: {
  title: string;
  titleButton?: React.ReactNode;
  trailing?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    // aria-label so the section gets role="region" with an accessible
    // name. (A bare <section> has role="generic" without a label —
    // tests that look up groups by `getByRole("region", { name })`
    // depend on this.)
    <section
      aria-label={title}
      className="border-b border-dashed border-slate-800 px-4 py-3 last:border-b-0"
    >
      <div className="mb-2 flex items-baseline justify-between gap-2">
        {titleButton ?? <h2 className="section-label">{title}</h2>}
        {trailing}
      </div>
      {children}
    </section>
  );
}

/**
 * Toggle row - checkbox + colour swatch + label + (count|tail) +
 * subtle hover/focus affordance. Replaces the half-dozen near-
 * duplicate `<label>`/`<input>` blocks the panel had.
 */
function ToggleRow({
  checked,
  onChange,
  label,
  count,
  ariaLabel,
  swatch,
  tail,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  count?: number;
  ariaLabel: string;
  swatch: React.ReactNode;
  tail?: React.ReactNode;
}) {
  return (
    <li>
      <label
        className={`flex min-h-9 cursor-pointer items-center gap-2 rounded px-1.5 py-1.5 text-[13px] transition-colors hover:bg-slate-900 ${
          checked ? "text-slate-100" : "text-slate-400"
        }`}
      >
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-label={ariaLabel}
          className="h-4 w-4 cursor-pointer accent-signal"
        />
        {swatch}
        <span className="truncate">{label}</span>
        {count !== undefined && (
          <span className="ml-auto font-mono text-[10px] tabular-nums text-slate-400">{count}</span>
        )}
        {tail}
      </label>
    </li>
  );
}
