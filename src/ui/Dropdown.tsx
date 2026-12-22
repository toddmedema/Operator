import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { isSearchKey } from "../keys";

const GAP = 4;

/**
 * A menu or small dialog floating beside the button that opened it. It is drawn on the page body, so the
 * scrolling chat list can't clip it, and picking any item closes it.
 */
export function Dropdown({ anchor, label, role = "menu", onClose, children }: {
  anchor: HTMLElement;
  label: string;
  role?: "menu" | "dialog";
  onClose: () => void;
  children: ReactNode;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  // Every render, because new messages can move the button underneath the menu.
  useLayoutEffect(() => {
    const el = menu.current!;
    if (!anchor.isConnected) return close.current();
    const at = anchor.getBoundingClientRect();
    const below = at.bottom + GAP;
    const fits = below + el.offsetHeight <= window.innerHeight - GAP;
    el.style.top = `${Math.max(GAP, fits ? below : at.top - GAP - el.offsetHeight)}px`;
    el.style.left = `${Math.max(GAP, Math.min(at.right - el.offsetWidth, window.innerWidth - el.offsetWidth - GAP))}px`;
  });

  useEffect(() => {
    menu.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    const outside = (e: Event) => {
      const target = e.target as Node;
      // The button that opened the menu toggles it by itself.
      if (!menu.current?.contains(target) && !anchor.contains(target)) close.current();
    };
    const dismiss = () => close.current();
    // Only a scroll that carries the button away. The open chat scrolls itself when a message arrives.
    const scrolled = (e: Event) => {
      if ((e.target as Node).contains(anchor)) dismiss();
    };
    // Search opens over everything, and a menu left behind it would still be there afterwards.
    const search = (e: globalThis.KeyboardEvent) => {
      if (!isSearchKey(e)) return;
      anchor.focus();
      close.current();
    };
    document.addEventListener("keydown", search, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("keydown", search, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [anchor]);

  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      anchor.focus();
      return;
    }
    const items = [...menu.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    items[(next + items.length) % items.length]?.focus();
  };

  return createPortal(
    <div
      ref={menu}
      className="dropdown"
      role={role}
      // Keeps focus inside, so Escape still closes it after a click on its text.
      tabIndex={-1}
      aria-label={label}
      onKeyDown={key}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) onClose();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
