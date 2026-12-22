import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/MagnifyingGlass";
import { searchChats, type Chat } from "../chats";
import { isSearchKey } from "../keys";
import { chatsIn, parseQuery } from "../scope";
import { Avatar, roomAvatar } from "./Avatar";
import { ChatText } from "./ChatText";
import { InChoice, useInChats } from "./InChats";
import { chatsNamed, HitText, typeToSearch, useHistorySearch, useScoped } from "./Search";

// Few enough that the messages below them are in view.
const CHATS = 3;
// How many matching messages show before being asked for more, and how many each asking adds.
const MATCHES = 5;
const MORE_MATCHES = 50;
// Picked by name: whichever message match is at the top.
const TOP = "top";

interface Props {
  client: MatrixClient;
  chats: Chat[];
  /** The chats on screen. */
  open: (string | null)[];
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
}

/** A named group of rows. A string is a note among them. */
interface Section {
  id: string;
  label: string;
  rows: (Option | string)[];
}

const optionsIn = (rows: (Option | string)[]) => rows.filter((row): row is Option => typeof row !== "string");
const notesIn = (rows: (Option | string)[]) => rows.filter((row) => typeof row === "string").join(" ");
const found = (count: number) => (count ? `${count} ${count === 1 ? "message" : "messages"} found. ` : "");

function Panel({ client, chats, open, onSelect, onOpenMessage, dialog, onClose }: PanelProps) {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  // By ID, so a message that reorders the results can't put another result under Enter.
  const [picked, setPicked] = useState<string>();
  const [allChats, setAllChats] = useState(false);
  const [extra, setExtra] = useState(0);
  const typing = !!query.trim();
  const { text: term, scope, unknown } = useScoped(chats, query);

  // The history of every chat is searched here, as you type, the chats on screen read first.
  const history = useHistorySearch(client, scope ?? chats, term, open, [], !!scope);
  const { words, matches, reading } = history;
  // `change` is below: it is only called for a choice, long after this.
  const inChats = useInChats(input, query, (value) => change(value), chats);

  // Closed first: while it's open, the chat behind can't take the cursor.
  const leaveFor = (go: () => void) => {
    onClose();
    go();
  };

  // The chats to list for a query: with `in:`, the ones it names until there is something to find in them.
  const chatsFor = (value: string) => {
    const { text, names } = parseQuery(value);
    return names.length ? (text ? [] : chatsIn(chats, names).chats) : searchChats(chats, text);
  };
  const matched = chatsFor(query);
  // Never cut off the picked one, which a new message can push further down.
  const fit = Math.max(CHATS, matched.findIndex((c) => c.id === picked) + 1);
  // Folding away a single chat would save less than the row that brings it back.
  const listed = allChats || matched.length <= fit + 1 ? matched : matched.slice(0, fit);
  const chatRows: Option[] = listed.map((c) => ({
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
    chatRows.push({
      id: "more-chats",
      className: "action",
      content: `Show ${more} more ${more === 1 ? "chat" : "chats"}`,
      run: () => {
        setAllChats(true);
        setPicked(matched[listed.length].id);
      },
    });
  }

  const pickedHit = picked?.startsWith("hit ") ? picked.slice(4) : undefined;
  // Never cut off the picked one, which newer matches can push down, though not without end.
  const pickedAt = pickedHit ? matches.findIndex((m) => m.line.eventId === pickedHit) : -1;
  const room = Math.max(MATCHES + extra, Math.min(pickedAt + 1, MATCHES + extra + MORE_MATCHES));
  const shown = matches.length <= room + 1 ? matches : matches.slice(0, room);
  const messageRows: (Option | string)[] = shown.map(({ chat, line }) => ({
    // Kept apart from the chats' own ids.
    id: `hit ${line.eventId}`,
    className: "result",
    run: () => leaveFor(() => onOpenMessage(chat.id, line.eventId)),
    content: (
      <>
        <Avatar client={client} mxc={roomAvatar(chat.room)} name={chat.name} />
        <HitText client={client} chat={chat} line={line} words={words} />
      </>
    ),
  }));
  if (matches.length > shown.length) {
    messageRows.push({
      id: "more-matches",
      className: "action",
      content: "Show more matches",
      run: () => {
        setExtra(extra + MORE_MATCHES);
        setPicked(`hit ${matches[shown.length].line.eventId}`);
      },
    });
  }
  messageRows.push(...unknown);
  if (scope?.length && !term) messageRows.push(typeToSearch(scope));
  if (history.failure) {
    messageRows.push(history.failure, {
      id: "retry",
      className: "action",
      content: "Try again",
      run: () => {
        history.retry();
        setPicked(TOP);
      },
    });
  }
  if (term && history.note) messageRows.push(history.note);

  // While a name is being typed after `in:`, the chats it could be are all there is to pick.
  const suggestions: Option[] = inChats.matches.map((chat) => ({
    id: `in ${chat.id}`,
    className: "suggestion",
    run: () => inChats.take(chat),
    content: <InChoice client={client} chat={chat} />,
  }));
  const suggesting = suggestions.length > 0;

  const sections: Section[] = (
    suggesting
      ? [{ id: "in", label: "Search in", rows: suggestions }]
      : [
          { id: "chats", label: "Chats", rows: chatRows },
          { id: "messages", label: "Messages", rows: messageRows },
        ]
  ).filter((section) => section.rows.length);
  const options = sections.flatMap((section) => optionsIn(section.rows));

  let at = options.findIndex((o) => o.id === picked);
  // A message pick without a row of its own goes to the top match. While the first one is still on the way
  // nothing is picked, rather than something you didn't mean.
  if (at < 0 && (picked === TOP || pickedHit) && (matches.length || !reading))
    at = options.indexOf(optionsIn(messageRows)[0]);
  // A name is offered with the first one ready to take, and putting the names away goes back to the top.
  if (at < 0 && options.length && (suggesting || picked?.startsWith("in "))) at = 0;

  // Modal, so the page behind is out of reach, and closing it puts the cursor back where it was.
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    input.current!.focus();
    return () => el.close();
  }, []);

  const change = (value: string) => {
    setQuery(value);
    setAllChats(false);
    setExtra(0);
    setPicked(chatsFor(value)[0]?.id ?? TOP);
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
      document.getElementById(`spotlight-${next}`)?.scrollIntoView?.({ block: "nearest" });
    } else if (e.key === "Tab") {
      // The box is the only stop. Leaving it and coming back would select the query, to be typed over.
      e.preventDefault();
      if (suggesting && !e.shiftKey) options[at]?.run();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat) options[at]?.run();
    } else if (e.key === "Escape") {
      e.preventDefault();
      // As in Spotlight, Escape clears the search first and closes second. A list of names goes before either.
      if (suggesting) inChats.dismiss();
      else if (query) change("");
      else onClose();
    }
  };

  let index = 0;
  const row = (r: Option | string) => {
    if (typeof r === "string") {
      return (
        <div key={r} className="note muted small" aria-hidden="true">
          {r}
        </div>
      );
    }
    const { id, className, content, run } = r;
    const i = index++;
    return (
      <div
        key={id}
        id={`spotlight-${i}`}
        role="option"
        aria-selected={i === at}
        className={className}
        // Movement, not arrival: a list scrolling under a resting pointer must not take over from the keys.
        onPointerMove={() => setPicked(id)}
        onClick={run}
      >
        {content}
      </div>
    );
  };

  // What a screen reader is told: once the search is done, how much it found, and what is written under that.
  // Not how far it has got, which changes too often to be read out.
  const said = !typing
    ? ""
    : suggesting
      ? `${chatsNamed(suggestions.length)} to search in.`
      : reading
        ? "Searching…"
        : found(matches.length) + notesIn(messageRows);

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
          aria-expanded={typing}
          aria-activedescendant={at >= 0 ? `spotlight-${at}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search"
          value={query}
          onChange={(e) => {
            change(e.target.value);
            inChats.follow(e.target);
          }}
          {...inChats.boxProps}
        />
      </label>
      {/* A list that scrolls would otherwise be a Tab stop, taking the cursor out of the search box. */}
      <div ref={list} id="spotlight-results" role="listbox" aria-label="Results" tabIndex={-1} hidden={!typing}>
        {sections.map((section) => (
          <div key={section.id} role="group" aria-labelledby={`spotlight-${section.id}`}>
            <div id={`spotlight-${section.id}`} className="section">
              {section.label}
            </div>
            {section.rows.map(row)}
          </div>
        ))}
      </div>
      {/* Outside the list, which has no place for it, and there before the words are, so they are read out. */}
      <div className="sr-only" role="status">
        {said}
      </div>
    </dialog>
  );
}
