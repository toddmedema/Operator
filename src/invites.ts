// Rooms you've been invited to and not yet joined.
import { KnownMembership, type MatrixClient, type Room } from "matrix-js-sdk";
import { flagNewContact, rememberInvite } from "./contacts";
import { settings } from "./settings";

export interface Invite {
  room: Room;
  id: string;
  name: string;
  inviter: string | null;
}

/**
 * The invites waiting for you to answer, newest first. None while they're accepted automatically.
 * Those from people you've blocked are left out, as are spaces, which aren't listed.
 */
export function pendingInvites(client: MatrixClient): Invite[] {
  if (settings().autoJoin) return [];
  const me = client.getSafeUserId();
  return client
    .getVisibleRooms()
    .filter((room) => room.getMyMembership() === KnownMembership.Invite && !room.isSpaceRoom())
    .map((room) => {
      const event = room.getMember(me)?.events.member;
      return { room, id: room.roomId, name: room.name, inviter: event?.getSender() ?? null, ts: event?.getTs?.() ?? 0 };
    })
    .filter((invite) => !invite.inviter || !client.isUserIgnored(invite.inviter))
    .sort((a, b) => b.ts - a.ts);
}

/** Joins a room you were invited to, and flags it as a new contact. */
export async function joinInvite(client: MatrixClient, roomId: string, inviter: string | undefined) {
  const marker = rememberInvite(roomId, inviter, Date.now());
  await client.joinRoom(roomId, { acceptSharedHistory: true });
  await flagNewContact(client, roomId, marker).catch(() => console.warn("New contact marked locally only"));
}
