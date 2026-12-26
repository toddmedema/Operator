import { EventTimeline, KnownMembership, type MatrixClient, type MatrixEvent, type Room, type RoomMember } from "matrix-js-sdk";
import { failedInvites } from "./matrix";
import { botsIn, isBlockedChat, isNewContact, markKnown, record } from "./contacts";
import { markDevicesKnown, type NewDevice } from "./senders";
import { bridgeSupport, discordServer } from "./bridges";
import { isBridged, isMine, myIds, network } from "./own";
import { tapbackPreview } from "./tapbacks";
import { plainBody } from "./content";
import { dismissSnooze, snoozedIn } from "./reminders";

export interface Chat {
  room: Room;
  id: string;
  name: string;
  originalName: string;
  network: string | null;
  /** The Discord server it's a channel of. */
  server: string | null;
  preview: string;
  ts: number;
  unread: boolean;
  /** Unread and asking for you. A muted chat only does with a mention, or if you marked it unread. */
  loud: boolean;
  count: number;
  highlight: boolean;
  /** Its snoozed messages, if it has any. */
  snoozes?: Snoozes;
  pinned: boolean;
  archived: boolean;
  muted: boolean;
  failed: string | null;
  isNew: boolean;
  /** Devices not yet known that send here as someone else. */
  newDevices: NewDevice[];
  inviter: string | null;
}

export interface Reminder {
  /** The message's event ID. */
  id: string;
  /** When it comes back, or came back. */
  until: number;
  sender: string;
  text: string;
}

export interface Snoozes {
  /** Still away, the next one back first. */
  away: Reminder[];
  /** Come back and not yet dealt with, the longest back first. */
  back: Reminder[];
  /** When one last came back, which counts for the chat's place in the list as a message then would. */
  returned: number;
}

/** A time today, or a date before that. */
export function when(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (d.toDateString() === new Date().toDateString()) {
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: sameYear ? undefined : "2-digit" });
}

export const PIN_TAG = "m.favourite";
export const ARCHIVE_TAG = "m.lowpriority";
const MARKED_UNREAD = "m.marked_unread";

export const SHOWN = new Set(["m.room.message", "m.room.encrypted", "m.sticker"]);

export function isDisplayable(event: MatrixEvent): boolean {
  return SHOWN.has(event.getType()) && !event.isRelation("m.replace");
}

// Nicknames stay in this browser; they are never sent to the server.
const nickKey = (client: MatrixClient) => `op-names:${client.getSafeUserId()}`;

function nicknames(client: MatrixClient): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(nickKey(client)) ?? "{}");
  } catch {
    return {};
  }
}

export function setNickname(client: MatrixClient, roomId: string, name: string) {
  const all = nicknames(client);
  if (name.trim()) all[roomId] = name.trim();
  else delete all[roomId];
  localStorage.setItem(nickKey(client), JSON.stringify(all));
}

function mutedRooms(client: MatrixClient): Set<string> {
  const rules = client.pushRules?.global;
  const muted = new Set<string>();
  for (const rule of [...(rules?.override ?? []), ...(rules?.room ?? [])]) {
    if (rule.enabled && rule.rule_id.startsWith("!") && !rule.actions.includes("notify" as any)) {
      muted.add(rule.rule_id);
    }
  }
  return muted;
}

export function lastMessage(room: Room, hidden: (userId: string) => boolean = () => false): MatrixEvent | undefined {
  const events = room.getLiveTimeline().getEvents();
  for (let i = events.length - 1; i >= 0; i--) {
    if (isDisplayable(events[i]) && !hidden(events[i].getSender()!)) return events[i];
  }
  return undefined;
}

/** When a chat with no message anywhere began for you. Unlike its latest event, this never moves. */
function began(room: Room): number {
  const created = room.getLiveTimeline().getState(EventTimeline.FORWARDS)?.getStateEvents("m.room.create", "");
  return Math.max(created?.getTs?.() ?? 0, record(room).since ?? 0);
}

/**
 * A chat's snoozed messages. Nothing runs or is sent when one comes due: it follows from what was saved
 * and the clock.
 */
function snoozesOf(
  client: MatrixClient,
  room: Room,
  mine: Set<string>,
  fetched?: Map<string, MatrixEvent | null>,
): Snoozes | undefined {
  const saved = Object.entries(snoozedIn(room));
  if (!saved.length) return undefined;
  const snoozes: Snoozes = { away: [], back: [], returned: 0 };
  for (const [id, { until, seen }] of saved.sort((a, b) => a[1].until - b[1].until)) {
    const due = until <= Date.now();
    if (due) snoozes.returned = Math.max(snoozes.returned, until);
    if (seen) continue;
    // Null is one that couldn't be fetched, and undefined one still on its way.
    const event = room.findEventById(id) ?? fetched?.get(id);
    if (event && client.isUserIgnored(event.getSender()!)) continue;
    const sender = !event
      ? ""
      : isMine(room, event, mine)
        ? "You"
        : (event.sender?.name ?? event.getSender()!);
    const text = !event
      ? event === null
        ? "Message unavailable"
        : "Loading…"
      : event.isRedacted()
        ? "Message deleted"
        : plainBody(event).slice(0, 140);
    (due ? snoozes.back : snoozes.away).push({ id, until, sender, text });
  }
  return snoozes;
}

/**
 * Every person and group, from every network, in one list. Spaces are only containers, so they are left out.
 * `fetched` holds the latest messages of chats that have none loaded, and `snoozed` the snoozed messages
 * that aren't loaded.
 */
export function buildChats(
  client: MatrixClient,
  devices?: Map<string, NewDevice[]>,
  fetched?: Map<string, MatrixEvent[]>,
  snoozed?: Map<string, MatrixEvent | null>,
): Chat[] {
  const me = client.getSafeUserId();
  const mine = myIds(client);
  const names = nicknames(client);
  const muted = mutedRooms(client);
  const chats: Chat[] = [];
  // A bridge may make a room long after the conversation it stands for, so an empty one's own dates
  // say nothing of its age. It is taken to be as old as the oldest here, and goes under them all.
  const empty: Chat[] = [];
  let oldest = Infinity;

  for (const room of client.getVisibleRooms()) {
    if (room.isSpaceRoom() || isBlockedChat(client, room)) continue;
    const membership = room.getMyMembership();
    const failed = membership === KnownMembership.Invite ? (failedInvites.get(room.roomId) ?? null) : null;
    if (membership !== KnownMembership.Join && !failed) continue;

    const hidden = (userId: string) => client.isUserIgnored(userId);
    const last = lastMessage(room, hidden);
    // With none loaded, one fetched says what and when, though not that anything is unread.
    const latest = last ?? fetched?.get(room.roomId)?.find((e) => !hidden(e.getSender()!));
    const from = latest?.getSender();
    // Having written from another app, you've seen the chat, though the server counts that message as new.
    const yours = !!latest && isMine(room, latest, mine);
    const elsewhere = yours && from !== me;
    const count = elsewhere ? 0 : (room.getUnreadNotificationCount() ?? 0);
    const marked = !!(room.getAccountData(MARKED_UNREAD) as any)?.getContent().unread;
    const unseen = !!last && !yours && !room.hasUserReadEvent(me, last.getId()!);
    const unread = marked || count > 0 || unseen;
    const highlight = !elsewhere && (room.getUnreadNotificationCount("highlight" as any) ?? 0) > 0;
    const quiet = muted.has(room.roomId);
    let preview = failed ? `Could not join: ${failed}` : "";
    if (latest) {
      const sender = yours ? "You" : (latest.sender?.name ?? from!);
      // A reaction sent as a text reads as one.
      const reaction = !yours && bridgeSupport(room).reactionTexts && tapbackPreview(latest);
      preview = `${sender}: ${latest.isRedacted() ? "Message deleted" : reaction || plainBody(latest)}`;
    }

    chats.push({
      room,
      id: room.roomId,
      name: names[room.roomId] ?? room.name,
      originalName: room.name,
      network: network(room),
      server: discordServer(room)?.name ?? null,
      preview: preview.slice(0, 140),
      // A failed invite has no history to go by, only the invite.
      ts: latest?.getTs() ?? (failed ? Math.max(room.getLastActiveTimestamp(), 0) : began(room)),
      unread,
      loud: unread && (!quiet || highlight || marked),
      count,
      highlight,
      snoozes: snoozesOf(client, room, mine, snoozed),
      pinned: PIN_TAG in room.tags,
      archived: ARCHIVE_TAG in room.tags,
      muted: quiet,
      failed,
      isNew: !!failed || isNewContact(room, me),
      newDevices: devices?.get(room.roomId) ?? [],
      inviter: record(room).inviter ?? null,
    });
    if (latest) oldest = Math.min(oldest, latest.getTs());
    else if (!failed && isBridged(room)) empty.push(chats.at(-1)!);
  }
  if (oldest < Infinity) for (const chat of empty) chat.ts = oldest - 1;

  const place = (chat: Chat) => Math.max(chat.ts, chat.snoozes?.returned ?? 0);
  return chats.sort((a, b) => Number(b.pinned) - Number(a.pinned) || place(b) - place(a));
}

/** How a chat's row reads: bold when it asks for you, faded when it's muted and doesn't. */
export const tone = (chat: Chat) => (chat.loud ? "unread" : chat.muted ? "quiet" : "");

/** The colour of a chat's unread badge: grey if it isn't asking for you, red for a mention. */
export const badgeTone = (chat: Chat) => (!chat.loud ? "quiet" : chat.highlight ? "hl" : "");

/** A chat's name, with the server it's a channel of. */
export const fullName = (chat: Chat) => (chat.server ? `${chat.name} (${chat.server})` : chat.name);

/** Whether a chat mentions `q`, which is in lower case already. */
export const matches = (chat: Chat, q: string) =>
  [chat.name, chat.originalName, chat.server ?? "", chat.network ?? "", chat.preview].some((s) =>
    s.toLowerCase().includes(q),
  );

/** Every chat that mentions the query, archived ones included, those named for it first. */
export function searchChats(chats: Chat[], query: string): Chat[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  // A name that starts with it, then a word of a name, then anywhere in a name, then anything else.
  const rank = (chat: Chat) => {
    const names = [chat.name, chat.originalName].map((name) => ` ${name.toLowerCase()}`);
    const tests = [(n: string) => n.startsWith(` ${q}`), (n: string) => n.includes(` ${q}`), (n: string) => n.includes(q)];
    const at = tests.findIndex((test) => names.some(test));
    return at < 0 ? tests.length : at;
  };
  // Sorting keeps the list's own order, pinned then newest, among equals.
  return chats.filter((chat) => matches(chat, q)).sort((a, b) => rank(a) - rank(b));
}

/** Whether there is anything to trust: a new contact or device, in a chat that was joined. */
export const canTrust = (chat: Chat) => !chat.failed && (chat.isNew || chat.newDevices.length > 0);

/** Marks known whatever is new about a chat: the contact, and the devices that send there. */
export async function acceptChat(client: MatrixClient, chat: Chat) {
  markDevicesKnown(
    client,
    chat.newDevices.map((d) => d.id),
  );
  if (chat.isNew) await markKnown(client, chat.room);
}

async function setTag(client: MatrixClient, chat: Chat, tag: string, on: boolean) {
  if (on) await client.setRoomTag(chat.id, tag, {});
  else if (tag in chat.room.tags) await client.deleteRoomTag(chat.id, tag);
}

export async function markRead(client: MatrixClient, room: Room) {
  if ((room.getAccountData(MARKED_UNREAD) as any)?.getContent().unread) {
    await client.setRoomAccountData(room.roomId, MARKED_UNREAD as any, { unread: false } as any);
  }
  const events = room.getLiveTimeline().getEvents();
  const latest = [...events].reverse().find((e) => e.status === null && e.getId()?.startsWith("$"));
  if (latest && !room.hasUserReadEvent(client.getSafeUserId(), latest.getId()!)) {
    await client.sendReadReceipt(latest);
    await client.setRoomReadMarkers(room.roomId, latest.getId()!);
  }
}

export const list = (names: string[]) => {
  if (names.length <= 2) return names.join(" and ");
  const more = names.length - 2;
  return `${names[0]}, ${names[1]} and ${more} ${more === 1 ? "other" : "others"}`;
};

/**
 * Who to show as having seen your messages, by message ID. Each person counts under the latest of
 * yours they have read, unless they have written since: the reply already shows it.
 */
export function seenNotes(client: MatrixClient, room: Room): Map<string, RoomMember[]> {
  const own = myIds(client);
  const events = room.getLiveTimeline().getEvents();
  const position = new Map<string, number>();
  const spoke = new Map<string, number>();
  // For each point in the timeline, where your latest sent message up to there is.
  let latest = -1;
  const mine = events.map((event, i) => {
    position.set(event.getId()!, i);
    if (isDisplayable(event)) {
      if (!isMine(room, event, own)) spoke.set(event.getSender()!, i);
      else if (!event.status) latest = i;
    }
    return latest;
  });

  // Bridge bots mark everything read, which says nothing about the person.
  const bots = botsIn(room);
  const readers = new Map<string, RoomMember[]>();
  for (const member of room.getMembers()) {
    const { userId, membership } = member;
    if (membership !== KnownMembership.Join || own.has(userId) || bots.has(userId) || client.isUserIgnored(userId))
      continue;
    const upTo = position.get(room.getEventReadUpTo(userId) ?? "");
    const seen = upTo === undefined ? -1 : mine[upTo];
    if (seen < 0 || (spoke.get(userId) ?? -1) > seen) continue;
    const id = events[seen].getId()!;
    readers.set(id, [...(readers.get(id) ?? []), member]);
  }
  return readers;
}

/** Who is writing in this chat, as a sentence, or "" when nobody is. */
export function typingText(client: MatrixClient, room: Room): string {
  const own = myIds(client);
  const names = room
    .getMembers()
    .filter((m) => m.typing && !own.has(m.userId) && !client.isUserIgnored(m.userId))
    .map((m) => m.name);
  if (!names.length) return "";
  if (names.length > 2) return "Several people are typing…";
  return `${names.join(" and ")} ${names.length === 1 ? "is" : "are"} typing…`;
}

export type Action =
  | "pin"
  | "unpin"
  | "archive"
  | "unarchive"
  | "mute"
  | "unmute"
  | "read"
  | "unread"
  | "trust"
  | "leave";

export async function applyAction(client: MatrixClient, chat: Chat, action: Action) {
  switch (action) {
    case "pin":
    case "unpin":
      return setTag(client, chat, PIN_TAG, action === "pin");
    case "archive":
      await setTag(client, chat, PIN_TAG, false);
      await setTag(client, chat, ARCHIVE_TAG, true);
      // Archiving is being done with what's here. Messages still snoozed come back as planned.
      for (const { id } of chat.snoozes?.back ?? []) await dismissSnooze(client, chat.room, id);
      return;
    case "unarchive":
      return setTag(client, chat, ARCHIVE_TAG, false);
    case "mute":
    case "unmute":
      await client.setRoomMutePushRule("global", chat.id, action === "mute");
      return;
    case "read":
      return markRead(client, chat.room);
    case "unread":
      await client.setRoomAccountData(chat.id, MARKED_UNREAD as any, { unread: true } as any);
      return;
    case "trust":
      if (canTrust(chat)) await acceptChat(client, chat);
      return;
    case "leave":
      await client.leave(chat.id);
      failedInvites.delete(chat.id);
      await client.forget(chat.id);
      return;
  }
}
