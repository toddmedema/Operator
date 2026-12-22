import type { MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";
import { AllDevicesIsolationMode, OnlySignedDevicesIsolationMode } from "matrix-js-sdk/lib/crypto-api";
import type { CryptoBackend } from "matrix-js-sdk/lib/common-crypto/CryptoBackend";

export interface Recipient {
  id: string;
  invited: boolean;
  blocked: boolean;
}

export async function audience(client: MatrixClient, room: Room): Promise<Recipient[]> {
  return (await room.getEncryptionTargetMembers()).map((m) => ({
    id: m.userId,
    invited: m.membership === "invite",
    blocked: client.isUserIgnored(m.userId),
  }));
}

async function checkRecipients(client: MatrixClient, members: Recipient[]) {
  const crypto = client.getCrypto()!;
  for (const { id } of members) {
    if ((await crypto.getUserVerificationStatus(id)).needsUserApproval)
      throw new Error("Review the changed identity for " + id + " before sending.");
  }
  const sensitive = members.filter((m) => m.blocked || m.invited);
  if (
    sensitive.length &&
    !window.confirm(
      "These people can still receive messages in this room:\n" +
        sensitive.map((m) => m.id + (m.blocked ? " (blocked)" : " (invited)")).join("\n") +
        "\nSend anyway?",
    )
  )
    throw new Error("Send cancelled.");
}

// A room label is not proof of a bridge. With the trusted-device strategy
// the SDK enforces the allowlist even if it discovers new devices mid-send.
async function deliveryPolicy(client: MatrixClient, members: Recipient[]) {
  const crypto = client.getCrypto()!;
  await checkRecipients(client, members);
  const peers = members.filter((m) => m.id !== client.getSafeUserId());
  const devices = await crypto.getUserDeviceInfo(
    peers.map((m) => m.id),
    true,
  );
  const unsignedOnly: string[] = [];
  const candidates: { id: string; deviceId: string; fingerprint: string }[] = [];
  let requiresSigned = false;
  for (const { id, blocked, invited } of peers) {
    let signed = false;
    let hasUntrustedSignature = false;
    let trusted = false;
    const unsigned = [];
    const list = devices.get(id);
    if (!list) throw new Error("Missing device list for " + id + ". Retry shortly.");
    // Virtual users on bridges often have no devices. Only the bot receives keys.
    if (!list.size) continue;
    for (const [deviceId, device] of list) {
      const status = await crypto.getDeviceVerificationStatus(id, deviceId);
      const fingerprint = device.getFingerprint();
      if (!status || !fingerprint) throw new Error("Device check incomplete. Retry shortly.");
      if (status.blocked) continue;
      if (status.signedByOwner) {
        signed = true;
        if (!status.crossSigningVerified && !status.localVerified) hasUntrustedSignature = true;
      } else if (status.localVerified) trusted = true;
      else unsigned.push({ id, deviceId, fingerprint });
    }
    if (signed) {
      if (hasUntrustedSignature) requiresSigned = true;
      continue;
    }
    if (!trusted && !unsigned.length) continue;
    if (blocked || invited) {
      requiresSigned = true;
      continue;
    }
    unsignedOnly.push(id);
    if (!trusted) candidates.push(...unsigned);
  }
  if (!unsignedOnly.length) return "signed";
  if (requiresSigned || candidates.length > 12) {
    if (
      !window.confirm(
        "Send to signed devices only? Unsigned recipients may miss this message, including " +
          unsignedOnly.slice(0, 4).join(", "),
      )
    )
      throw new Error("Send cancelled.");
    return "signed";
  }
  const needsApproval = new Set(candidates.map((c) => c.id));
  for (const { id, deviceId, fingerprint } of candidates) {
    if (
      !window.confirm(
        "Unsigned device. Only trust a bridge after checking this fingerprint independently. This marks the device trusted across rooms in this browser until sign-out or revocation.\n\n" +
          JSON.stringify([id, deviceId]) +
          "\n" +
          fingerprint +
          "\n\nHave you verified this device and want to trust it?",
      )
    )
      continue;
    const current = (await crypto.getUserDeviceInfo([id])).get(id)?.get(deviceId);
    if (current?.getFingerprint() !== fingerprint) throw new Error("Device changed. Review it again.");
    await crypto.setDeviceVerified(id, deviceId, true);
    needsApproval.delete(id);
  }
  if (needsApproval.size) throw new Error("Unsigned device was not approved. Message not sent.");
  return "trusted";
}

let trustRevision = 0;

export async function revokeBridgeTrust(client: MatrixClient, room: Room) {
  const crypto = client.getCrypto()!;
  const peers = (await audience(client, room)).map((m) => m.id).filter((id) => id !== client.getSafeUserId());
  const devices = await crypto.getUserDeviceInfo(peers);
  let found = false;
  for (const [id, list] of devices) {
    for (const [deviceId, device] of list) {
      const status = await crypto.getDeviceVerificationStatus(id, deviceId);
      if (!status?.localVerified || status.signedByOwner) continue;
      found = true;
      if (
        window.confirm(
          "Remove local trust in this device across all rooms?\n" +
            JSON.stringify([id, deviceId]) +
            "\n" +
            device.getFingerprint(),
        )
      ) {
        await crypto.setDeviceVerified(id, deviceId, false);
        trustRevision++;
        await crypto.forceDiscardSession(room.roomId);
      }
    }
  }
  if (!found) window.alert("No locally trusted unsigned devices for other members.");
}

/**
 * SDK 45 uses one isolation setting for reading and sending. Its RustCrypto
 * encryptEvent captures the strategy synchronously before the first await.
 * Scope the strategy to that dispatch only, so inbound unsigned bridge messages
 * remain readable even during another room's send. Keep unguarded paths strict.
 */
export function installDeliveryPolicy(client: MatrixClient) {
  const crypto = client.getCrypto()! as CryptoBackend;
  const trusted = new AllDevicesIsolationMode(false);
  const signed = new OnlySignedDevicesIsolationMode();
  crypto.setDeviceIsolationMode(trusted);
  crypto.globalBlacklistUnverifiedDevices = true;
  const encrypt = crypto.encryptEvent.bind(crypto);

  const previous = new WeakMap<Room, string>();
  const pending = new Map<string, Promise<void>>();
  crypto.encryptEvent = (event: MatrixEvent, room: Room) => {
    const id = room.roomId;
    const send = async () => {
      const members = await audience(client, room);
      if (!members.length) throw new Error("Recipient check incomplete.");
      const policy = await deliveryPolicy(client, members);
      // Rotate on first use and when an exception changes, so a previously
      // shared session key never carries over to stricter recipients.
      // Trust can be revoked in another room. Don't reuse a bridge session
      // across sends after the local device trust set changes.
      const policyKey = policy === "signed" ? policy : policy + trustRevision;
      if (previous.get(room) !== policyKey) await crypto.forceDiscardSession(id);
      for (const { id } of members) {
        if ((await crypto.getUserVerificationStatus(id)).needsUserApproval)
          throw new Error("Identity changed. Review before sending.");
      }
      if (JSON.stringify(members) !== JSON.stringify(await audience(client, room)))
        throw new Error("Recipients changed. Review the room before sending.");
      if (room.getBlacklistUnverifiedDevices() === false) throw new Error("Unsafe room device policy.");
      previous.set(room, policyKey);
      crypto.setDeviceIsolationMode(policy === "signed" ? signed : trusted);

      try {
        return encrypt(event, room);
      } finally {
        crypto.setDeviceIsolationMode(trusted);
      }
    };
    const result = (pending.get(id) ?? Promise.resolve()).then(send, send);
    pending.set(id, result);
    const done = () => {
      if (pending.get(id) === result) pending.delete(id);
    };
    void result.then(done, done);
    return result;
  };
}
