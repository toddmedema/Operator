import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { ChatsIcon } from "@phosphor-icons/react/Chats";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/MagnifyingGlass";
import { searchChats, type Chat } from "../chats";
import { isMac, isMessagesKey, isSearchKey, messagesHint } from "../keys";
import { fold } from "../search";
import { transcriptOf } from "../transcript";
import { Avatar, roomAvatar } from "./Avatar";
import { progress, useTranscripts } from "./ChatMatches";
import { ChatText } from "./ChatText";
import { endNote, HitText, useMessageSearch } from "./Search";

// Few enough that what's below them is in view. Fewer once there are messages to show there.
const CHATS = 5;
const CHATS_ABOVE_MESSAGES = 3;
// How many matches from the open chats show before being asked for more, and how many each asking adds.
const MATCHES = 5;
const MORE_MATCHES = 50;
// Where the messages start: in the open chats, and in the others. Picked by name before there's a row there.
const HERE = "here";
const OTHERS = "others";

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
  keys?: string;
}

/** A named group of rows. A string is a note among them. */
interface Section {
  id: string;
  label: string;
  rows: (Option | string)[];
}

const optionAt = (at: number) => document.getElementById(`spotlight-${at}`);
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
  const messages = useMessageSearch(client, chats);
  const term = query.trim();

  // The history of the chats on screen is searched here, as you type. Nothing typed leaves the browser for it.
  const local = term ? open.flatMap((id) => chats.find((c) => c.id === id && !c.failed) ?? []) : [];
  const localIds = local.map((c) => c.id);
  const transcripts = useTranscripts(client, local.map((c) => c.room), local.length > 0);
  // Other chats are searched on the homeserver, so only when asked.
  const search =
    messages.search?.term === term && messages.search.skipped.every((id) => localIds.includes(id))
      ? messages.search
      : null;
  const elsewhere = !!term && chats.some((c) => !c.failed && !localIds.includes(c.id));

  // Closed first: while it's open, the chat behind can't take the cursor.
  const leaveFor = (go: () => void) => {
    onClose();
    go();
  };

  const searchOthers = () => {
    messages.run(term, localIds);
    setPicked(OTHERS);
  };

  const matched = searchChats(chats, query);
  // Never cut off the picked one, which a new message can push further down.
  const cap = local.length || search ? CHATS_ABOVE_MESSAGES : CHATS;
  const fit = Math.max(cap, matched.findIndex((c) => c.id === picked) + 1);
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

  const words = fold(term).split(/\s+/).filter(Boolean);
  const matches = words.length
    ? local
        .flatMap((chat) => transcriptOf(client, chat.id).find(words).map((line) => ({ chat, line })))
        .sort((a, b) => b.line.ts - a.line.ts)
    : [];
  const failure = local.map((c) => transcripts.errors[c.id]).find(Boolean);
  const reading = local.some((c) => {
    const { complete, behind } = transcriptOf(client, c.id);
    return !transcripts.errors[c.id] && (!complete || behind);
  });
  const room = Math.max(MATCHES + extra, matches.findIndex((m) => `hit ${m.line.eventId}` === picked) + 1);
  const shown = matches.length <= room + 1 ? matches : matches.slice(0, room);
  const hereRows: (Option | string)[] = shown.map(({ chat, line }) => ({
    id: `hit ${line.eventId}`,
    className: "result",
    run: () => leaveFor(() => onOpenMessage(chat.id, line.eventId)),
    content: (
      <>
        <Avatar client={client} mxc={roomAvatar(chat.room)} name={chat.name} />
        <HitText client={client} chat={chat} hit={line} words={words} anywhere plain={line.plain} />
      </>
    ),
  }));
  if (matches.length > shown.length) {
    hereRows.push({
      id: "more-matches",
      className: "action",
      content: "Show more matches",
      run: () => {
        setExtra(extra + MORE_MATCHES);
        setPicked(`hit ${matches[shown.length].line.eventId}`);
      },
    });
  }
  if (failure) {
    hereRows.push(`Couldn’t search the whole chat: ${failure}`, {
      id: "retry",
      className: "action",
      content: "Try again",
      run: () => {
        transcripts.retry();
        setPicked(HERE);
      },
    });
  } else if (local.length) {
    hereRows.push(progress(local.map((c) => transcriptOf(client, c.id)), matches.length));
  }

  const otherRows: (Option | string)[] = [];
  if (elsewhere && !search) {
    otherRows.push({
      id: OTHERS,
      className: "ask",
      run: searchOthers,
      keys: isMac() ? "Meta+Enter" : "Control+Enter",
      content: (
        <>
          <span className="face">
            <ChatsIcon size={20} aria-hidden="true" />
          </span>
          <span className="chat-text">
            <span className="row">
              <span className="name">
                {local.length ? "Search other chats" : "Search messages"} for “{term}”
              </span>
            </span>
            <span className="row">
              <span className="preview">
                Your homeserver {local.length ? "searches, and can’t read encrypted messages." : "does the search."}
              </span>
            </span>
          </span>
          <kbd aria-hidden="true">{messagesHint()}</kbd>
        </>
      ),
    });
  }
  let elsewhereFound = 0;
  for (const hit of search?.hits ?? []) {
    const chat = chats.find((c) => c.id === hit.roomId);
    if (!chat || localIds.includes(chat.id)) continue;
    elsewhereFound++;
    otherRows.push({
      // An edit's sender writes the id it stands for, so it is kept apart from the other rows' ids.
      id: `found ${hit.eventId}`,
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
  if (search) {
    // The last one with a row: a hit from a chat that isn't listed has none to stay on.
    const last = optionsIn(otherRows).at(-1)?.id ?? OTHERS;
    const further = (content: string): Option => ({
      id: "further",
      className: "action",
      content,
      run: () => {
        messages.more();
        // Stay by what is already here, with the new ones arriving below.
        setPicked(last);
      },
    });
    if (search.busy) otherRows.push("Searching…");
    // What went wrong reads above the row that tries again.
    else if (search.error) otherRows.push(search.error, further("Try again"));
    else if (search.next) otherRows.push(further("Show older results"));
    else otherRows.push(endNote(search));
  }

  const sections: Section[] = [
    { id: "chats", label: "Chats", rows: chatRows },
    {
      id: HERE,
      label: local.length > 1 ? "Messages in your open chats" : `Messages in ${local[0]?.name}`,
      rows: hereRows,
    },
    { id: OTHERS, label: local.length ? "Messages in other chats" : "Messages", rows: otherRows },
  ].filter((section) => section.rows.length);
  const options = sections.flatMap((section) => optionsIn(section.rows));
  const firstOf = (rows: (Option | string)[]) => options.indexOf(optionsIn(rows)[0]);

  let at = options.findIndex((o) => o.id === picked);
  // Picked before there was a row there. While one is on the way nothing is picked, rather than something
  // you didn't mean: not another chat, and not the offer to send your words to the homeserver.
  if (at < 0 && picked === OTHERS && search) at = firstOf(otherRows);
  if (at < 0 && picked === HERE && (matches.length || !reading)) at = firstOf([...hereRows, ...otherRows]);

  // Once there is a match to stand on, stay with it as newer ones arrive above.
  const first = matches[0]?.line.eventId;
  useLayoutEffect(() => {
    if (picked === HERE && first) setPicked(`hit ${first}`);
  }, [picked, first]);

  // Brings a section to the top of the list, so as much of it shows as fits.
  const showSection = (id: string) => {
    const group = document.getElementById(`spotlight-${id}`)?.parentElement;
    if (group) list.current!.scrollTop += group.getBoundingClientRect().top - list.current!.getBoundingClientRect().top;
  };

  // Modal, so the page behind is out of reach, and closing it puts the cursor back where it was.
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    input.current!.focus();
    return () => el.close();
  }, []);

  // What was asked for arrives further down, maybe out of sight.
  useLayoutEffect(() => {
    if (!search || search.busy || picked !== OTHERS) return;
    if (local.length) showSection(OTHERS);
    else optionAt(at)?.scrollIntoView?.({ block: "nearest" });
  }, [search?.busy]);

  const change = (value: string) => {
    setQuery(value);
    setAllChats(false);
    setExtra(0);
    setPicked(searchChats(chats, value)[0]?.id ?? HERE);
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
      else if (elsewhere && !search) searchOthers();
      else {
        // Nothing left to ask for, so go to the messages.
        const section = search ? OTHERS : HERE;
        setPicked(section);
        showSection(section);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      // As in Spotlight, Escape clears the search first and closes second.
      if (query) change("");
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
    const { id, className, content, run, keys } = r;
    const i = index++;
    return (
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
  };

  // What a screen reader is told: once a search is done, how much it found, and what is written under that.
  // Not how far back it has got, which changes too often to be read out.
  const said = [
    local.length ? (reading ? "Searching…" : found(matches.length) + notesIn(hereRows)) : "",
    search ? (search.busy ? "Searching…" : (search.error ? "" : found(elsewhereFound)) + notesIn(otherRows)) : "",
  ]
    .filter(Boolean)
    .join(" ");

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
