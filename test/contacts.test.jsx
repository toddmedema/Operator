// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EventEmitter } from "node:events";
import { ClientEvent, RoomEvent } from "matrix-js-sdk";
import { CryptoEvent, DecryptionFailureCode } from "matrix-js-sdk/lib/crypto-api";
import { encodeRecoveryKey } from "matrix-js-sdk/lib/crypto-api/recovery-key.js";
import { block, blockTarget, confirmAndBlock, NEW_CONTACT, unblock } from "../src/contacts";
import { buildChats } from "../src/chats";
import { contentOf, plainBody } from "../src/content";
import { autoAccept, firstSync, restoreKeys, unlockWithRecoveryKey } from "../src/matrix";
import { ChatList } from "../src/ui/ChatList";
import { ErrorBoundary } from "../src/ui/ErrorBoundary";
import { Message } from "../src/ui/Message";
import { RoomView } from "../src/ui/RoomView";
import { Verification } from "../src/ui/Verification";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const ME = "@me:test";
const EVIL = "@evil:test";

const message = (sender, body = "hi", over = {}) => ({
  getType: () => "m.room.message",
  getSender: () => sender,
  getId: () => `$${sender}${body}`,
  getTxnId: () => undefined,
  getTs: () => 1000,
  getRoomId: () => "!r",
  getContent: () => ({ msgtype: "m.text", body }),
  getWireContent: () => ({}),
  sender: null,
  status: null,
  isRedacted: () => false,
  isRelation: () => false,
  isEncrypted: () => false,
  isDecryptionFailure: () => false,
  replacingEvent: () => null,
  replacingEventId: () => undefined,
  ...over,
});

function fakeRoom({ events = [], members = [ME, EVIL], data = {}, membership = "join", bots, protocol, name = "Mom" } = {}) {
  const state = bots || protocol ? [{ getContent: () => ({ bridgebot: bots, protocol }) }] : [];
  return {
    roomId: "!r",
    name,
    tags: {},
    isSpaceRoom: () => false,
    getMyMembership: () => membership,
    getAccountData: (type) => (data[type] ? { getContent: () => data[type] } : undefined),
    getLiveTimeline: () => ({
      getEvents: () => events,
      getPaginationToken: () => null,
      getState: () => ({ getStateEvents: (type) => (type === "m.bridge" ? state : []) }),
    }),
    getUnreadNotificationCount: () => 0,
    getLastActiveTimestamp: () => 0,
    getJoinedMemberCount: () => members.length,
    getInvitedMemberCount: () => 0,
    getEncryptionTargetMembers: async () => [],
    hasEncryptionStateEvent: () => false,
    hasUserReadEvent: () => true,
    getEventReadUpTo: () => null,
    loadMembersIfNeeded: async () => {},
    getMembers: () => members.map((userId) => ({ userId, membership: "join" })),
    getMember: (id) => (id === ME ? { events: { member: { getSender: () => EVIL } } } : null),
    getMxcAvatarUrl: () => null,
    getAvatarFallbackMember: () => null,
    findEventById: (id) => events.find((e) => e.getId() === id),
    relations: { getChildEventsForEvent: () => undefined },
  };
}

function fakeClient(rooms = [], ignored = []) {
  let list = ignored;
  return Object.assign(new EventEmitter(), {
    getSafeUserId: () => ME,
    getRooms: () => rooms,
    getVisibleRooms: () => rooms,
    getRoom: () => rooms[0],
    getIgnoredUsers: () => list,
    isUserIgnored: (id) => list.includes(id),
    setIgnoredUsers: vi.fn(async (next) => void (list = next)),
    setRoomAccountData: vi.fn(async () => {}),
    leave: vi.fn(async () => {}),
    forget: vi.fn(async () => {}),
    joinRoom: vi.fn(async () => {}),
    scrollback: vi.fn(async () => {}),
    sendReadReceipt: vi.fn(async () => {}),
    setRoomReadMarkers: vi.fn(async () => {}),
    getCrypto: () => ({ isEncryptionEnabledInRoom: async () => false }),
  });
}

const flagged = { [NEW_CONTACT]: { new: true, inviter: EVIL } };

// --- Malformed messages ---

test.each([undefined, null, "text", 5])("content that is %o is treated as empty", (content) => {
  const event = message(EVIL, "x", { getContent: () => content });
  expect(contentOf(event)).toEqual({});
  expect(plainBody(event)).toBe("");
  render(<Message client={fakeClient()} room={fakeRoom()} event={event} grouped />);
});

test.each([
  { msgtype: "m.file", body: { a: 1 }, url: "mxc://x/y" },
  { msgtype: "m.image", body: "a", url: 5 },
  { msgtype: "m.text", body: { a: 1 }, format: "org.matrix.custom.html", formatted_body: {} },
  { msgtype: "m.text", "m.relates_to": "nonsense" },
])("malformed content %o renders", (content) => {
  const event = message(EVIL, "x", { getContent: () => content, getWireContent: () => content });
  expect(() => render(<Message client={fakeClient()} room={fakeRoom()} event={event} grouped />)).not.toThrow();
});

test("a message that still fails to render does not take the chat with it", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const events = [
    message(EVIL, "broken", {
      getWireContent: () => {
        throw new Error("boom");
      },
    }),
    message(EVIL, "still here"),
  ];
  const room = fakeRoom({ events });
  render(<RoomView client={fakeClient([room])} chat={{ room, name: "Mom", newDevices: [] }} version={1} onBack={() => {}} />);
  screen.getByText("This message couldn’t be displayed.");
  screen.getByText("still here");
});

test("the boundary shows its fallback instead of blanking", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const Boom = () => {
    throw new Error("boom");
  };
  render(
    <ErrorBoundary fallback="fallback">
      <Boom />
    </ErrorBoundary>,
  );
  screen.getByText("fallback");
});

// --- Silent failures ---

test("a first sync that errors or drags says so, and still finishes", async () => {
  vi.useFakeTimers();
  const client = Object.assign(new EventEmitter(), { getSyncState: () => null });
  const problem = vi.fn();
  const done = vi.fn();
  void firstSync(client, problem, 1000).then(done);
  client.emit(ClientEvent.Sync, "ERROR");
  expect(problem).toHaveBeenLastCalledWith(expect.stringMatching(/Can’t reach/));
  await vi.advanceTimersByTimeAsync(1000);
  expect(problem).toHaveBeenLastCalledWith(expect.stringMatching(/longer than usual/));
  expect(done).not.toHaveBeenCalled();
  client.emit(ClientEvent.Sync, "PREPARED");
  await vi.advanceTimersByTimeAsync(0);
  expect(done).toHaveBeenCalled();
  expect(client.listenerCount(ClientEvent.Sync)).toBe(0);
});

const crypto = (over) => ({
  checkKeyBackupAndEnable: async () => ({}),
  restoreKeyBackup: async () => ({ total: 3, imported: 3 }),
  ...over,
});
const reports = async (over) => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const seen = [];
  await restoreKeys({ getCrypto: () => crypto(over) }, (s) => seen.push(s));
  return seen.at(-1);
};

test("every key restore outcome is reported", async () => {
  expect(await reports({})).toEqual({ kind: "done", text: "Restored 3 message keys." });
  expect((await reports({ restoreKeyBackup: async () => ({ total: 3, imported: 1 }) })).text).toMatch(/1 of 3/);
  expect((await reports({ checkKeyBackupAndEnable: async () => null })).kind).toBe("failed");
  for (const step of ["checkKeyBackupAndEnable", "restoreKeyBackup"]) {
    const fail = async () => {
      throw new Error("server said no");
    };
    expect(await reports({ [step]: fail })).toEqual({
      kind: "failed",
      text: expect.stringMatching(/server said no/),
    });
  }
});

const unlockClient = (over) => ({
  getCrypto: () => ({ ...crypto({}), bootstrapCrossSigning: async () => {}, ...over }),
  secretStorage: { getKey: async () => ["k", {}], checkKey: async () => true, get: async () => "secret" },
});

test("a backup that cannot be opened is reported, not swallowed", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const report = vi.fn();
  await unlockWithRecoveryKey(
    unlockClient({
      loadSessionBackupPrivateKeyFromSecretStorage: async () => {
        throw new Error("no key");
      },
    }),
    encodeRecoveryKey(new Uint8Array(32)),
    report,
  );
  expect(report).toHaveBeenCalledWith({ kind: "failed", text: expect.stringMatching(/no key/) });
});

test("the screen shows a failed restore and can retry it", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let verified = false;
  const restoreKeyBackup = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ total: 2, imported: 2 });
  const client = Object.assign(new EventEmitter(), unlockClient({}), {
    getSafeUserId: () => ME,
    getDeviceId: () => "d",
    getCrypto: () => ({
      ...crypto({ restoreKeyBackup }),
      loadSessionBackupPrivateKeyFromSecretStorage: async () => {},
      bootstrapCrossSigning: async () => void (verified = true),
      getDeviceVerificationStatus: async () => ({ crossSigningVerified: verified }),
    }),
  });
  const { container } = render(<Verification client={client} />);
  fireEvent.click(await screen.findByText("Use recovery key"));
  fireEvent.change(container.querySelector("input"), { target: { value: encodeRecoveryKey(new Uint8Array(32)) } });
  fireEvent.submit(container.querySelector("form"));
  await screen.findByText(/could not be restored: offline/);
  fireEvent.click(screen.getByText("Try again"));
  await screen.findByText("Restored 2 message keys.");
});

test("a failed message gives its own reason, never a blanket instruction to verify", () => {
  const show = (decryptionFailureReason) => {
    const event = message(EVIL, "x", { isDecryptionFailure: () => true, decryptionFailureReason });
    const { container } = render(<Message client={fakeClient()} room={fakeRoom()} event={event} grouped />);
    const text = container.textContent;
    cleanup();
    return text;
  };
  const noBackup = show(DecryptionFailureCode.HISTORICAL_MESSAGE_NO_KEY_BACKUP);
  expect(noBackup).toMatch(/Unable to decrypt\. .*there is no key backup/);
  const unknown = show(null);
  expect(unknown).toMatch(/Unable to decrypt\./);
  expect(noBackup + unknown).not.toMatch(/Verify this session/);
});

// A verified session on an account with a backup, before and after the backup key arrives.
const verifiedClient = (restoreKeyBackup) => {
  const state = { hasKey: false };
  const client = Object.assign(new EventEmitter(), {
    getSafeUserId: () => ME,
    getDeviceId: () => "d",
    getCrypto: () => ({
      ...crypto({ restoreKeyBackup }),
      getDeviceVerificationStatus: async () => ({ crossSigningVerified: true }),
      getKeyBackupInfo: async () => ({ version: "1" }),
      isKeyBackupTrusted: async () => ({ matchesDecryptionKey: state.hasKey }),
    }),
  });
  return { client, state };
};

test("a verified session that cannot open the backup still offers the recovery key", async () => {
  const { client } = verifiedClient();
  const { container } = render(<Verification client={client} />);
  await screen.findByText(/can’t open your key backup/);
  fireEvent.click(screen.getByText("Use recovery key"));
  expect(container.querySelector("input")).not.toBeNull();
  // Routine trust updates must not close the form while it is being filled in.
  await act(async () => void client.emit(CryptoEvent.DevicesUpdated));
  expect(container.querySelector("input")).not.toBeNull();
  fireEvent.click(screen.getByText("Cancel"));
  fireEvent.click(screen.getByText("Dismiss"));
  expect(screen.queryByText(/can’t open your key backup/)).toBeNull();
});

test("a backup key that arrives later restores with visible progress", async () => {
  let finish;
  let progress;
  const restoreKeyBackup = vi.fn(({ progressCallback }) => {
    progress = progressCallback;
    return new Promise((resolve) => (finish = resolve));
  });
  const { client, state } = verifiedClient(restoreKeyBackup);
  const { container } = render(<Verification client={client} />);
  await screen.findByText(/can’t open your key backup/);

  state.hasKey = true;
  act(() => void client.emit(CryptoEvent.KeyBackupDecryptionKeyCached, "1"));
  // Even before the server has answered, the warning is gone.
  expect(screen.queryByText(/can’t open your key backup/)).toBeNull();
  await act(async () => {
    client.emit(CryptoEvent.KeyBackupDecryptionKeyCached, "1");
    client.emit(CryptoEvent.KeyBackupDecryptionKeyCached, "1");
  });
  await act(async () => progress({ stage: "load_keys", total: 400, successes: 150, failures: 50 }));
  expect(screen.getByRole("status").textContent).toMatch(/200 of 400/);
  expect(container.querySelector("progress").value).toBe(200);
  expect(screen.queryByText(/can’t open your key backup/)).toBeNull();
  expect(restoreKeyBackup).toHaveBeenCalledTimes(1);

  await act(async () => finish({ total: 400, imported: 400 }));
  await screen.findByText("Restored 400 message keys.");
  expect(container.querySelector("progress")).toBeNull();
});

// --- New contacts ---

const invited = (roomId) => ({
  roomId,
  getMyMembership: () => "invite",
  getMember: () => ({ events: { member: { getSender: () => EVIL } } }),
});

const acceptingInvites = () => localStorage.setItem("op-settings", JSON.stringify({ autoJoin: true }));

test("an accepted invite is marked as a new contact", async () => {
  acceptingInvites();
  const client = fakeClient();
  autoAccept(client);
  client.emit(ClientEvent.Sync, "PREPARED"); // invites wait for the server
  client.emit(RoomEvent.MyMembership, invited("!a"));
  await waitFor(() =>
    expect(client.setRoomAccountData).toHaveBeenCalledWith(
      "!a",
      NEW_CONTACT,
      expect.objectContaining({ new: true, inviter: EVIL, since: expect.any(Number) }),
    ),
  );
});

test("an invite from a blocked user is turned down, not joined", async () => {
  acceptingInvites();
  const client = fakeClient([], [EVIL]);
  autoAccept(client);
  client.emit(ClientEvent.Sync, "PREPARED"); // invites wait for the server
  client.emit(RoomEvent.MyMembership, invited("!a"));
  await waitFor(() => expect(client.leave).toHaveBeenCalledWith("!a"));
  expect(client.joinRoom).not.toHaveBeenCalled();
});

test("the new mark stays until you reply or mark the chat known", () => {
  const chat = (events, data = flagged) => buildChats(fakeClient([fakeRoom({ events, data })]))[0];
  expect(chat([message(EVIL)])).toMatchObject({ isNew: true, inviter: EVIL });
  expect(chat([message(EVIL), message(ME)]).isNew).toBe(false);
  expect(chat([message(ME, "unsent", { status: "not_sent" })]).isNew).toBe(true);
  expect(chat([message(EVIL)], { [NEW_CONTACT]: { new: false, inviter: EVIL } }).isNew).toBe(false);
  expect(chat([message(EVIL)], {}).isNew).toBe(false);
});

test("the list shows the New chip", () => {
  const room = fakeRoom({ data: flagged });
  const client = fakeClient([room]);
  render(
    <ChatList client={client} chats={buildChats(client)} selected={null} onSelect={() => {}} onRenamed={() => {}} />,
  );
  expect(screen.getByRole("img", { name: /New contact/ }).textContent).toBe("New");
});

test("opening a new chat names the inviter and can mark it trusted", async () => {
  const room = fakeRoom({ data: flagged, events: [message(EVIL)] });
  const client = fakeClient([room]);
  render(<RoomView client={client} chat={buildChats(client)[0]} version={1} onBack={() => {}} />);
  screen.getByText(EVIL, { selector: ".banner strong" });
  fireEvent.click(screen.getByText("Mark trusted"));
  expect(client.setRoomAccountData).toHaveBeenCalledWith("!r", NEW_CONTACT, { new: false, inviter: EVIL });
});

// --- Blocking ---

test("block and unblock edit Matrix's ignore list", async () => {
  const client = fakeClient([], ["@old:test"]);
  await block(client, EVIL);
  await block(client, EVIL);
  expect(client.getIgnoredUsers()).toEqual(["@old:test", EVIL]);
  await unblock(client, EVIL);
  expect(client.getIgnoredUsers()).toEqual(["@old:test"]);
  await expect(block(client, ME)).rejects.toThrow();
});

test("blocking a chat never lets room bot metadata select a target", async () => {
  const client = fakeClient();
  const bridged = fakeRoom({ members: [ME, "@bot:test", "@ghost:test"], bots: "@bot:test" });
  expect(await blockTarget(client, bridged)).toEqual({ userId: EVIL, leave: true });
  const group = fakeRoom({ members: [ME, EVIL, "@friend:test"] });
  expect(await blockTarget(client, group)).toEqual({ userId: EVIL, leave: true });
});

test("declining the confirmation changes nothing", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(false);
  const client = fakeClient();
  expect(await confirmAndBlock(client, fakeRoom(), EVIL, true)).toBe("cancelled");
  expect(client.setIgnoredUsers).not.toHaveBeenCalled();
  expect(client.leave).not.toHaveBeenCalled();
});

test("Block in the list menu blocks, leaves and closes the chat", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const client = fakeClient([fakeRoom()]);
  const onClose = vi.fn();
  render(
    <ChatList client={client} chats={buildChats(client)} selected="!r" onClose={onClose} onRenamed={() => {}} />,
  );
  fireEvent.click(screen.getByLabelText("Options for Mom"));
  fireEvent.click(screen.getByText("Block…"));
  await waitFor(() => expect(onClose).toHaveBeenCalledWith(["!r"]));
  expect(confirm.mock.calls[0][0]).toContain(EVIL);
  expect(client.getIgnoredUsers()).toEqual([EVIL]);
  expect(client.forget).toHaveBeenCalledWith("!r");
});

test("blocking someone in a group hides their messages without leaving", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const events = [message("@friend:test", "from friend"), message(EVIL, "from evil")];
  const room = fakeRoom({ events, members: [ME, EVIL, "@friend:test"] });
  const client = fakeClient([room]);
  const chat = { room, name: "Group", newDevices: [] };
  const view = render(<RoomView client={client} chat={chat} version={1} onBack={() => {}} />);
  fireEvent.click(screen.getByLabelText(`Block ${EVIL}`));
  await waitFor(() => expect(client.getIgnoredUsers()).toEqual([EVIL]));
  expect(client.leave).not.toHaveBeenCalled();
  view.rerender(<RoomView client={client} chat={chat} version={2} onBack={() => {}} />);
  expect(screen.queryByText("from evil")).toBeNull();
  screen.getByText("from friend");
  expect(buildChats(client)[0].preview).toContain("from friend");
});

test("a one-to-one chat with a blocked person is hidden until unblocked", async () => {
  const dm = fakeRoom({ events: [message(EVIL)] });
  const bridged = fakeRoom({ members: [ME, "@bot:test", EVIL], bots: "@bot:test" });
  const group = fakeRoom({ members: [ME, EVIL, "@friend:test"] });
  const client = fakeClient([dm, bridged, group]);
  await block(client, EVIL);
  expect(buildChats(client).map((c) => c.room)).toEqual([bridged, group]);
  await unblock(client, EVIL);
  expect(buildChats(client)).toHaveLength(3);
});

test("Facebook Messenger is called just Messenger, and other networks keep their names", () => {
  const rooms = ["Facebook Messenger", "WhatsApp"].map((displayname) => fakeRoom({ protocol: { displayname } }));
  expect(buildChats(fakeClient(rooms)).map((c) => c.network)).toEqual(["Messenger", "WhatsApp"]);
});

test("the Blocked list, behind More filters, lists people and unblocks them", async () => {
  const client = fakeClient([], [EVIL]);
  render(<ChatList client={client} chats={[]} selected={null} onSelect={() => {}} onRenamed={() => {}} />);
  fireEvent.click(screen.getByLabelText("More filters"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Blocked" }));
  screen.getByText(EVIL);
  await act(async () => fireEvent.click(screen.getByText("Unblock")));
  expect(client.getIgnoredUsers()).toEqual([]);
});

test("an offline account-data write keeps the new contact warning across reload", async () => {
  const { clearPendingContacts } = await import("../src/contacts");
  acceptingInvites();
  const room = { ...fakeRoom(), roomId: "!pending" };
  const client = fakeClient([room]);
  client.setRoomAccountData.mockRejectedValue(new Error("offline"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  autoAccept(client);
  client.emit(ClientEvent.Sync, "PREPARED"); // invites wait for the server
  client.emit(RoomEvent.MyMembership, invited(room.roomId));
  await waitFor(() => expect(client.setRoomAccountData).toHaveBeenCalled());
  clearPendingContacts();
  expect(buildChats(client)[0]).toMatchObject({ isNew: true, inviter: EVIL });
  localStorage.clear();
});

test("a previous reply and reactions do not clear a re-invite", () => {
  const room = fakeRoom({
    data: { [NEW_CONTACT]: { new: true, inviter: EVIL, since: 1100 } },
    events: [message(ME), message(ME, "react", { getTs: () => 1200, getType: () => "m.reaction" })],
  });
  expect(buildChats(fakeClient([room]))[0].isNew).toBe(true);
});

test("an arbitrary reaction cannot be retransmitted under my identity", () => {
  const room = fakeRoom();
  const client = fakeClient([room]);
  client.sendEvent = vi.fn();
  room.relations.getChildEventsForEvent = () => ({
    getRelations: () => [
      message(EVIL, "", {
        getContent: () => ({ "m.relates_to": { key: "0123456789abcdef hidden content" } }),
      }),
    ],
  });
  render(<Message client={client} room={room} event={message(EVIL)} grouped />);
  fireEvent.click(screen.getByText(/0123456789abcdef/));
  expect(client.sendEvent).not.toHaveBeenCalled();
});

test("a claimed bot can still be blocked on its message", () => {
  const room = fakeRoom({ bots: EVIL, events: [message(EVIL)] });
  const client = fakeClient([room]);
  render(<RoomView client={client} chat={buildChats(client)[0]} version={1} onBack={() => {}} />);
  screen.getByLabelText("Block " + EVIL);
});

test("a successful account-data PUT cannot hide the warning before sync", async () => {
  acceptingInvites();
  const room = { ...fakeRoom(), roomId: "!awaiting" };
  const c = fakeClient([room]);
  autoAccept(c);
  c.emit(ClientEvent.Sync, "PREPARED"); // invites wait for the server
  c.emit(RoomEvent.MyMembership, invited(room.roomId));
  await waitFor(() => expect(c.setRoomAccountData).toHaveBeenCalled());
  expect(buildChats(c)[0].isNew).toBe(true);
  const marker = c.setRoomAccountData.mock.calls[0][2];
  room.getAccountData = (type) => (type === NEW_CONTACT ? { getContent: () => marker } : undefined);
  c.emit(RoomEvent.AccountData, { getType: () => NEW_CONTACT }, room);
  expect(localStorage.getItem("op-pending:" + room.roomId)).toBeNull();
  expect(buildChats(c)[0].isNew).toBe(true);
});

test("encrypted failed events cannot replay old ciphertext", () => {
  const event = message(ME, "private", { status: "not_sent", isEncrypted: () => true });
  render(<Message client={fakeClient()} room={fakeRoom()} event={event} grouped />);
  expect(screen.queryByText("Retry")).toBeNull();
  screen.getByText("Discard");
});
