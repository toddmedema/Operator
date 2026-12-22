// A stretch of a chat's past, such as around a search result. It is held apart from the chat's own
// timeline, so reading it can't disturb what the chat shows or marks as read.
import { Method, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";

export interface Past {
  /** Oldest first. */
  events: MatrixEvent[];
  /** Where the server carries on in each direction. Unset once there is nothing more. */
  older?: string;
  newer?: string;
}

const PAGE = "30";
const FILTER = JSON.stringify({ lazy_load_members: true });

const get = (client: MatrixClient, room: Room, what: string, params: Record<string, string>) =>
  client.http.authedRequest<any>(Method.Get, `/rooms/${encodeURIComponent(room.roomId)}/${what}`, {
    ...params,
    limit: PAGE,
    filter: FILTER,
  });

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reading far back is many requests, and a server may ask for a breather. */
export async function patiently<T>(request: () => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await request();
    } catch (e: any) {
      if (e?.httpStatus !== 429 || tries >= 5) throw e;
      await pause(Math.min(e.data?.retry_after_ms ?? 2000, 30_000));
    }
  }
}

/** Makes events of what the server sent, decrypted where they can be. */
export async function adopt(client: MatrixClient, room: Room, raw: any[]): Promise<MatrixEvent[]> {
  const map = client.getEventMapper();
  const events = raw.map((data) => {
    const event = map(data); // Also starts decrypting, and applies an edit the server sends along.
    if (!event.sender) event.setMetadata(room.currentState, false);
    // So its reactions show. Adding one twice does nothing.
    if (event.getRelation()) room.relations.aggregateChildEvent(event);
    return event;
  });
  // Decrypted before they are shown, so nothing changes height under the message you came for.
  const both = events.flatMap((e) => [e, e.replacingEvent()]).filter((e) => e !== null);
  await Promise.all(both.map((e) => client.decryptEventIfNeeded(e!)));
  return events;
}

/** Nothing is newer once the chat's latest message is here. */
function upToDate(room: Room, past: Past): Past {
  const latest = room.getLiveTimeline().getEvents().at(-1)?.getId();
  return past.events.some((e) => e.getId() === latest) ? { ...past, newer: undefined } : past;
}

export async function loadAround(client: MatrixClient, room: Room, eventId: string): Promise<Past> {
  const res = await get(client, room, `context/${encodeURIComponent(eventId)}`, {});
  // The server lists what came before from the nearest outward.
  const raw = [...(res.events_before ?? []).reverse(), res.event, ...(res.events_after ?? [])];
  return upToDate(room, { events: await adopt(client, room, raw), older: res.start, newer: res.end });
}

/** Adds the next page before ("b") or after ("f") what is here. */
export async function loadMore(client: MatrixClient, room: Room, past: Past, dir: "b" | "f"): Promise<Past> {
  const from = (dir === "b" ? past.older : past.newer)!;
  const res = await get(client, room, "messages", { from, dir });
  const known = new Set(past.events.map((e) => e.getId()));
  const page = (await adopt(client, room, res.chunk ?? [])).filter((e) => !known.has(e.getId()));
  const next: string | undefined = res.end !== from ? res.end : undefined;
  if (dir === "b") return { ...past, events: [...page.reverse(), ...past.events], older: next };
  return upToDate(room, { ...past, events: [...past.events, ...page], newer: next });
}
