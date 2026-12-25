import {
  ClientEvent,
  createClient,
  IndexedDBStore,
  KnownMembership,
  MemoryStore,
  RoomEvent,
  HttpApiEvent,
  type MatrixClient,
  type Room,
} from "matrix-js-sdk";
import { initAsync, LoggerLevel, Tracing } from "@matrix-org/matrix-sdk-crypto-wasm";
import { decodeRecoveryKey, deriveRecoveryKeyFromPassphrase } from "matrix-js-sdk/lib/crypto-api";
import { clearAvatarCache, pruneAvatarCache } from "./avatars";
import { installDeliveryPolicy } from "./recipients";
import { boundedSdkFetch } from "./media";
import { clearPendingContacts, contactSynced, NEW_CONTACT } from "./contacts";
import { joinInvite } from "./invites";
import { onSettingsChange, settings } from "./settings";
import { SSO_KEY } from "./login";
import { clearSession, type Session } from "./session";
import { OLD_AVATARS, OLD_DATABASES } from "./oldStorage";

const SYNC_DB = "op-sync";
const CRYPTO_PREFIX = "op-crypto";

// Held only in memory, and only while secret storage is being read.
let secretStorageKey: [string, Uint8Array<ArrayBuffer>] | null = null;

/** Invites that could not be accepted, by room ID, with the reason. */
export const failedInvites = new Map<string, string>();

/** Moves the client onto the on-disk sync cache, or leaves it in memory if IndexedDB can't be used. */
async function openSyncCache(client: MatrixClient) {
  const memory = client.store;
  try {
    client.store = new IndexedDBStore({
      indexedDB: window.indexedDB,
      dbName: SYNC_DB,
      localStorage: window.localStorage,
    });
    // Must follow the line above: restoring saved presence needs the store to have a client.
    await client.store.startup();
  } catch (e) {
    console.warn("Sync cache unavailable, using memory", e);
    client.store = memory;
  }
}

export async function startClient(session: Session, onLoggedOut: () => void): Promise<MatrixClient> {
  const client = createClient({
    baseUrl: session.baseUrl,
    fetchFn: boundedSdkFetch,
    userId: session.userId,
    deviceId: session.deviceId,
    accessToken: session.accessToken,
    store: new MemoryStore({ localStorage: window.localStorage }),
    timelineSupport: true,
    verificationMethods: ["m.sas.v1"],
    cryptoCallbacks: {
      getSecretStorageKey: async ({ keys }) =>
        secretStorageKey && keys[secretStorageKey[0]] ? secretStorageKey : null,
    },
  });
  await openSyncCache(client);

  await initAsync();
  if (Tracing.isAvailable()) new Tracing(LoggerLevel.Warn).turnOn();
  await client.initRustCrypto({ storageKey: session.cryptoStorageKey, cryptoDatabasePrefix: CRYPTO_PREFIX });
  installDeliveryPolicy(client);
  client.once(HttpApiEvent.SessionLoggedOut, onLoggedOut);
  autoAccept(client);
  void pruneAvatarCache().catch(() => {});
  await client.startClient({ initialSyncLimit: 24, lazyLoadMembers: true });
  return client;
}

/**
 * While you have that switched on, joins every invite the server reports, one at a time to stay under
 * rate limits. Returns what stops it following the setting.
 */
export function autoAccept(client: MatrixClient) {
  // Overflow remains in the SDK's room list and is picked up as space opens.
  const queue = new Map<string, Room>();
  let attempted = new WeakMap<Room, string>();
  let overflow = false;
  let running = false;
  // The sync cache can hold invites answered since it was saved, so wait for the server.
  let current = false;
  const me = client.getSafeUserId();
  const inviteId = (room: Room) => room.getMember(me)?.events.member?.getId?.() ?? room.roomId;
  function enqueue(room: Room) {
    if (!current) return;
    if (room.getMyMembership() !== KnownMembership.Invite) {
      attempted.delete(room);
      return;
    }
    if (!settings().autoJoin) return;
    if (attempted.get(room) === inviteId(room) || queue.has(room.roomId)) return;
    if (queue.size >= 64) {
      overflow = true;
      return;
    }
    queue.set(room.roomId, room);
    if (!running) void drain();
  }
  async function drain() {
    running = true;
    while (queue.size) {
      const room = queue.values().next().value!;
      const id = room.roomId;
      queue.delete(id);
      const event = room.getMember(me)?.events.member;
      const inviter = event?.getSender();
      const invite = inviteId(room);
      attempted.set(room, invite);
      for (let attempt = 1; attempt <= 6; attempt++) {
        // Switched off while waiting to try again, say.
        if (!settings().autoJoin) break;
        if (room.getMyMembership() !== KnownMembership.Invite || inviteId(room) !== invite) break;
        try {
          if (inviter && client.isUserIgnored(inviter)) {
            await client.leave(id);
          } else await joinInvite(client, id, inviter);
          failedInvites.delete(id);
          break;
        } catch (e: any) {
          if (e?.httpStatus === 429 && attempt < 6) {
            const wait = Math.min(60_000, Math.max(1000, Number(e?.data?.retry_after_ms) || 2000 * attempt));
            await new Promise((resolve) => setTimeout(resolve, wait));
          } else if (settings().autoJoin) {
            if (failedInvites.size >= 256) failedInvites.delete(failedInvites.keys().next().value!);
            failedInvites.set(id, e?.data?.error ?? e?.message ?? "Join failed");
            client.emit(ClientEvent.Room, room);
            break;
          }
        }
      }
      if (!queue.size && overflow) {
        overflow = false;
        client.getRooms().forEach(enqueue);
      }
    }
    running = false;
  }
  client.on(RoomEvent.AccountData, (event, room) => {
    if (event.getType() === NEW_CONTACT) contactSynced(room);
  });
  client.on(RoomEvent.MyMembership, enqueue);
  client.on(ClientEvent.Sync, (state, _previous, data) => {
    if (state !== "PREPARED" || data?.fromCache) return;
    current = true;
    client.getRooms().forEach(enqueue);
  });
  return onSettingsChange(() => {
    if (settings().autoJoin) return client.getRooms().forEach(enqueue);
    // Off: what's waiting is yours to answer, and switching back on tries everything afresh.
    queue.clear();
    overflow = false;
    attempted = new WeakMap();
    failedInvites.clear();
  });
}

/** What to tell the user about restoring old message keys. */
export interface RestoreStatus {
  kind: "working" | "done" | "failed";
  text: string;
  /** Set while keys are being imported. */
  progress?: { done: number; total: number };
}

const keys = (n: number) => `${n} message ${n === 1 ? "key" : "keys"}`;
const reason = (e: any) => e?.data?.error ?? e?.message ?? String(e);

const restoring = new WeakMap<MatrixClient, Promise<void>>();

let restores = 0;
const onRestore = new Set<() => void>();

/** Counts the times old keys have been restored, after which what couldn't be decrypted is worth another go. */
export const keyRestores = {
  count: () => restores,
  subscribe: (listener: () => void) => {
    onRestore.add(listener);
    return () => void onRestore.delete(listener);
  },
};

/** Restores message keys from the server backup, reporting every outcome. */
export function restoreKeys(client: MatrixClient, report: (status: RestoreStatus) => void): Promise<void> {
  // The recovery key form and the arrival of the backup key can both ask at once.
  let running = restoring.get(client);
  if (!running) {
    running = runRestore(client, report).finally(() => restoring.delete(client));
    restoring.set(client, running);
  }
  return running;
}

async function runRestore(client: MatrixClient, report: (status: RestoreStatus) => void): Promise<void> {
  const crypto = client.getCrypto()!;
  // Reported before any request, so the screen never looks idle or stuck in between.
  report({ kind: "working", text: "Restoring older message keys…" });
  try {
    if (!(await crypto.checkKeyBackupAndEnable())) {
      report({ kind: "failed", text: "There is no usable key backup, so older messages may stay unreadable." });
      return;
    }
    const { total, imported } = await crypto.restoreKeyBackup({
      progressCallback: (p) => {
        if (!("total" in p)) return; // the download stage has no counts
        const done = p.successes + p.failures;
        report({
          kind: "working",
          text: `Restoring older message keys… ${done} of ${p.total}`,
          progress: { done, total: p.total },
        });
      },
    });
    report(
      imported < total
        ? { kind: "failed", text: `Only ${imported} of ${keys(total)} could be restored.` }
        : { kind: "done", text: `Restored ${keys(imported)}.` },
    );
  } catch (e) {
    console.warn("Key restore failed", e);
    report({ kind: "failed", text: `Older message keys could not be restored: ${reason(e)}` });
  } finally {
    restores++;
    onRestore.forEach((listener) => listener());
  }
}

/** True when there is a key backup that this session has no working key for. */
export async function isBackupLocked(client: MatrixClient): Promise<boolean> {
  const crypto = client.getCrypto()!;
  const info = await crypto.getKeyBackupInfo();
  return !!info?.version && !(await crypto.isKeyBackupTrusted(info)).matchesDecryptionKey;
}

/** Calls `problem` if the first sync errors or drags on. Resolves when it succeeds. */
export function firstSync(client: MatrixClient, problem: (text: string) => void, slowMs = 60_000): Promise<void> {
  return new Promise((resolve) => {
    const slow = setTimeout(() => problem("The first sync is taking longer than usual. Still trying…"), slowMs);
    const onSync = (state: string | null) => {
      if (state === "PREPARED" || state === "SYNCING") {
        clearTimeout(slow);
        client.off(ClientEvent.Sync, onSync);
        resolve();
      } else if (state === "ERROR") {
        problem("Can’t reach your homeserver. Still trying…");
      }
    };
    client.on(ClientEvent.Sync, onSync);
    onSync(client.getSyncState());
  });
}

/**
 * Verifies this session with the account's recovery key or passphrase, then
 * restores message keys from the server backup.
 */
export async function unlockWithRecoveryKey(
  client: MatrixClient,
  input: string,
  report: (status: RestoreStatus) => void = () => {},
): Promise<void> {
  const crypto = client.getCrypto()!;
  const found = await client.secretStorage.getKey();
  if (!found) throw new Error("This account has no recovery key set up. Create one in Element first.");
  const [keyId, info] = found;

  let key: Uint8Array<ArrayBuffer>;
  const passphrase = (info as any).passphrase;
  try {
    key = decodeRecoveryKey(input.trim());
  } catch {
    if (!passphrase) throw new Error("That is not a valid recovery key.");
    key = await deriveRecoveryKeyFromPassphrase(input, passphrase.salt, passphrase.iterations, passphrase.bits);
  }
  if (!(await client.secretStorage.checkKey(key, info as any))) throw new Error("Wrong recovery key or passphrase.");

  secretStorageKey = [keyId, key];
  try {
    // Without keys already in secret storage, bootstrapping would replace the
    // account's identity, so refuse instead.
    for (const name of [
      "m.cross_signing.master",
      "m.cross_signing.self_signing",
      "m.cross_signing.user_signing",
    ] as const) {
      if (!(await client.secretStorage.get(name))) {
        throw new Error("Incomplete cross-signing keys. Verify with another session instead.");
      }
    }
    await crypto.bootstrapCrossSigning({});
    try {
      await crypto.loadSessionBackupPrivateKeyFromSecretStorage();
    } catch (e) {
      console.warn("No key backup", e);
      report({ kind: "failed", text: `Verified, but the key backup could not be opened: ${reason(e)}` });
      return;
    }
    // Not awaited: a large backup takes a while, and verification is already done.
    void restoreKeys(client, report);
  } finally {
    secretStorageKey = null;
  }
}

export async function isThisDeviceVerified(client: MatrixClient): Promise<boolean> {
  const status = await client.getCrypto()!.getDeviceVerificationStatus(client.getSafeUserId(), client.getDeviceId()!);
  return !!status?.crossSigningVerified;
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(new Error("Local data deletion failed. Retry or clear site data."));
    req.onblocked = () => reject(new Error("Local data deletion blocked. Close other tabs and retry."));
  });
}

export async function wipeLocalData(): Promise<void> {
  clearPendingContacts();
  failedInvites.clear();
  const names = new Set([
    "matrix-js-sdk:" + SYNC_DB,
    CRYPTO_PREFIX + "::matrix-sdk-crypto",
    CRYPTO_PREFIX + "::matrix-sdk-crypto-meta",
    ...OLD_DATABASES,
  ]);
  if (indexedDB.databases) {
    for (const { name } of await indexedDB.databases().catch(() => [])) {
      if (name?.startsWith(CRYPTO_PREFIX + "::")) names.add(name);
    }
  }
  const results = await Promise.allSettled([clearSession(), ...Array.from(names, deleteDatabase), clearAvatarCache()]);
  await globalThis.caches?.delete(OLD_AVATARS);
  for (const result of results) if (result.status === "rejected") throw result.reason;
  localStorage.clear();
  sessionStorage.clear();
}

// Retry after navigation if an SDK handle prevented immediate deletion.
// Keep the marker through failures so a subsequent boot retries before loading any account.
const CLEANUP = "op-cleanup";
export async function finishLogout() {
  const status = localStorage.getItem(CLEANUP);
  if (!status) return;
  await wipeLocalData();
  if (status === "unconfirmed") {
    window.alert(
      "Local data cleared. Server sign-out could not be confirmed. Revoke this session from another Matrix client.",
    );
  }
}

export async function logout(client: MatrixClient | null, expired = false): Promise<void> {
  let status = expired ? "expired" : "unconfirmed";
  const remember = () => {
    try {
      localStorage.setItem(CLEANUP, status);
    } catch {
      /* still try deletion and revocation */
    }
  };
  remember();
  try {
    sessionStorage.removeItem(SSO_KEY);
  } catch {
    /* unavailable */
  }
  // Revocation must not depend on IndexedDB being available, or vice versa.
  const clearing = clearSession().catch(() => {});
  if (client && !expired) {
    try {
      await Promise.race([client.logout(true), new Promise<never>((_, reject) => setTimeout(reject, 15_000))]);
      status = "revoked";
      remember();
    } catch {
      /* warn independently of local deletion */
    }
  }
  await clearing;
  try {
    await client?.store?.destroy();
  } catch {
    /* deletion below will detect open handles */
  }
  try {
    await wipeLocalData();
    if (status === "unconfirmed")
      window.alert(
        "Local data cleared. Server sign-out could not be confirmed. Revoke this session from another Matrix client.",
      );
  } catch {
    remember();
    window.alert(
      "Local cleanup incomplete. Close other tabs and reopen to retry, or clear site data." +
        (status === "unconfirmed" ? " Revoke this session from another Matrix client." : ""),
    );
  }
  window.location.replace("/");
}
