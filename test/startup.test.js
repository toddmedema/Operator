import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { EventEmitter } from "node:events";
import { ClientEvent, IndexedDBStore, MatrixClient, MemoryStore, RoomEvent } from "matrix-js-sdk";
import { LocalIndexedDBStoreBackend } from "matrix-js-sdk/lib/store/indexeddb-local-backend.js";
import { autoAccept, startClient } from "../src/matrix";

// The delivery policy needs real crypto, which needs a browser.
vi.mock("../src/recipients", () => ({ installDeliveryPolicy: vi.fn() }));
vi.mock("../src/settings", () => ({
  settings: () => ({ autoJoin: true, autoTrust: false }),
  onSettingsChange: () => () => {},
}));

const session = {
  baseUrl: "https://example.org",
  userId: "@me:example.org",
  deviceId: "TEST",
  accessToken: "fake",
  cryptoStorageKey: new Uint8Array(32),
};
const friend = "@friend:example.org";
const presence = { type: "m.presence", sender: friend, content: { presence: "online" } };

beforeEach(() => {
  vi.stubGlobal("window", { indexedDB: {}, localStorage: undefined });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(MatrixClient.prototype, "initRustCrypto").mockResolvedValue();
  vi.spyOn(MatrixClient.prototype, "startClient").mockResolvedValue();
  // The SDK's own store runs for real. Only the disk underneath it is faked.
  vi.spyOn(LocalIndexedDBStoreBackend.prototype, "connect").mockResolvedValue();
  vi.spyOn(LocalIndexedDBStoreBackend.prototype, "getUserPresenceEvents").mockResolvedValue([[friend, presence]]);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("a sync cache holding presence data is used", async () => {
  const client = await startClient(session, () => {});
  expect(console.warn).not.toHaveBeenCalled();
  expect(client.store).toBeInstanceOf(IndexedDBStore);
  expect(client.store.getUser(friend).presence).toBe("online");
});

test.each([
  ["is missing", () => (window.indexedDB = undefined)],
  ["cannot be opened", () => LocalIndexedDBStoreBackend.prototype.connect.mockRejectedValue(new Error("denied"))],
])("falls back to memory when IndexedDB %s", async (_, breakIt) => {
  breakIt();
  const client = await startClient(session, () => {});
  expect(console.warn).toHaveBeenCalledWith("Sync cache unavailable, using memory", expect.any(Error));
  expect(client.store).toBeInstanceOf(MemoryStore);
  expect(client.store).not.toBeInstanceOf(IndexedDBStore);
});

test("invites in the sync cache wait for the server, which may show they were answered", async () => {
  const [left, open] = ["!left", "!open"].map((roomId) => ({
    roomId,
    membership: "invite",
    getMyMembership() {
      return this.membership;
    },
    getMember: () => null,
  }));
  const client = Object.assign(new EventEmitter(), {
    getSafeUserId: () => session.userId,
    getRooms: () => [left, open],
    joinRoom: vi.fn(),
    setRoomAccountData: vi.fn(async () => {}),
  });
  autoAccept(client);

  // What the SDK emits while it loads a cached sync.
  client.emit(RoomEvent.MyMembership, left);
  client.emit(RoomEvent.MyMembership, open);
  client.emit(ClientEvent.Sync, "PREPARED", null, { fromCache: true });
  expect(client.joinRoom).not.toHaveBeenCalled();

  // The server's reply: one of the two has been left since the cache was saved.
  left.membership = "leave";
  client.emit(RoomEvent.MyMembership, left);
  client.emit(ClientEvent.Sync, "PREPARED", "PREPARED", {});
  await vi.waitFor(() => expect(client.joinRoom).toHaveBeenCalled());
  expect(client.joinRoom.mock.calls).toEqual([["!open", { acceptSharedHistory: true }]]);
});
