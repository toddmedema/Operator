import type { MatrixClient, Room } from "matrix-js-sdk";

/** Room account data marking a chat that someone else's invite started and you haven't answered. */
export const NEW_CONTACT = "com.thematrix.new_contact";

interface NewContact {
  new?: boolean;
  inviter?: string;
  since?: number;
}

const SENT = new Set(["m.room.message", "m.sticker"]);
const pendingKey = (roomId: string) => "tm-pending:" + roomId;
const pending = new Map<string, NewContact>();

export function rememberInvite(roomId: string, inviter: string | undefined, since: number) {
  const marker = { new: true, inviter, since };
  pending.set(roomId, marker);
  try {
    localStorage.setItem(pendingKey(roomId), JSON.stringify(marker));
  } catch {
    /* retain in memory */
  }
  return marker;
}

export function clearPendingContacts() {
  pending.clear();
}

function forgetMarker(roomId: string) {
  pending.delete(roomId);
  try {
    localStorage.removeItem(pendingKey(roomId));
  } catch {
    /* Keep the warning if storage fails. */
  }
}

export function record(room: Room): NewContact {
  const synced = (room.getAccountData(NEW_CONTACT as any)?.getContent() as NewContact) ?? {};
  let local = pending.get(room.roomId);
  if (!local) {
    try {
      const saved = localStorage.getItem(pendingKey(room.roomId));
      if (saved) local = JSON.parse(saved);
    } catch {
      /* storage unavailable */
    }
  }
  if (local && (local.since ?? 0) > (synced.since ?? 0)) return local;
  return synced;
}

// Only retire the local fallback once /sync has actually echoed the marker.
export function contactSynced(room: Room) {
  const synced = room.getAccountData(NEW_CONTACT as any)?.getContent() as NewContact | undefined;
  if (synced?.since && record(room).since === synced.since) forgetMarker(room.roomId);
}

export async function flagNewContact(client: MatrixClient, roomId: string, marker: NewContact) {
  await client.setRoomAccountData(roomId, NEW_CONTACT as any, marker as any);
}

export async function markKnown(client: MatrixClient, room: Room) {
  const before = record(room);
  await client.setRoomAccountData(room.roomId, NEW_CONTACT as any, { ...before, new: false } as any);
  contactSynced(room);
}

export const isFlagged = (room: Room) => record(room).new === true;

export function repliedIn(room: Room, me: string): boolean {
  const since = record(room).since ?? 0;
  return room
    .getLiveTimeline()
    .getEvents()
    .some(
      (e) =>
        e.getSender() === me && !e.status && e.getTs() > since && SENT.has(e.getType()) && !e.isRelation("m.replace"),
    );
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
  const present = room.getMembers().filter((m) => isPresent(m.membership) && m.userId !== me);
  const total = room.getJoinedMemberCount() + room.getInvitedMemberCount();
  return total <= 2 && present.length === 1 && client.isUserIgnored(present[0].userId);
}

async function others(client: MatrixClient, room: Room): Promise<string[]> {
  await room.loadMembersIfNeeded();
  const me = client.getSafeUserId();
  return room
    .getMembers()
    .filter((m) => isPresent(m.membership) && m.userId !== me)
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
  const effect = leave
    ? " You will also leave this chat, and its history will be removed for you."
    : " They can still read what you send in this room.";
  const bridged = leave && botsIn(room).size ? " On a bridged chat, leaving may also affect the other network." : "";
  if (
    !window.confirm(
      `Block ${userId}? Their messages and invites will be hidden, here and in Element.${effect}${bridged}`,
    )
  )
    return "cancelled";
  await block(client, userId);
  if (!leave) return "blocked";
  await client.leave(room.roomId);
  await client.forget(room.roomId);
  return "left";
}
