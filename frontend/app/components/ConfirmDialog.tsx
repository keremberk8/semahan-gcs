"use client";

import { useEffect, useId, useRef } from "react";

type Props = {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "danger" | "warning" | "primary";
  onConfirm: () => void;
  onCancel: () => void;
};

export default function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "İptal",
  tone = "danger",
  onConfirm,
  onCancel,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.returnValue = "";
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  function handleClose() {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const val = dialog.returnValue;
    dialog.returnValue = "";
    if (val === "confirm") {
      onConfirm();
    } else {
      onCancel();
    }
  }

  const confirmClass =
    tone === "danger"
      ? "bg-red-600 hover:bg-red-500 text-white"
      : tone === "warning"
        ? "bg-amber-600 hover:bg-amber-500 text-white"
        : "bg-[#2965af] hover:bg-[#3b82f6] text-white";

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={handleClose}
      className="m-auto w-full max-w-md rounded-xl border border-slate-500/30 bg-[#11161f] p-5 text-slate-100 shadow-2xl"
    >
      <h1 id={titleId} className="text-base font-semibold tracking-tight text-white">
        {title}
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-slate-300">{description}</p>
      <form method="dialog" className="mt-5 flex justify-end gap-2.5">
        <button
          value="cancel"
          autoFocus
          className="rounded-lg border border-slate-600/60 bg-slate-800/80 px-4 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700"
        >
          {cancelLabel}
        </button>
        <button
          value="confirm"
          className={`rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${confirmClass}`}
        >
          {confirmLabel}
        </button>
      </form>
    </dialog>
  );
}
