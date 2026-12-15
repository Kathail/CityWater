import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { type GlobalSearchResponse, globalSearch } from "../lib/searchApi";
import { Modal } from "./Modal";
import { type PillTone, StatusPill } from "./StatusPill";

type VerbMode = "default" | "map" | "isolate" | "backup" | "new_wo";

interface InlineAction {
  label: string;
  to: string;
  ariaLabel: string;
  accent?: boolean;
}

interface CommandItem {
  id: string;
  group: "Pages" | "Locations" | "Assets" | "Work orders" | "Service requests" | "Inspections";
  code: string;
  label: string;
  subtitle?: string | null;
  badge?: { label: string; tone: PillTone };
  to: string;
  actions?: InlineAction[];
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  encodedSlug: string;
  isAdmin: boolean;
  canPlan: boolean;
  canViewReports: boolean;
  canViewDispatch?: boolean;
}

const VERB_CHIPS: Array<{
  id: Exclude<VerbMode, "default">;
  label: string;
  hint: string;
}> = [
  { id: "map", label: "Map", hint: "Open live map or focus a matched asset on map" },
  { id: "isolate", label: "Isolate", hint: "Search a water asset to run ORO valve isolation" },
  { id: "backup", label: "Backup", hint: "Search a sewer asset to run clearing trace" },
  { id: "new_wo", label: "New WO", hint: "Create a work order (or attach to matched asset)" },
];

function toneForStatus(status: string): PillTone {
  switch (status) {
    case "completed":
    case "approved":
    case "active":
    case "closed":
      return "success";
    case "in_progress":
    case "assigned":
    case "dispatched":
      return "info";
    case "on_hold":
    case "triaged":
    case "submitted":
      return "warning";
    case "emergency":
    case "abandoned":
    case "removed":
    case "out_of_service":
      return "danger";
    case "cancelled":
    case "duplicate":
      return "muted";
    default:
      return "neutral";
  }
}

function isWaterClass(classCode: string): boolean {
  return classCode.toUpperCase().startsWith("WAT_");
}

function isSewerClass(classCode: string): boolean {
  const upper = classCode.toUpperCase();
  return upper.startsWith("SAN_") || upper.startsWith("SEW_");
}

export function CommandPalette({
  open,
  onClose,
  encodedSlug,
  isAdmin,
  canPlan,
  canViewReports,
  canViewDispatch = true,
}: CommandPaletteProps) {
  const navigate = useNavigate();
  const [rawQuery, setRawQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [verbMode, setVerbMode] = useState<VerbMode>("default");
  const [activeIndex, setActiveIndex] = useState(0);
  const listboxId = useId();

  useEffect(() => {
    if (!open) {
      setRawQuery("");
      setDebouncedQuery("");
      setVerbMode("default");
      setActiveIndex(0);
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(rawQuery.trim());
    }, 180);
    return () => window.clearTimeout(timer);
  }, [rawQuery, open]);

  const searchQuery = useQuery<GlobalSearchResponse, Error>({
    queryKey: ["global-search", debouncedQuery],
    queryFn: () => globalSearch(debouncedQuery, { limit: 6 }),
    enabled: open && debouncedQuery.length >= 1,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });

  const navItems = useMemo<CommandItem[]>(() => {
    const base = `/${encodedSlug}`;
    const pages: CommandItem[] = [
      { id: "nav-home", group: "Pages", code: "HOME", label: "Dashboard", to: `${base}/` },
      ...(canViewDispatch
        ? [
            {
              id: "nav-dispatch",
              group: "Pages" as const,
              code: "DSP",
              label: "Dispatch",
              to: `${base}/dispatch`,
            },
          ]
        : []),
      { id: "nav-map", group: "Pages", code: "MAP", label: "Live Map", to: `${base}/map` },
      {
        id: "nav-wo",
        group: "Pages",
        code: "WO",
        label: "Work orders",
        to: `${base}/work-orders`,
      },
      {
        id: "nav-sr",
        group: "Pages",
        code: "SR",
        label: "Service requests",
        to: `${base}/service-requests`,
      },
      {
        id: "nav-ins",
        group: "Pages",
        code: "INS",
        label: "Inspections",
        to: `${base}/inspections`,
      },
      { id: "nav-assets", group: "Pages", code: "AST", label: "Assets", to: `${base}/assets` },
      {
        id: "nav-planner",
        group: "Pages",
        code: "PLN",
        label: "Planner",
        to: `${base}/planner`,
      },
      {
        id: "nav-schedules",
        group: "Pages",
        code: "SCH",
        label: "Schedules",
        to: `${base}/schedules`,
      },
    ];
    if (canPlan) {
      pages.push(
        {
          id: "nav-operators",
          group: "Pages",
          code: "OPS",
          label: "Operators",
          to: `${base}/operators`,
        },
        {
          id: "nav-planning",
          group: "Pages",
          code: "DAY",
          label: "Day roster",
          to: `${base}/planning`,
        },
      );
    }
    if (canViewReports) {
      pages.push({
        id: "nav-reports",
        group: "Pages",
        code: "RPT",
        label: "Reports",
        to: `${base}/reports`,
      });
    }
    pages.push({
      id: "nav-profile",
      group: "Pages",
      code: "YOU",
      label: "Profile",
      to: `${base}/profile`,
    });
    if (isAdmin) {
      pages.push(
        {
          id: "nav-admin-users",
          group: "Pages",
          code: "ADM",
          label: "Admin · Users",
          to: `${base}/admin/users`,
        },
        {
          id: "nav-admin-crews",
          group: "Pages",
          code: "ADM",
          label: "Admin · Crews",
          to: `${base}/admin/crews`,
        },
        {
          id: "nav-admin-areas",
          group: "Pages",
          code: "ADM",
          label: "Admin · Service areas",
          to: `${base}/admin/service-areas`,
        },
        {
          id: "nav-admin-templates",
          group: "Pages",
          code: "ADM",
          label: "Admin · WO templates",
          to: `${base}/admin/wo-templates`,
        },
        {
          id: "nav-admin-audit",
          group: "Pages",
          code: "ADM",
          label: "Admin · Audit log",
          to: `${base}/admin/audit-log`,
        },
      );
    }
    return pages;
  }, [encodedSlug, isAdmin, canPlan, canViewReports, canViewDispatch]);

  const items = useMemo<CommandItem[]>(() => {
    const qLower = rawQuery.trim().toLowerCase();
    const matchedPages = qLower
      ? navItems.filter(
          (p) => p.label.toLowerCase().includes(qLower) || p.code.toLowerCase().includes(qLower),
        )
      : navItems;

    if (!debouncedQuery || !searchQuery.data) {
      return matchedPages;
    }

    const base = `/${encodedSlug}`;
    const data = searchQuery.data;
    const result: CommandItem[] = [];

    const includeNonAssets = verbMode !== "isolate" && verbMode !== "backup";

    if (includeNonAssets) {
      for (const loc of data.locations ?? []) {
        const meta = [loc.community, loc.postal_code].filter(Boolean).join(" · ");
        const params = new URLSearchParams({
          ll: `${loc.lng.toFixed(6)},${loc.lat.toFixed(6)}`,
          z: loc.kind === "address" ? "17" : "15",
          addr: loc.label,
        });
        if (loc.kind === "street") params.set("street_id", String(loc.id));
        if (loc.kind === "address") params.set("address_id", String(loc.id));
        const mapTo = `${base}/map?${params.toString()}`;
        result.push({
          id: `loc-${loc.kind}-${loc.id}`,
          group: "Locations",
          code: loc.kind === "address" ? "ADDR" : "STR",
          label: loc.label,
          subtitle: meta || "Timmins GIS",
          to: mapTo,
          actions: [
            { label: "Map", to: mapTo, ariaLabel: `Show ${loc.label} on map`, accent: true },
          ],
        });
      }
    }

    for (const a of data.assets) {
      const encUid = encodeURIComponent(a.asset_uid);
      const water = isWaterClass(a.class_code);
      const sewer = isSewerClass(a.class_code);
      if (verbMode === "isolate" && !water) continue;
      if (verbMode === "backup" && !sewer) continue;

      const mapTo = `${base}/map?focus=${encUid}`;
      const isolateTo = `${base}/map?isolate=${encUid}`;
      const backupTo = `${base}/map?sewer_trace=${encUid}`;
      const newWoTo = `${base}/work-orders?new=1&asset_uid=${encUid}`;

      let primaryTo = `${base}/assets/${encUid}`;
      if (verbMode === "map") primaryTo = mapTo;
      else if (verbMode === "isolate") primaryTo = isolateTo;
      else if (verbMode === "backup") primaryTo = backupTo;
      else if (verbMode === "new_wo") primaryTo = newWoTo;

      const actions: InlineAction[] = [
        { label: "Map", to: mapTo, ariaLabel: `Open ${a.asset_uid} on map` },
      ];
      if (water) {
        actions.push({
          label: "Isolate",
          to: isolateTo,
          ariaLabel: `Isolate valves for ${a.asset_uid}`,
          accent: true,
        });
      }
      if (sewer) {
        actions.push({
          label: "Backup",
          to: backupTo,
          ariaLabel: `Run sewer clearing trace for ${a.asset_uid}`,
          accent: true,
        });
      }
      actions.push({
        label: "New WO",
        to: newWoTo,
        ariaLabel: `Create work order for ${a.asset_uid}`,
      });

      result.push({
        id: `asset-${a.asset_uid}`,
        group: "Assets",
        code: a.asset_uid,
        label: a.class_code,
        subtitle: a.address_cached,
        badge: { label: a.status, tone: toneForStatus(a.status) },
        to: primaryTo,
        actions,
      });
    }

    if (includeNonAssets) {
      for (const wo of data.work_orders) {
        result.push({
          id: `wo-${wo.wo_number}`,
          group: "Work orders",
          code: wo.wo_number,
          label: wo.title,
          subtitle: wo.asset_uid ? `${wo.category} · ${wo.asset_uid}` : wo.category,
          badge: { label: wo.status.replace(/_/g, " "), tone: toneForStatus(wo.status) },
          to: `${base}/work-orders/${encodeURIComponent(wo.wo_number)}`,
        });
      }
      for (const sr of data.service_requests) {
        result.push({
          id: `sr-${sr.sr_number}`,
          group: "Service requests",
          code: sr.sr_number,
          label: sr.category.replace(/_/g, " "),
          subtitle: sr.reported_address ?? sr.description ?? sr.caller_name,
          badge: { label: sr.status, tone: toneForStatus(sr.status) },
          to: `${base}/service-requests/${encodeURIComponent(sr.sr_number)}`,
        });
      }
      for (const ins of data.inspections) {
        result.push({
          id: `ins-${ins.inspection_number}`,
          group: "Inspections",
          code: ins.inspection_number,
          label: ins.kind.replace(/_/g, " "),
          subtitle: ins.asset_uid ?? new Date(ins.performed_at).toLocaleDateString(),
          badge: { label: ins.status, tone: toneForStatus(ins.status) },
          to: `${base}/inspections/${encodeURIComponent(ins.inspection_number)}`,
        });
      }
      result.push(...matchedPages.slice(0, 5));
    }

    return result;
  }, [rawQuery, debouncedQuery, searchQuery.data, navItems, encodedSlug, verbMode]);

  useEffect(() => {
    setActiveIndex(0);
  }, [items.length, debouncedQuery, verbMode]);

  function navigateTo(to: string) {
    onClose();
    navigate(to);
  }

  function selectItem(item: CommandItem) {
    navigateTo(item.to);
  }

  function handleVerbChipClick(chipId: Exclude<VerbMode, "default">) {
    const base = `/${encodedSlug}`;
    const hasQuery = rawQuery.trim().length > 0;
    if (!hasQuery && chipId === "map") {
      navigateTo(`${base}/map`);
      return;
    }
    if (!hasQuery && chipId === "new_wo") {
      navigateTo(`${base}/work-orders?new=1`);
      return;
    }
    setVerbMode((prev) => (prev === chipId ? "default" : chipId));
  }

  const clampedIndex = items.length > 0 ? Math.min(activeIndex, items.length - 1) : -1;
  const activeItem = clampedIndex >= 0 ? items[clampedIndex] : null;

  const grouped = useMemo(() => {
    const groups: {
      title: CommandItem["group"];
      entries: { item: CommandItem; index: number }[];
    }[] = [];
    items.forEach((item, index) => {
      let grp = groups.find((g) => g.title === item.group);
      if (!grp) {
        grp = { title: item.group, entries: [] };
        groups.push(grp);
      }
      grp.entries.push({ item, index });
    });
    return groups;
  }, [items]);

  const inputPlaceholder =
    verbMode === "isolate"
      ? "Search water main, valve, or hydrant UID to isolate…"
      : verbMode === "backup"
        ? "Search sanitary sewer main or manhole UID for clearing trace…"
        : verbMode === "map"
          ? "Search asset or address to open on Live Map…"
          : verbMode === "new_wo"
            ? "Search asset UID to attach to a new work order…"
            : "Search by ID, address, title, caller, or jump to a page…";

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Quick search"
      eyebrow="Command palette · ⌘K"
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-3">
        <div>
          <label htmlFor="global-search-input" className="sr-only">
            Search assets, work orders, service requests, inspections, or pages
          </label>
          <input
            id="global-search-input"
            data-autofocus
            type="search"
            role="combobox"
            aria-expanded={items.length > 0}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={activeItem ? `cmd-opt-${activeItem.id}` : undefined}
            value={rawQuery}
            onChange={(e) => setRawQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                if (items.length > 0) setActiveIndex((i) => (i + 1) % items.length);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                if (items.length > 0) setActiveIndex((i) => (i - 1 + items.length) % items.length);
              } else if (e.key === "Enter" && activeItem) {
                e.preventDefault();
                selectItem(activeItem);
              }
            }}
            placeholder={inputPlaceholder}
            className="input mt-0"
          />
        </div>

        <div
          role="group"
          aria-label="Verb-first quick actions"
          className="flex flex-wrap items-center gap-1.5"
        >
          <span className="section-label mr-1">Actions</span>
          {VERB_CHIPS.map((chip) => {
            const active = verbMode === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                title={chip.hint}
                aria-pressed={active}
                onClick={() => handleVerbChipClick(chip.id)}
                className={`field-target inline-flex items-center justify-center rounded border px-2 py-0.5 font-mono text-[11px] font-medium uppercase tracking-wider transition-colors ${
                  active
                    ? "border-signal/60 bg-signal/20 text-signal"
                    : "border-slate-700 bg-slate-950 text-slate-300 hover:border-signal/40 hover:text-signal"
                }`}
              >
                {chip.label}
              </button>
            );
          })}
          {verbMode !== "default" && (
            <button
              type="button"
              onClick={() => setVerbMode("default")}
              className="field-target ml-auto inline-flex items-center justify-center rounded px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-slate-400 hover:text-slate-100"
            >
              Reset mode
            </button>
          )}
        </div>

        <div className="flex items-center justify-between text-xs text-slate-400">
          <span role="status" aria-live="polite">
            {searchQuery.isFetching
              ? "Searching…"
              : searchQuery.isError
                ? "Search failed. Check connection."
                : debouncedQuery
                  ? `${items.length} result${items.length === 1 ? "" : "s"}`
                  : verbMode === "isolate"
                    ? "Type a water asset UID or street to run ORO isolation"
                    : verbMode === "backup"
                      ? "Type a sewer main or manhole UID to run clearing trace"
                      : "Quick navigation"}
          </span>
          <span className="hidden font-mono text-[10px] uppercase tracking-wider text-slate-400 sm:inline">
            ↑↓ Navigate · ↵ Open · Esc Close
          </span>
        </div>

        <div
          id={listboxId}
          role="listbox"
          aria-label="Search results"
          className="max-h-[52vh] space-y-3 overflow-y-auto pr-1"
        >
          {grouped.length === 0 && !searchQuery.isFetching && (
            <p className="rounded border border-dashed border-slate-800 px-3 py-6 text-center text-sm text-slate-400">
              No matching records for &ldquo;{rawQuery.trim()}&rdquo;.
            </p>
          )}
          {grouped.map((group) => (
            <div key={group.title} className="space-y-1">
              <p className="section-label border-b border-dashed border-slate-800 pb-1">
                {group.title}
              </p>
              <div className="space-y-0.5">
                {group.entries.map(({ item, index }) => {
                  const selected = index === clampedIndex;
                  return (
                    <div
                      key={item.id}
                      onMouseEnter={() => setActiveIndex(index)}
                      className={`flex items-center gap-2 rounded px-2 py-1.5 transition-colors ${
                        selected
                          ? "bg-signal/15 text-slate-100 ring-1 ring-signal/40"
                          : "text-slate-200 hover:bg-slate-800/70"
                      }`}
                    >
                      <button
                        id={`cmd-opt-${item.id}`}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => selectItem(item)}
                        className="field-target flex min-w-0 flex-1 items-center gap-3 text-left text-sm"
                      >
                        <span className="shrink-0 font-mono text-xs text-signal">{item.code}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-slate-100">
                            {item.label}
                          </span>
                          {item.subtitle && (
                            <span className="block truncate text-xs text-slate-400">
                              {item.subtitle}
                            </span>
                          )}
                        </span>
                        {item.badge && (
                          <StatusPill tone={item.badge.tone}>{item.badge.label}</StatusPill>
                        )}
                      </button>
                      {item.actions && item.actions.length > 0 && (
                        <div className="flex shrink-0 items-center gap-1">
                          {item.actions.map((act) => (
                            <button
                              key={act.label}
                              type="button"
                              aria-label={act.ariaLabel}
                              onClick={() => navigateTo(act.to)}
                              className={`field-target inline-flex items-center justify-center rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider transition-colors ${
                                act.accent
                                  ? "border-signal/50 bg-signal/15 text-signal hover:bg-signal/25"
                                  : "border-slate-700 bg-slate-950/80 text-slate-300 hover:border-slate-500 hover:text-slate-100"
                              }`}
                            >
                              {act.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}
