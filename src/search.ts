// Message search through the homeserver, which can only read unencrypted messages.
import { SearchOrderBy, type MatrixClient } from "matrix-js-sdk";
import { stripReplyFallback } from "./content";

export interface Hit {
  roomId: string;
  eventId: string;
  sender: string;
  /** What the sender was called, if the server says. */
  senderName?: string;
  ts: number;
  text: string;
}

export interface Results {
  hits: Hit[];
  /** The words to mark in each message. */
  words: string[];
  /** Asks for the next, older page. Unset on the last one. */
  next?: string;
}

/** Results are other people's data, so no part of one can be assumed to be there. */
const object = (value: unknown): Record<string, any> =>
  value && typeof value === "object" ? (value as Record<string, any>) : {};

/** The messages in these rooms that match, newest first. */
export async function searchMessages(
  client: MatrixClient,
  rooms: string[],
  term: string,
  next?: string,
  signal?: AbortSignal,
): Promise<Results> {
  if (!rooms.length) return { hits: [], words: [] };
  const response = await client.search(
    {
      next_batch: next,
      body: {
        search_categories: {
          room_events: {
            search_term: term,
            keys: ["content.body"],
            order_by: SearchOrderBy.Recent,
            filter: { rooms, limit: 20, not_senders: client.getIgnoredUsers() },
            event_context: { before_limit: 0, after_limit: 0, include_profile: true },
          },
        },
      },
    },
    signal,
  );
  const found = response.search_categories.room_events;

  const hits = new Map<string, Hit>();
  for (const { result, context } of found.results ?? []) {
    const event = object(result);
    const content = object(event.content);
    const relation = object(content["m.relates_to"]);
    // An edit stands for the message it changed, and a message edited since shows its latest words.
    const isEdit = relation.rel_type === "m.replace";
    const later = object(object(object(event.unsigned)["m.relations"])["m.replace"]);
    const edit = isEdit ? content : later.sender === event.sender ? object(later.content) : {};
    let text = object(edit["m.new_content"]).body ?? content.body;
    const eventId = isEdit ? relation.event_id : event.event_id;
    if (event.type !== "m.room.message" || typeof text !== "string" || typeof eventId !== "string") continue;
    if (client.isUserIgnored(event.sender) || hits.has(eventId)) continue;
    if (relation["m.in_reply_to"]) text = stripReplyFallback(text);
    const name = object(object(context?.profile_info)[event.sender]).displayname;
    hits.set(eventId, {
      roomId: event.room_id,
      eventId,
      sender: event.sender,
      senderName: typeof name === "string" ? name : undefined,
      ts: Number(event.origin_server_ts) || 0,
      text,
    });
  }

  const words = found.highlights?.length ? found.highlights : term.split(/\s+/);
  return { hits: [...hits.values()], words, next: found.next_batch };
}

/** The part of a message around its first matching word, cut into pieces so the matches can be marked. */
export function excerpt(text: string, words: string[]): { text: string; hit: boolean }[] {
  const flat = text.replace(/\s+/g, " ").trim();
  const escaped = words.filter(Boolean).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // Only at the start of a word, since the server matches words and not parts of them.
  const pattern = escaped.length ? new RegExp(`(?<![\\p{L}\\p{N}])(${escaped.join("|")})`, "giu") : null;
  const first = pattern ? flat.search(pattern) : -1;
  const start = first > 60 ? first - 40 : 0;
  const end = start + 160;
  const cut = `${start ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
  return (pattern ? cut.split(pattern) : [cut])
    .map((part, i) => ({ text: part, hit: i % 2 === 1 }))
    .filter((part) => part.text);
}
