import { dropSealed, keepSealed, readSealed } from "./session";

/** What you've typed or pasted into a chat and not sent yet. */
export interface Draft {
  text: string;
  /** The message being answered. */
  replyTo: { id: string; sender: string } | null;
  /** The ID of your message being rewritten. */
  editing: string | null;
  images: File[];
  /** Why the last send failed, if it did while the chat was off screen. Not kept through a reload. */
  error?: string;
}

/** What a failed send hands back. */
export interface Unsent {
  text: string;
  images: File[];
  error: string;
}

// On disk the words and the pictures are apart, so that typing doesn't rewrite the pictures.
const WORDS = "draft:";
const PICTURES = "draft-images:";

const encode = (json: string) => new TextEncoder().encode(json);
const decode = (bytes: ArrayBuffer) => JSON.parse(new TextDecoder().decode(bytes));
const wordsOf = ({ text, replyTo, editing }: Draft) =>
  text || replyTo || editing ? JSON.stringify({ text, replyTo, editing }) : "";
const sameFiles = (a: File[], b: File[]) => a.length === b.length && a.every((file, i) => file === b[i]);
const empty = (): Draft => ({ text: "", replyTo: null, editing: null, images: [] });

/** Each chat's draft, by room. Once `load`ed it's also saved, encrypted, through reloads. */
export class Drafts {
  private waiting = new Map<string, Draft>();
  private onScreen = new Map<string, (unsent: Unsent) => void>();
  private saves = false;
  private onDisk = new Map<string, { words: string; images: File[] }>();
  private stale = new Set<string>();
  private writing: Promise<void> | null = null;

  /** Brings back what was saved before a reload, and goes on saving. */
  static async load(): Promise<Drafts> {
    const drafts = new Drafts();
    drafts.saves = true;
    try {
      for (const { name, parts } of await readSealed("draft")) {
        try {
          drafts.restore(name, parts);
        } catch (e) {
          console.warn("A saved draft couldn’t be read", e);
        }
      }
    } catch (e) {
      console.warn("Saved drafts are unavailable", e);
    }
    return drafts;
  }

  get(roomId: string): Draft | undefined {
    return this.waiting.get(roomId);
  }

  keep(roomId: string, draft: Draft): void {
    if (draft.text || draft.replyTo || draft.editing || draft.images.length) this.waiting.set(roomId, draft);
    else this.waiting.delete(roomId);
    this.changed(roomId);
  }

  /** Registers the composer showing a chat, so a failed send can find it. Returns how to stop. */
  watch(roomId: string, take: (unsent: Unsent) => void): () => void {
    this.onScreen.set(roomId, take);
    return () => {
      if (this.onScreen.get(roomId) === take) this.onScreen.delete(roomId);
    };
  }

  /** A send can fail after you've moved to another chat, so it goes back wherever this one now is. */
  giveBack(roomId: string, unsent: Unsent): void {
    const take = this.onScreen.get(roomId);
    if (take) return take(unsent);
    const draft = this.waiting.get(roomId) ?? empty();
    this.waiting.set(roomId, {
      ...draft,
      text: [unsent.text, draft.text].filter(Boolean).join("\n"),
      images: [...unsent.images, ...draft.images],
      error: unsent.error,
    });
    this.changed(roomId);
  }

  /** Resolves once every change so far is on disk. */
  saved(): Promise<void> {
    return this.writing ?? Promise.resolve();
  }

  private restore(name: string, parts: ArrayBuffer[]): void {
    const isWords = name.startsWith(WORDS);
    const roomId = name.slice((isWords ? WORDS : PICTURES).length);
    const draft = this.waiting.get(roomId) ?? empty();
    const disk = this.onDisk.get(roomId) ?? { words: "", images: [] };
    if (isWords) {
      const { text, replyTo, editing } = decode(parts[0]);
      Object.assign(draft, { text, replyTo, editing });
      disk.words = wordsOf(draft);
    } else {
      const about: { name: string; type: string }[] = decode(parts[0]);
      draft.images = disk.images = about.map(({ name, type }, i) => new File([parts[i + 1]], name, { type }));
    }
    this.waiting.set(roomId, draft);
    this.onDisk.set(roomId, disk);
  }

  private changed(roomId: string): void {
    if (!this.saves) return;
    this.stale.add(roomId);
    // Started a step later, so that `writing` is set before a run with nothing to do can clear it.
    this.writing ??= Promise.resolve().then(() => this.write());
  }

  // One write at a time, so an older one can never land after a newer one.
  private async write(): Promise<void> {
    // A Set is walked in order, including what is added on the way.
    for (const roomId of this.stale) {
      this.stale.delete(roomId);
      const draft = this.waiting.get(roomId) ?? empty();
      const words = wordsOf(draft);
      const { images } = draft;
      const disk = this.onDisk.get(roomId) ?? { words: "", images: [] };
      try {
        if (words !== disk.words) {
          if (words) await keepSealed(WORDS + roomId, [encode(words)]);
          else await dropSealed(WORDS + roomId);
        }
        if (!sameFiles(images, disk.images)) {
          const about = JSON.stringify(images.map(({ name, type }) => ({ name, type })));
          if (!images.length) await dropSealed(PICTURES + roomId);
          else {
            const bytes = await Promise.all(images.map((image) => image.arrayBuffer()));
            await keepSealed(PICTURES + roomId, [encode(about), ...bytes]);
          }
        }
        this.onDisk.set(roomId, { words, images });
      } catch (e) {
        console.warn("A draft wasn’t saved", e);
      }
    }
    this.writing = null;
  }
}
