// Snoozed messages: which of a chat's messages to bring back, and when. Only their IDs and those times
// are saved, in the chat's account data. What they say never is, so an encrypted chat's stays private.
import { KnownMembership, RoomEvent, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { adopt, patiently } from "./history";
import { roomData } from "./roomData";

/** Room account data: by event ID, its snooze. */
export const SNOOZED = "com.operator.snoozed_messages";

export interface Snooze {
  /** When it comes back. */
  until: number;
  /** It came back and has been dealt with. Kept a while, as it still holds the chat's place in the list. */
  seen?: boolean;
}

/** How long a dealt-with one is kept. By then newer messages have long settled the chat's place. */
const KEPT = 30 * 24 * 60 * 60_000;

// The SDK knows of a change only once the server sends it back. Until then it's laid over what the server
// last sent, or one snooze made soon after another would undo it.
const ECHO = 15_000;
const changes = new WeakMap<Room, Map<string, { snooze: Snooze | null; until: number }>>();
const writes = new WeakMap<Room, Promise<unknown>>();

export function snoozedIn(room: Room): Record<string, Snooze> {
  const content = roomData(room, SNOOZED);
  const all: Record<string, Snooze> = {};
  for (const [id, snooze] of Object.entries<any>(content && typeof content === "object" ? content : {}))
    if (typeof snooze?.until === "number")
      all[id] = { until: snooze.until, ...(snooze.seen === true && { seen: true }) };
  for (const [id, change] of changes.get(room) ?? []) {
    if (Date.now() > change.until) changes.get(room)!.delete(id);
    else if (change.snooze) all[id] = change.snooze;
    else delete all[id];
  }
  return all;
}

async function write(client: MatrixClient, room: Room, eventId: string, snooze: Snooze | null) {
  const pending = changes.get(room) ?? new Map();
  changes.set(room, pending);
  const before = pending.get(eventId);
  const change = { snooze, until: Infinity };
  pending.set(eventId, change);
  // One at a time, so that the server ends up with the last of them.
  const sent = (writes.get(room) ?? Promise.resolve())
    .catch(() => {})
    .then(() => {
      const all = snoozedIn(room);
      for (const [id, { seen, until }] of Object.entries(all)) if (seen && until < Date.now() - KEPT) delete all[id];
      return client.setRoomAccountData(room.roomId, SNOOZED as any, all as any);
    });
  writes.set(room, sent);
  try {
    await sent;
    change.until = Date.now() + ECHO;
  } catch (e) {
    if (pending.get(eventId) === change) before ? pending.set(eventId, before) : pending.delete(eventId);
    throw e;
  }
}

/** Snoozes a message until `until`, or with null calls that off. Returns how to take it back. */
export async function snoozeMessage(client: MatrixClient, room: Room, eventId: string, until: number | null) {
  const before = snoozedIn(room)[eventId] ?? null;
  await write(client, room, eventId, until === null ? null : { until });
  return () => write(client, room, eventId, before);
}

/** Done with a message that has come back, so it isn't pointed out again. */
export async function dismissSnooze(client: MatrixClient, room: Room, eventId: string) {
  const snooze = snoozedIn(room)[eventId];
  // Not one that has been snoozed again since.
  if (snooze && !snooze.seen && snooze.until <= Date.now())
    await write(client, room, eventId, { ...snooze, seen: true });
}

const RETRY = 60_000;

/**
 * Fetches snoozed messages that aren't loaded, which after a reload most older ones aren't, so the list can
 * show what they say. They're kept apart from the chat's timeline.
 */
export function snoozedFinder(client: MatrixClient, changed: () => void) {
  /** By event ID. Null is one that couldn't be had. */
  const found = new Map<string, MatrixEvent | null>();
  const asked = new Set<string>();

  async function ask(room: Room, id: string) {
    try {
      const raw = await patiently(() => client.fetchRoomEvent(room.roomId, id));
      found.set(id, (await adopt(client, room, [raw]))[0]);
    } catch (e) {
      console.warn("Couldn’t get a snoozed message", e);
      found.set(id, null);
      setTimeout(() => asked.delete(id), RETRY);
    }
    changed();
  }

  return {
    found,

    look() {
      for (const room of client.getVisibleRooms()) {
        if (room.getMyMembership() !== KnownMembership.Join) continue;
        for (const [id, { seen }] of Object.entries(snoozedIn(room))) {
          if (seen || asked.has(id) || room.findEventById(id)) continue;
          asked.add(id);
          void ask(room, id);
        }
      }
    },

    /** A fetched copy isn't in the timeline to be edited or deleted, so either means asking again. */
    listen() {
      const touched = (event: MatrixEvent) => {
        const target = (event.isRedaction() || event.isRelation("m.replace")) && event.getAssociatedId();
        if (target) asked.delete(target);
      };
      client.on(RoomEvent.Timeline, touched);
      return () => void client.off(RoomEvent.Timeline, touched);
    },
  };
}
