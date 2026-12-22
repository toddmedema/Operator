import { useEffect, useState, useSyncExternalStore } from "react";
import type { MatrixClient, Room } from "matrix-js-sdk";
import { when, type Chat } from "../chats";
import { keyRestores } from "../matrix";
import { excerpt, fold } from "../search";
import { transcriptOf, type Line, type Transcript } from "../transcript";
import { Unencrypted } from "./Search";

const reason = (e: any): string => e?.data?.error ?? e?.message ?? "Try again in a moment.";

/**
 * Reads the history of these chats while `active`, and redraws as it arrives. Returns what went
 * wrong with any of them, and a way to have another go.
 */
export function useTranscripts(client: MatrixClient, rooms: Room[], active: boolean) {
  const [, setRead] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [tries, setTries] = useState(0);
  const restores = useSyncExternalStore(keyRestores.subscribe, keyRestores.count);
  const ids = rooms.map((r) => r.roomId).join(" ");
  // A new message in one of them is a reason to read again.
  const latest = rooms.map((r) => r.getLiveTimeline().getEvents().at(-1)?.getId()).join(" ");

  useEffect(() => {
    if (!active) return;
    let alive = true;
    let due: number | undefined;
    // Matches stream in faster than the list is worth redrawing.
    const redraw = () => {
      if (!alive) return;
      due ??= window.setTimeout(() => {
        due = undefined;
        setRead((n) => n + 1);
      }, 150);
    };
    setErrors({});
    for (const room of rooms) {
      // So that senders have names. Not worth failing the search over.
      room.loadMembersIfNeeded?.().then(redraw, () => {});
      transcriptOf(client, room.roomId)
        .update(() => alive, redraw, restores)
        .then(redraw, (e) => {
          if (alive) setErrors((now) => ({ ...now, [room.roomId]: reason(e) }));
        });
    }
    return () => {
      alive = false;
      window.clearTimeout(due);
    };
  }, [client, ids, latest, active, tries, restores]);

  return { errors, retry: () => setTries((n) => n + 1) };
}

/** How far the search of these chats has got, or what came of it. */
export function progress(transcripts: Transcript[], matches: number): string {
  const reading = transcripts.filter((t) => !t.complete);
  if (reading.length) {
    // Everything sent since this has been searched, in every one of them.
    const oldest = Math.max(...reading.map((t) => t.oldest));
    const back = oldest
      ? ` back to ${new Date(oldest).toLocaleDateString([], { month: "short", year: "numeric" })}`
      : "";
    return `Searching…${back}`;
  }
  if (transcripts.some((t) => t.behind)) return "Checking for new messages…";
  const two = transcripts.length > 1;
  const done = matches
    ? `Searched ${two ? "both chats" : "the whole chat"}.`
    : `No matches in ${two ? "either chat" : "the whole chat"}.`;
  const unreadable = transcripts.reduce((sum, t) => sum + t.unreadable, 0);
  if (!unreadable) return done;
  return `${done} ${unreadable} ${unreadable === 1 ? "message" : "messages"} couldn’t be decrypted.`;
}

interface Props {
  client: MatrixClient;
  chat: Chat;
  /** What was typed. */
  term: string;
  /** How many to show before being asked for more. */
  first: number;
  error?: string;
  /** The result being shown, if one is. */
  open: string | null;
  onOpen: (line: Line) => void;
  onRetry: () => void;
}

const MORE = 50;

/** The messages of one open chat that match, as rows of the chat list. */
export function ChatMatches({ client, chat, term, first, error, open, onOpen, onRetry }: Props) {
  const [extra, setExtra] = useState(0);
  useEffect(() => setExtra(0), [term]);
  const transcript = transcriptOf(client, chat.id);
  const words = fold(term).split(/\s+/).filter(Boolean);
  const lines = transcript.find(words);
  const shown = lines.slice(0, first + extra);
  const me = client.getSafeUserId();

  return (
    <>
      <li className="section">
        In {chat.name}
        {lines.length > 0 && ` · ${lines.length} ${lines.length === 1 ? "match" : "matches"}`}
      </li>
      {shown.map((line) => {
        const who = line.sender === me ? "You" : (chat.room.getMember(line.sender)?.name ?? line.sender);
        return (
          <li key={line.eventId} className={open === line.eventId ? "on" : ""}>
            <button className="chat match" onClick={() => onOpen(line)}>
              <span className="chat-text">
                <span className="row">
                  <span className="name">{who}</span>
                  <span className="time">{when(line.ts)}</span>
                </span>
                <span className="excerpt">
                  {line.plain && chat.room.hasEncryptionStateEvent() && (
                    <>
                      <Unencrypted />{" "}
                    </>
                  )}
                  {excerpt(line.text, words, true).map((part, i) =>
                    part.hit ? <mark key={i}>{part.text}</mark> : part.text,
                  )}
                </span>
              </span>
            </button>
          </li>
        );
      })}
      {lines.length > shown.length && (
        <li className="search-state">
          <button className="link small" onClick={() => setExtra(extra + MORE)}>
            Show more
          </button>
        </li>
      )}
      <li className="search-state muted small" role="status">
        {error ? (
          <>
            Couldn’t search the whole chat: {error}
            <button className="link" onClick={onRetry}>
              Try again
            </button>
          </>
        ) : (
          progress([transcript], lines.length)
        )}
      </li>
    </>
  );
}
