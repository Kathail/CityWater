import { useEffect, useId, useRef, useState } from "react";
import { gisAutocomplete } from "../../lib/gisApi";
import { listAssets, type AssetOut } from "../assets/api";
import { useMapOverlays } from "./hooks";

/**
 * Top-of-map search bar.
 *
 * Queries civic addresses / streets (Timmins GIS), assets, WOs, and SRs
 * in parallel and shows ranked hits. Selecting a hit fires `onPick`,
 * which the map page wires to `flyTo` / `jumpTo` (respecting
 * `prefers-reduced-motion`) + street highlight or side-panel open.
 *
 * Keyboard: ↑/↓ to navigate, Enter to pick the highlighted hit, Esc to
 * close. Debounced 250ms.
 */

export interface MapSearchHit {
  kind: "asset" | "work_order" | "service_request" | "address" | "street";
  uid: string;
  label: string;
  lon: number;
  lat: number;
  class_code: string | null;
  domain: string | null;
  status: string | null;
  priority: string | null;
  address_id?: number | null;
  street_id?: number | null;
  community?: string | null;
  postal_code?: string | null;
}

type AssetItem = AssetOut & { address_cached?: string | null };

export function MapSearchBar({
  onPick,
  className,
}: {
  onPick: (hit: MapSearchHit) => void;
  className?: string;
}) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<MapSearchHit[]>([]);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const listboxId = useId();
  const blurTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (blurTimerRef.current !== null) {
        window.clearTimeout(blurTimerRef.current);
      }
    };
  }, []);

  // Reuse the same overlay query as the LayerPanel so we don't double-
  // fetch and so freshly-created WOs/SRs (which invalidate the
  // ["map-overlays"] key) appear in search results without a refresh.
  const overlays = useMapOverlays();
  const overlaysDataRef = useRef(overlays.data);
  useEffect(() => {
    overlaysDataRef.current = overlays.data;
  }, [overlays.data]);

  // Debounced asset lookup + WO/SR filter against the overlay cache.
  useEffect(() => {
    if (q.trim().length < 2) {
      setHits([]);
      return;
    }
    let cancelled = false;
    const trimmed = q.trim();
    const timer = window.setTimeout(async () => {
      const overlaySnap = overlaysDataRef.current;
      const wos = searchOverlay(overlaySnap?.open_wos.features ?? [], trimmed, "wo");
      const srs = searchOverlay(overlaySnap?.active_srs.features ?? [], trimmed, "sr");
      const [assetsResult, gisResult] = await Promise.allSettled([
        listAssets({ q: trimmed, page_size: 6 }),
        gisAutocomplete(trimmed, 6),
      ]);
      const assets: MapSearchHit[] =
        assetsResult.status === "fulfilled"
          ? assetsResult.value.items
              .map((a) => assetToHit(a))
              .filter((h): h is MapSearchHit => h !== null)
          : [];
      const locations: MapSearchHit[] =
        gisResult.status === "fulfilled"
          ? gisResult.value.map((g) => ({
              kind: g.kind,
              uid: g.label,
              label: [g.community, g.postal_code].filter(Boolean).join(" · ") || "Timmins GIS",
              lon: g.lng,
              lat: g.lat,
              class_code: g.kind === "address" ? "ADDR" : "STREET",
              domain: null,
              status: null,
              priority: null,
              address_id: g.kind === "address" ? g.id : null,
              street_id: g.kind === "street" ? g.id : null,
              community: g.community,
              postal_code: g.postal_code,
            }))
          : [];
      if (cancelled) return;
      const merged = [...locations, ...wos, ...srs, ...assets].slice(0, 12);
      setHits(merged);
      setActive(0);
      setOpen(merged.length > 0);
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [q]);

  function pick(hit: MapSearchHit) {
    onPick(hit);
    setOpen(false);
    setQ("");
    setHits([]);
  }

  const isExpanded = open && hits.length > 0;
  const activeOptionId = isExpanded && hits[active] ? `${listboxId}-opt-${active}` : undefined;

  return (
    <div className={className ?? "w-full md:w-[min(28rem,100%)]"}>
      <div className="relative">
        <input
          type="search"
          role="combobox"
          aria-label="Search map assets and work orders"
          aria-autocomplete="list"
          aria-expanded={isExpanded}
          aria-controls={listboxId}
          aria-activedescendant={activeOptionId}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((i) => Math.min(i + 1, hits.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter" && hits[active]) {
              e.preventDefault();
              pick(hits[active]);
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
          onFocus={() => hits.length && setOpen(true)}
          onBlur={() => {
            if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
            blurTimerRef.current = window.setTimeout(() => setOpen(false), 150);
          }}
          placeholder="Search addresses, streets, assets, WOs, SRs…"
          className="w-full rounded border border-slate-800 bg-slate-950/90 px-3 py-2 text-sm text-slate-100 backdrop-blur placeholder:text-slate-400 focus-visible:border-signal"
        />
        {isExpanded && (
          <ul
            id={listboxId}
            className="absolute left-0 right-0 mt-1 max-h-80 overflow-y-auto rounded border border-slate-800 bg-slate-950/95 backdrop-blur"
            role="listbox"
          >
            {hits.map((h, i) => (
              <li key={`${h.kind}-${h.uid}-${i}`} role="none">
                <button
                  id={`${listboxId}-opt-${i}`}
                  type="button"
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(h)}
                  onMouseEnter={() => setActive(i)}
                  className={`flex w-full items-baseline justify-between gap-3 px-3 py-2 text-left text-sm ${
                    i === active ? "bg-signal/15" : "hover:bg-slate-800"
                  }`}
                >
                  <div className="min-w-0">
                    <p className="font-mono text-xs text-slate-100">
                      <KindBadge kind={h.kind} /> {h.uid}
                    </p>
                    <p className="truncate text-[11px] text-slate-400">{h.label}</p>
                  </div>
                  <span className="text-[10px] uppercase text-slate-400">
                    {h.class_code ?? h.priority ?? ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function KindBadge({ kind }: { kind: MapSearchHit["kind"] }) {
  const palette: Record<MapSearchHit["kind"], string> = {
    asset: "bg-slate-700 text-slate-300",
    work_order: "bg-signal/30 text-cyan-100",
    service_request: "bg-amber-500/30 text-amber-200",
    address: "bg-signal/20 text-signal",
    street: "bg-slate-800 text-slate-200",
  };
  const labels: Record<MapSearchHit["kind"], string> = {
    asset: "AS",
    work_order: "WO",
    service_request: "SR",
    address: "AD",
    street: "ST",
  };
  return (
    <span className={`mr-1.5 inline-block rounded px-1 text-[9px] font-medium ${palette[kind]}`}>
      {labels[kind]}
    </span>
  );
}

function assetToHit(a: AssetItem): MapSearchHit | null {
  const pt = representativePoint(a.geometry);
  if (!pt) return null;
  return {
    kind: "asset",
    uid: a.asset_uid,
    label: a.address_cached ?? a.class_code,
    lon: pt[0],
    lat: pt[1],
    class_code: a.class_code,
    domain: a.domain,
    status: a.status,
    priority: null,
  };
}

/** Reduce any geometry to a single (lon, lat) pair we can flyTo. */
function representativePoint(geom: GeoJSON.Geometry | null | undefined): [number, number] | null {
  if (!geom) return null;
  switch (geom.type) {
    case "Point":
      return geom.coordinates as [number, number];
    case "LineString": {
      const cs = geom.coordinates;
      if (cs.length === 0) return null;
      // Midpoint vertex - close enough for a fly-to.
      return cs[Math.floor(cs.length / 2)] as [number, number];
    }
    case "Polygon": {
      const ring = geom.coordinates[0];
      if (!ring || ring.length === 0) return null;
      // Average vertices as a cheap centroid; good enough for navigation.
      let sx = 0,
        sy = 0,
        n = 0;
      for (const [x, y] of ring) {
        sx += x;
        sy += y;
        n++;
      }
      return n ? [sx / n, sy / n] : null;
    }
    default:
      return null;
  }
}

function searchOverlay(
  features: readonly GeoJSON.Feature<GeoJSON.Point>[],
  query: string,
  kind: "wo" | "sr",
): MapSearchHit[] {
  const q = query.toLowerCase();
  const hits: MapSearchHit[] = [];
  for (const f of features) {
    // The overlay endpoint emits typed properties (WoFeatureProps /
    // SrFeatureProps), but searchOverlay is generic over both - index
    // through Record<string, unknown> at the use site so TS doesn't
    // complain about the union-typed fields.
    const props = (f.properties ?? {}) as Record<string, unknown>;
    const num = String(kind === "wo" ? props.wo_number : props.sr_number);
    const label =
      kind === "wo"
        ? String(props.title ?? "")
        : `${String(props.category ?? "")} · ${String(props.reported_address ?? "")}`;
    const haystack = `${num} ${label}`.toLowerCase();
    if (!haystack.includes(q)) continue;
    const [lon, lat] = f.geometry.coordinates as [number, number];
    hits.push({
      kind: kind === "wo" ? "work_order" : "service_request",
      uid: num,
      label,
      lon,
      lat,
      class_code: kind === "sr" ? String(props.category ?? "") : null,
      domain: null,
      status: String(props.status ?? ""),
      priority: String(props.priority ?? ""),
    });
    if (hits.length >= 5) break;
  }
  return hits;
}
