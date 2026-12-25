// The `in:` part of a search, which narrows it to the chats named, as Gmail's does to a folder.
import type { Chat } from "./chats";
import { fold } from "./search";

// `in:` at the start of a word, then a name, quoted if it has spaces. The closing quote may be still to
// come, and so may the name, at the very end.
const IN = /(?<=^|\s)in:(?:"([^"]*)"?|([^\s"]+)|$)/gi;

// Some keyboards curl quotes. Neither change of character moves anything along.
const straight = (query: string) => query.replace(/[\u201c\u201d]/g, '"');

// What two ways of writing a name have in common.
const key = (name: string) => fold(name).replace(/"/g, "").replace(/\s+/g, " ").trim();

/** A name with where the chat is from, its server or else its network, to tell two of the same name apart. */
const withSource = (chat: Chat, name: string) => `${name} (${chat.server ?? chat.network ?? "Matrix"})`;

/** The names a query asks to search in, and what is left of it to search for. */
export function parseQuery(query: string): { text: string; names: string[] } {
  const flat = straight(query);
  const names: string[] = [];
  const rest = flat.replace(IN, (_, quoted?: string, bare?: string) => {
    const name = (quoted ?? bare ?? "").trim();
    if (name) names.push(name);
    return "";
  });
  return { text: rest === flat ? query.trim() : rest.replace(/\s+/g, " ").trim(), names };
}

/**
 * The chats those names mean: the ones called exactly that, or else any with it in their name. Also the
 * names that mean no chat at all.
 */
export function chatsIn(chats: Chat[], names: string[]): { chats: Chat[]; unknown: string[] } {
  const searchable = chats.filter((c) => !c.failed);
  const found = new Set<Chat>();
  const unknown: string[] = [];
  for (const name of names) {
    const wanted = key(name);
    const namesOf = (c: Chat) => [c.name, c.originalName];
    let meant = searchable.filter((c) =>
      namesOf(c).some((n) => key(n) === wanted || key(withSource(c, n)) === wanted),
    );
    if (!meant.length) meant = searchable.filter((c) => namesOf(c).some((n) => key(n).includes(wanted)));
    if (!meant.length) unknown.push(name);
    meant.forEach((c) => found.add(c));
  }
  return { chats: searchable.filter((c) => found.has(c)), unknown };
}

export interface InToken {
  start: number;
  end: number;
  /** What there is of the name. */
  typed: string;
}

/** The `in:` whose name the cursor is in, if it is in one. */
export function inToken(query: string, caret: number): InToken | null {
  for (const match of straight(query).matchAll(IN)) {
    const start = match.index;
    const end = start + match[0].length;
    // Past a closing quote, the name is finished.
    const closed = match[0].length > 4 && match[0].endsWith('"');
    if (caret >= start + 3 && (closed ? caret < end : caret <= end))
      return { start, end, typed: match[1] ?? match[2] ?? "" };
  }
  return null;
}

/** How to write a chat after `in:`, so that it means this one. */
export function inLabel(chat: Chat, chats: Chat[]): string {
  const twin = chats.some((c) => c.id !== chat.id && key(c.name) === key(chat.name));
  return (twin ? withSource(chat, chat.name) : chat.name).replace(/"/g, "");
}

/** The query with the name at `token` written out in full, and where the cursor belongs after it. */
export function completeIn(query: string, token: InToken, name: string): { value: string; caret: number } {
  const head = `${query.slice(0, token.start)}in:${/\s/.test(name) ? `"${name}"` : name} `;
  return { value: head + query.slice(token.end).trimStart(), caret: head.length };
}

/** The chats to offer for a half-typed name: the likeliest first, archived after the rest. */
export function suggestChats(chats: Chat[], typed: string, limit = 8): Chat[] {
  const q = key(typed);
  const tests = [(n: string) => n.startsWith(` ${q}`), (n: string) => n.includes(` ${q}`), (n: string) => n.includes(q)];
  return chats
    .filter((c) => !c.failed)
    .map((chat) => {
      const names = [chat.name, chat.originalName];
      if (q.includes("(")) names.push(withSource(chat, chat.name));
      const spaced = names.map((n) => ` ${key(n)}`);
      return { chat, rank: tests.findIndex((test) => spaced.some(test)) };
    })
    .filter(({ rank }) => rank >= 0)
    // Sorting keeps the list's own order, pinned then newest, among equals.
    .sort((a, b) => a.rank - b.rank || Number(a.chat.archived) - Number(b.chat.archived))
    .slice(0, limit)
    .map(({ chat }) => chat);
}
