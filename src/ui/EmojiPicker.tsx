import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { EMOJI, GROUPS, keepRecent, moveInGrid, recentEmoji, searchEmoji, type Match } from "../emoji";
import { useCloseForSearch } from "./hooks";

const GAP = 6;
const HEIGHT = 380;
// Shorter than this, it may as well cover the message box.
const MIN_HEIGHT = 240;
const COLUMNS = 8;
// Matches the cells and headings in styles.css, to size the sections not yet drawn.
const ROW = 36;
const HEADING = 28;

const browse = GROUPS.map((group) => ({
  ...group,
  matches: EMOJI.filter((e) => e.group === group.id).map((emoji): Match => ({ emoji, name: emoji.names[0]! })),
}));

/**
 * Those used last, then every emoji by category, or a search. Floats above what it was opened from, lined up with
 * its right edge, and clear of the message box if that's where it was.
 */
export function EmojiPicker({ anchor, onPick, onClose, closeOnScroll }: {
  anchor: HTMLElement;
  onPick: (char: string) => void;
  /** `refocus` is false when you've already gone somewhere else. */
  onClose: (refocus: boolean) => void;
  /** For an anchor in a chat, which would scroll out from under it. */
  closeOnScroll?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  // As they were when it opened.
  const home = useMemo(() => {
    const matches = recentEmoji();
    return matches.length ? [{ id: -2, title: "Recently used", icon: "🕘", matches }, ...browse] : browse;
  }, []);
  // The one cell that Tab reaches and the arrows move from.
  const [active, setActive] = useState(0);
  const [shown, setShown] = useState<Match | null>(null);
  const [group, setGroup] = useState(home[0]!.id);
  const close = useRef(onClose);
  close.current = onClose;

  const sections = useMemo(
    () => (query.trim() ? [{ id: -1, title: "Search results", matches: searchEmoji(query) }] : home),
    [query, home],
  );
  const all = useMemo(() => sections.flatMap((s) => s.matches), [sections]);
  const preview = shown ?? (query.trim() ? all[0] : undefined);

  const place = () => {
    const el = panel.current!;
    const at = anchor.getBoundingClientRect();
    // Clear of the whole message box, so the draft stays in view, unless that leaves too little room.
    const field = (anchor.closest(".compose-field") ?? anchor).getBoundingClientRect();
    const roomy = Math.max(field.top, window.innerHeight - field.bottom) - 2 * GAP >= MIN_HEIGHT;
    const clear = roomy ? field : at;
    const above = clear.top - 2 * GAP;
    const below = window.innerHeight - clear.bottom - 2 * GAP;
    const height = Math.min(HEIGHT, Math.max(above, below));
    el.style.height = `${height}px`;
    el.style.top = `${above >= height ? clear.top - GAP - height : clear.bottom + GAP}px`;
    el.style.left = `${Math.max(GAP, Math.min(at.right - el.offsetWidth, window.innerWidth - el.offsetWidth - GAP))}px`;
  };
  // Every render, because the message box can grow underneath it.
  useLayoutEffect(place);

  useEffect(() => {
    search.current!.focus({ preventScroll: true });
    const outside = (e: Event) => {
      const target = e.target as Node;
      // The button that opened it toggles it by itself.
      if (!panel.current?.contains(target) && !anchor.contains(target)) close.current(false);
    };
    // Your own scrolling, not the chat's when a message arrives.
    const scrolled = (e: Event) => {
      if (closeOnScroll && !panel.current?.contains(e.target as Node)) close.current(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("wheel", scrolled, { capture: true, passive: true });
    document.addEventListener("touchmove", scrolled, { capture: true, passive: true });
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("wheel", scrolled, true);
      document.removeEventListener("touchmove", scrolled, true);
      window.removeEventListener("resize", place);
    };
  }, [anchor, closeOnScroll]);

  useCloseForSearch(() => onClose(true));

  const cell = (i: number) => grid.current!.querySelector<HTMLButtonElement>(`[data-cell="${i}"]`);

  const focusCell = (i: number) => {
    setActive(i);
    cell(i)?.focus();
  };

  const pick = (match: Match) => {
    keepRecent(match.emoji.char);
    onPick(match.emoji.char);
    onClose(false);
  };

  /** The match under an event, if it was on a cell. */
  const under = (e: SyntheticEvent): { i: number; match: Match } | null => {
    const button = (e.target as Element).closest<HTMLElement>("[data-cell]");
    if (!button) return null;
    const i = Number(button.dataset.cell);
    return { i, match: all[i]! };
  };

  const jump = (index: number) => {
    const section = grid.current!.children[index] as HTMLElement;
    grid.current!.scrollTop = section.offsetTop;
    setGroup(home[index]!.id);
    setActive(home.slice(0, index).reduce((sum, s) => sum + s.matches.length, 0));
  };

  const key = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
      return;
    }
    if (e.key === "Tab") {
      // Stays inside: past the last control comes the first.
      const stops = [...panel.current!.querySelectorAll<HTMLElement>("input, button:not([tabindex='-1'])")];
      const at = stops.indexOf(document.activeElement as HTMLElement);
      const next = at + (e.shiftKey ? -1 : 1);
      if (next >= 0 && next < stops.length) return;
      e.preventDefault();
      stops[(next + stops.length) % stops.length]?.focus();
      return;
    }
    if (e.target === search.current) {
      if (e.key === "ArrowDown" && all.length) focusCell(Math.min(active, all.length - 1));
      else if (e.key === "Enter" && query.trim() && all[0]) pick(all[0]);
      else return;
      e.preventDefault();
      return;
    }
    const from = under(e);
    if (from && /^Arrow/.test(e.key)) {
      e.preventDefault();
      const next = moveInGrid(sections.map((s) => s.matches.length), from.i, e.key, COLUMNS);
      if (next < 0) search.current!.focus();
      else focusCell(next);
    } else if (e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey) {
      // Typing from the grid or the tabs carries on the search.
      search.current!.focus();
    }
  };

  // Kept apart from the preview, which changes with every mouse move.
  const cells = useMemo(() => {
    let i = 0;
    return sections.map((section) => (
      <section
        key={section.id}
        style={{ containIntrinsicSize: `auto ${HEADING + Math.ceil(section.matches.length / COLUMNS) * ROW}px` }}
      >
        {section.matches.length > 0 && <h3>{section.title}</h3>}
        <div className="emoji-cells">
          {section.matches.map(({ emoji }) => {
            const at = i++;
            return (
              <button key={emoji.char} data-cell={at} tabIndex={at === active ? 0 : -1} aria-label={emoji.label}>
                {emoji.char}
              </button>
            );
          })}
        </div>
      </section>
    ));
  }, [sections, active]);

  return createPortal(
    <div
      ref={panel}
      className="emoji-picker"
      role="dialog"
      aria-label="Emoji"
      // Keeps focus inside after a press on the scrollbar or a gap, so Escape still closes it.
      tabIndex={-1}
      onKeyDown={key}
      // A press on a tab or a heading leaves the cursor in the search box. The grid is left alone,
      // because a press on it may be its scrollbar being dragged.
      onMouseDown={(e) => {
        if (e.target !== search.current && e.target !== grid.current) e.preventDefault();
      }}
    >
      <input
        ref={search}
        type="search"
        placeholder="Search emoji"
        aria-label="Search emoji"
        autoComplete="off"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setShown(null);
          setGroup(home[0]!.id);
          grid.current!.scrollTop = 0;
        }}
      />
      {!query.trim() && (
        <div className="emoji-tabs" role="group" aria-label="Categories">
          {home.map((g, i) => (
            <button key={g.id} title={g.title} aria-label={g.title} aria-pressed={g.id === group} onClick={() => jump(i)}>
              {g.icon}
            </button>
          ))}
        </div>
      )}
      <div
        ref={grid}
        className="emoji-grid"
        onClick={(e) => {
          const hit = under(e);
          if (hit) pick(hit.match);
        }}
        onMouseOver={(e) => {
          const hit = under(e);
          if (hit) setShown(hit.match);
        }}
        onFocus={(e) => {
          const hit = under(e);
          if (!hit) return;
          setShown(hit.match);
          setActive(hit.i);
        }}
        onScroll={(e) => {
          if (query.trim()) return;
          const top = e.currentTarget.scrollTop;
          const sectionsNow = [...e.currentTarget.children] as HTMLElement[];
          const index = sectionsNow.findLastIndex((s) => s.offsetTop <= top + 8);
          setGroup(home[Math.max(0, index)]!.id);
        }}
      >
        {cells}
        {!all.length && <p className="muted">No emoji found</p>}
      </div>
      <div className="emoji-preview">
        {preview ? (
          <>
            <span className="glyph">{preview.emoji.char}</span>
            <span className="name">:{preview.name}:</span>
          </>
        ) : (
          !query.trim() && "Tip: type :tada in a message"
        )}
      </div>
    </div>,
    document.body,
  );
}
