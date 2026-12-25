import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { CircleAlert, X } from "lucide-react";

export function Feedback({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div className="feedback" role="alert">
      <CircleAlert aria-hidden="true" />
      {message}
    </div>
  );
}

export function StudioDialog({
  title,
  children,
  close,
  danger,
  busy,
  wide,
  description,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  busy?: boolean;
  danger?: boolean;
  wide?: boolean;
  description?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog
      .querySelector<HTMLElement>("[data-initial-focus]")
      ?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      role={danger ? "alertdialog" : "dialog"}
      className={wide ? "modal wide" : "modal"}
      aria-labelledby={id}
      aria-describedby={description}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="dialog-heading">
        <strong id={id}>{title}</strong>
        <button aria-label="关闭" title="关闭" disabled={busy} onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  );
}
