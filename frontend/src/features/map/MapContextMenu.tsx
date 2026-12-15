import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface ContextMenuAssetTarget {
  asset_uid: string;
  class_code: string;
  domain: string;
  status?: string;
}

interface MenuEntry {
  id: string;
  label: string;
  accent?: boolean;
  danger?: boolean;
  onSelect: () => void;
}

interface Props {
  /** screen pixel position to anchor the menu */
  pixelX: number;
  pixelY: number;
  /** lon/lat the menu represents */
  coords: [number, number];
  /** Optional asset detected under the right-click point */
  targetAsset?: ContextMenuAssetTarget | null;
  canEditAssets?: boolean;
  onIsolateAsset?: (assetUid: string) => void;
  onSewerTraceAsset?: (assetUid: string) => void;
  onBagHydrant?: (assetUid: string, isCurrentlyOutOfService: boolean) => void;
  onLogResidual?: (assetUid: string) => void;
  onAddAsset: (coords: [number, number]) => void;
  onCreateWorkOrder: (coords: [number, number]) => void;
  onCreateServiceRequest: (coords: [number, number]) => void;
  onCopyCoords?: (coords: [number, number]) => void;
  onClose: () => void;
}

const EDGE_MARGIN = 8;

export function MapContextMenu({
  pixelX,
  pixelY,
  coords,
  targetAsset = null,
  canEditAssets = false,
  onIsolateAsset,
  onSewerTraceAsset,
  onBagHydrant,
  onLogResidual,
  onAddAsset,
  onCreateWorkOrder,
  onCreateServiceRequest,
  onCopyCoords,
  onClose,
}: Props) {
  const menuRef = useRef<HTMLUListElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: pixelX, top: pixelY });

  const isWater =
    targetAsset !== null &&
    (targetAsset.domain === "water" || targetAsset.class_code.startsWith("WAT_"));
  const isSewer =
    targetAsset !== null &&
    (targetAsset.domain === "sewer" ||
      targetAsset.class_code.startsWith("SAN_") ||
      targetAsset.class_code.startsWith("SEW_"));
  const isHydrant = targetAsset?.class_code === "WAT_HYD";
  const isHydrantOos = targetAsset?.status === "out_of_service";

  const entries: MenuEntry[] = [];
  if (targetAsset && isWater && onIsolateAsset) {
    entries.push({
      id: "isolate",
      label: `Isolate valves (${targetAsset.asset_uid})`,
      accent: true,
      onSelect: () => onIsolateAsset(targetAsset.asset_uid),
    });
  }
  if (targetAsset && isSewer && onSewerTraceAsset) {
    entries.push({
      id: "sewer-trace",
      label: `Sewer clearing trace (${targetAsset.asset_uid})`,
      accent: true,
      onSelect: () => onSewerTraceAsset(targetAsset.asset_uid),
    });
  }
  if (targetAsset && isHydrant && canEditAssets && onBagHydrant) {
    entries.push({
      id: "bag-hydrant",
      label: isHydrantOos ? "Return hydrant to service" : "Bag hydrant out of service",
      danger: !isHydrantOos,
      onSelect: () => onBagHydrant(targetAsset.asset_uid, isHydrantOos),
    });
  }
  if (targetAsset && isWater && onLogResidual) {
    entries.push({
      id: "log-residual",
      label: `Log residual (${targetAsset.asset_uid})…`,
      onSelect: () => onLogResidual(targetAsset.asset_uid),
    });
  }
  entries.push(
    {
      id: "create-wo",
      label: "Create work order here…",
      onSelect: () => onCreateWorkOrder(coords),
    },
    {
      id: "create-sr",
      label: "Create service request here…",
      onSelect: () => onCreateServiceRequest(coords),
    },
    {
      id: "add-asset",
      label: "Add asset here…",
      onSelect: () => onAddAsset(coords),
    },
    {
      id: "copy-coords",
      label: "Copy coordinates",
      onSelect: () => {
        if (onCopyCoords) {
          onCopyCoords(coords);
        } else if (navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(`${coords[1].toFixed(6)}, ${coords[0].toFixed(6)}`);
        }
      },
    },
  );

  // Clamp position inside the parent container (or viewport) so right-clicks
  // near the right or bottom edge never push items off-screen.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const parent = el.offsetParent as HTMLElement | null;
    const maxW = parent ? parent.clientWidth : window.innerWidth;
    const maxH = parent ? parent.clientHeight : window.innerHeight;
    const rect = el.getBoundingClientRect();
    const clampedLeft = Math.max(
      EDGE_MARGIN,
      Math.min(pixelX, Math.max(EDGE_MARGIN, maxW - rect.width - EDGE_MARGIN)),
    );
    const clampedTop = Math.max(
      EDGE_MARGIN,
      Math.min(pixelY, Math.max(EDGE_MARGIN, maxH - rect.height - EDGE_MARGIN)),
    );
    setPos({ left: clampedLeft, top: clampedTop });
  }, [pixelX, pixelY, entries.length]);

  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    itemRefs.current[0]?.focus();

    function onKeyDown(e: KeyboardEvent) {
      const items = itemRefs.current.filter((el): el is HTMLButtonElement => el !== null);
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (items.length === 0) return;
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        items[(idx + 1 + items.length) % items.length]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        items[(idx - 1 + items.length) % items.length]?.focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        items[0]?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        items[items.length - 1]?.focus();
      }
    }
    function onPointerDown(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onPointerDown);
      const prev = previousFocusRef.current;
      if (
        prev &&
        prev.isConnected &&
        !document.querySelector('[role="dialog"],[role="alertdialog"]')
      ) {
        prev.focus();
      }
    };
  }, [onClose]);

  itemRefs.current.length = entries.length;

  return (
    <ul
      ref={menuRef}
      role="menu"
      aria-label="Map actions"
      className="absolute z-30 min-w-52 rounded-md border border-slate-700 bg-slate-900 py-1 text-sm"
      style={{ left: pos.left, top: pos.top }}
    >
      <li
        role="none"
        className="border-b border-dashed border-slate-800 px-3 py-1 font-mono text-[11px] text-slate-400"
        aria-hidden="true"
      >
        {targetAsset && <span className="block text-signal">{targetAsset.asset_uid}</span>}
        {coords[1].toFixed(5)}, {coords[0].toFixed(5)}
      </li>
      {entries.map((entry, idx) => (
        <li key={entry.id} role="none">
          <button
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            type="button"
            role="menuitem"
            onClick={() => {
              entry.onSelect();
              onClose();
            }}
            className={`w-full px-3 py-1.5 text-left transition-colors focus-visible:bg-signal/15 ${
              entry.accent
                ? "font-medium text-signal hover:bg-signal/10"
                : entry.danger
                  ? "text-rose-200 hover:bg-rose-500/10"
                  : "text-slate-100 hover:bg-signal/10"
            }`}
          >
            {entry.label}
          </button>
        </li>
      ))}
    </ul>
  );
}
