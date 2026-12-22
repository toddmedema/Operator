import type { MatrixEvent } from "matrix-js-sdk";

/** What you've typed or pasted into a chat and not sent yet. */
export interface Draft {
  text: string;
  replyTo: MatrixEvent | null;
  editing: MatrixEvent | null;
  images: File[];
  /** Why the last send failed, if it did while the chat was off screen. */
  error?: string;
}

/** What a failed send hands back. */
export interface Unsent {
  text: string;
  images: File[];
  error: string;
}

/** Each chat's draft, by room. Held in memory only, never written to disk. */
export class Drafts {
  private waiting = new Map<string, Draft>();
  private onScreen = new Map<string, (unsent: Unsent) => void>();

  get(roomId: string): Draft | undefined {
    return this.waiting.get(roomId);
  }

  keep(roomId: string, draft: Draft): void {
    if (draft.text || draft.replyTo || draft.editing || draft.images.length) this.waiting.set(roomId, draft);
    else this.waiting.delete(roomId);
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
    const draft = this.waiting.get(roomId);
    this.waiting.set(roomId, {
      replyTo: draft?.replyTo ?? null,
      editing: draft?.editing ?? null,
      text: [unsent.text, draft?.text].filter(Boolean).join("\n"),
      images: [...unsent.images, ...(draft?.images ?? [])],
      error: unsent.error,
    });
  }
}
