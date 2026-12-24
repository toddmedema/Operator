// The whole text of chats, for searching them here. A chat's is downloaded and decrypted when it is
// first searched, and saved encrypted, so that later only what is new has to be fetched.
import {
  ClientEvent,
  EventStatus,
  MatrixEvent,
  Method,
  RoomEvent,
  type IEvent,
  type MatrixClient,
  type Room,
} from "matrix-js-sdk";
import { bridgeSupport } from "./bridges";
import { contentOf, stripReplyFallback } from "./content";
import { patiently } from "./history";
import { dropHistory, readHistory, savedRooms, writeHistory, type Entry } from "./saved";
import { myIds, wroteAs } from "./own";
import { fold } from "./search";
import { cutStart, parseTapback, tidy } from "./tapbacks";

export interface Line {
  eventId: string;
  sender: string;
  ts: number;
  text: string;
  /** Set if these words were sent without encryption. */
  plain?: boolean;
  /** Set if it's a notice, which is how a bridge speaks for itself. */
  notice?: boolean;
}

/** A message as it is saved. Only a notice is marked, so the rest keep their shape. */
const messageEntry = (
  id: string,
  sender: string,
  ts: number,
  text: string,
  target: string | null,
  plain: number,
  notice?: boolean,
): Entry => (notice ? [id, sender, ts, text, target, plain, 1] : [id, sender, ts, text, target, plain]);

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
// Past this many saved pieces, one is quicker to read back.
const PIECES = 100;
// How many chats are read at once: enough to get on with it, without crowding out sync and sending.
const AT_ONCE = 3;
const TYPES = ["m.room.message", "m.room.encrypted", "m.sticker", "m.room.redaction"];
const FILTER = JSON.stringify({ types: TYPES });

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What to say of something that went wrong. */
export const reason = (e: any): string => e?.data?.error ?? e?.message ?? "Try again in a moment.";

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
  /** What has been read since the last save. */
  private unsaved: Entry[] = [];
  /** The number of the next saved piece, and whether it must replace all of those before it. */
  private next = 0;
  private rewrite = false;
  private saved: string;
  private loaded = false;
  /** Whether the place to carry on from came off the disk, where it may have gone stale. */
  private resumed = false;
  /** Set once the chat has been left, after which nothing of it is saved. */
  private left = false;
  private retried = 0;
  private restores = 0;
  /** The chat's last event when newer pages were last read, until which there's nothing to ask for. */
  private checked?: string;
  private queue: Promise<unknown> = Promise.resolve();
  private matches?: { key: string; lines: Line[] };
  /** Whether everything back to the start has been read. */
  complete = false;
  /** When the earliest event read so far was sent. */
  oldest = 0;
  /** Set while what came off the disk has yet to be brought up to date. */
  behind = false;

  constructor(
    private client: MatrixClient,
    private roomId: string,
  ) {
    this.saved = this.place();
  }

  /** How many messages can't be searched because they can't be decrypted. */
  get unreadable(): number {
    return this.sealed.size;
  }

  /**
   * Reads whatever is new, then carries on back towards the start of the chat by up to `pages`, for as
   * long as `wanted`. Calls take turns, and each picks up where the one before stopped. A new count of
   * `restores` means keys have arrived. Without `check`, it only carries on back.
   */
  update(wanted: () => boolean, changed: () => void, restores = 0, pages = Infinity, check = true): Promise<void> {
    return this.inTurn(async () => {
      if (!wanted()) return;
      if (await this.load()) changed();
      if (check) {
        if (this.current()) this.behind = false;
        else if (this.known.size || this.complete) {
          const last = this.live().at(-1)?.getId();
          if (await this.readNewer(wanted, changed)) this.checked = last;
        }
        await this.retry(wanted, changed, restores);
      }
      await this.save();
      for (let n = 0; n < pages && !this.complete && wanted(); n++) {
        let page;
        try {
          page = await this.page(this.token, this.token ? PAGE : SMALL);
        } catch (e: any) {
          if (e?.httpStatus !== 400 || !this.resumed) throw e;
          // The server no longer knows the saved place, so start over.
          await this.startOver();
          continue;
        }
        this.resumed = false;
        await this.read(page.events, changed);
        this.token = page.next;
        this.complete = !page.next;
        await this.save();
        changed();
      }
    });
  }

  /** Takes out a deleted message, from the disk too. */
  remove(id: string): Promise<void> {
    return this.inTurn(async () => {
      await this.load();
      this.drop(id);
      await this.save();
    });
  }

  /** The chat has been left: what was saved of it goes. */
  forget(): Promise<void> {
    this.left = true;
    return this.inTurn(() => dropHistory(this.roomId));
  }

  /** The messages that contain every one of the folded `words`, newest first. */
  find(words: string[]): Line[] {
    // Asked once for each sender, of what could be many thousands of messages.
    const ignored = new Map<string, boolean>();
    return this.matching(words).filter(({ sender }) => {
      if (!ignored.has(sender)) ignored.set(sender, this.client.isUserIgnored(sender));
      return !ignored.get(sender);
    });
  }

  /** What sync has of the chat lately. */
  private live(): MatrixEvent[] {
    return this.client.getRoom?.(this.roomId)?.getLiveTimeline?.().getEvents() ?? [];
  }

  /** Whether the newest message sync knows of has been read, leaving nothing newer to ask for. */
  private current(): boolean {
    const events = this.live();
    if (this.checked && events.at(-1)?.getId() === this.checked) return true;
    for (let i = events.length - 1; i >= 0; i--) {
      if (TYPES.includes(events[i].getWireType?.())) return this.known.has(events[i].getId()!);
    }
    return false;
  }

  private matching(words: string[]): Line[] {
    const key = words.join(" ");
    if (this.matches?.key === key) return this.matches.lines;
    const lines: Line[] = [];
    for (const message of this.messages.values()) {
      // Only its own sender's edits count, and the latest of them.
      let now = message;
      let at = 0;
      for (const edit of this.edits.get(message.eventId)?.values() ?? []) {
        if (edit.sender !== message.sender || edit.ts < at) continue;
        now = edit;
        at = edit.ts;
      }
      if (!words.every((word) => now.folded.includes(word))) continue;
      const { eventId, sender, ts } = message;
      lines.push({ eventId, sender, ts, text: now.text, plain: now.plain, notice: message.notice });
    }
    lines.sort((a, b) => b.ts - a.ts);
    this.matches = { key, lines: this.withoutTapbacks(lines) };
    return this.matches.lines;
  }

  /**
   * Leaves out the texts that are drawn as reactions, which would only repeat what they quote. One
   * stays if you wrote it, if it was sent without encryption in an encrypted chat, or if what it quotes
   * hasn't been read.
   */
  private withoutTapbacks(lines: Line[]): Line[] {
    const room = this.client.getRoom?.(this.roomId);
    if (!room || !bridgeSupport(room).reactionTexts) return lines;
    const mine = myIds(this.client);
    const encrypted = room.hasEncryptionStateEvent();
    // When each thing was first said, gathered only if something here quotes.
    let said: Map<string, number> | undefined;
    return lines.filter((line) => {
      if ((encrypted && line.plain) || wroteAs(room, line.sender, !!line.notice, mine)) return true;
      const quote = parseTapback(line.text)?.quote;
      if (quote === undefined) return true;
      if (!said) {
        said = new Map();
        for (const { text, ts } of this.messages.values()) {
          const words = tidy(text);
          if (!(said.get(words)! <= ts)) said.set(words, ts);
        }
      }
      if (said.get(tidy(quote))! <= line.ts) return false;
      const start = cutStart(quote);
      return !(start && [...said].some(([words, ts]) => ts <= line.ts && words.startsWith(start)));
    });
  }

  private inTurn(run: () => Promise<void>): Promise<void> {
    const turn = this.queue.then(run, run);
    this.queue = turn;
    return turn;
  }

  /** Reads back what was saved, the first time. Says whether there was anything. */
  private async load(): Promise<boolean> {
    if (this.loaded) return false;
    let found = false;
    try {
      let pieces = await readHistory(this.roomId);
      // Saved without saying which words were sent unencrypted: read again, or their warning is lost.
      if (pieces.some((p) => p.entries.some((e) => Array.isArray(e) && typeof e[3] === "string" && e.length < 6))) {
        await dropHistory(this.roomId);
        pieces = [];
      }
      for (const piece of pieces) {
        for (const entry of piece.entries) this.apply(entry);
        this.token = piece.token;
        this.complete = piece.complete;
        this.oldest = piece.oldest;
      }
      this.next = pieces.length;
      this.resumed = !!this.token;
      this.rewrite ||= pieces.length > PIECES;
      this.saved = this.place();
      this.matches = undefined;
      found = this.behind = pieces.length > 0;
    } catch (e) {
      console.warn("Saved history is unavailable", e);
    }
    this.loaded = true;
    return found;
  }

  private place(): string {
    return JSON.stringify([this.token, this.complete]);
  }

  /** Saves what is new. What fails to save is kept for next time, so there are never holes on disk. */
  private async save() {
    if (this.left || (!this.unsaved.length && !this.rewrite && this.place() === this.saved)) return;
    const count = this.unsaved.length;
    const entries = this.rewrite ? this.everything() : this.unsaved.slice(0, count);
    const place = this.place();
    const { token, complete, oldest } = this;
    // Piece 0 takes the place of everything saved before.
    const n = this.rewrite ? 0 : this.next;
    try {
      await writeHistory(this.roomId, n, { entries, token, complete, oldest });
      this.next = n + 1;
      this.unsaved.splice(0, count);
      this.rewrite = false;
      this.saved = place;
    } catch (e) {
      console.warn("Searched history wasn’t saved", e);
    }
  }

  /** All that is held, as it would have been saved in one go. */
  private everything(): Entry[] {
    const entries: Entry[] = [];
    const written = new Set<string>();
    for (const { eventId, sender, ts, text, plain, notice } of this.messages.values()) {
      entries.push(messageEntry(eventId, sender, ts, text, null, plain ? 1 : 0, notice));
      written.add(eventId);
    }
    for (const [target, edits] of this.edits) {
      for (const { eventId, sender, ts, text, plain } of edits.values()) {
        entries.push(messageEntry(eventId, sender, ts, text, target, plain ? 1 : 0, false));
        written.add(eventId);
      }
    }
    for (const [id, data] of this.sealed) {
      entries.push(data);
      written.add(id);
    }
    for (const id of this.known) if (!written.has(id)) entries.push([id]);
    return entries;
  }

  private async startOver() {
    await dropHistory(this.roomId);
    for (const held of [this.messages, this.edits, this.removed, this.sealed, this.known]) held.clear();
    this.unsaved = [];
    this.token = this.matches = this.checked = undefined;
    this.complete = this.resumed = this.behind = false;
    this.oldest = 0;
    this.saved = this.place();
  }

  /** Takes in one entry, whether just read or read off the disk, and gives back what to save of it. */
  private apply(entry: Entry): Entry {
    if (!Array.isArray(entry)) {
      const id = entry.event_id;
      this.known.add(id);
      if (this.removed.has(id)) return [id];
      this.sealed.set(id, entry);
      return entry;
    }
    const [id, sender, ts = 0, text, target, plain, notice] = entry;
    this.known.add(id);
    this.sealed.delete(id);
    if (sender === null) this.drop(target!);
    if (!sender || text === undefined) return entry;
    // The words of something deleted must not reach the disk.
    if (this.removed.has(id) || (target && this.removed.has(target))) return [id];
    const wording: Wording = { eventId: id, sender, ts, text, folded: fold(text), plain: !!plain, notice: !!notice };
    if (!target) this.messages.set(id, wording);
    else this.edits.set(target, (this.edits.get(target) ?? new Map<string, Wording>()).set(id, wording));
    return entry;
  }

  /** Something that was just read, to be taken in and saved. */
  private learn(entry: Entry) {
    this.unsaved.push(this.apply(entry));
  }

  /** Forgets a message or an edit. If its words were held, the saved copy must be written afresh. */
  private drop(id: string) {
    this.removed.add(id);
    let held = this.messages.delete(id);
    held = this.edits.delete(id) || held;
    for (const edits of this.edits.values()) held = edits.delete(id) || held;
    held = this.sealed.delete(id) || held;
    if (held) this.rewrite = true;
    this.matches = undefined;
  }

  /** A page of events, newest first, from `from` back, or from the latest. */
  private async page(from: string | undefined, limit: string): Promise<{ events: IEvent[]; next?: string }> {
    const path = `/rooms/${encodeURIComponent(this.roomId)}/messages`;
    const params = { dir: "b", limit, filter: FILTER, ...(from ? { from } : {}) };
    const res = await patiently(() => this.client.http.authedRequest<any>(Method.Get, path, params));
    return { events: res.chunk ?? [], next: res.end !== from ? res.end : undefined };
  }

  /** Takes in what is newer than all that is here. Says whether it got to the end of that. */
  private async readNewer(wanted: () => boolean, changed: () => void): Promise<boolean> {
    const fresh: IEvent[] = [];
    for (let from: string | undefined; ; ) {
      const page = await this.page(from, from ? PAGE : SMALL);
      const met = page.events.findIndex((e) => this.known.has(e.event_id));
      fresh.push(...(met < 0 ? page.events : page.events.slice(0, met)));
      if (met >= 0 || !page.next) break;
      from = page.next;
      // Nothing is taken in until it joins up, or a gap would never be filled.
      if (!wanted()) return false;
    }
    await this.read(fresh, changed);
    this.behind = false;
    return true;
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
    const ts = Number(data.origin_server_ts) || 0;
    if (ts && (!this.oldest || ts < this.oldest)) this.oldest = ts;
    const event = new MatrixEvent({ ...data, room_id: this.roomId });
    if (event.isRedacted()) return this.learn([id, null, ts, undefined, id]);
    if (event.getType() === "m.room.redaction") {
      const target = (data as any).redacts ?? (data.content as any)?.redacts;
      return this.learn(typeof target === "string" ? [id, null, ts, undefined, target] : [id]);
    }
    await this.client.decryptEventIfNeeded(event);
    if (event.isDecryptionFailure() || event.getType() === "m.room.encrypted") {
      // Tried again later, so there is nothing new to save the second time.
      if (!this.sealed.has(id)) this.learn(data);
      return;
    }
    if (event.getType() !== "m.room.message" && event.getType() !== "m.sticker") return this.learn([id]);

    const content = contentOf(event);
    const relation = event.getRelation();
    const edited = relation?.rel_type === "m.replace" ? relation.event_id : undefined;
    let text: unknown = edited ? content["m.new_content"]?.body : content.body;
    if (typeof text !== "string") return this.learn([id]);
    const answers = event.getWireContent()["m.relates_to"]?.["m.in_reply_to"] ?? content["m.relates_to"]?.["m.in_reply_to"];
    if (answers) text = stripReplyFallback(text as string);
    const plain = data.type === "m.room.encrypted" ? 0 : 1;
    const notice = content.msgtype === "m.notice";
    this.learn(messageEntry(id, String(data.sender), ts, text as string, edited ?? null, plain, notice));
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

/**
 * Reads the history of many chats, a page of each in turn, so the newest of every chat is in early.
 * Once started it carries on until all of it is read, whether or not anyone is watching.
 */
export class Reader {
  private queue = new Map<string, { room: Room; check: boolean }>();
  private workers = 0;
  private restores = 0;
  private watchers = new Set<() => void>();
  /** Chats a search names, which take their turns ahead of the rest. */
  private urgent = new Set<string>();
  /** Room ID → why it couldn't be read, until it is asked for again. */
  readonly errors = new Map<string, string>();

  constructor(private client: MatrixClient) {}

  watch(watcher: () => void): () => void {
    this.watchers.add(watcher);
    return () => void this.watchers.delete(watcher);
  }

  /** Reads whatever is new or still unread in these chats, starting in the order given. */
  read(rooms: Room[], restores = 0, urgent = false): void {
    this.restores = restores;
    this.urgent = new Set(urgent ? rooms.map((r) => r.roomId) : []);
    for (const room of rooms) {
      this.errors.delete(room.roomId);
      this.queue.set(room.roomId, { room, check: true });
    }
    for (let n = this.workers; n < AT_ONCE && this.queue.size; n++) void this.work();
    this.tell();
  }

  private tell() {
    this.watchers.forEach((watcher) => watcher());
  }

  /** The next chat's turn: the first one waiting that is urgent, or else the first one waiting. */
  private next() {
    for (const job of this.queue) if (this.urgent.has(job[0])) return job;
    return this.queue.entries().next().value;
  }

  private async work() {
    this.workers++;
    for (let job; (job = this.next()); ) {
      const [id, { room, check }] = job;
      this.queue.delete(id);
      // Not after leaving the chat or signing out, which delete what was saved.
      const wanted = () => this.client.clientRunning !== false && (room.getMyMembership?.() ?? "join") === "join";
      if (!wanted()) continue;
      const transcript = transcriptOf(this.client, id);
      try {
        await transcript.update(wanted, () => this.tell(), this.restores, 1, check);
        // Round again for its next page, once every other chat has had a turn.
        if (!transcript.complete && !this.queue.has(id)) this.queue.set(id, { room, check: false });
      } catch (e) {
        this.errors.set(id, reason(e));
      }
      this.tell();
    }
    this.workers--;
  }
}

const readers = new WeakMap<MatrixClient, Reader>();

/** The one reader of a client's chats. */
export function readerOf(client: MatrixClient): Reader {
  let reader = readers.get(client);
  if (!reader) readers.set(client, (reader = new Reader(client)));
  return reader;
}

/** Keeps what is saved true to the chats: deleted messages and chats that were left are taken out. */
export function keepSavedHistory(client: MatrixClient) {
  const failed = (e: unknown) => console.warn("Saved history couldn’t be tidied", e);
  /** Runs `change` on a room's transcript, if anything of the room is held or saved. */
  const onHeld = (roomId: string, change: (transcript: Transcript) => Promise<void>) =>
    void (async () => {
      if (kept.get(client)?.has(roomId) || (await savedRooms()).includes(roomId))
        await change(transcriptOf(client, roomId));
    })().catch(failed);

  // The sync cache replays old events first, which were seen to when they arrived.
  let replayed = false;
  const deletion = (event: MatrixEvent, room: Room) => {
    if (!replayed || event.getType() !== "m.room.redaction") return;
    // Your own deletion counts once the server has it.
    if (event.status && event.status !== EventStatus.SENT) return;
    const target = event.event.redacts ?? event.getContent().redacts;
    if (typeof target === "string") onHeld(room.roomId, (transcript) => transcript.remove(target));
  };
  client.on(RoomEvent.Timeline, (event, room, older) => {
    if (!older && room) deletion(event, room);
  });
  client.on(RoomEvent.LocalEchoUpdated, deletion);
  client.on(RoomEvent.MyMembership, (room, membership) => {
    if (membership === "join") return;
    onHeld(room.roomId, (transcript) => {
      kept.get(client)!.delete(room.roomId);
      return transcript.forget();
    });
  });
  // Chats left while the app was closed, which shows once the server has answered.
  let swept = false;
  client.on(ClientEvent.Sync, (state, _previous, data) => {
    if (state !== "PREPARED" && state !== "SYNCING") return;
    replayed = true;
    if (swept || data?.fromCache) return;
    swept = true;
    void savedRooms()
      .then((rooms) =>
        Promise.all(rooms.filter((id) => client.getRoom(id)?.getMyMembership() !== "join").map(dropHistory)),
      )
      .catch(failed);
  });
}
