import { useEffect, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { when, type Chat } from "../chats";
import { ChatName } from "./ChatText";
import { myIds, wroteAs } from "../own";
import { excerpt, fold } from "../search";
import { transcriptOf, type Line, type Transcript } from "../transcript";
import { undecrypted, Unencrypted, useMembers } from "./Search";

/** How far the search of this chat has got, or what came of it. */
function progress(transcript: Transcript, matches: number): string {
  if (!transcript.complete) {
    // Everything sent since this has been searched.
    const back = transcript.oldest
      ? ` back to ${new Date(transcript.oldest).toLocaleDateString([], { month: "short", year: "numeric" })}`
      : "";
    return `Searching…${back}`;
  }
  if (transcript.behind) return "Checking for new messages…";
  return (matches ? "Searched the whole chat." : "No matches in the whole chat.") + undecrypted(transcript.unreadable);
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
  /** The result the search box's arrows are on. */
  cursor: string | null;
  onOpen: (line: Line) => void;
  onRetry: () => void;
}

const MORE = 50;

/** The messages of one open chat that match, as rows of the chat list. */
export function ChatMatches({ client, chat, term, first, error, open, cursor, onOpen, onRetry }: Props) {
  const [extra, setExtra] = useState(0);
  useEffect(() => setExtra(0), [term]);
  useMembers(chat.room);
  const transcript = transcriptOf(client, chat.id);
  const words = fold(term).split(/\s+/).filter(Boolean);
  const lines = transcript.find(words);
  const shown = lines.slice(0, first + extra);
  const mine = myIds(client);

  return (
    <>
      <li className="section">
        In <ChatName chat={chat} />
        {lines.length > 0 && ` · ${lines.length} ${lines.length === 1 ? "match" : "matches"}`}
      </li>
      {shown.map((line) => {
        const yours = wroteAs(chat.room, line.sender, !!line.notice, mine);
        const who = yours ? "You" : (chat.room.getMember(line.sender)?.name ?? line.sender);
        return (
          <li key={line.eventId} className={`${open === line.eventId ? "on" : ""} ${cursor === line.eventId ? "cursor" : ""}`}>
            <button className="chat match" data-room={chat.id} data-hit={line.eventId} onClick={() => onOpen(line)}>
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
                  {excerpt(line.text, words).map((part, i) =>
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
          progress(transcript, lines.length)
        )}
      </li>
    </>
  );
}
