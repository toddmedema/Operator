// Offering chat names while an `in:` is being typed in a search box.
import { useId, useState, type KeyboardEvent, type RefObject, type SyntheticEvent } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import type { Chat } from "../chats";
import { ChatName } from "./ChatText";
import { completeIn, inLabel, inToken, suggestChats } from "../scope";
import { Avatar, roomAvatar } from "./Avatar";

/** The chats the `in:` under the cursor of a search box could mean, and writing one of them there. */
export function useInChats(
  box: RefObject<HTMLInputElement | null>,
  query: string,
  write: (value: string) => void,
  chats: Chat[],
) {
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  // Where the `in:` is that Escape was pressed on.
  const [dismissed, setDismissed] = useState<number | null>(null);
  const token = inToken(query, caret);
  if (!token && dismissed !== null) setDismissed(null);
  const active = focused && token && token.start !== dismissed ? token : null;

  /** Call on every change, focus and cursor move. */
  const follow = (el: HTMLInputElement) => {
    setFocused(true);
    setCaret(el.selectionStart ?? 0);
  };

  return {
    /** Empty when there's nothing to offer. */
    matches: active ? suggestChats(chats, active.typed) : [],
    typed: active?.typed,
    take: (chat: Chat) => {
      const done = completeIn(query, token!, inLabel(chat, chats));
      const el = box.current!;
      el.value = done.value;
      el.setSelectionRange(done.caret, done.caret);
      setCaret(done.caret);
      write(done.value);
    },
    dismiss: () => setDismissed(token!.start),
    follow,
    boxProps: {
      onSelect: (e: SyntheticEvent<HTMLInputElement>) => setCaret(e.currentTarget.selectionStart ?? 0),
      onFocus: (e: SyntheticEvent<HTMLInputElement>) => follow(e.currentTarget),
      onBlur: () => setFocused(false),
    },
  };
}

/** A chat as offered for `in:`. */
export function InChoice({ client, chat }: { client: MatrixClient; chat: Chat }) {
  return (
    <>
      <Avatar client={client} mxc={roomAvatar(chat.room)} name={chat.name} />
      <span className="name">
        <ChatName chat={chat} />
      </span>
      {chat.network && <span className="net">{chat.network}</span>}
    </>
  );
}

/** The list of those under the chat list's search box, worked with the arrows, Enter or Tab, or a click. */
export function useInDropdown(
  client: MatrixClient,
  box: RefObject<HTMLInputElement | null>,
  query: string,
  write: (value: string) => void,
  chats: Chat[],
) {
  const id = useId();
  const suggest = useInChats(box, query, write, chats);
  const { matches, typed = "" } = suggest;
  // The row chosen with the arrows or the mouse, and what was typed at the time.
  const [picked, setPicked] = useState<{ typed: string; at: number } | null>(null);
  const open = matches.length > 0;
  const at = picked && picked.typed === typed ? Math.min(picked.at, matches.length - 1) : 0;

  const key = (e: KeyboardEvent) => {
    if (!open || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) {
      const next = (at + step + matches.length) % matches.length;
      setPicked({ typed, at: next });
      document.getElementById(`${id}-${next}`)?.scrollIntoView?.({ block: "nearest" });
    } else if (e.key === "Enter" || e.key === "Tab") suggest.take(matches[at]!);
    else if (e.key === "Escape") {
      suggest.dismiss();
      e.stopPropagation();
    } else return;
    e.preventDefault();
  };

  return {
    follow: suggest.follow,
    boxProps: {
      ...suggest.boxProps,
      onKeyDown: key,
      "aria-autocomplete": "list" as const,
      "aria-controls": open ? id : undefined,
      "aria-activedescendant": open ? `${id}-${at}` : undefined,
    },
    list: open && (
      <ul id={id} className="in-suggest" role="listbox" aria-label="Chats to search in">
        {matches.map((chat, i) => (
          <li
            key={chat.id}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === at}
            // Keeps the cursor in the search box.
            onMouseDown={(e) => e.preventDefault()}
            onMouseMove={() => setPicked({ typed, at: i })}
            onClick={() => suggest.take(chat)}
          >
            <InChoice client={client} chat={chat} />
          </li>
        ))}
      </ul>
    ),
  };
}
