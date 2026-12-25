// Bundled with the app, so looking an emoji up never leaves the browser.
import data from "emojibase-data/en/compact.json";
import emojibase from "emojibase-data/en/shortcodes/emojibase.json";
import github from "emojibase-data/en/shortcodes/github.json";

export interface Emoji {
  char: string;
  /** Its `:name:`s, most familiar first. */
  names: string[];
  label: string;
  group: number;
  /** Everything it can be found by. */
  words: string[];
}

/** An emoji and the name to show it under. */
export interface Match {
  emoji: Emoji;
  name: string;
}

export const GROUPS = [
  { id: 0, title: "Smileys", icon: "😀" },
  { id: 1, title: "People", icon: "👋" },
  { id: 3, title: "Animals & nature", icon: "🐻" },
  { id: 4, title: "Food & drink", icon: "🍔" },
  { id: 5, title: "Travel & places", icon: "🚗" },
  { id: 6, title: "Activities", icon: "⚽" },
  { id: 7, title: "Objects", icon: "💡" },
  { id: 8, title: "Symbols", icon: "❤️" },
  { id: 9, title: "Flags", icon: "🏁" },
];

/** Much-used emoji, most used first. They lead among matches that are otherwise as good as each other. */
export const COMMON = (
  "😂 ❤️ 🤣 👍 😭 🙏 😄 😊 😘 🥰 😍 🎉 😁 💕 🥺 😅 🔥 ☺️ 🤦 🤷 🙄 😆 🤗 😉 🎂 🤔 👏 🙂 😳 🥳 😎 👌 💜 😔 💪 ✨ 💖 👀 😋 😏 " +
  "😢 👉 💗 😩 💯 🌹 💞 🎈 💙 😃 😡 💐 😜 🙈 🤞 🤤 🙌 🤪 ❣️ 😀 💋 💀 👇 💔 😌 💓 🤩 🙃 😬 😱 😴 🤭 😐 🌞 😒 😇 🌸 😈 🎶 " +
  "✌️ 🎊 🥵 😞 💚 ☀️ 🖤 💰 😚 👑 🎁 💥 🙋 ☹️ 😑 🥴 👈 💩 ✅ 👋 👎 🤝 🫡 ⭐ 🚀 🐶 🐱 ☕ 🍕"
).split(" ");

const commonness = new Map(COMMON.map((char, i) => [char, i]));
const place = ({ emoji }: Match) => commonness.get(emoji.char) ?? COMMON.length;

const namesIn = (codes: Record<string, string | string[]>, hexcode: string) => [codes[hexcode] ?? []].flat();

export const EMOJI: Emoji[] = data
  // Without a group, or in group 2, are the pieces others are built from: skin tones and lone letters.
  .filter((e) => GROUPS.some((g) => g.id === e.group))
  .sort((a, b) => a.order! - b.order!)
  .map((e) => {
    const names = [...new Set([...namesIn(github, e.hexcode), ...namesIn(emojibase, e.hexcode)])];
    return {
      // Some carry a presentation selector they don't need, which other clients can trip over.
      char: e.unicode.replace(/(\p{Emoji_Presentation})\uFE0F/gu, "$1"),
      names,
      label: e.label,
      group: e.group!,
      words: [
        ...new Set([...names, ...(e.tags ?? []), e.label].flatMap((s) => s.toLowerCase().split(/[\s_:-]+/))),
      ].filter(Boolean),
    };
  });

// A name both lists use goes to the emoji that has it first.
const byName = new Map<string, Emoji>();
for (const first of [true, false])
  for (const emoji of EMOJI)
    for (const name of first ? emoji.names.slice(0, 1) : emoji.names)
      if (!byName.has(name)) byName.set(name, emoji);

/**
 * Best first: the exact name, an exact keyword, then the start of a name, of keywords, and the middle of
 * a name. Much-used emoji lead each of those.
 */
export function searchEmoji(query: string, limit = Infinity): Match[] {
  const q = query.toLowerCase().trim().replace(/^:|:$/g, "").replace(/\s+/g, "_");
  if (!q) return [];
  const terms = q.split("_").filter(Boolean);
  const exact = byName.get(q);
  const found: (Match & { rank: number })[] = [];
  for (const emoji of EMOJI) {
    let name: string | undefined;
    let rank = 0;
    const named = () => emoji.names.find((n) => n.includes(terms[0] ?? q)) ?? emoji.names[0]!;
    if (emoji === exact) name = q;
    else if (emoji.names.includes(q)) [name, rank] = [q, 1];
    // Two letters are more likely the start of a name than a keyword, like the "fi" of Wi-Fi or a country code.
    // One letter is no keyword at all, or the "t" of T-Rex would lead everything else under it.
    else if (q.length > 1 && emoji.words.includes(q))
      [name, rank] = [named(), q.length === 2 && !commonness.has(emoji.char) ? 3.5 : 2];
    // A long description that's only a second name, like :smiling_face_with_closed_eyes:, goes after the rest.
    else if ((name = emoji.names.find((n) => n.startsWith(q))))
      rank = name !== emoji.names[0] && name.split("_").length > 3 ? 3.2 : 3;
    else if (terms.length && terms.every((t) => emoji.words.some((w) => w.startsWith(t)))) [name, rank] = [named(), 4];
    else if (q.length > 2 && (name = emoji.names.find((n) => n.includes(q)))) rank = 5;
    if (name) found.push({ emoji, name, rank });
  }
  // The sort is stable, so the rest of a tie stays in Unicode's order.
  return found.sort((a, b) => a.rank - b.rank || place(a) - place(b)).slice(0, limit);
}

export const emojiNamed = (name: string): string | undefined => byName.get(name.toLowerCase())?.char;

/** Without U+FE0F, the invisible "draw this as an emoji" character, which some senders add and others don't. */
export const plain = (char: string) => char.replace(/\uFE0F/g, "");
const byChar = new Map(EMOJI.map((e) => [plain(e.char), e]));
/** The built-in emoji this is, give or take U+FE0F. */
export const builtInEmoji = (char: string): string | undefined => byChar.get(plain(char))?.char;

// Which emoji you reach for stays in this browser, and signing out clears it.
const RECENT = "tm-recent-emoji";
/** Two rows of the picker. */
const KEPT = 16;

function recentChars(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RECENT) ?? "[]");
    return Array.isArray(saved) ? saved.filter((c) => typeof c === "string") : [];
  } catch {
    return [];
  }
}

/** The emoji you used last, latest first. */
export function recentEmoji(): Match[] {
  const found = new Set(recentChars().flatMap((char) => byChar.get(plain(char)) ?? []));
  return [...found].slice(0, KEPT).map((emoji) => ({ emoji, name: emoji.names[0]! }));
}

/** Call when an emoji is used. Anything that isn't one of the built-in emoji is ignored. */
export function keepRecent(char: string) {
  const used = byChar.get(plain(char))?.char;
  if (!used) return;
  const all = [used, ...recentChars().filter((c) => c !== used)].slice(0, KEPT);
  try {
    localStorage.setItem(RECENT, JSON.stringify(all));
  } catch {
    /* no room: this is only a convenience */
  }
}

// A colon after a letter, number, colon or slash is a time, an address or code, not the start of a name.
const COLON = /(?<![\p{L}\p{N}_:/\\]):([\w+-]{2,})$/u;

/** The `:name` being typed at the cursor, if that's what is there. */
export function colonWord(text: string, caret: number): { start: number; query: string } | null {
  const match = COLON.exec(text.slice(0, caret));
  if (!match || /^[\w+-]/.test(text.slice(caret))) return null;
  const query = match[1]!;
  // Numbers alone are a time or a score, apart from the thumbs.
  if (!/[a-z]/i.test(query) && query !== "+1" && query !== "-1") return null;
  return { start: match.index, query };
}

// After a space, or at the very start, a colon on its own or with one letter can be the start of a name too.
// Not with a capital: :D and :P are faces, and a list popping up over the chat for each would be noise.
const OPENING = /(?<!\S):([a-z]?)$/;

/** A colon that a name has barely been started on, too little for `colonWord`. */
export function colonOpening(text: string, caret: number): { start: number; query: string } | null {
  const match = OPENING.exec(text.slice(0, caret));
  if (!match || /^[\w+-]/.test(text.slice(caret))) return null;
  return { start: match.index, query: match[1]! };
}

/**
 * Where an arrow key leads from cell `at`, in a grid of sections that each start a new row.
 * -1 is off the top.
 */
export function moveInGrid(sizes: number[], at: number, key: string, columns: number): number {
  const total = sizes.reduce((sum, n) => sum + n, 0);
  if (key === "ArrowLeft") return Math.max(0, at - 1);
  if (key === "ArrowRight") return Math.min(total - 1, at + 1);
  let section = 0;
  let start = 0;
  while (section < sizes.length - 1 && at >= start + sizes[section]!) start += sizes[section++]!;
  const size = sizes[section]!;
  const index = at - start;
  const column = index % columns;
  if (key === "ArrowDown") {
    // A short last row is still one down.
    if (index - column + columns < size) return start + Math.min(index + columns, size - 1);
    const next = sizes[section + 1];
    return next ? start + size + Math.min(column, next - 1) : at;
  }
  if (index >= columns) return at - columns;
  const before = sizes[section - 1];
  if (!before) return -1;
  return start - before + Math.min(before - 1 - ((before - 1) % columns) + column, before - 1);
}

/** Puts text into a box the way typing does, so that undo takes it back. Returns what the box then holds. */
export function replaceRange(el: HTMLTextAreaElement, from: number, to: number, value: string): string {
  el.focus();
  el.setSelectionRange(from, to);
  if (!document.execCommand?.("insertText", false, value)) el.setRangeText(value, from, to, "end");
  return el.value;
}
