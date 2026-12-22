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

/** Lower case, without accents or curly quotes, so that typing needn't be exact. */
export const fold = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .toLowerCase()
    .replace(/ς/g, "σ");

/** Where the words are in the text, as [start, end] pairs, in order and not overlapping. */
function ranges(text: string, words: string[], anywhere: boolean): [number, number][] {
  // Folding can change lengths, so remember which character of the text each folded one came from.
  let folded = "";
  const from: number[] = [];
  let i = 0;
  for (const char of text) {
    const small = fold(char);
    for (let k = 0; k < small.length; k++) from.push(i);
    folded += small;
    i += char.length;
  }

  const found: [number, number][] = [];
  for (const word of words.map(fold).filter(Boolean)) {
    for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + word.length)) {
      if (!anywhere && /[\p{L}\p{N}]$/u.test(folded.slice(0, at))) continue;
      const last = from[at + word.length - 1];
      let end = last + String.fromCodePoint(text.codePointAt(last)!).length;
      // An accent written as a character of its own belongs to the letter before it.
      while (end < text.length && !fold(text[end])) end++;
      found.push([from[at], end]);
    }
  }
  found.sort((a, b) => a[0] - b[0]);
  return found.reduce<[number, number][]>((all, [start, end]) => {
    const prev = all.at(-1);
    if (prev && start <= prev[1]) prev[1] = Math.max(prev[1], end);
    else all.push([start, end]);
    return all;
  }, []);
}

/**
 * The part of a message around its first matching word, cut into pieces so the matches can be marked.
 * The server only matches from the start of a word. `anywhere` marks parts of words too.
 */
export function excerpt(text: string, words: string[], anywhere = false): { text: string; hit: boolean }[] {
  const flat = text.replace(/\s+/g, " ").trim();
  const marks = ranges(flat, words, anywhere);
  const first = marks[0]?.[0] ?? 0;
  const start = first > 60 ? first - 40 : 0;
  const end = Math.min(start + 160, flat.length);

  const parts: { text: string; hit: boolean }[] = [];
  let at = start;
  for (const [from, to] of marks) {
    if (to <= at || from >= end) continue;
    parts.push({ text: flat.slice(at, Math.max(from, at)), hit: false });
    parts.push({ text: flat.slice(Math.max(from, at), Math.min(to, end)), hit: true });
    at = Math.min(to, end);
  }
  parts.push({ text: flat.slice(at, end), hit: false });
  if (start) parts.unshift({ text: "…", hit: false });
  if (end < flat.length) parts.push({ text: "…", hit: false });
  // Neighbouring plain pieces read as one.
  return parts
    .filter((part) => part.text)
    .reduce<typeof parts>((all, part) => {
      const prev = all.at(-1);
      if (prev && !prev.hit && !part.hit) prev.text += part.text;
      else all.push(part);
      return all;
    }, []);
}
