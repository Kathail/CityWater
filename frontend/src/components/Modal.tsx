import { type ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";

let openModalCount = 0;

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Optional eyebrow label rendered above the title. */
  eyebrow?: string;
  /** Override max width class (default `max-w-lg`). */
  maxWidthClass?: string;
  /** Override backdrop z-index class (default `z-50`). */
  zIndexClass?: string;
  /** Set `drawer` for right-side sheet presentation (e.g. ConflictDrawer). */
  variant?: "dialog" | "drawer";
  /** Disable backdrop click or Escape close while a destructive request is in flight. */
  dismissible?: boolean;
  /** Optional role override (`alertdialog` for destructive confirmations). */
  role?: "dialog" | "alertdialog";
  children: ReactNode;
}

/**
 * Accessible modal/drawer primitive enforcing WCAG 2.1 AA dialog semantics:
 * `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, Escape-to-close,
 * focus trap on Tab/Shift+Tab, scroll lock, and trigger focus restoration.
 */
export function Modal({
  open,
  onClose,
  title,
  eyebrow,
  maxWidthClass = "max-w-lg",
  zIndexClass = "z-50",
  variant = "dialog",
  dismissible = true,
  role = "dialog",
  children,
}: ModalProps) {
  const titleId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const dismissibleRef = useRef(dismissible);
  dismissibleRef.current = dismissible;

  useEffect(() => {
    if (!open) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    openModalCount += 1;
    document.body.setAttribute("data-print-modal", "true");

    // Move focus inside dialog on mount (prefer [data-autofocus] or first focusable).
    const container = containerRef.current;
    if (container) {
      const explicit = container.querySelector<HTMLElement>("[data-autofocus]");
      const firstFocusable = container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (explicit ?? firstFocusable ?? container).focus();
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dismissibleRef.current) {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !containerRef.current) return;

      const focusables = Array.from(
        containerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);

      if (focusables.length === 0) {
        e.preventDefault();
        containerRef.current.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (e.shiftKey) {
        if (active === first || !containerRef.current.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !containerRef.current.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.body.style.overflow = prevOverflow;
      openModalCount = Math.max(0, openModalCount - 1);
      if (openModalCount === 0) {
        document.body.removeAttribute("data-print-modal");
      }
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [open]);

  if (!open) return null;

  const isDrawer = variant === "drawer";

  const modalContent = (
    <div
      data-cw-modal-root="true"
      className={`cw-print-modal-root fixed inset-0 ${zIndexClass} flex ${
        isDrawer ? "justify-end" : "items-center justify-center p-4"
      } bg-slate-950/75 backdrop-blur-sm print:static print:inset-auto print:block print:bg-white print:p-0`}
      onMouseDown={(e) => {
        if (dismissible && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={containerRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={
          isDrawer
            ? `flex h-full w-full ${maxWidthClass} flex-col border-l border-slate-800 bg-slate-900 text-slate-100 outline-none print:h-auto print:max-w-none print:border-0 print:bg-white print:text-black`
            : `max-h-[90dvh] w-full ${maxWidthClass} overflow-y-auto rounded-md border border-slate-700 bg-slate-900 p-5 text-slate-100 outline-none print:max-h-none print:max-w-none print:overflow-visible print:border-0 print:bg-white print:p-0 print:text-black`
        }
      >
        <div
          className={`flex items-start justify-between gap-3 print:hidden ${
            isDrawer
              ? "border-b border-dashed border-slate-800 px-4 py-3"
              : "mb-4 border-b border-dashed border-slate-800 pb-3"
          }`}
        >
          <div className="min-w-0">
            {eyebrow && <p className="section-label">{eyebrow}</p>}
            <h2 id={titleId} className="text-base font-semibold tracking-tight text-slate-100">
              {title}
            </h2>
          </div>
          {dismissible && (
            <button
              type="button"
              onClick={onClose}
              aria-label={`Close ${title}`}
              className="field-target flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded border border-slate-700 bg-slate-950/70 text-slate-300 transition-colors hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100 sm:min-h-9 sm:min-w-9"
            >
              <svg
                aria-hidden="true"
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.25"
                strokeLinecap="round"
                className="h-4 w-4"
              >
                <line x1="6" y1="6" x2="18" y2="18" />
                <line x1="18" y1="6" x2="6" y2="18" />
              </svg>
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
}
