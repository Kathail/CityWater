import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { Alert } from "./Alert";
import { Button, type ButtonVariant } from "./Button";
import { Modal } from "./Modal";

/**
 * Modal confirmation dialog. Replaces the native `window.confirm()`,
 * which is unstyled, non-mobile-friendly, and unable to surface
 * additional context.
 *
 * Renders into `document.body` via a portal so the dialog can be
 * triggered from anywhere in the tree (including inside a `<tr>`)
 * without producing invalid HTML or breaking stacking contexts.
 *
 * Wraps `<Modal role="alertdialog">` for focus trap, Escape handling,
 * focus restoration, and consistent dark console styling. Autofocuses
 * the cancel button by default (safer of the two actions).
 */

interface Props {
  title: string;
  message: ReactNode;
  /** Tone of the confirm action. `danger` is the default for destructive flows. */
  confirmVariant?: ButtonVariant;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Optional inline error to surface from the calling mutation. */
  errorMessage?: string | null;
  /** Disables the confirm button while a mutation is in flight. */
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmVariant = "danger",
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  errorMessage,
  busy = false,
  onConfirm,
  onCancel,
}: Props) {
  const dialog = (
    <Modal
      open
      onClose={onCancel}
      title={title}
      role="alertdialog"
      maxWidthClass="max-w-md"
      dismissible={!busy}
    >
      <div className="space-y-4">
        <div className="text-sm text-slate-300">{message}</div>
        {errorMessage && <Alert>{errorMessage}</Alert>}
        <div className="flex justify-end gap-2 pt-2">
          <Button data-autofocus variant="ghost" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button variant={confirmVariant} onClick={onConfirm} disabled={busy}>
            {busy ? "Working…" : confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  );

  return createPortal(dialog, document.body);
}
