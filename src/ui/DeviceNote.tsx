import type { MatrixClient, Room } from "matrix-js-sdk";
import { canTrust, list, type Chat } from "../chats";
import type { NewDevice } from "../senders";

const spaced = (fingerprint: string) => fingerprint.replace(/.{4}(?=.)/g, "$& ");

// On one line and cut short, so that a name can't pass itself off as part of what the app says.
function senderName(client: MatrixClient, room: Room, userId: string) {
  if (userId === client.getSafeUserId()) return "you";
  return (room.getMember(userId)?.name ?? userId).replace(/\s+/g, " ").slice(0, 60);
}

/** What to ask before trusting the new devices in these chats, or null when they have none. */
export function trustQuestion(client: MatrixClient, chats: Chat[]): string | null {
  // A bridge's one device shows up in many chats, and is asked about once.
  const devices = new Map<string, NewDevice & { names: Map<string, string> }>();
  for (const chat of chats.filter(canTrust)) {
    for (const device of chat.newDevices) {
      const found = devices.get(device.id) ?? { ...device, names: new Map<string, string>() };
      devices.set(device.id, found);
      for (const id of device.senders) found.names.set(id, senderName(client, chat.room, id));
    }
  }
  if (!devices.size) return null;
  const described = [...devices.values()].map(
    ({ owner, fingerprint, names }) =>
      `${owner ?? "Another account’s device"} encrypts messages sent as ${list([...names.values()])}, as a bridge does.` +
      (fingerprint ? `\nFingerprint ${spaced(fingerprint)}` : ""),
  );
  const one = devices.size === 1;
  return [
    one ? "Trust this new device? Check that you expect it." : `Trust ${devices.size} new devices? Check that you expect them.`,
    ...described,
    `${one ? "It" : "They"} won’t be flagged again in any chat.`,
  ].join("\n\n");
}

interface Props {
  client: MatrixClient;
  room: Room;
  device: NewDevice;
}

/** What a chat's bar says about a device that sends as someone else. */
export function DeviceNote({ client, room, device }: Props) {
  const names = list(device.senders.map((id) => senderName(client, room, id)));
  return (
    <span className="device-note">
      New device: {device.owner ? <strong>{device.owner}</strong> : "another account’s device"} encrypts messages sent as{" "}
      <strong>{names}</strong>, as a bridge does. Check that you expect this.
      {device.fingerprint && (
        <span className="fingerprint muted small">Fingerprint {spaced(device.fingerprint)}</span>
      )}
    </span>
  );
}
