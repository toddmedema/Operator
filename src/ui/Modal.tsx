import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { XIcon } from "@phosphor-icons/react/X";
import { useCloseForSearch } from "./hooks";

/** A titled panel over the whole window, closed by its ✕, by Escape or by a click outside it. */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  // Modal, so the page behind is out of reach, and closing it puts focus back where it was.
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useCloseForSearch(onClose);

  return (
    <dialog
      ref={dialog}
      className="sheet"
      aria-labelledby={heading}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
      onClose={() => !dialog.current?.open && onClose()}
      // Only the backdrop is the dialog itself. Anything on the panel is something inside it.
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div>
        <header>
          <h2 id={heading}>{title}</h2>
          <button title="Close" aria-label="Close" onClick={onClose}>
            <XIcon size={18} aria-hidden="true" />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
