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
import { flagNewContact } from "./contacts";
import { SSO_KEY } from "./login";
import { clearSession, type Session } from "./session";

const SYNC_DB = "tm-sync";
const CRYPTO_PREFIX = "tm-crypto";

// Held only in memory, and only while secret storage is being read.
let secretStorageKey: [string, Uint8Array<ArrayBuffer>] | null = null;

/** Invites that could not be accepted, by room ID, with the reason. */
export const failedInvites = new Map<string, string>();

export async function startClient(session: Session, onLoggedOut: () => void): Promise<MatrixClient> {
  let store: MemoryStore = new MemoryStore({ localStorage: window.localStorage });
  try {
    const idb = new IndexedDBStore({ indexedDB: window.indexedDB, dbName: SYNC_DB, localStorage: window.localStorage });
    await idb.startup();
    store = idb;
  } catch (e) {
    console.warn("Sync cache unavailable, using memory", e);
  }

  const client = createClient({
    baseUrl: session.baseUrl,
    userId: session.userId,
    deviceId: session.deviceId,
    accessToken: session.accessToken,
    store,
    timelineSupport: true,
    verificationMethods: ["m.sas.v1"],
    cryptoCallbacks: {
      getSecretStorageKey: async ({ keys }) =>
        secretStorageKey && keys[secretStorageKey[0]] ? secretStorageKey : null,
    },
  });

  await initAsync();
  if (Tracing.isAvailable()) new Tracing(LoggerLevel.Warn).turnOn();
  await client.initRustCrypto({ storageKey: session.cryptoStorageKey, cryptoDatabasePrefix: CRYPTO_PREFIX });
  client.once(HttpApiEvent.SessionLoggedOut, onLoggedOut);
  autoAccept(client);
  void pruneAvatarCache().catch(() => {});
  await client.startClient({ initialSyncLimit: 20, lazyLoadMembers: true });
  return client;
}

/** Joins every invite as it arrives, one at a time to stay under rate limits. */
export function autoAccept(client: MatrixClient) {
  const queued = new Set<string>();
  let chain = Promise.resolve();

  const accept = (room: Room, attempt = 1) => {
    if (room.getMyMembership() !== KnownMembership.Invite || queued.has(room.roomId)) return;
    queued.add(room.roomId);
    chain = chain.then(async () => {
      try {
        const me = client.getSafeUserId();
        const inviter = room.getMember(me)?.events.member?.getSender();
        if (inviter && client.isUserIgnored(inviter)) {
          await client.leave(room.roomId);
        } else {
          await client.joinRoom(room.roomId, { acceptSharedHistory: true });
          if (inviter && inviter !== me) {
            await flagNewContact(client, room.roomId, inviter).catch((e) => {
              console.warn("Could not mark a new contact", e);
            });
          }
        }
        failedInvites.delete(room.roomId);
        queued.delete(room.roomId);
      } catch (e: any) {
        queued.delete(room.roomId);
        if (e?.httpStatus === 429 && attempt < 6) {
          const wait = e?.data?.retry_after_ms ?? 2000 * attempt;
          setTimeout(() => accept(room, attempt + 1), wait);
        } else {
          failedInvites.set(room.roomId, e?.data?.error ?? e?.message ?? "Join failed");
          client.emit(ClientEvent.Room, room);
        }
      }
    });
  };

  client.on(RoomEvent.MyMembership, (room) => accept(room));
  client.on(ClientEvent.Sync, (state) => {
    if (state === "PREPARED") client.getRooms().forEach((room) => accept(room));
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
  await clearSession();
  const names = new Set([
    "matrix-js-sdk:" + SYNC_DB,
    CRYPTO_PREFIX + "::matrix-sdk-crypto",
    CRYPTO_PREFIX + "::matrix-sdk-crypto-meta",
  ]);
  if (indexedDB.databases) {
    for (const { name } of await indexedDB.databases()) {
      if (name?.startsWith(CRYPTO_PREFIX + "::")) names.add(name);
    }
  }
  await Promise.all([...Array.from(names, deleteDatabase), clearAvatarCache()]);
  localStorage.clear();
}

// Reload first so even a partially initialized SDK releases its IndexedDB handles.
// Keep the marker through failures so a subsequent boot retries before loading any account.
const CLEANUP = "tm-cleanup";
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
  try {
    localStorage.setItem(CLEANUP, expired ? "expired" : "unconfirmed");
    sessionStorage.removeItem(SSO_KEY);
    if (client && !expired) {
      try {
        await Promise.race([client.logout(true), new Promise<never>((_, reject) => setTimeout(reject, 15_000))]);
        localStorage.setItem(CLEANUP, "revoked");
      } catch {
        // Retain the unconfirmed status across reload.
      }
    }
    window.location.replace("/");
  } catch {
    window.alert("Sign-out failed. Clear site data and revoke this session from another Matrix client.");
  }
}
