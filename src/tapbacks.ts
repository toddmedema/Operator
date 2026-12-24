// An iPhone sends a reaction to anyone outside iMessage as a text, such as Liked “See you”, and Google
// Voice passes it on as it is. Here such a text is drawn as a reaction on the message it quotes. Only
// what is drawn changes: nothing is sent or deleted.
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { contentOf, plainBody } from "./content";
import { plain } from "./emoji";

// The emoji, and the words for giving it and for taking it back.
const NAMED = [
  ["👍", "Liked", "a like"],
  ["❤️", "Loved", "a heart"],
  ["👎", "Disliked", "a dislike"],
  ["😂", "Laughed at", "a laugh"],
  ["‼️", "Emphasized", "an exclamation"],
  ["❓", "Questioned", "a question mark"],
] as const;

/** What a reaction to something without words names it, and the kinds of message that are one. */
const ATTACHMENTS: Record<string, string[]> = {
  "an image": ["m.image", "m.sticker"],
  "a movie": ["m.video"],
  "an audio message": ["m.audio"],
  "an attachment": ["m.image", "m.video", "m.audio", "m.file"],
};

export interface Tapback {
  emoji: string;
  /** Set if it takes the reaction back. */
  removed: boolean;
  /** The words it quotes. */
  quote?: string;
  /** Or what it names instead, when there are none to quote. */
  attachment?: string;
}

const WHAT = `(?:“([\\s\\S]+)”|(${Object.keys(ATTACHMENTS).join("|")}))$`;
const GIVEN = new RegExp(`^(?:(${NAMED.map((n) => n[1]).join("|")})|Reacted (\\S+) to) ${WHAT}`);
const TAKEN = new RegExp(`^Removed (?:(${NAMED.map((n) => n[2]).join("|")})|(\\S+)) from ${WHAT}`);

// Whatever stands where the emoji goes must be one, not a word.
const isEmoji = (s: string) =>
  s.length <= 16 && /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u.test(s) && !/\p{L}/u.test(s);

export function parseTapback(body: string): Tapback | null {
  const text = body.trim();
  for (const removed of [false, true]) {
    const match = (removed ? TAKEN : GIVEN).exec(text);
    if (!match) continue;
    const [, words, other, quote, attachment] = match;
    const emoji = words ? NAMED.find((n) => n[removed ? 2 : 1] === words)![0] : isEmoji(other) ? other : null;
    return emoji ? { emoji, removed, quote, attachment } : null;
  }
  return null;
}

/** Whether a bridge says this is a Google Voice chat, which is where reactions arrive as texts. */
export function isGoogleVoice(room: Room): boolean {
  const state = room.getLiveTimeline?.().getState?.("f" as any);
  return ["m.bridge", "uk.half-shot.bridge"].some((type) =>
    state?.getStateEvents(type)?.some((event) => {
      const protocol = event.getContent().protocol;
      return protocol?.id === "gvoice" || protocol?.displayname === "Google Voice";
    }),
  );
}

/** The reaction a message stands for, if it's a text that is one. */
export function tapbackOf(event: MatrixEvent): Tapback | null {
  const content = contentOf(event);
  if (event.getType() !== "m.room.message" || content.msgtype !== "m.text" || typeof content.body !== "string")
    return null;
  // A reply is someone's own words, whatever they look like.
  if (content["m.relates_to"]?.["m.in_reply_to"] || event.getWireContent()["m.relates_to"]?.["m.in_reply_to"])
    return null;
  return parseTapback(content.body);
}

/** How the chat list words a text that gives a reaction. */
export function tapbackPreview(event: MatrixEvent): string | null {
  const tapback = tapbackOf(event);
  if (!tapback || tapback.removed) return null;
  return `${tapback.emoji} ${tapback.quote === undefined ? tapback.attachment : `“${tapback.quote}”`}`;
}

export const tidy = (text: string) => text.replace(/\s+/g, " ").trim();

/** A long quote may be cut short with "…", leaving its start to go by, if that's enough to tell. */
export function cutStart(quote: string): string | null {
  const whole = tidy(quote);
  const start = whole.slice(0, -1).trimEnd();
  return whole.endsWith("…") && start.length >= 20 ? start : null;
}

/** What a message says now and, if it was edited, what it first said, which is what was sent on. */
function wordsOf(event: MatrixEvent): string[] {
  if (event.getType() !== "m.room.message" || event.isDecryptionFailure()) return [];
  const first = event.replacingEventId() ? event.getOriginalContent?.()?.body : undefined;
  return [plainBody(event), first].filter((t) => typeof t === "string" && !!t).map(tidy);
}

/** The message a reaction is to, of those before it, oldest first. */
function targetOf({ quote, attachment }: Tapback, sender: string, before: MatrixEvent[]): MatrixEvent | undefined {
  const latest = (test: (event: MatrixEvent) => boolean) => {
    for (let i = before.length - 1; i >= 0; i--) if (test(before[i])) return before[i];
    return undefined;
  };
  if (quote === undefined) {
    // Nothing says which one, so it's taken to be the latest that the reactor didn't send.
    const kinds = ATTACHMENTS[attachment!];
    const kind = (e: MatrixEvent) => (e.getType() === "m.sticker" ? "m.image" : String(contentOf(e).msgtype));
    return latest((e) => e.getSender() !== sender && kinds.includes(kind(e)));
  }
  const whole = tidy(quote);
  const start = cutStart(quote);
  return (
    latest((e) => wordsOf(e).includes(whole)) ??
    (start === null ? undefined : latest((e) => wordsOf(e).some((words) => words.startsWith(start))))
  );
}

export interface Folded {
  /** The messages to draw: all but the texts that are drawn as reactions. */
  shown: MatrixEvent[];
  /** By message ID, who has reacted to it by text, and with what. */
  reactions: Map<string, Map<string, string>>;
}

/**
 * Turns the texts that `may` be folded away into reactions, in messages given oldest first. One that
 * quotes nothing here stays a message.
 */
export function foldTapbacks(events: MatrixEvent[], may: (event: MatrixEvent) => boolean): Folded {
  const shown: MatrixEvent[] = [];
  const reactions = new Map<string, Map<string, string>>();
  for (const event of events) {
    const tapback = may(event) ? tapbackOf(event) : null;
    const sender = event.getSender()!;
    const target = tapback && targetOf(tapback, sender, shown);
    if (!target) {
      shown.push(event);
      continue;
    }
    // Each person has one reaction on a message, and a new one takes its place.
    const by = reactions.get(target.getId()!) ?? new Map<string, string>();
    if (!tapback.removed) by.set(sender, tapback.emoji);
    else if (plain(by.get(sender) ?? "") === plain(tapback.emoji)) by.delete(sender);
    reactions.set(target.getId()!, by);
  }
  return { shown, reactions };
}
