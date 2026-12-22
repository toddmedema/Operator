import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import {
  colonOpening,
  colonWord,
  emojiNamed,
  keepRecent,
  recentEmoji,
  replaceRange,
  searchEmoji,
  type Match,
} from "../emoji";

const SHOWN = 8;

/**
 * Offers emoji while a `:name` is being typed in the message box: those you used last at the colon, then
 * matches for the name. Enter or Tab takes one and Escape puts the list away. A name typed in full,
 * closing colon and all, becomes its emoji.
 */
export function useEmojiSuggest(
  box: RefObject<HTMLTextAreaElement | null>,
  text: string,
  write: (value: string) => void,
) {
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  // Where the colon is that Escape was pressed on.
  const [dismissed, setDismissed] = useState<number | null>(null);
  // The row chosen with the arrows or the mouse, and what was typed at the time.
  const [picked, setPicked] = useState<{ query: string; at: number } | null>(null);
  const word = colonWord(text, caret) ?? colonOpening(text, caret);
  if (!word) {
    if (dismissed !== null) setDismissed(null);
    if (picked) setPicked(null);
  }
  const query = word && word.start !== dismissed ? word.query : null;
  // Read again on each return to the box, since a reaction or the other chat may have used one.
  const matches = useMemo(
    () => (query === null ? [] : query ? searchEmoji(query, SHOWN) : recentEmoji().slice(0, SHOWN)),
    [query, focused],
  );
  const open = focused && matches.length > 0;
  // One letter may be the mouth of an emoticon, like :D, so nothing is chosen until you do, and Enter sends.
  const at = picked && picked.query === query ? picked.at : query?.length === 1 ? -1 : 0;

  useEffect(() => {
    // Back to the very top for the first row, so the heading shows, and for new matches with none chosen.
    if (at <= 0) list.current?.scrollTo?.(0, 0);
    else list.current?.querySelector("[aria-selected=true]")?.scrollIntoView?.({ block: "nearest" });
  }, [at, query]);

  const insert = (from: number, to: number, value: string) => {
    const el = box.current!;
    write(replaceRange(el, from, to, value));
    setCaret(el.selectionStart);
  };

  const take = ({ emoji }: Match) => {
    keepRecent(emoji.char);
    insert(word!.start, caret, emoji.char + (/^\s/.test(text.slice(caret)) ? "" : " "));
  };

  /** Returns whether the key was used up, so the box shouldn't act on it too. */
  const key = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return false;
    const el = e.currentTarget;
    if (e.key === ":" && el.selectionStart === el.selectionEnd) {
      const typed = colonWord(el.value, el.selectionStart);
      const emoji = typed && emojiNamed(typed.query);
      if (!emoji) return false;
      e.preventDefault();
      keepRecent(emoji);
      insert(typed.start, el.selectionStart, emoji);
      return true;
    }
    if (!open) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const down = e.key === "ArrowDown";
      // With nothing chosen, up starts from the bottom.
      const from = at < 0 && !down ? 0 : at;
      setPicked({ query: query!, at: (from + (down ? 1 : -1) + matches.length) % matches.length });
    } else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && at >= 0) take(matches[at]!);
    else if (e.key === "Escape") {
      setDismissed(word!.start);
      e.stopPropagation();
    } else return false;
    e.preventDefault();
    return true;
  };

  /** Call on every change, focus and cursor move. */
  const follow = (el: HTMLTextAreaElement) => {
    setFocused(true);
    setCaret(el.selectionStart);
  };

  return {
    key,
    follow,
    boxProps: {
      onSelect: (e: { currentTarget: HTMLTextAreaElement }) => setCaret(e.currentTarget.selectionStart),
      onFocus: (e: { currentTarget: HTMLTextAreaElement }) => follow(e.currentTarget),
      onBlur: () => setFocused(false),
      "aria-autocomplete": "list" as const,
      "aria-controls": open ? id : undefined,
      "aria-activedescendant": open && at >= 0 ? `${id}-${at}` : undefined,
    },
    list: open && (
      <ul
        ref={list}
        id={id}
        className="emoji-suggest"
        role="listbox"
        aria-label={query ? "Emoji suggestions" : "Recently used emoji"}
      >
        {!query && (
          <li className="head" role="presentation" onMouseDown={(e) => e.preventDefault()}>
            Recently used
          </li>
        )}
        {matches.map((match, i) => (
          <li
            key={match.emoji.char}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === at}
            // Keeps the cursor in the message box.
            onMouseDown={(e) => e.preventDefault()}
            onMouseMove={() => setPicked({ query: query!, at: i })}
            onClick={() => take(match)}
          >
            <span className="glyph">{match.emoji.char}</span>
            <span className="name">:{match.name}:</span>
          </li>
        ))}
      </ul>
    ),
  };
}
