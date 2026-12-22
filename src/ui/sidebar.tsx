import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

/** Just the avatars. */
export const ICONS_ONLY = 64;
// Any narrower than this and names are unreadable, so the sidebar snaps to icons instead.
const NARROWEST = 280;
const WIDEST = 600;
const DEFAULT = 360;
const KEY = "tm-sidebar-width";
// Matches the one-pane layout in styles.css, where the list fills the screen.
const ONE_PANE = "(max-width: 720px)";

export function snapWidth(width: number, max = WIDEST): number {
  if (width < (ICONS_ONLY + NARROWEST) / 2) return ICONS_ONLY;
  return Math.round(Math.min(Math.max(width, NARROWEST), Math.max(NARROWEST, max)));
}

// Leaves the chat at least 40% of the window, as styles.css does.
const widest = () => Math.min(WIDEST, window.innerWidth * 0.6);

function savedWidth(): number {
  const saved = Number(localStorage.getItem(KEY));
  return saved ? snapWidth(saved) : DEFAULT;
}

export function useOnePane(): boolean {
  const [onePane, setOnePane] = useState(() => !!window.matchMedia?.(ONE_PANE).matches);
  useEffect(() => {
    const query = window.matchMedia?.(ONE_PANE);
    if (!query) return;
    const update = () => setOnePane(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return onePane;
}

function useSidebar() {
  const [width, setWidth] = useState(savedWidth);
  const onePane = useOnePane();
  const resize = (next: number) => {
    setWidth(next);
    localStorage.setItem(KEY, String(next));
  };
  return { width, resize, compact: !onePane && width === ICONS_ONLY };
}

function ResizeHandle({ width, resize }: { width: number; resize: (width: number) => void }) {
  const [dragging, setDragging] = useState(false);

  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    resize(snapWidth(e.clientX - e.currentTarget.parentElement!.getBoundingClientRect().left, widest()));
  };

  const key = (e: KeyboardEvent) => {
    const next = {
      ArrowLeft: width <= NARROWEST ? ICONS_ONLY : snapWidth(width - 20, widest()),
      ArrowRight: width === ICONS_ONLY ? NARROWEST : snapWidth(width + 20, widest()),
      Home: ICONS_ONLY,
      End: snapWidth(WIDEST, widest()),
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    resize(next);
  };

  return (
    <div
      className={`resize ${dragging ? "dragging" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuenow={width}
      aria-valuemin={ICONS_ONLY}
      aria-valuemax={WIDEST}
      title="Drag to resize. Double-click to reset."
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button) return;
        e.preventDefault(); // Otherwise the drag selects text.
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
      }}
      onPointerMove={move}
      onLostPointerCapture={() => setDragging(false)}
      onDoubleClick={() => resize(DEFAULT)}
      onKeyDown={key}
    />
  );
}

/** The chat list and the open chat, with a draggable edge between them. */
export function Panes({ sidebar, children }: { sidebar: (compact: boolean) => ReactNode; children: ReactNode }) {
  const { width, resize, compact } = useSidebar();
  // Dragging only changes the width, so neither side redraws on every pointer move.
  const side = useMemo(() => sidebar(compact), [sidebar, compact]);
  return (
    <div className="panes" style={{ "--side-width": `${width}px` } as CSSProperties}>
      <aside className={compact ? "compact" : ""}>
        {side}
        <ResizeHandle width={width} resize={resize} />
      </aside>
      <main>{children}</main>
    </div>
  );
}
