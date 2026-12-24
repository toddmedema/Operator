// Chats are ordered by their latest message, and the loaded part of one may hold none: a bridge that
// reconnects updates members and settings in chat after chat. For those the server is asked, and what it
// says is kept here, apart from the chat's timeline, so that it changes only the chat list.
import {
  EventTimeline,
  KnownMembership,
  Method,
  RoomEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from "matrix-js-sdk";
import { isDisplayable, lastMessage, SHOWN } from "./chats";
import { adopt, patiently } from "./history";

// A few, as edits are messages too.
const LIMIT = "10";
const FILTER = JSON.stringify({ types: [...SHOWN], lazy_load_members: true });
const AT_ONCE = 4;
const RETRY = 60_000;
/** Answers come in quick succession, so they are passed on together. */
const SETTLE = 200;

export function latestFinder(client: MatrixClient, changed: () => void) {
  /** By room ID, the latest messages known of a chat, newest first. */
  const messages = new Map<string, MatrixEvent[]>();
  /** By room ID, where its loaded timeline began when the server was asked. */
  const asked = new Map<string, string>();
  const queue = new Map<string, Room>();
  let workers = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function ask(room: Room) {
    const path = `/rooms/${encodeURIComponent(room.roomId)}/messages`;
    const res = await patiently(() =>
      client.http.authedRequest<any>(Method.Get, path, { dir: "b", limit: LIMIT, filter: FILTER }),
    );
    // Who sent them, so the preview can name them.
    if (res.state) room.currentState.setUnknownStateEvents(res.state.map(client.getEventMapper()));
    messages.set(room.roomId, (await adopt(client, room, res.chunk ?? [])).filter(isDisplayable));
    timer ??= setTimeout(() => {
      timer = undefined;
      changed();
    }, SETTLE);
  }

  async function work() {
    workers++;
    for (let job; client.clientRunning !== false && (job = queue.entries().next().value); ) {
      const [id, room] = job;
      queue.delete(id);
      try {
        await ask(room);
      } catch (e) {
        console.warn("Couldn’t get a chat’s latest message", e);
        setTimeout(() => asked.delete(id), RETRY);
      }
    }
    workers--;
  }

  return {
    messages,

    /** Asks about each chat that has no message loaded, once for each place its timeline has begun. */
    look() {
      for (const room of client.getVisibleRooms()) {
        if (room.isSpaceRoom() || room.getMyMembership() !== KnownMembership.Join) continue;
        const last = lastMessage(room, (userId) => client.isUserIgnored(userId));
        if (last) {
          // Kept, so the chat holds its place if its timeline starts over.
          if (!last.status) messages.set(room.roomId, [last]);
          continue;
        }
        const from = room.getLiveTimeline().getPaginationToken(EventTimeline.BACKWARDS);
        // With nothing further back, all of the chat is here.
        if (!from || asked.get(room.roomId) === from) continue;
        asked.set(room.roomId, from);
        queue.set(room.roomId, room);
      }
      for (let n = Math.min(queue.size, AT_ONCE - workers); n > 0; n--) void work();
    },

    /** A kept message isn't in the timeline to be marked deleted, so a deletion means asking again. */
    listen() {
      const deletion = (event: MatrixEvent, room?: Room) => {
        if (room && event.getType() === "m.room.redaction") asked.delete(room.roomId);
      };
      client.on(RoomEvent.Timeline, deletion);
      return () => void client.off(RoomEvent.Timeline, deletion);
    },
  };
}
