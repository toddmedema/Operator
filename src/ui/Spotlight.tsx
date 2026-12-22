import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/MagnifyingGlass";
import { searchChats, type Chat } from "../chats";
import { isSearchKey } from "../keys";
import { Avatar, roomAvatar } from "./Avatar";
import { ChatText } from "./ChatText";

interface Props {
  client: MatrixClient;
  chats: Chat[];
  onSelect: (id: string) => void;
}

/** A search over every chat, front and centre, opened and closed with ⌘K or Ctrl+K. */
export function Spotlight(props: Props) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  // Closed here, before React removes it: focus that moves while React is redrawing goes unheard.
  const close = () => {
    dialog.current?.close();
    // The dialog hands focus back, but Chrome leaves a text box's cursor at its start, where the next words
    // typed would land. Focusing the box afresh puts the cursor back where it was.
    const back = document.activeElement as HTMLElement | null;
    back?.blur();
    back?.focus({ preventScroll: true });
    setOpen(false);
  };

  useEffect(() => {
    const shortcut = (e: globalThis.KeyboardEvent) => {
      if (!isSearchKey(e)) return;
      e.preventDefault(); // Browsers use it for their own search.
      if (e.repeat) return;
      if (dialog.current) close();
      // A dialog waiting for an answer stays in front.
      else if (!document.querySelector(".modal")) setOpen(true);
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  return open ? <Panel {...props} dialog={dialog} onClose={close} /> : null;
}

type PanelProps = Props & { dialog: RefObject<HTMLDialogElement | null>; onClose: () => void };

function Panel({ client, chats, onSelect, dialog, onClose }: PanelProps) {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState("");
  // By ID, so a message that reorders the results can't put another chat under Enter.
  const [picked, setPicked] = useState<string>();
  const results = searchChats(chats, query);
  const at = Math.max(0, results.findIndex((c) => c.id === picked));

  // Modal, so the page behind is out of reach, and closing it puts the cursor back where it was.
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    input.current!.focus();
    return () => el.close();
  }, []);

  const search = (value: string) => {
    setQuery(value);
    setPicked(searchChats(chats, value)[0]?.id);
    // Left scrolled down, the list would hide the result that Enter opens.
    list.current!.scrollTop = 0;
  };

  const choose = (chat: Chat) => {
    // Closed first: while it's open, the chat behind can't take the cursor.
    onClose();
    onSelect(chat.id);
  };

  const key = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) {
      e.preventDefault();
      if (!results.length) return;
      const next = (at + step + results.length) % results.length;
      setPicked(results[next].id);
      document.getElementById(`spotlight-${next}`)?.scrollIntoView?.({ block: "nearest" });
    } else if (e.key === "Tab") {
      // The box is the only stop. Leaving it and coming back would select the query, to be typed over.
      e.preventDefault();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (results[at] && !e.repeat) choose(results[at]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      // As in Spotlight, Escape clears the search first and closes second.
      if (query) search("");
      else onClose();
    }
  };

  return (
    <dialog
      ref={dialog}
      className="spotlight"
      aria-label="Search chats"
      onKeyDown={key}
      // The browser can close it by itself, for instance on a back gesture.
      onClose={() => !dialog.current?.open && onClose()}
      onMouseDown={(e) => {
        // The cursor stays in the search box, wherever else the press lands.
        if (e.target !== input.current) e.preventDefault();
        // Only the backdrop is the dialog itself. Anything on the panel is something inside it.
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <label>
        <MagnifyingGlassIcon size={24} aria-hidden="true" />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label="Search chats"
          aria-autocomplete="list"
          aria-controls="spotlight-results"
          aria-expanded={results.length > 0}
          aria-activedescendant={results.length ? `spotlight-${at}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      {/* A list that scrolls would otherwise be a Tab stop, taking the cursor out of the search box. */}
      <ul ref={list} id="spotlight-results" role="listbox" aria-label="Chats" tabIndex={-1} hidden={!results.length}>
        {results.map((c, i) => (
          <li
            key={c.id}
            id={`spotlight-${i}`}
            role="option"
            aria-selected={i === at}
            className={c.unread ? "unread" : ""}
            // Movement, not arrival: a list scrolling under a resting pointer must not take over from the keys.
            onPointerMove={() => setPicked(c.id)}
            onClick={() => choose(c)}
          >
            <Avatar client={client} mxc={roomAvatar(c.room)} name={c.name} />
            <ChatText chat={c} />
          </li>
        ))}
      </ul>
      {query.trim() && !results.length && (
        <div className="none muted" role="status">
          No chats found
        </div>
      )}
    </dialog>
  );
}
