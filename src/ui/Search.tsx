// Message search, which happens here, over history read onto this computer.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { MatrixClient, Room } from "matrix-js-sdk";
import { WarningIcon } from "@phosphor-icons/react/Warning";
import { when, type Chat } from "../chats";
import { ChatName } from "./ChatText";
import { keyRestores } from "../matrix";
import { myIds, wroteAs } from "../own";
import { chatsIn, parseQuery } from "../scope";
import { excerpt, fold } from "../search";
import { readerOf, transcriptOf, type Line } from "../transcript";
import { Avatar, roomAvatar } from "./Avatar";
import { Mark } from "./Mark";

// Gathering matches from every chat again is worth doing only so often.
const REDRAW = 300;
// How many matching messages the list shows before being asked for more, and how many each asking adds.
const FIRST = 8;
const MORE = 50;

export const chatsNamed = (count: number) => `${count} ${count === 1 ? "chat" : "chats"}`;

/** What to add about messages that couldn't be searched for want of a key. */
export const undecrypted = (count: number) =>
  count ? ` ${count} ${count === 1 ? "message" : "messages"} couldn’t be decrypted.` : "";

/** A query's `in:` chats, if it has any, what is left of it to search for, and names that mean no chat. */
export function useScoped(chats: Chat[], query: string) {
  const { text, names } = parseQuery(query);
  const named = useMemo(() => (names.length ? chatsIn(chats, names) : null), [chats, names.join("\n")]);
  return {
    text,
    scope: named?.chats ?? null,
    unknown: named?.unknown.map((name) => `No chat named “${name}”.`) ?? [],
  };
}

/** Says which chats an `in:` with nothing to search for yet would search. */
export const typeToSearch = (scope: Chat[]) =>
  `Type to search the messages in ${scope.length === 1 ? scope[0].name : chatsNamed(scope.length)}.`;

/**
 * Searches the history of every chat for the words in `term`, reading what hasn't been read: the `first`
 * chats to begin with and the archived ones last. The reading carries on after this is gone. What comes
 * back leaves out the `apart` chats, whose matches are listed separately. When the chats are only the
 * ones the search named (`scoped`), they are read ahead of any others.
 */
export function useHistorySearch(
  client: MatrixClient,
  chats: Chat[],
  term: string,
  first: (string | null)[],
  apart: string[] = [],
  scoped = false,
) {
  const reader = readerOf(client);
  // Changes whenever there is more to look through.
  const [version, setVersion] = useState(0);
  const restores = useSyncExternalStore(keyRestores.subscribe, keyRestores.count);
  const words = useMemo(() => fold(term).split(/\s+/).filter(Boolean), [term]);
  const turn = (c: Chat) => (first.includes(c.id) ? 0 : c.archived ? 2 : 1);
  const searched = words.length ? chats.filter((c) => !c.failed).sort((a, b) => turn(a) - turn(b)) : [];
  const rooms = searched.map((c) => c.room);
  const ids = rooms.map((r) => r.roomId).join(" ");
  // A new message in one of them is a reason to read again.
  const latest = rooms.map((r) => r.getLiveTimeline().getEvents().at(-1)?.getId()).join(" ");

  useEffect(() => {
    if (!rooms.length) return;
    let due: number | undefined;
    let last = 0;
    const unwatch = reader.watch(() => {
      due ??= window.setTimeout(
        () => {
          due = undefined;
          last = Date.now();
          setVersion((n) => n + 1);
        },
        Math.max(0, last + REDRAW - Date.now()),
      );
    });
    reader.read(rooms, restores, scoped);
    return () => {
      unwatch();
      window.clearTimeout(due);
    };
  }, [reader, ids, latest, restores, scoped]);

  const listed = searched.filter((c) => !apart.includes(c.id));
  // Gathered only when there is something else to find, not at every movement of a highlight.
  const matches = useMemo(
    () =>
      listed
        .flatMap((chat) => transcriptOf(client, chat.id).find(words).map((line) => ({ chat, line })))
        .sort((a, b) => b.line.ts - a.line.ts),
    [words, chats, apart.join(" "), version],
  );

  const states = listed.map((chat) => ({
    chat,
    error: reader.errors.get(chat.id),
    transcript: transcriptOf(client, chat.id),
  }));
  const failed = states.filter((s) => s.error);
  const done = states.filter((s) => !s.error && s.transcript.complete && !s.transcript.behind).length;
  const reading = done + failed.length < states.length;

  const others = apart.length > 0;
  // Chats that were named are named back.
  const only = scoped && states.length === 1 ? states[0].chat.name : "";
  const named = only || `${states.length} ${others ? "other " : ""}${states.length === 1 ? "chat" : "chats"}`;
  const progress = reading
    ? only
      ? `Searching ${only}…`
      : `Searching… ${done} of ${chatsNamed(states.length)} done.`
    : failed.length || (scoped && !states.length)
      ? ""
      : matches.length
        ? scoped
          ? `Searched ${only ? "all of " : ""}${named}.`
          : `Searched all your ${others ? "other " : ""}chats.`
        : `No matches in ${scoped ? named : others ? "other chats" : "any chat"}.`;

  return {
    words,
    /** Newest first. */
    matches,
    /** How many chats those are from. */
    count: listed.length,
    reading,
    /** How far it has got, or what came of it. */
    note: (progress + undecrypted(states.reduce((sum, s) => sum + s.transcript.unreadable, 0))).trim(),
    /** What went wrong, if something did. */
    failure: failed.length
      ? `Couldn’t search all of ${failed.length === 1 ? failed[0].chat.name : chatsNamed(failed.length)}: ${failed[0].error}`
      : "",
    /** What went wrong with each chat that couldn't be read. */
    errors: reader.errors,
    retry: () => reader.read(rooms, restores, scoped),
  };
}

/** A chat not yet opened may not know its members, whose names results go by. */
export function useMembers(room: Room) {
  const [, setKnown] = useState(false);
  useEffect(() => {
    // Not worth failing the search over.
    void room.loadMembersIfNeeded?.().then(() => setKnown(true), () => {});
  }, [room]);
}

/** Goes with a found message that was sent unencrypted in an encrypted chat. */
export const Unencrypted = () => (
  <Mark className="shield" label="Sent without encryption">
    <WarningIcon size={13} weight="fill" />
  </Mark>
);

interface HitProps {
  client: MatrixClient;
  chat: Chat;
  line: Line;
  words: string[];
}

/** A found message: its chat, when it was sent, and who said what around the match. */
export function HitText({ client, chat, line, words }: HitProps) {
  useMembers(chat.room);
  const yours = wroteAs(chat.room, line.sender, !!line.notice, myIds(client));
  const who = yours ? "You" : (chat.room.getMember(line.sender)?.name ?? line.sender);
  return (
    <span className="chat-text">
      <span className="row">
        <span className="name">
          <ChatName chat={chat} />
        </span>
        <span className="time">{when(line.ts)}</span>
      </span>
      <span className="excerpt">
        {line.plain && chat.room.hasEncryptionStateEvent() && <Unencrypted />}{" "}
        {who}: {excerpt(line.text, words).map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : part.text))}
      </span>
    </span>
  );
}

interface Props {
  client: MatrixClient;
  search: ReturnType<typeof useHistorySearch>;
  title: string;
  /** The result being shown, if one is. */
  open: string | null;
  /** The result the search box's arrows are on. */
  cursor: string | null;
  onOpen: (chatId: string, eventId: string) => void;
}

/** Matching messages from the chats without a list of their own, as rows of the chat list. */
export function MessageResults({ client, search, title, open, cursor, onOpen }: Props) {
  const [extra, setExtra] = useState(0);
  useEffect(() => setExtra(0), [search.words]);
  const shown = search.matches.slice(0, FIRST + extra);

  return (
    <>
      <li className="section">{title}</li>
      {shown.map(({ chat, line }) => (
        <li key={line.eventId} className={`${open === line.eventId ? "on" : ""} ${cursor === line.eventId ? "cursor" : ""}`}>
          <button className="chat" data-room={chat.id} data-hit={line.eventId} onClick={() => onOpen(chat.id, line.eventId)}>
            <span className="face">
              <Avatar client={client} mxc={roomAvatar(chat.room)} name={chat.name} />
            </span>
            <HitText client={client} chat={chat} line={line} words={search.words} />
          </button>
        </li>
      ))}
      {search.matches.length > shown.length && (
        <li className="search-state">
          <button className="link small" onClick={() => setExtra(extra + MORE)}>
            Show more
          </button>
        </li>
      )}
      <li className="search-state muted small" role="status">
        {search.failure && (
          <>
            {search.failure}
            <button className="link" onClick={search.retry}>
              Try again
            </button>
          </>
        )}
        {/* The count of chats done changes too often to be read out. */}
        {search.reading ? (
          <>
            <span aria-hidden="true">{search.note}</span>
            <span className="sr-only">Searching…</span>
          </>
        ) : (
          search.note && <span>{search.note}</span>
        )}
      </li>
    </>
  );
}
