import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";

/**
 * Kebab-menu row actions for table rows. Click the ⋯ to open a small
 * popover with View / Edit / etc. Keyboard accessible (Esc closes,
 * focus returns to the trigger). Items can be `<Link to>`, plain
 * buttons, or destructive (red) buttons.
 *
 * Usage:
 *   <RowActions label="Asset HYD-001 actions">
 *     <RowActions.Link to={`/${slug}/assets/${uid}`}>View</RowActions.Link>
 *     <RowActions.Link to={`/${slug}/work-orders?asset_uid=${uid}`}>
 *       Create work order
 *     </RowActions.Link>
 *     <RowActions.Action onClick={() => deleteAsset()} destructive>
 *       Soft-delete
 *     </RowActions.Action>
 *   </RowActions>
 *
 * Renders the menu in a document.body portal with fixed viewport positioning
 * so overflow-hidden/overflow-x-auto table containers never clip it. Flips
 * upward near the bottom edge and clamps horizontally inside the viewport.
 */

interface RootProps {
  label: string;
  children: ReactNode;
}

const MENU_GAP = 4;
const VIEWPORT_PAD = 8;

function Root({ label, children }: RootProps) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const menuEl = menuRef.current;
    const menuRect = menuEl?.getBoundingClientRect();
    const menuWidth = menuRect?.width || 160;
    const menuHeight = menuRect?.height || 120;

    let top = rect.bottom + MENU_GAP;
    if (
      top + menuHeight > window.innerHeight - VIEWPORT_PAD &&
      rect.top - MENU_GAP - menuHeight >= VIEWPORT_PAD
    ) {
      top = rect.top - MENU_GAP - menuHeight;
    }
    const maxTop = Math.max(VIEWPORT_PAD, window.innerHeight - VIEWPORT_PAD - menuHeight);
    top = Math.max(VIEWPORT_PAD, Math.min(top, maxTop));

    let left = rect.right - menuWidth;
    const maxLeft = Math.max(VIEWPORT_PAD, window.innerWidth - VIEWPORT_PAD - menuWidth);
    left = Math.max(VIEWPORT_PAD, Math.min(left, maxLeft));

    setMenuStyle({ position: "fixed", top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setMenuStyle(null);
      return;
    }
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const getItems = () =>
      Array.from(
        menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [],
      );
    getItems()[0]?.focus();

    function onClickOutside(e: MouseEvent) {
      if (
        menuRef.current &&
        !menuRef.current.contains(e.target as Node) &&
        !triggerRef.current?.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      const list = getItems();
      if (list.length === 0) return;
      const idx = list.indexOf(document.activeElement as HTMLElement);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        list[(idx + 1) % list.length]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        list[(idx - 1 + list.length) % list.length]?.focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        list[0]?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        list[list.length - 1]?.focus();
      }
    }
    function onScroll(e: Event) {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      setOpen(false);
    }
    function onResize() {
      setOpen(false);
    }
    window.addEventListener("mousedown", onClickOutside);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", onClickOutside);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  return (
    <div className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={label}
        className="field-target inline-flex min-h-11 min-w-11 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 sm:min-h-7 sm:min-w-7"
      >
        <span aria-hidden="true" className="text-lg leading-none">
          ⋯
        </span>
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={menuStyle ?? { position: "fixed", top: 0, left: 0 }}
            className="z-50 min-w-[10rem] rounded-md border border-slate-700 bg-slate-900 p-1"
            onClick={() => setOpen(false)}
          >
            {children}
          </div>,
          document.body,
        )}
    </div>
  );
}

function MenuLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      role="menuitem"
      className="field-target flex items-center rounded px-2 py-1.5 text-sm text-slate-200 hover:bg-slate-800 hover:text-slate-100"
    >
      {children}
    </Link>
  );
}

function MenuAction({
  onClick,
  destructive = false,
  children,
}: {
  onClick: () => void;
  destructive?: boolean;
  children: ReactNode;
}) {
  const cls = destructive
    ? "text-rose-300 hover:bg-rose-500/10"
    : "text-slate-200 hover:bg-slate-800";
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`field-target flex w-full items-center rounded px-2 py-1.5 text-left text-sm hover:text-slate-100 ${cls}`}
    >
      {children}
    </button>
  );
}

function MenuSeparator() {
  return <hr className="my-1 border-slate-800" />;
}

export const RowActions = Object.assign(Root, {
  Link: MenuLink,
  Action: MenuAction,
  Separator: MenuSeparator,
});
