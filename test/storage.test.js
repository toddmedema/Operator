import { afterEach, expect, test, vi } from "vitest";
import { encodeRecoveryKey } from "matrix-js-sdk/lib/crypto-api/recovery-key.js";
import { finishLogout, logout, unlockWithRecoveryKey, wipeLocalData } from "../src/matrix";
import { loadMedia } from "../src/media";
import { encryptAttachment } from "matrix-encrypt-attachment";
import { completeSso, startSso } from "../src/login";

vi.mock("../src/session", () => ({ clearSession: vi.fn(async () => {}) }));
vi.mock("../src/settings", () => ({
  settings: () => ({ autoJoin: true, autoTrust: false }),
  onSettingsChange: () => () => {},
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test.each(["master", "self_signing", "user_signing"])("no identity reset when %s is missing", async (missing) => {
  const bootstrapCrossSigning = vi.fn();
  const client = {
    getCrypto: () => ({ bootstrapCrossSigning }),
    secretStorage: {
      getKey: async () => ["key", {}],
      checkKey: async () => true,
      get: async (name) => (name === "m.cross_signing." + missing ? undefined : "secret"),
    },
  };
  await expect(unlockWithRecoveryKey(client, encodeRecoveryKey(new Uint8Array(32)))).rejects.toThrow(/Incomplete/);
  expect(bootstrapCrossSigning).not.toHaveBeenCalled();
});

function browser() {
  const storage = new Map();
  const location = { origin: "http://localhost:5180", assign: vi.fn(), replace: vi.fn() };
  vi.stubGlobal("window", { location, alert: vi.fn(), history: { replaceState: vi.fn() } });
  const api = {
    getItem: (k) => storage.get(k),
    setItem: (k, v) => storage.set(k, v),
    removeItem: (k) => storage.delete(k),
    clear: () => storage.clear(),
  };
  vi.stubGlobal("localStorage", api);
  vi.stubGlobal("sessionStorage", api);
}

test("signing out forgets what was only kept for this browser tab, such as the search", async () => {
  browser();
  const kept = new Map([["op-list-search", "Alice"]]);
  vi.stubGlobal("sessionStorage", { clear: () => kept.clear() });
  vi.stubGlobal("indexedDB", {
    deleteDatabase: () => {
      const req = {};
      queueMicrotask(() => req.onsuccess());
      return req;
    },
  });
  await wipeLocalData();
  expect(kept.size).toBe(0);
});

test.each(["onblocked", "onerror"])("logout retries %s deletion and reports failed revocation", async (failure) => {
  browser();
  let outcome = failure;
  vi.stubGlobal("indexedDB", {
    deleteDatabase: () => {
      const req = {};
      queueMicrotask(() => req[outcome]());
      return req;
    },
  });
  await logout({
    logout: async () => {
      throw new Error("offline");
    },
  });
  expect(window.location.replace).toHaveBeenCalledWith("/");
  await expect(finishLogout()).rejects.toThrow(/deletion/);
  outcome = "onsuccess";
  await finishLogout();
  expect(window.alert).toHaveBeenCalledWith(expect.stringMatching(/Revoke/));
  await finishLogout();
  expect(window.alert).toHaveBeenCalledTimes(2);
});

test("SSO binds the return URL and accepts the matching callback only once", async () => {
  browser();
  startSso("https://example.org");
  const redirect = new URL(window.location.assign.mock.calls[0][0]).searchParams.get("redirectUrl");
  const state = new URL(redirect).searchParams.get("state");
  expect(state).toBeTruthy();
  window.location.search = "?state=" + state + "&loginToken=test";
  const fetch = vi.fn(async () =>
    Response.json({ user_id: "@test:example.org", device_id: "test", access_token: "fake" }),
  );
  vi.stubGlobal("fetch", fetch);
  expect((await completeSso()).userId).toBe("@test:example.org");
  expect(await completeSso()).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
});

const mediaClient = { mxcUrlToHttp: () => "https://test/file", getAccessToken: () => "fake" };
const source = { url: "mxc://test/file" };
const download = (input = source, thumbnail) => loadMedia(mediaClient, input, new AbortController().signal, thumbnail);

test("enforces download limits with and without Content-Length", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response("small", { headers: { "content-length": "99999999" } }))
      .mockResolvedValueOnce(new Response(new Uint8Array(1024 * 1024 + 1))),
  );
  await expect(download()).rejects.toThrow(/limit/);
  await expect(download(source, 72)).rejects.toThrow(/limit/);
});

test("same media URI cannot bypass attachment validation", async () => {
  const { data, info } = await encryptAttachment(new TextEncoder().encode("private").buffer);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(data)),
  );
  const file = { ...info, url: source.url };
  const media = await download({ file });
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  media.release();
  expect(revoke).toHaveBeenCalledWith(media.src);
  await expect(download({ file: { ...file, hashes: { sha256: "invalid" } } })).rejects.toThrow();
});

test("existing and live invites auto-join once with shared history", async () => {
  const { autoAccept } = await import("../src/matrix");
  const { EventEmitter } = await import("node:events");
  const { ClientEvent, RoomEvent } = await import("matrix-js-sdk");
  const invite = (roomId) => ({ roomId, getMyMembership: () => "invite", getMember: () => null });
  const first = invite("!first");
  const c = Object.assign(new EventEmitter(), {
    getRooms: () => [first],
    joinRoom: vi.fn(),
    getSafeUserId: () => "@me:test",
  });
  autoAccept(c);
  c.emit(ClientEvent.Sync, "PREPARED");
  c.emit(RoomEvent.MyMembership, first);
  c.emit(RoomEvent.MyMembership, invite("!live"));
  await vi.waitFor(() => expect(c.joinRoom).toHaveBeenCalledTimes(2));
  expect(c.joinRoom.mock.calls).toEqual([
    ["!first", { acceptSharedHistory: true }],
    ["!live", { acceptSharedHistory: true }],
  ]);
});

test("sign out clears secrets and local databases before the next page loads", async () => {
  browser();
  const { clearSession } = await import("../src/session");
  clearSession.mockClear();
  const deleteDatabase = vi.fn(() => {
    const req = {};
    queueMicrotask(() => req.onsuccess());
    return req;
  });
  vi.stubGlobal("indexedDB", { deleteDatabase });
  await logout({
    logout: async () => {
      expect(clearSession).toHaveBeenCalled();
    },
  });
  expect(deleteDatabase).toHaveBeenCalledWith("matrix-js-sdk:op-sync");
  // Whatever a move from the old names left behind goes too.
  expect(deleteDatabase).toHaveBeenCalledWith("tm-session");
  expect(clearSession.mock.invocationCallOrder[0]).toBeLessThan(window.location.replace.mock.invocationCallOrder[0]);
  expect(window.alert).not.toHaveBeenCalled();
});

test("invite bursts drain beyond the queue cap, once per room", async () => {
  const { autoAccept } = await import("../src/matrix");
  const { EventEmitter } = await import("node:events");
  const { ClientEvent } = await import("matrix-js-sdk");
  const rooms = Array.from({ length: 140 }, (_, i) => ({
    roomId: "!" + i,
    getMyMembership: () => "invite",
    getMember: () => null,
  }));
  const client = Object.assign(new EventEmitter(), {
    getSafeUserId: () => "@me:test",
    getRooms: () => rooms,
    joinRoom: vi.fn(),
    setRoomAccountData: vi.fn(async () => {}),
  });
  browser();
  autoAccept(client);
  client.emit(ClientEvent.Sync, "PREPARED");
  await vi.waitFor(() => expect(client.joinRoom).toHaveBeenCalledTimes(140));
  expect(new Set(client.joinRoom.mock.calls.map(([id]) => id)).size).toBe(140);
});

test("failed IndexedDB cleanup still revokes the token, tries cache deletion and keeps retry state", async () => {
  browser();
  const { clearSession } = await import("../src/session");
  clearSession.mockRejectedValue(new Error("unavailable"));
  const revoke = vi.fn();
  const deleteDatabase = vi.fn(() => {
    const req = {};
    queueMicrotask(() => req.onsuccess());
    return req;
  });
  vi.stubGlobal("indexedDB", { deleteDatabase });
  await logout({ logout: revoke });
  expect(revoke).toHaveBeenCalledWith(true);
  expect(deleteDatabase).toHaveBeenCalledWith("matrix-js-sdk:op-sync");
  expect(localStorage.getItem("op-cleanup")).toBe("revoked");
  clearSession.mockResolvedValue(undefined);
  await finishLogout();
  expect(localStorage.getItem("op-cleanup")).toBeUndefined();
});
