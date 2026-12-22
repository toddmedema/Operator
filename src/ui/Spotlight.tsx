import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { ChatsIcon } from "@phosphor-icons/react/Chats";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/MagnifyingGlass";
import { searchChats, type Chat } from "../chats";
import { isMac, isMessagesKey, isSearchKey, messagesHint } from "../keys";
import { Avatar, roomAvatar } from "./Avatar";
import { ChatText } from "./ChatText";
import { endNote, HitText, useMessageSearch } from "./Search";

// Few enough that the offer to search messages is in view below them.
const CHATS = 5;
// And fewer once messages are asked for, which need the room.
const CHATS_ABOVE_RESULTS = 3;
// The option that asks for messages. Once asked, it stands for wherever their section starts.
const MESSAGES = "messages";

interface Props {
  client: MatrixClient;
  chats: Chat[];
  onSelect: (id: string) => void;
  onOpenMessage: (chatId: string, eventId: string) => void;
}

/** A search over every chat and its messages, front and centre, opened and closed with ⌘K or Ctrl+K. */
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

/** Something that can be picked with the arrows and Enter, or clicked. */
interface Option {
  id: string;
  className: string;
  content: ReactNode;
  run: () => void;
  keys?: string;
}

const optionAt = (at: number) => document.getElementById(`spotlight-${at}`);

function Panel({ client, chats, onSelect, onOpenMessage, dialog, onClose }: PanelProps) {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  // By ID, so a message that reorders the results can't put another result under Enter.
  const [picked, setPicked] = useState<string>();
  const [allChats, setAllChats] = useState(false);
  const messages = useMessageSearch(client, chats);
  const term = query.trim();
  const search = messages.search?.term === term ? messages.search : null;

  // Closed first: while it's open, the chat behind can't take the cursor.
  const leaveFor = (go: () => void) => {
    onClose();
    go();
  };

  const searchMessages = () => {
    messages.run(term, []);
    setPicked(MESSAGES);
  };

  const matched = searchChats(chats, query);
  // Never cut off the picked one, which a new message can push further down.
  const cap = search ? CHATS_ABOVE_RESULTS : CHATS;
  const fit = Math.max(cap, matched.findIndex((c) => c.id === picked) + 1);
  // Folding away a single chat would save less than the row that brings it back.
  const listed = allChats || matched.length <= fit + 1 ? matched : matched.slice(0, fit);
  const chatOptions: Option[] = listed.map((c) => ({
    id: c.id,
    className: `result ${c.unread ? "unread" : ""}`,
    run: () => leaveFor(() => onSelect(c.id)),
    content: (
      <>
        <Avatar client={client} mxc={roomAvatar(c.room)} name={c.name} />
        <ChatText chat={c} />
      </>
    ),
  }));
  const more = matched.length - listed.length;
  if (more > 0) {
    chatOptions.push({
      id: "more-chats",
      className: "action",
      content: `Show ${more} more ${more === 1 ? "chat" : "chats"}`,
      run: () => {
        setAllChats(true);
        setPicked(matched[listed.length].id);
      },
    });
  }

  const messageOptions: Option[] = [];
  if (term && !search) {
    // Messages are searched on the homeserver, so only when asked: typing here stays in this browser.
    messageOptions.push({
      id: MESSAGES,
      className: "ask",
      run: searchMessages,
      keys: isMac() ? "Meta+Enter" : "Control+Enter",
      content: (
        <>
          <span className="face">
            <ChatsIcon size={20} aria-hidden="true" />
          </span>
          <span className="chat-text">
            <span className="row">
              <span className="name">Search messages for “{term}”</span>
            </span>
            <span className="row">
              <span className="preview">Your homeserver does the search.</span>
            </span>
          </span>
          <kbd aria-hidden="true">{messagesHint()}</kbd>
        </>
      ),
    });
  }
  for (const hit of search?.hits ?? []) {
    const chat = chats.find((c) => c.id === hit.roomId);
    if (!chat) continue;
    messageOptions.push({
      // An edit's sender writes the id it stands for, so it is kept apart from the other rows' ids.
      id: `hit ${hit.eventId}`,
      className: "result",
      run: () => leaveFor(() => onOpenMessage(hit.roomId, hit.eventId)),
      content: (
        <>
          <Avatar client={client} mxc={roomAvatar(chat.room)} name={chat.name} />
          <HitText client={client} chat={chat} hit={hit} words={search!.words} />
        </>
      ),
    });
  }
  const further = !!search && !search.busy && !!(search.error || search.next);
  if (further) {
    // The last one with a row: a hit from a chat that isn't listed has none to stay on.
    const last = messageOptions.at(-1)?.id ?? MESSAGES;
    messageOptions.push({
      id: "further",
      className: "action",
      content: search!.error ? "Try again" : "Show older results",
      run: () => {
        messages.more();
        // Stay by what is already here, with the new ones arriving below.
        setPicked(last);
      },
    });
  }
  const note = !search ? "" : search.busy ? "Searching…" : search.error || (search.next ? "" : endNote(search));
  const status = note && (
    <div className="note muted small" aria-hidden="true">
      {note}
    </div>
  );
  // What a screen reader is told: how many came back, as well as what is written under them.
  const hits = messageOptions.length - (further ? 1 : 0);
  const count = search && !search.busy && !search.error && hits ? `${hits} ${hits === 1 ? "message" : "messages"} found.` : "";
  const said = [count, note].filter(Boolean).join(" ");

  const options = [...chatOptions, ...messageOptions];
  let at = options.findIndex((o) => o.id === picked);
  // While messages are on the way there is nothing to pick, rather than a chat you didn't mean.
  if (at < 0 && picked === MESSAGES && messageOptions.length) at = chatOptions.length;

  // Modal, so the page behind is out of reach, and closing it puts the cursor back where it was.
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    input.current!.focus();
    return () => el.close();
  }, []);

  // What was asked for arrives below the chats, maybe out of sight.
  useLayoutEffect(() => {
    if (search && !search.busy && picked === MESSAGES) optionAt(at)?.scrollIntoView?.({ block: "nearest" });
  }, [search?.busy]);

  const change = (value: string) => {
    setQuery(value);
    setAllChats(false);
    setPicked(searchChats(chats, value)[0]?.id ?? MESSAGES);
    if (value.trim() !== messages.search?.term) messages.clear();
    // Left scrolled down, the list would hide the result that Enter opens.
    list.current!.scrollTop = 0;
  };

  const key = (e: KeyboardEvent) => {
    // Safari ends a composition before its Enter arrives, which then only the key code gives away.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // With Shift or ⌘, the arrows are the text box's own, to move and select in.
    const step = e.shiftKey || e.metaKey || e.ctrlKey || e.altKey ? undefined : { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) {
      e.preventDefault();
      if (!options.length) return;
      const from = at < 0 && step < 0 ? 0 : at;
      const next = (from + step + options.length) % options.length;
      setPicked(options[next].id);
      optionAt(next)?.scrollIntoView?.({ block: "nearest" });
    } else if (e.key === "Tab") {
      // The box is the only stop. Leaving it and coming back would select the query, to be typed over.
      e.preventDefault();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (e.repeat) return;
      if (!term || !isMessagesKey(e.nativeEvent)) options[at]?.run();
      else if (!search) searchMessages();
      else {
        // Already asked, so go to what came back.
        setPicked(MESSAGES);
        optionAt(chatOptions.length)?.scrollIntoView?.({ block: "nearest" });
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      // As in Spotlight, Escape clears the search first and closes second.
      if (query) change("");
      else onClose();
    }
  };

  const option = ({ id, className, content, run, keys }: Option, i: number) => (
    <div
      key={id}
      id={`spotlight-${i}`}
      role="option"
      aria-selected={i === at}
      aria-keyshortcuts={keys}
      className={className}
      // Movement, not arrival: a list scrolling under a resting pointer must not take over from the keys.
      onPointerMove={() => setPicked(id)}
      onClick={run}
    >
      {content}
    </div>
  );

  return (
    <dialog
      ref={dialog}
      className="spotlight"
      aria-label="Search chats and messages"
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
          aria-label="Search chats and messages"
          aria-autocomplete="list"
          aria-controls="spotlight-results"
          aria-expanded={!!term}
          aria-activedescendant={at >= 0 ? `spotlight-${at}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search"
          value={query}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      {/* A list that scrolls would otherwise be a Tab stop, taking the cursor out of the search box. */}
      <div ref={list} id="spotlight-results" role="listbox" aria-label="Results" tabIndex={-1} hidden={!term}>
        {chatOptions.length > 0 && (
          <div role="group" aria-labelledby="spotlight-chats">
            <div id="spotlight-chats" className="section">
              Chats
            </div>
            {chatOptions.map(option)}
          </div>
        )}
        <div role="group" aria-labelledby="spotlight-messages">
          <div id="spotlight-messages" className="section">
            Messages
          </div>
          {messageOptions.map((o, i) => (
            <Fragment key={o.id}>
              {/* What went wrong reads above the row that tries again. */}
              {o.id === "further" && status}
              {option(o, chatOptions.length + i)}
            </Fragment>
          ))}
          {!further && status}
        </div>
      </div>
      {/* Outside the list, which has no place for it, and there before the words are, so they are read out. */}
      <div className="sr-only" role="status">
        {said}
      </div>
    </dialog>
  );
}
