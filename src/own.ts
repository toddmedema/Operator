// What you send from another app, such as WhatsApp on your phone, reaches a bridged chat under an
// account the bridge keeps for you there, not under your own. Nothing in the room says which account
// that is, and a name proves nothing, so you point it out once.
import type { MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";
import { botsIn } from "./contacts";
import { contentOf } from "./content";

// Kept in this browser alone: a room or a server must not be able to say who you are.
const storeKey = (client: MatrixClient) => `tm-own-accounts:${client.getSafeUserId()}`;

/** Every user ID that is you: your own, and the ones you've pointed out. */
export function myIds(client: MatrixClient): Set<string> {
  const me = client.getSafeUserId();
  try {
    const saved = JSON.parse(localStorage.getItem(storeKey(client)) ?? "[]");
    return new Set([me, ...(Array.isArray(saved) ? saved : [])]);
  } catch {
    return new Set([me]);
  }
}

/**
 * Whether something `sender` wrote is yours. A bridge with no account to send yours as, such as Google Voice
 * without double puppeting, sends it as its bot. So a bot can be claimed too, but its notices, such as one
 * saying a message didn't go through, stay the bridge's.
 */
export const wroteAs = (room: Room, sender: string, notice: boolean, mine: Set<string>) =>
  mine.has(sender) && !(notice && botsIn(room).has(sender));

export const isMine = (room: Room, event: MatrixEvent, mine: Set<string>) =>
  wroteAs(room, event.getSender()!, contentOf(event).msgtype === "m.notice", mine);

const listeners = new Set<() => void>();
let revision = 0;
export const ownRevision = () => revision;
export function onOwnChange(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function setOwnAccount(client: MatrixClient, userId: string, mine: boolean) {
  const ids = myIds(client);
  if (mine) ids.add(userId);
  else ids.delete(userId);
  ids.delete(client.getSafeUserId());
  localStorage.setItem(storeKey(client), JSON.stringify([...ids]));
  revision++;
  listeners.forEach((listener) => listener());
}

/** Whether a bridge says it connects this room to another network. */
export function isBridged(room: Room): boolean {
  const state = room.getLiveTimeline?.().getState("f" as any);
  return ["m.bridge", "uk.half-shot.bridge"].some((type) => !!state?.getStateEvents(type).length);
}
