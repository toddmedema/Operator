// A bridge encrypts what it sends with its own device, under other people's names. Instead of
// a warning on every such message, the device is pointed out once, like a new contact, until you
// mark it known, or reply if you've switched that on.
import type { MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";
import { EventShieldReason } from "matrix-js-sdk/lib/crypto-api";
import { botsIn } from "./contacts";

export interface NewDevice {
  /** The device's identity key, with the server whose users it sent as. */
  id: string;
  /** Who it sent as. */
  senders: string[];
  /** Whose device it is, when that can be found. */
  owner?: string;
  fingerprint?: string;
}

// Kept in this browser alone. A homeserver is what this warning guards against, so it must not
// be able to say which devices are known.
const storeKey = (client: MatrixClient) => `op-known-devices:${client.getSafeUserId()}`;

export function knownDevices(client: MatrixClient): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(storeKey(client)) ?? "[]");
    return new Set(Array.isArray(saved) ? saved : []);
  } catch {
    return new Set();
  }
}

const listeners = new Set<() => void>();
let revision = 0;
export const knownRevision = () => revision;
export function onKnownChange(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function markDevicesKnown(client: MatrixClient, ids: string[]) {
  if (!ids.length) return;
  try {
    localStorage.setItem(storeKey(client), JSON.stringify([...new Set([...knownDevices(client), ...ids])]));
  } catch (e) {
    return console.warn(e); // Unsaved, so the warning stays.
  }
  revision++;
  listeners.forEach((listener) => listener());
}

/**
 * Null when the message can't be tied to a device. The server is part of it because a bridge
 * only sends as users of its own homeserver: the same device under another's is new again.
 */
export function deviceId(event: MatrixEvent): string | null {
  const key = event.getSenderKey?.();
  if (!key) return null;
  const sender = event.getSender()!;
  return `${key} ${sender.slice(sender.indexOf(":") + 1)}`;
}

// Every sync looks through every chat again, so answers are kept until the crypto changes.
// One covers every message a sender made with one room key, and one every use of a device.
let answers = new WeakMap<MatrixClient, Map<string, Promise<any>>>();
export const forgetChecks = () => void (answers = new WeakMap());

function remember<T>(client: MatrixClient, key: string, ask: () => Promise<T>): Promise<T> {
  const known = answers.get(client) ?? new Map<string, Promise<any>>();
  answers.set(client, known);
  if (!known.has(key)) known.set(key, ask());
  return known.get(key)!;
}

function mismatched(client: MatrixClient, event: MatrixEvent): Promise<boolean> {
  const key = `${event.getRoomId()} ${event.getWireContent().session_id} ${event.getSender()}`;
  return remember(client, key, () =>
    Promise.resolve(client.getCrypto()?.getEncryptionInfoForEvent(event)).then(
      (info) => info?.shieldReason === EventShieldReason.MISMATCHED_SENDER,
      () => false,
    ),
  );
}

async function describe(client: MatrixClient, room: Room, curveKey: string) {
  // The room's bots first: a bridge's device is nearly always one of theirs.
  for (const users of [[...botsIn(room)], room.getMembers().map((m) => m.userId)]) {
    if (!users.length) continue;
    const devices = await client
      .getCrypto()
      ?.getUserDeviceInfo(users)
      .catch(() => undefined);
    for (const [owner, list] of devices ?? []) {
      for (const device of list.values()) {
        if (device.getIdentityKey() === curveKey) return { owner, fingerprint: device.getFingerprint() };
      }
    }
  }
}

/**
 * The devices not yet known that sent as someone else among these messages. Messages from
 * blocked people are hidden, so theirs don't count.
 */
export async function newDevices(client: MatrixClient, room: Room, events: MatrixEvent[]): Promise<NewDevice[]> {
  const known = knownDevices(client);
  const found = new Map<string, Set<string>>();
  for (const original of events) {
    const event = original.replacingEvent() ?? original;
    if (!event.isEncrypted() || event.isDecryptionFailure() || event.isRedacted() || event.status) continue;
    const id = deviceId(event);
    const sender = event.getSender()!;
    if (!id || known.has(id) || client.isUserIgnored(sender) || found.get(id)?.has(sender)) continue;
    if (!(await mismatched(client, event))) continue;
    found.set(id, (found.get(id) ?? new Set()).add(sender));
  }
  return Promise.all(
    [...found].map(async ([id, senders]) => ({
      id,
      senders: [...senders],
      ...(await remember(client, id, () => describe(client, room, id.split(" ")[0]))),
    })),
  );
}
