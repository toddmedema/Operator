import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { colonWord, emojiNamed, replaceRange, searchEmoji, type Match } from "../emoji";

const SHOWN = 8;

/**
 * Offers emoji while a `:name` is being typed in the message box. Enter or Tab takes one and Escape
 * puts the list away. A name typed in full, closing colon and all, becomes its emoji.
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
  const [picked, setPicked] = useState({ query: "", at: 0 });
  const word = colonWord(text, caret);
  if (!word && dismissed !== null) setDismissed(null);
  const query = word && word.start !== dismissed ? word.query : "";
  const matches = useMemo(() => (query ? searchEmoji(query, SHOWN) : []), [query]);
  const open = focused && matches.length > 0;
  const at = picked.query === query ? picked.at : 0;

  useEffect(() => {
    list.current?.children[at]?.scrollIntoView?.({ block: "nearest" });
  }, [at, query]);

  const insert = (from: number, to: number, value: string) => {
    const el = box.current!;
    write(replaceRange(el, from, to, value));
    setCaret(el.selectionStart);
  };

  const take = ({ emoji }: Match) => insert(word!.start, caret, emoji.char + (/^\s/.test(text.slice(caret)) ? "" : " "));

  /** Returns whether the key was used up, so the box shouldn't act on it too. */
  const key = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return false;
    const el = e.currentTarget;
    if (e.key === ":" && el.selectionStart === el.selectionEnd) {
      const typed = colonWord(el.value, el.selectionStart);
      const emoji = typed && emojiNamed(typed.query);
      if (!emoji) return false;
      e.preventDefault();
      insert(typed.start, el.selectionStart, emoji);
      return true;
    }
    if (!open) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const step = e.key === "ArrowDown" ? 1 : -1;
      setPicked({ query, at: (at + step + matches.length) % matches.length });
    } else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) take(matches[at]!);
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
      "aria-activedescendant": open ? `${id}-${at}` : undefined,
    },
    list: open && (
      <ul ref={list} id={id} className="emoji-suggest" role="listbox" aria-label="Emoji suggestions">
        {matches.map((match, i) => (
          <li
            key={match.emoji.char}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === at}
            // Keeps the cursor in the message box.
            onMouseDown={(e) => e.preventDefault()}
            onMouseMove={() => setPicked({ query, at: i })}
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
