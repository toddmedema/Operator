import { dropSealed, keepSealed, readSealed } from "./session";

/** What you've typed, attached or pasted into a chat and not sent yet. */
export interface Draft {
  text: string;
  /** The message being answered. */
  replyTo: { id: string; sender: string } | null;
  /** The ID of your message being rewritten. */
  editing: string | null;
  files: File[];
  /** Why the last send failed, if it did while the chat was off screen. Not kept through a reload. */
  error?: string;
}

/** What a failed send hands back. */
export interface Unsent {
  text: string;
  files: File[];
  error: string;
}

/** A larger file waits in the box like any other, but is too big to copy to disk. */
export const MAX_SAVED = 50 * 1024 * 1024;

// On disk the words and the files are apart, so that typing doesn't rewrite the files.
const WORDS = "draft:";
const FILES = "draft-images:"; // Named when only images could wait. A new name would lose saved drafts.

const encode = (json: string) => new TextEncoder().encode(json);
const decode = (bytes: ArrayBuffer) => JSON.parse(new TextDecoder().decode(bytes));
const wordsOf = ({ text, replyTo, editing }: Draft) =>
  text || replyTo || editing ? JSON.stringify({ text, replyTo, editing }) : "";
const sameFiles = (a: File[], b: File[]) => a.length === b.length && a.every((file, i) => file === b[i]);
const empty = (): Draft => ({ text: "", replyTo: null, editing: null, files: [] });

/** Each chat's draft, by room. Once `load`ed it's also saved, encrypted, through reloads. */
export class Drafts {
  private waiting = new Map<string, Draft>();
  private onScreen = new Map<string, (unsent: Unsent) => void>();
  private saves = false;
  private onDisk = new Map<string, { words: string; files: File[] }>();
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
    if (draft.text || draft.replyTo || draft.editing || draft.files.length) this.waiting.set(roomId, draft);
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
      files: [...unsent.files, ...draft.files],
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
    const roomId = name.slice((isWords ? WORDS : FILES).length);
    const draft = this.waiting.get(roomId) ?? empty();
    const disk = this.onDisk.get(roomId) ?? { words: "", files: [] };
    if (isWords) {
      const { text, replyTo, editing } = decode(parts[0]);
      Object.assign(draft, { text, replyTo, editing });
      disk.words = wordsOf(draft);
    } else {
      const about: { name: string; type: string }[] = decode(parts[0]);
      draft.files = disk.files = about.map(({ name, type }, i) => new File([parts[i + 1]], name, { type }));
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
      const files = draft.files.filter((file) => file.size <= MAX_SAVED);
      const disk = this.onDisk.get(roomId) ?? { words: "", files: [] };
      try {
        if (words !== disk.words) {
          if (words) await keepSealed(WORDS + roomId, [encode(words)]);
          else await dropSealed(WORDS + roomId);
        }
        if (!sameFiles(files, disk.files)) {
          const about = JSON.stringify(files.map(({ name, type }) => ({ name, type })));
          if (!files.length) await dropSealed(FILES + roomId);
          else {
            const bytes = await Promise.all(files.map((file) => file.arrayBuffer()));
            await keepSealed(FILES + roomId, [encode(about), ...bytes]);
          }
        }
        this.onDisk.set(roomId, { words, files });
      } catch (e) {
        console.warn("A draft wasn’t saved", e);
      }
    }
    this.writing = null;
  }
}
