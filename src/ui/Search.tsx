import { useEffect, useRef, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { WarningIcon } from "@phosphor-icons/react/Warning";
import { when, type Chat } from "../chats";
import { excerpt, searchMessages, type Hit, type Results } from "../search";
import { Avatar, roomAvatar } from "./Avatar";
import { Mark } from "./Mark";

export interface Search extends Results {
  term: string;
  /** Chats the server isn't asked about, because they are searched here. */
  skipped: string[];
  busy: boolean;
  error: string;
}

function problem(e: any): string {
  if (e?.errcode === "M_UNRECOGNIZED" || e?.httpStatus === 404)
    return "Your homeserver doesn’t support message search.";
  return `Search failed: ${e?.data?.error ?? e?.message ?? "try again in a moment."}`;
}

/** Searches messages through the homeserver. Nothing is sent until `run` is called. */
export function useMessageSearch(client: MatrixClient, chats: Chat[]) {
  const [search, setSearch] = useState<Search | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const ask = async (term: string, skipped: string[], so?: Search) => {
    request.current?.abort();
    const { signal } = (request.current = new AbortController());
    const sofar: Results = so ?? { hits: [], words: [] };
    setSearch({ ...sofar, term, skipped, busy: true, error: "" });
    try {
      const rooms = chats.filter((c) => !c.failed && !skipped.includes(c.id)).map((c) => c.id);
      const page = await searchMessages(client, rooms, term, sofar.next, signal);
      if (signal.aborted) return;
      const known = new Set(sofar.hits.map((h) => h.eventId));
      setSearch({
        term,
        skipped,
        busy: false,
        error: "",
        next: page.next,
        words: [...new Set([...sofar.words, ...page.words])],
        hits: [...sofar.hits, ...page.hits.filter((h) => !known.has(h.eventId))],
      });
    } catch (e) {
      if (!signal.aborted) setSearch({ ...sofar, term, skipped, busy: false, error: problem(e) });
    }
  };

  return {
    search,
    run: (term: string, skipped: string[]) => void ask(term, skipped),
    /** The next page, or another go at the one that failed. */
    more: () => search && void ask(search.term, search.skipped, search),
    clear: () => {
      request.current?.abort();
      setSearch(null);
    },
  };
}

interface Props {
  client: MatrixClient;
  chats: Chat[];
  search: Search;
  /** Chats whose matches are listed elsewhere. */
  hide: string[];
  /** The result being shown, if one is. */
  open: string | null;
  onOpen: (hit: Hit) => void;
  onMore: () => void;
}

/** What there is to say once there are no more pages. */
export const endNote = (search: Search) =>
  search.hits.length
    ? "No older results. Encrypted messages aren’t searched."
    : "No messages found. Encrypted messages aren’t searched, and only whole words match.";

/** Goes with a found message that was sent unencrypted in an encrypted chat. */
export const Unencrypted = () => (
  <Mark className="shield" label="Sent without encryption">
    <WarningIcon size={13} weight="fill" />
  </Mark>
);

interface HitProps {
  client: MatrixClient;
  chat: Chat;
  hit: Pick<Hit, "sender" | "senderName" | "ts" | "text">;
  words: string[];
  /** Marks parts of words too, as the search of the open chats matches them. */
  anywhere?: boolean;
  /** Whether it was sent unencrypted, as everything the homeserver can find was. */
  plain?: boolean;
}

/** A found message: its chat, when it was sent, and who said what around the match. */
export function HitText({ client, chat, hit, words, anywhere, plain = true }: HitProps) {
  const who =
    hit.sender === client.getSafeUserId() ? "You" : (chat.room.getMember(hit.sender)?.name ?? hit.senderName ?? hit.sender);
  return (
    <span className="chat-text">
      <span className="row">
        <span className="name">{chat.name}</span>
        <span className="time">{when(hit.ts)}</span>
      </span>
      <span className="excerpt">
        {plain && chat.room.hasEncryptionStateEvent() && <Unencrypted />}{" "}
        {who}: {excerpt(hit.text, words, anywhere).map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : part.text))}
      </span>
    </span>
  );
}

/** Matching messages, as rows of the chat list. */
export function MessageResults({ client, chats, search, hide, open, onOpen, onMore }: Props) {
  return (
    <>
      <li className="section elsewhere">{search.skipped.length ? "Messages in other chats" : "Messages"}</li>
      {search.hits.map((hit) => {
        const chat = chats.find((c) => c.id === hit.roomId);
        if (!chat || hide.includes(chat.id)) return null;
        return (
          <li key={hit.eventId} className={open === hit.eventId ? "on" : ""}>
            <button className="chat" onClick={() => onOpen(hit)}>
              <span className="face">
                <Avatar client={client} mxc={roomAvatar(chat.room)} name={chat.name} />
              </span>
              <HitText client={client} chat={chat} hit={hit} words={search.words} />
            </button>
          </li>
        );
      })}
      <li className="search-state muted small" role="status">
        {search.busy ? (
          "Searching…"
        ) : search.error ? (
          <>
            {search.error}
            <button className="link" onClick={onMore}>
              Try again
            </button>
          </>
        ) : search.next ? (
          <button className="link" onClick={onMore}>
            Show older results
          </button>
        ) : (
          endNote(search)
        )}
      </li>
    </>
  );
}
