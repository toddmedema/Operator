// The whole text of a chat, for searching it here. It is downloaded and decrypted when a chat is
// first searched, and kept in memory only: nothing is written to disk, and a reload starts again.
import { MatrixEvent, Method, type IEvent, type MatrixClient } from "matrix-js-sdk";
import { contentOf, stripReplyFallback } from "./content";
import { fold } from "./search";

export interface Line {
  eventId: string;
  sender: string;
  ts: number;
  text: string;
}

/** A message, or a new wording of one, ready to be matched against. */
interface Wording extends Line {
  folded: string;
}

// Going back, the largest page a server usually gives. The first one, and catching up, take small
// ones, so that the newest matches show at once.
const PAGE = "1000";
const SMALL = "100";
const RETRY = 30_000;
// Decrypted together, which is much quicker than one at a time.
const BATCH = 100;
const FILTER = JSON.stringify({ types: ["m.room.message", "m.room.encrypted", "m.sticker", "m.room.redaction"] });

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class Transcript {
  private messages = new Map<string, Wording>();
  /** Message ID → the edits of it, by their own IDs. */
  private edits = new Map<string, Map<string, Wording>>();
  private removed = new Set<string>();
  /** Events that couldn't be decrypted, kept to be tried again. */
  private sealed = new Map<string, IEvent>();
  /** Every event read, which is how newer pages are known to have met what is here. */
  private known = new Set<string>();
  private token?: string;
  private retried = 0;
  private restores = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private matches?: { key: string; lines: Line[] };
  /** Whether everything back to the start has been read. */
  complete = false;
  /** When the earliest event read so far was sent. */
  oldest = 0;

  constructor(
    private client: MatrixClient,
    private roomId: string,
  ) {}

  /** How many messages can't be searched because they can't be decrypted. */
  get unreadable(): number {
    return this.sealed.size;
  }

  /**
   * Reads whatever is new, then carries on back to the start of the chat, for as long as `wanted`.
   * Calls take turns, and each picks up where the one before stopped. A new count of `restores`
   * means keys have arrived.
   */
  update(wanted: () => boolean, changed: () => void, restores = 0): Promise<void> {
    const run = async () => {
      if (!wanted()) return;
      if (this.known.size || this.complete) await this.readNewer(wanted, changed);
      await this.retry(wanted, changed, restores);
      while (!this.complete && wanted()) {
        const page = await this.page(this.token, this.token ? PAGE : SMALL);
        await this.read(page.events, changed);
        this.token = page.next;
        this.complete = !page.next;
        changed();
      }
    };
    const turn = this.queue.then(run, run);
    this.queue = turn;
    return turn;
  }

  /** The messages that contain every one of the folded `words`, newest first. */
  find(words: string[]): Line[] {
    const lines = this.matching(words);
    return lines.filter((line) => !this.client.isUserIgnored(line.sender));
  }

  private matching(words: string[]): Line[] {
    const key = words.join(" ");
    if (this.matches?.key === key) return this.matches.lines;
    const lines: Line[] = [];
    for (const message of this.messages.values()) {
      if (this.removed.has(message.eventId)) continue;
      // Only its own sender's edits count, and the latest of them that still stands.
      let now = message;
      let at = 0;
      for (const edit of this.edits.get(message.eventId)?.values() ?? []) {
        if (edit.sender !== message.sender || this.removed.has(edit.eventId) || edit.ts < at) continue;
        now = edit;
        at = edit.ts;
      }
      if (!words.every((word) => now.folded.includes(word))) continue;
      const { eventId, sender, ts } = message;
      lines.push({ eventId, sender, ts, text: now.text });
    }
    lines.sort((a, b) => b.ts - a.ts);
    this.matches = { key, lines };
    return lines;
  }

  /** A page of events, newest first, from `from` back, or from the latest. */
  private async page(from: string | undefined, limit: string): Promise<{ events: IEvent[]; next?: string }> {
    const path = `/rooms/${encodeURIComponent(this.roomId)}/messages`;
    const params = { dir: "b", limit, filter: FILTER, ...(from ? { from } : {}) };
    for (let tries = 0; ; tries++) {
      try {
        const res = await this.client.http.authedRequest<any>(Method.Get, path, params);
        return { events: res.chunk ?? [], next: res.end !== from ? res.end : undefined };
      } catch (e: any) {
        // A long chat is many requests, and a server may ask for a breather.
        if (e?.httpStatus !== 429 || tries >= 5) throw e;
        await pause(Math.min(e.data?.retry_after_ms ?? 2000, 30_000));
      }
    }
  }

  private async readNewer(wanted: () => boolean, changed: () => void) {
    const fresh: IEvent[] = [];
    for (let from: string | undefined; ; ) {
      const page = await this.page(from, SMALL);
      const met = page.events.findIndex((e) => this.known.has(e.event_id));
      fresh.push(...(met < 0 ? page.events : page.events.slice(0, met)));
      if (met >= 0 || !page.next) break;
      from = page.next;
      // Nothing is taken in until it joins up, or a gap would never be filled.
      if (!wanted()) return;
    }
    await this.read(fresh, changed);
  }

  private async retry(wanted: () => boolean, changed: () => void, restores: number) {
    // Keys may have arrived unannounced, but trying thousands again at every new message would be a waste.
    if (!this.sealed.size || !wanted() || (restores === this.restores && Date.now() - this.retried < RETRY)) return;
    this.retried = Date.now();
    this.restores = restores;
    await this.read([...this.sealed.values()], changed);
  }

  /** Takes in events, newest first, saying so after each batch. */
  private async read(events: IEvent[], changed: () => void) {
    for (let i = 0; i < events.length; i += BATCH) {
      // Decrypting thousands must not freeze typing.
      if (i) await pause(0);
      await Promise.all(events.slice(i, i + BATCH).map((data) => this.take(data)));
      this.matches = undefined;
      changed();
    }
  }

  private async take(data: IEvent) {
    const id = data.event_id;
    if (typeof id !== "string") return;
    this.known.add(id);
    const ts = Number(data.origin_server_ts) || 0;
    if (ts && (!this.oldest || ts < this.oldest)) this.oldest = ts;
    const event = new MatrixEvent({ ...data, room_id: this.roomId });
    if (event.isRedacted()) {
      this.removed.add(id);
      this.sealed.delete(id);
      return;
    }
    if (event.getType() === "m.room.redaction") {
      const target = (data as any).redacts ?? (data.content as any)?.redacts;
      if (typeof target !== "string") return;
      this.removed.add(target);
      this.sealed.delete(target);
      return;
    }
    if (this.removed.has(id)) return;
    await this.client.decryptEventIfNeeded(event);
    if (event.isDecryptionFailure() || event.getType() === "m.room.encrypted") {
      this.sealed.set(id, data);
      return;
    }
    this.sealed.delete(id);
    if (event.getType() !== "m.room.message" && event.getType() !== "m.sticker") return;

    const content = contentOf(event);
    const relation = event.getRelation();
    const edited = relation?.rel_type === "m.replace" ? relation.event_id : undefined;
    let text: unknown = edited ? content["m.new_content"]?.body : content.body;
    if (typeof text !== "string") return;
    const answers = event.getWireContent()["m.relates_to"]?.["m.in_reply_to"] ?? content["m.relates_to"]?.["m.in_reply_to"];
    if (answers) text = stripReplyFallback(text as string);
    const wording: Wording = {
      eventId: id,
      sender: String(data.sender),
      ts,
      text: text as string,
      folded: fold(text as string),
    };
    if (!edited) return void this.messages.set(id, wording);
    const all = this.edits.get(edited) ?? new Map<string, Wording>();
    this.edits.set(edited, all.set(id, wording));
  }
}

const kept = new WeakMap<MatrixClient, Map<string, Transcript>>();

/** The one transcript of a chat, kept for as long as the client is. */
export function transcriptOf(client: MatrixClient, roomId: string): Transcript {
  let rooms = kept.get(client);
  if (!rooms) kept.set(client, (rooms = new Map()));
  let transcript = rooms.get(roomId);
  if (!transcript) rooms.set(roomId, (transcript = new Transcript(client, roomId)));
  return transcript;
}
