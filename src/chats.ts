import { EventTimeline, KnownMembership, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { failedInvites } from "./matrix";
import { isBlockedChat, isNewContact, NEW_CONTACT } from "./contacts";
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
  inviter: string | null;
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
    if (typeof name === "string") return name;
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
export function buildChats(client: MatrixClient): Chat[] {
  const me = client.getSafeUserId();
  const names = nicknames(client);
  const muted = mutedRooms(client);
  const chats: Chat[] = [];

  for (const room of client.getVisibleRooms()) {
    if (room.isSpaceRoom() || isBlockedChat(client, room)) continue;
    const membership = room.getMyMembership();
    const failed = membership === KnownMembership.Invite ? (failedInvites.get(room.roomId) ?? null) : null;
    if (membership !== KnownMembership.Join && !failed) continue;

    const last = lastMessage(room, (userId) => client.isUserIgnored(userId));
    const count = room.getUnreadNotificationCount() ?? 0;
    const marked = !!(room.getAccountData(MARKED_UNREAD) as any)?.getContent().unread;
    const unseen = !!last && last.getSender() !== me && !room.hasUserReadEvent(me, last.getId()!);
    let preview = failed ? `Could not join: ${failed}` : "";
    if (last) {
      const sender = last.getSender() === me ? "You" : (last.sender?.name ?? last.getSender()!);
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
      highlight: (room.getUnreadNotificationCount("highlight" as any) ?? 0) > 0,
      pinned: PIN_TAG in room.tags,
      archived: ARCHIVE_TAG in room.tags,
      muted: muted.has(room.roomId),
      failed,
      isNew: !!failed || isNewContact(room, me),
      inviter: (room.getAccountData(NEW_CONTACT as any)?.getContent() as any)?.inviter ?? null,
    });
  }

  return chats.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.ts - a.ts);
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

export type Action = "pin" | "unpin" | "archive" | "unarchive" | "mute" | "unmute" | "read" | "unread" | "leave";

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
    case "leave":
      await client.leave(chat.id);
      failedInvites.delete(chat.id);
      await client.forget(chat.id);
      return;
  }
}
