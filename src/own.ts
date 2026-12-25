// What you send from another app, such as WhatsApp on your phone, reaches a bridged chat under an
// account the bridge keeps for you there, not under your own. Nothing in the room says which account
// that is, and a name proves nothing, so you point it out once.
import type { MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";
import { botsIn } from "./contacts";
import { contentOf } from "./content";

// Kept in this browser alone: a room or a server must not be able to say who you are.
const storeKey = (client: MatrixClient) => `op-own-accounts:${client.getSafeUserId()}`;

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

// Kept beside them: the network each account was pointed out on, and the networks not to ask about.
const networkKey = (client: MatrixClient) => `op-own-networks:${client.getSafeUserId()}`;

function networks(client: MatrixClient): { of: Record<string, string>; quiet: string[] } {
  try {
    const saved = JSON.parse(localStorage.getItem(networkKey(client)) ?? "{}");
    return { of: { ...saved.of }, quiet: Array.isArray(saved.quiet) ? saved.quiet : [] };
  } catch {
    return { of: {}, quiet: [] };
  }
}

const listeners = new Set<() => void>();
let revision = 0;
export const ownRevision = () => revision;
export function onOwnChange(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function changed() {
  revision++;
  listeners.forEach((listener) => listener());
}

/** `on` is the network of the chat it was said in. */
export function setOwnAccount(client: MatrixClient, userId: string, mine: boolean, on?: string | null) {
  const ids = myIds(client);
  if (mine) ids.add(userId);
  else ids.delete(userId);
  ids.delete(client.getSafeUserId());
  localStorage.setItem(storeKey(client), JSON.stringify([...ids]));
  const saved = networks(client);
  if (mine && on) saved.of[userId] = on;
  else delete saved.of[userId];
  localStorage.setItem(networkKey(client), JSON.stringify(saved));
  changed();
}

export function stopAsking(client: MatrixClient, name: string) {
  const saved = networks(client);
  localStorage.setItem(networkKey(client), JSON.stringify({ ...saved, quiet: [...saved.quiet, name] }));
  changed();
}

/**
 * The network to ask "which member is you?" about in this room. Null when there's nothing to ask: no bridge
 * names one, you've already pointed out an account there, or you said not to ask.
 */
export function unclaimedNetwork(client: MatrixClient, room: Room): string | null {
  const name = network(room);
  if (!name) return null;
  const { of, quiet } = networks(client);
  if (quiet.includes(name)) return null;
  const known = [...myIds(client)].some(
    (id) =>
      id !== client.getSafeUserId() &&
      (of[id] === name ||
        !!room.getMember(id) ||
        client.getVisibleRooms().some((other) => !!other.getMember(id) && network(other) === name)),
  );
  return known ? null : name;
}

/** Whether a bridge says it connects this room to another network. */
export function isBridged(room: Room): boolean {
  const state = room.getLiveTimeline?.().getState("f" as any);
  return ["m.bridge", "uk.half-shot.bridge"].some((type) => !!state?.getStateEvents(type).length);
}

/** Network name of a bridged chat (Google Voice, WhatsApp, ...), if the bridge declares one. */
export function network(room: Room): string | null {
  const state = room.getLiveTimeline().getState("f" as any);
  for (const type of ["m.bridge", "uk.half-shot.bridge"]) {
    const protocol = state?.getStateEvents(type)[0]?.getContent().protocol;
    const name = protocol?.displayname ?? protocol?.id;
    // Messenger's bridge gives its parent company's name too, which only takes up room.
    if (typeof name === "string") return name === "Facebook Messenger" ? "Messenger" : name;
  }
  return null;
}
