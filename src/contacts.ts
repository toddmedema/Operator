import type { MatrixClient, Room } from "matrix-js-sdk";

/** Room account data marking a chat that someone else's invite started and you haven't answered. */
export const NEW_CONTACT = "com.thematrix.new_contact";

interface NewContact {
  new?: boolean;
  inviter?: string;
}

const SENT = new Set(["m.room.message", "m.room.encrypted", "m.reaction", "m.sticker"]);

function record(room: Room): NewContact {
  return (room.getAccountData(NEW_CONTACT as any)?.getContent() as NewContact) ?? {};
}

export function flagNewContact(client: MatrixClient, roomId: string, inviter: string) {
  return client.setRoomAccountData(roomId, NEW_CONTACT as any, { new: true, inviter } as any);
}

export function markKnown(client: MatrixClient, room: Room) {
  return client.setRoomAccountData(room.roomId, NEW_CONTACT as any, { ...record(room), new: false } as any);
}

export const isFlagged = (room: Room) => record(room).new === true;

export function repliedIn(room: Room, me: string): boolean {
  return room
    .getLiveTimeline()
    .getEvents()
    .some((e) => e.getSender() === me && !e.status && SENT.has(e.getType()));
}

export const isNewContact = (room: Room, me: string) => isFlagged(room) && !repliedIn(room, me);

/** Bridge bots and other helpers that sit in a chat without being a person in it. */
export function botsIn(room: Room): Set<string> {
  const state = room.getLiveTimeline().getState("f" as any);
  const bots = new Set<string>();
  for (const type of ["m.bridge", "uk.half-shot.bridge"]) {
    for (const event of state?.getStateEvents(type) ?? []) {
      const bot = event.getContent().bridgebot;
      if (typeof bot === "string") bots.add(bot);
    }
  }
  for (const event of state?.getStateEvents("io.element.functional_members") ?? []) {
    const members = event.getContent().service_members;
    if (Array.isArray(members)) members.forEach((m) => typeof m === "string" && bots.add(m));
  }
  return bots;
}

const isPresent = (membership?: string) => membership === "join" || membership === "invite";

/** A one-to-one chat with someone blocked is hidden until they are unblocked. */
export function isBlockedChat(client: MatrixClient, room: Room): boolean {
  if (!client.getIgnoredUsers().length) return false;
  const me = client.getSafeUserId();
  const bots = botsIn(room);
  const present = room.getMembers().filter((m) => isPresent(m.membership) && m.userId !== me);
  const people = present.filter((m) => !bots.has(m.userId));
  // Members are loaded lazily, so trust the server's count over the list.
  const total = room.getJoinedMemberCount() + room.getInvitedMemberCount() - (present.length - people.length);
  return total <= 2 && people.length === 1 && client.isUserIgnored(people[0].userId);
}

async function others(client: MatrixClient, room: Room): Promise<string[]> {
  await room.loadMembersIfNeeded();
  const me = client.getSafeUserId();
  const bots = botsIn(room);
  return room
    .getMembers()
    .filter((m) => isPresent(m.membership) && m.userId !== me && !bots.has(m.userId))
    .map((m) => m.userId);
}

/**
 * Who "block" means for a whole chat: the other person in a one-to-one chat,
 * otherwise whoever invited you. Null when neither is known.
 */
export async function blockTarget(client: MatrixClient, room: Room) {
  const peers = await others(client, room);
  if (peers.length === 1) return { userId: peers[0], leave: true };
  const me = client.getSafeUserId();
  const inviter = record(room).inviter ?? room.getMember(me)?.events.member?.getSender();
  return inviter && inviter !== me ? { userId: inviter, leave: true } : null;
}

/** Whether blocking this sender should also leave: only when nobody else is in the chat. */
export async function isOneToOne(client: MatrixClient, room: Room, userId: string) {
  const peers = await others(client, room);
  return peers.length === 1 && peers[0] === userId;
}

/** Uses Matrix's ignore list, so the block also applies in Element. */
export async function block(client: MatrixClient, userId: string) {
  if (userId === client.getSafeUserId()) throw new Error("You can't block yourself.");
  await client.setIgnoredUsers([...new Set([...client.getIgnoredUsers(), userId])]);
}

export function unblock(client: MatrixClient, userId: string) {
  return client.setIgnoredUsers(client.getIgnoredUsers().filter((u) => u !== userId));
}

/** Asks first, then blocks and, if asked to, leaves. Returns what happened. */
export async function confirmAndBlock(
  client: MatrixClient,
  room: Room,
  userId: string,
  leave: boolean,
): Promise<"cancelled" | "blocked" | "left"> {
  const effect = leave ? " You will also leave this chat, and its history will be removed for you." : "";
  const bridged = leave && botsIn(room).size ? " On a bridged chat, leaving may also affect the other network." : "";
  if (!window.confirm(`Block ${userId}? Their messages and invites will be hidden, here and in Element.${effect}${bridged}`))
    return "cancelled";
  await block(client, userId);
  if (!leave) return "blocked";
  await client.leave(room.roomId);
  await client.forget(room.roomId);
  return "left";
}
