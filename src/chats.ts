import { EventTimeline, KnownMembership, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { failedInvites } from "./matrix";
import { botsIn, isBlockedChat, isNewContact, markKnown, record } from "./contacts";
import { markDevicesKnown, type NewDevice } from "./senders";
import { isMine, myIds } from "./own";
import { plainBody } from "./content";

export interface Chat {
  room: Room;
  id: string;
  name: string;
  originalName: string;
  network: string | null;
  preview: string;
  ts: number;
  unread: boolean;
  count: number;
  highlight: boolean;
  pinned: boolean;
  archived: boolean;
  muted: boolean;
  failed: string | null;
  isNew: boolean;
  /** Devices not yet known that send here as someone else. */
  newDevices: NewDevice[];
  inviter: string | null;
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

const SHOWN = new Set(["m.room.message", "m.room.encrypted", "m.sticker"]);

export function isDisplayable(event: MatrixEvent): boolean {
  return SHOWN.has(event.getType()) && !event.isRelation("m.replace");
}

// Nicknames stay in this browser; they are never sent to the server.
const nickKey = (client: MatrixClient) => `tm-names:${client.getSafeUserId()}`;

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

/** Network name of a bridged chat (Google Voice, WhatsApp, ...), if the bridge declares one. */
function network(room: Room): string | null {
  const state = room.getLiveTimeline().getState(EventTimeline.FORWARDS);
  for (const type of ["m.bridge", "uk.half-shot.bridge"]) {
    const protocol = state?.getStateEvents(type)[0]?.getContent().protocol;
    const name = protocol?.displayname ?? protocol?.id;
    // Messenger's bridge gives its parent company's name too, which only takes up room.
    if (typeof name === "string") return name === "Facebook Messenger" ? "Messenger" : name;
  }
  return null;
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

/** Every person and group, from every network, in one list. Spaces are only containers, so they are left out. */
export function buildChats(client: MatrixClient, devices?: Map<string, NewDevice[]>): Chat[] {
  const me = client.getSafeUserId();
  const mine = myIds(client);
  const names = nicknames(client);
  const muted = mutedRooms(client);
  const chats: Chat[] = [];

  for (const room of client.getVisibleRooms()) {
    if (room.isSpaceRoom() || isBlockedChat(client, room)) continue;
    const membership = room.getMyMembership();
    const failed = membership === KnownMembership.Invite ? (failedInvites.get(room.roomId) ?? null) : null;
    if (membership !== KnownMembership.Join && !failed) continue;

    const last = lastMessage(room, (userId) => client.isUserIgnored(userId));
    const from = last?.getSender();
    // Having written from another app, you've seen the chat, though the server counts that message as new.
    const yours = !!last && isMine(room, last, mine);
    const elsewhere = yours && from !== me;
    const count = elsewhere ? 0 : (room.getUnreadNotificationCount() ?? 0);
    const marked = !!(room.getAccountData(MARKED_UNREAD) as any)?.getContent().unread;
    const unseen = !!last && !yours && !room.hasUserReadEvent(me, last.getId()!);
    let preview = failed ? `Could not join: ${failed}` : "";
    if (last) {
      const sender = yours ? "You" : (last.sender?.name ?? from!);
      preview = `${sender}: ${last.isRedacted() ? "Message deleted" : plainBody(last)}`;
    }

    chats.push({
      room,
      id: room.roomId,
      name: names[room.roomId] ?? room.name,
      originalName: room.name,
      network: network(room),
      preview: preview.slice(0, 140),
      ts: last?.getTs() ?? Math.max(room.getLastActiveTimestamp(), 0),
      unread: marked || count > 0 || unseen,
      count,
      highlight: !elsewhere && (room.getUnreadNotificationCount("highlight" as any) ?? 0) > 0,
      pinned: PIN_TAG in room.tags,
      archived: ARCHIVE_TAG in room.tags,
      muted: muted.has(room.roomId),
      failed,
      isNew: !!failed || isNewContact(room, me),
      newDevices: devices?.get(room.roomId) ?? [],
      inviter: record(room).inviter ?? null,
    });
  }

  return chats.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.ts - a.ts);
}

/** Whether a chat mentions `q`, which is in lower case already. */
export const matches = (chat: Chat, q: string) =>
  [chat.name, chat.originalName, chat.network ?? "", chat.preview].some((s) => s.toLowerCase().includes(q));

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
 * The "Seen" notes under your messages, by message ID. Each person counts under the latest of
 * yours they have read, unless they have written since: the reply already shows it.
 */
export function seenNotes(client: MatrixClient, room: Room): Map<string, { text: string; names: string }> {
  const me = client.getSafeUserId();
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
  const readers = new Map<string, string[]>();
  for (const { userId, name, membership } of room.getMembers()) {
    if (membership !== KnownMembership.Join || own.has(userId) || bots.has(userId) || client.isUserIgnored(userId))
      continue;
    const upTo = position.get(room.getEventReadUpTo(userId) ?? "");
    const seen = upTo === undefined ? -1 : mine[upTo];
    if (seen < 0 || (spoke.get(userId) ?? -1) > seen) continue;
    const id = events[seen].getId()!;
    readers.set(id, [...(readers.get(id) ?? []), name]);
  }

  // Neither bots nor your accounts on other networks make it a group.
  const extras = [...new Set([...bots, ...own])].filter(
    (id) => id !== me && room.getMember(id)?.membership === KnownMembership.Join,
  );
  const oneToOne = room.getJoinedMemberCount() - extras.length <= 2;
  return new Map(
    [...readers].map(([id, names]) => [
      id,
      { text: oneToOne ? "Seen" : `Seen by ${list(names)}`, names: names.join(", ") },
    ]),
  );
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

export type Action = "pin" | "unpin" | "archive" | "unarchive" | "mute" | "unmute" | "read" | "unread" | "trust" | "leave";

export async function applyAction(client: MatrixClient, chat: Chat, action: Action) {
  switch (action) {
    case "pin":
    case "unpin":
      return setTag(client, chat, PIN_TAG, action === "pin");
    case "archive":
      await setTag(client, chat, PIN_TAG, false);
      return setTag(client, chat, ARCHIVE_TAG, true);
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
