import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { type GlobalSearchResponse, globalSearch } from "../lib/searchApi";
import { Modal } from "./Modal";
import { type PillTone, StatusPill } from "./StatusPill";

interface CommandItem {
  id: string;
  group: "Pages" | "Locations" | "Assets" | "Work orders" | "Service requests" | "Inspections";
  code: string;
  label: string;
  subtitle?: string | null;
  badge?: { label: string; tone: PillTone };
  to: string;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  encodedSlug: string;
  isAdmin: boolean;
  canPlan: boolean;
  canViewReports: boolean;
}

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
      return "danger";
    case "cancelled":
    case "duplicate":
      return "muted";
    default:
      return "neutral";
  }
}

export function CommandPalette({
  open,
  onClose,
  encodedSlug,
  isAdmin,
  canPlan,
  canViewReports,
}: CommandPaletteProps) {
  const navigate = useNavigate();
  const [rawQuery, setRawQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const listboxId = useId();

  useEffect(() => {
    if (!open) {
      setRawQuery("");
      setDebouncedQuery("");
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
  }, [encodedSlug, isAdmin, canPlan, canViewReports]);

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

    for (const loc of data.locations ?? []) {
      const meta = [loc.community, loc.postal_code].filter(Boolean).join(" · ");
      const params = new URLSearchParams({
        ll: `${loc.lng.toFixed(6)},${loc.lat.toFixed(6)}`,
        z: loc.kind === "address" ? "17" : "15",
        addr: loc.label,
      });
      if (loc.kind === "street") params.set("street_id", String(loc.id));
      result.push({
        id: `loc-${loc.kind}-${loc.id}`,
        group: "Locations",
        code: loc.kind === "address" ? "ADDR" : "STR",
        label: loc.label,
        subtitle: meta || "Timmins GIS",
        to: `${base}/map?${params.toString()}`,
      });
    }
    for (const a of data.assets) {
      result.push({
        id: `asset-${a.asset_uid}`,
        group: "Assets",
        code: a.asset_uid,
        label: a.class_code,
        subtitle: a.address_cached,
        badge: { label: a.status, tone: toneForStatus(a.status) },
        to: `${base}/assets/${encodeURIComponent(a.asset_uid)}`,
      });
    }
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
    return result;
  }, [rawQuery, debouncedQuery, searchQuery.data, navItems, encodedSlug]);

  useEffect(() => {
    setActiveIndex(0);
  }, [items.length, debouncedQuery]);

  function selectItem(item: CommandItem) {
    onClose();
    navigate(item.to);
  }

  const clampedIndex = items.length > 0 ? Math.min(activeIndex, items.length - 1) : -1;
  const activeItem = clampedIndex >= 0 ? items[clampedIndex] : null;

  // Group items preserving order for section headings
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
            placeholder="Search by ID, address, title, caller, or jump to a page…"
            className="input mt-0"
          />
        </div>

        <div className="flex items-center justify-between text-xs text-slate-400">
          <span role="status" aria-live="polite">
            {searchQuery.isFetching
              ? "Searching…"
              : searchQuery.isError
                ? "Search failed — check connection."
                : debouncedQuery
                  ? `${items.length} result${items.length === 1 ? "" : "s"}`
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
                    <button
                      key={item.id}
                      id={`cmd-opt-${item.id}`}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => selectItem(item)}
                      className={`flex w-full items-center gap-3 rounded px-2.5 py-2 text-left text-sm transition-colors ${
                        selected
                          ? "bg-signal/15 text-slate-100 ring-1 ring-signal/40"
                          : "text-slate-200 hover:bg-slate-800/70"
                      }`}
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
