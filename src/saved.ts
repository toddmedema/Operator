// Searched history, kept on disk so that a reload needn't fetch it all again. It is sealed like the
// drafts and shares their store, so signing out deletes it. Each save adds what is new as a piece.
import type { IEvent } from "matrix-js-sdk";
import { dropSealedUnder, keepSealed, readSealed, sealedNames } from "./session";

/**
 * One event that has been read: still encrypted, or what was made of it. A message has its sender,
 * time and text, an edit also the message it changes, and both whether they were sent unencrypted
 * (1) or not (0). A message also says whether it's a notice. A deletion has no sender, and the message it
 * removes. Anything else is only its ID.
 */
export type Entry =
  | IEvent
  | [id: string, sender?: string | null, ts?: number, text?: string, target?: string | null, plain?: number, notice?: number];

export interface Piece {
  entries: Entry[];
  /** Where the server carries on back from, unless everything has been read. */
  token?: string;
  complete: boolean;
  /** When the earliest event read so far was sent. */
  oldest: number;
}

const ALL = "history:";
// Room IDs have no spaces, so one room's pieces can't be taken for another's.
const of = (roomId: string) => `${ALL}${roomId} `;
const piece = (roomId: string, n: number) => of(roomId) + String(n).padStart(9, "0");

/**
 * A room's pieces in the order they were saved. A missing one would be a hole in the history, so then
 * there is nothing to use.
 */
export async function readHistory(roomId: string): Promise<Piece[]> {
  const records = await readSealed(of(roomId));
  if (records.some((record, i) => record.name !== piece(roomId, i))) {
    await dropHistory(roomId);
    return [];
  }
  return records.map((record) => JSON.parse(new TextDecoder().decode(record.parts[0])) as Piece);
}

/** Saves a piece. Number 0 takes the place of all there was. */
export function writeHistory(roomId: string, n: number, content: Piece): Promise<void> {
  const bytes = new TextEncoder().encode(JSON.stringify(content));
  return keepSealed(piece(roomId, n), [bytes], n ? undefined : of(roomId));
}

export const dropHistory = (roomId: string): Promise<void> => dropSealedUnder(of(roomId));

/** The rooms that have history saved. */
export async function savedRooms(): Promise<string[]> {
  const names = await sealedNames(ALL);
  return [...new Set(names.map((name) => name.slice(ALL.length, name.lastIndexOf(" "))))];
}
