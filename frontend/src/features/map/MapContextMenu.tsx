import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface Props {
  /** screen pixel position to anchor the menu */
  pixelX: number;
  pixelY: number;
  /** lon/lat the menu represents */
  coords: [number, number];
  onAddAsset: (coords: [number, number]) => void;
  onCreateWorkOrder: (coords: [number, number]) => void;
  onCreateServiceRequest: (coords: [number, number]) => void;
  onClose: () => void;
}

const EDGE_MARGIN = 8;

export function MapContextMenu({
  pixelX,
  pixelY,
  coords,
  onAddAsset,
  onCreateWorkOrder,
  onCreateServiceRequest,
  onClose,
}: Props) {
  const menuRef = useRef<HTMLUListElement | null>(null);
  const firstItemRef = useRef<HTMLButtonElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: pixelX, top: pixelY });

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
  }, [pixelX, pixelY]);

  useEffect(() => {
    firstItemRef.current?.focus();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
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
    };
  }, [onClose]);

  return (
    <ul
      ref={menuRef}
      role="menu"
      aria-label="Map actions"
      className="absolute z-20 min-w-44 rounded-md border border-slate-700 bg-slate-900 py-1 text-sm"
      style={{ left: pos.left, top: pos.top }}
    >
      <li
        role="none"
        className="border-b border-slate-800 px-3 py-1 font-mono text-xs text-slate-400"
        aria-hidden="true"
      >
        {coords[0].toFixed(5)}, {coords[1].toFixed(5)}
      </li>
      <li role="none">
        <button
          ref={firstItemRef}
          type="button"
          role="menuitem"
          onClick={() => {
            onAddAsset(coords);
            onClose();
          }}
          className="w-full px-3 py-1.5 text-left text-slate-100 hover:bg-signal/10 focus-visible:bg-signal/15"
        >
          Add asset here…
        </button>
      </li>
      <li role="none">
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onCreateWorkOrder(coords);
            onClose();
          }}
          className="w-full px-3 py-1.5 text-left text-slate-100 hover:bg-signal/10 focus-visible:bg-signal/15"
        >
          Create work order here…
        </button>
      </li>
      <li role="none">
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onCreateServiceRequest(coords);
            onClose();
          }}
          className="w-full px-3 py-1.5 text-left text-slate-100 hover:bg-signal/10 focus-visible:bg-signal/15"
        >
          Create service request here…
        </button>
      </li>
    </ul>
  );
}
