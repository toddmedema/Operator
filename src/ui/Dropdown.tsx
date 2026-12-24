import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useCloseForSearch } from "./hooks";

const GAP = 4;

/**
 * A menu or small dialog floating beside the button that opened it, or at the pointer after a right-click. It is
 * drawn on the page body, so the scrolling chat list can't clip it, and picking any item closes it, unless the
 * item is marked `data-stay` because it only leads further in. One beside a button goes if that scrolls away.
 * One at a point stays put, as messages arriving scroll the chat under it, until you scroll or click elsewhere.
 * The item marked `data-first` gets the cursor, and otherwise the first one.
 */
export function Dropdown({ anchor, point, label, role = "menu", autoFocus = true, onClose, children }: {
  anchor: HTMLElement;
  /**
   * Where to open instead of beside the anchor. `above` marks a point under the anchoring button, and is where
   * to end if there's no room below, so that the menu never covers the button.
   */
  point?: { x: number; y: number; above?: number };
  label: string;
  role?: "menu" | "dialog";
  /** Off for one opened by resting the pointer, which mustn't take the cursor from where you're typing. */
  autoFocus?: boolean;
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
    const at = point ? { top: point.above ?? point.y, bottom: point.y, right: point.x } : anchor.getBoundingClientRect();
    const gap = point ? 0 : GAP;
    const below = at.bottom + gap;
    const fits = below + el.offsetHeight <= window.innerHeight - GAP;
    // Right edges line up with a button. At the pointer, the menu opens to the right of it.
    const left = point ? point.x : at.right - el.offsetWidth;
    el.style.top = `${Math.max(GAP, fits ? below : at.top - gap - el.offsetHeight)}px`;
    el.style.left = `${Math.max(GAP, Math.min(left, window.innerWidth - el.offsetWidth - GAP))}px`;
  });

  useEffect(() => {
    if (!autoFocus) return;
    const first = menu.current?.querySelector<HTMLElement>("[data-first]");
    const item = first ?? menu.current?.querySelector<HTMLElement>("button:not(:disabled)");
    (item ?? menu.current)?.focus({ preventScroll: true });
  }, [anchor, point, autoFocus]);

  useEffect(() => {
    // The button that opened the menu toggles it by itself. A right-clicked row doesn't.
    const toggles = !point || point.above !== undefined;
    const outside = (e: Event) => {
      const target = e.target as Node;
      if (!menu.current?.contains(target) && !(toggles && anchor.contains(target))) close.current();
    };
    const dismiss = () => close.current();
    // Only a scroll that carries the button away. The open chat scrolls itself when a message arrives.
    const scrolled = (e: Event) => {
      if (!point && (e.target as Node).contains(anchor)) dismiss();
    };
    const wheeled = (e: Event) => {
      if (point && !menu.current?.contains(e.target as Node)) dismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", scrolled, true);
    document.addEventListener("wheel", wheeled, { capture: true, passive: true });
    document.addEventListener("touchmove", wheeled, { capture: true, passive: true });
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", scrolled, true);
      document.removeEventListener("wheel", wheeled, true);
      document.removeEventListener("touchmove", wheeled, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [anchor, point]);

  useCloseForSearch(() => {
    if (menu.current?.contains(document.activeElement)) anchor.focus();
    onClose();
  });

  const key = (e: KeyboardEvent) => {
    // A box to type in has its own use for Tab and the arrows.
    if (e.target instanceof HTMLInputElement && e.key !== "Escape") return;
    // Shift+Tab goes back to such a box instead of leaving.
    if (e.key === "Tab" && e.shiftKey && menu.current!.querySelector("input")) return;
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      anchor.focus();
      return;
    }
    const items = [...menu.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")];
    const at = items.indexOf(document.activeElement as HTMLElement);
    // Items side by side, as the reactions are, also answer to left and right.
    const row = !!document.activeElement?.closest("[role=group]");
    const next = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      Home: 0,
      End: items.length - 1,
      ...(row && { ArrowRight: at + 1, ArrowLeft: at - 1 }),
    }[e.key];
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
      // The browser's own menu has nothing to offer over this one.
      onContextMenu={(e) => e.target instanceof HTMLInputElement || e.preventDefault()}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest("button:not([data-stay])")) return;
        onClose();
        // Picked by keyboard, the cursor goes back where it was, unless the item sent it somewhere else.
        if (e.detail === 0 && menu.current?.contains(document.activeElement)) anchor.focus();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
