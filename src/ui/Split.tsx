import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { CHAT_DRAG, nearestEdge, type Edge } from "../split";

const KEY = "tm-split-share";
// Below this there's no room for two chats side by side. Matches the container query in styles.css.
const NARROW = 560;
// The least width of one of two chats. Matches styles.css.
const MIN_PANE = 260;

const clamp = (share: number) => Math.min(0.75, Math.max(0.25, share));

/** Moves the cursor into a chat that is already on screen. */
export function focusChat(id: string): void {
  for (const pane of document.querySelectorAll<HTMLElement>("[data-chat]"))
    if (pane.dataset.chat === id) pane.querySelector("textarea")?.focus();
}

/** Where a dragged chat would go: over one of two sides, or beside the only one. Neither if none is open. */
export interface Target {
  pane?: string;
  edge?: Edge;
}

interface Props {
  /** The chats on screen, in order, each already rendered. */
  panes: { id: string; content: ReactNode }[];
  active: string | null;
  stacked: boolean;
  /** Shown when no chat is open. */
  empty: ReactNode;
  /** The chat being dragged from the list, if one is. */
  dragged: () => string | null;
  onActivate: (id: string) => void;
  onDrop: (id: string, target: Target) => void;
}

/** One chat, or two with a draggable line between them. Chats can be dragged onto either. */
export function Split({ panes, active, stacked, empty, dragged, onActivate, onDrop }: Props) {
  const area = useRef<HTMLDivElement>(null);
  const [share, setShare] = useState(() => clamp(Number(localStorage.getItem(KEY)) || 0.5));
  const [hint, setHint] = useState<Target | null>(null);
  const two = panes.length > 1;

  const resize = (next: number) => {
    const el = area.current!;
    // Side by side, the line stops where a chat would get too narrow, so what's kept is what you see.
    const across = el.clientWidth && getComputedStyle(el).flexDirection !== "column";
    const least = across ? Math.min(0.5, MIN_PANE / el.clientWidth) : 0;
    const value = clamp(Math.min(1 - least, Math.max(least, next)));
    setShare(value);
    localStorage.setItem(KEY, String(value));
  };

  // A drag cancelled or dropped elsewhere leaves no other trace here.
  useEffect(() => {
    const clear = () => setHint(null);
    window.addEventListener("dragend", clear);
    return () => window.removeEventListener("dragend", clear);
  }, []);

  /** The chat being dragged and where it would land, if it can be dropped here. */
  const aim = (e: DragEvent): { id: string; target: Target } | null => {
    const id = e.dataTransfer.types.includes(CHAT_DRAG) ? dragged() : null;
    if (!id || panes.some((p) => p.id === id)) return null;
    if (!panes.length) return { id, target: {} };
    if (two) {
      const pane = (e.target as Element).closest<HTMLElement>("[data-chat]")?.dataset.chat;
      return pane ? { id, target: { pane } } : null;
    }
    const box = area.current!.getBoundingClientRect();
    const x = (e.clientX - box.left) / (box.width || 1);
    const y = (e.clientY - box.top) / (box.height || 1);
    return { id, target: { edge: nearestEdge(x, y, !box.width || box.width >= NARROW) } };
  };

  const over = (e: DragEvent) => {
    const at = aim(e);
    if (at) {
      e.preventDefault(); // Accepts the drop.
      e.dataTransfer.dropEffect = "move";
    }
    setHint(at?.target ?? null);
  };

  return (
    <div
      ref={area}
      className={`split ${two ? "two" : ""} ${stacked ? "stacked" : ""}`}
      style={{ "--share": share } as CSSProperties}
      onDragEnter={over}
      onDragOver={over}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHint(null);
      }}
      onDrop={(e) => {
        const at = aim(e);
        setHint(null);
        if (!at) return;
        e.preventDefault();
        onDrop(at.id, at.target);
      }}
    >
      {!panes.length && empty}
      {panes.map((pane, i) => (
        <Fragment key={pane.id}>
          {i > 0 && <Divider area={area} stacked={stacked} share={share} onResize={resize} />}
          <section
            data-chat={pane.id}
            className={`pane ${pane.id === active ? "active" : ""}`}
            onPointerDownCapture={() => onActivate(pane.id)}
            onFocusCapture={() => onActivate(pane.id)}
            // Dropping files from another app gives this window no focus to tell of it.
            onDropCapture={(e) => e.dataTransfer.types.includes("Files") && onActivate(pane.id)}
          >
            {pane.content}
            {hint?.pane === pane.id && <div className="drop-hint" />}
          </section>
        </Fragment>
      ))}
      {hint && !hint.pane && <div className={`drop-hint ${hint.edge ?? ""}`} />}
    </div>
  );
}

function Divider({ area, stacked, share, onResize }: {
  area: RefObject<HTMLDivElement | null>;
  stacked: boolean;
  share: number;
  onResize: (share: number) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [column, setColumn] = useState(false);
  // A narrow window stacks the chats by itself, so ask the page which way they run.
  const isColumn = () => getComputedStyle(area.current!).flexDirection === "column";
  useEffect(() => {
    const update = () => setColumn(isColumn());
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(area.current!);
    return () => observer.disconnect();
  }, [stacked]);

  const move = (e: PointerEvent) => {
    if (!dragging) return;
    const box = area.current!.getBoundingClientRect();
    onResize(isColumn() ? (e.clientY - box.top) / box.height : (e.clientX - box.left) / box.width);
  };

  const key = (e: KeyboardEvent) => {
    const next = { ArrowLeft: share - 0.05, ArrowUp: share - 0.05, ArrowRight: share + 0.05, ArrowDown: share + 0.05, Home: 0, End: 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    onResize(next);
  };

  return (
    <div
      className={`divider ${dragging ? "dragging" : ""}`}
      role="separator"
      aria-orientation={column ? "horizontal" : "vertical"}
      aria-label="Resize chats"
      aria-valuenow={Math.round(share * 100)}
      aria-valuemin={25}
      aria-valuemax={75}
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
      onDoubleClick={() => onResize(0.5)}
      onKeyDown={key}
    />
  );
}
