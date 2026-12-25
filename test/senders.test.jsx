// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EventShieldColour, EventShieldReason } from "matrix-js-sdk/lib/crypto-api";
import { buildChats } from "../src/chats";
import { deviceId, forgetChecks, knownDevices, markDevicesKnown, newDevices } from "../src/senders";
import { changeSettings } from "../src/settings";
import { ChatList } from "../src/ui/ChatList";
import { Shield } from "../src/ui/Message";
import { RoomView } from "../src/ui/RoomView";

afterEach(() => {
  cleanup();
  forgetChecks();
  localStorage.clear();
  vi.restoreAllMocks();
});

const ME = "@me:home.test";
const GHOST = "@wa_1:home.test";
const BOT = "@wabot:home.test";
const BRIDGE = "bridge-curve-key";
const MISMATCH = /does not match/;

let sent = 0;
/** An encrypted message. `from` is the identity key of the device that encrypted it. */
const message = (sender, from = BRIDGE, over = {}) => {
  const id = `$${++sent}`;
  return {
    getType: () => "m.room.message",
    getSender: () => sender,
    getSenderKey: () => from,
    getId: () => id,
    getTxnId: () => undefined,
    getTs: () => 1000 + sent,
    getRoomId: () => "!r",
    getContent: () => ({ msgtype: "m.text", body: `message ${id}` }),
    getWireContent: () => ({ session_id: from }),
    sender: null,
    status: null,
    isRedacted: () => false,
    isRelation: () => false,
    isEncrypted: () => true,
    isDecryptionFailure: () => false,
    replacingEvent: () => null,
    replacingEventId: () => undefined,
    ...over,
  };
};

function setup(events, { reason = EventShieldReason.MISMATCHED_SENDER, ignored = [] } = {}) {
  const room = {
    roomId: "!r",
    name: "Dana",
    tags: {},
    isSpaceRoom: () => false,
    getMyMembership: () => "join",
    getAccountData: () => undefined,
    getLiveTimeline: () => ({
      getEvents: () => events,
      getPaginationToken: () => null,
      getState: () => ({
        getStateEvents: (type) => (type === "m.bridge" ? [{ getContent: () => ({ bridgebot: BOT }) }] : []),
      }),
    }),
    getUnreadNotificationCount: () => 0,
    getLastActiveTimestamp: () => 0,
    getJoinedMemberCount: () => 3,
    getInvitedMemberCount: () => 0,
    getEncryptionTargetMembers: async () => [{ userId: ME, membership: "join" }],
    hasEncryptionStateEvent: () => true,
    hasUserReadEvent: () => true,
    getEventReadUpTo: () => null,
    loadMembersIfNeeded: async () => {},
    getMembers: () => [ME, GHOST, BOT].map((userId) => ({ userId, membership: "join", name: userId })),
    getMember: (id) => (id === GHOST ? { name: "Dana Demo" } : null),
    getMxcAvatarUrl: () => null,
    getAvatarFallbackMember: () => null,
    findEventById: () => undefined,
    relations: { getChildEventsForEvent: () => undefined },
  };
  const device = { getIdentityKey: () => BRIDGE, getFingerprint: () => "abcdefghijkl" };
  const crypto = {
    isEncryptionEnabledInRoom: async () => true,
    getUserVerificationStatus: async () => ({ needsUserApproval: false }),
    getEncryptionInfoForEvent: vi.fn(async () => ({ shieldColour: EventShieldColour.RED, shieldReason: reason })),
    getUserDeviceInfo: vi.fn(async (users) => new Map(users.includes(BOT) ? [[BOT, new Map([["D", device]])]] : [])),
  };
  const client = {
    on() {},
    off() {},
    getSafeUserId: () => ME,
    getDeviceId: () => "HERE",
    getCrypto: () => crypto,
    getRoom: () => room,
    getVisibleRooms: () => [room],
    getIgnoredUsers: () => ignored,
    isUserIgnored: (id) => ignored.includes(id),
    pushRules: undefined,
    sendMessage: vi.fn(async () => ({})),
    sendTyping: vi.fn(async () => {}),
    sendReadReceipt: vi.fn(async () => {}),
    setRoomReadMarkers: vi.fn(async () => {}),
    setRoomAccountData: vi.fn(async () => {}),
    scrollback: vi.fn(async () => {}),
  };
  return { client, crypto, room };
}

const ID = `${BRIDGE} home.test`;
const settle = () => act(async () => {});

/** The open chat, with its new devices looked up as the app would. */
async function openChat(events, options) {
  const made = setup(events, options);
  const devices = new Map([["!r", await newDevices(made.client, made.room, events)]]);
  const chat = buildChats(made.client, devices)[0];
  const view = render(<RoomView client={made.client} chat={chat} version={1} onBack={() => {}} />);
  await settle();
  return { ...made, view, chat };
}

const write = async (text) => {
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: text } });
  await act(async () => fireEvent.click(screen.getByLabelText("Send")));
};

test("a device sending as others is found once, with whose it is and everyone it sent as", async () => {
  const events = [message(GHOST), message(GHOST), message(ME), message("@wa_2:home.test")];
  const { client, room } = setup(events);
  expect(await newDevices(client, room, events)).toEqual([
    { id: ID, senders: [GHOST, ME, "@wa_2:home.test"], owner: BOT, fingerprint: "abcdefghijkl" },
  ]);
});

test("only a sender mismatch counts, and not from blocked people", async () => {
  const events = [message(GHOST)];
  for (const reason of [EventShieldReason.UNSIGNED_DEVICE, EventShieldReason.VERIFICATION_VIOLATION]) {
    const { client, room } = setup(events, { reason });
    expect(await newDevices(client, room, events)).toEqual([]);
  }
  const { client, room } = setup(events, { ignored: [GHOST] });
  expect(await newDevices(client, room, events)).toEqual([]);
});

test("a known device is new again when it sends as someone on another server", async () => {
  const events = [message(GHOST), message("@dana:elsewhere.test")];
  const { client, room } = setup(events);
  markDevicesKnown(client, [ID]);
  expect((await newDevices(client, room, events)).map((d) => d.id)).toEqual([`${BRIDGE} elsewhere.test`]);
});

test("a message keeps its triangle unless the bar covers its device or the device is known", async () => {
  const event = message(GHOST);
  const { client } = setup([event]);
  const view = render(<Shield client={client} event={event} />);
  await screen.findByTitle(MISMATCH);
  view.rerender(<Shield client={client} event={event} covered={[{ id: "another key home.test", senders: [] }]} />);
  screen.getByTitle(MISMATCH);
  view.rerender(<Shield client={client} event={event} covered={[{ id: ID, senders: [] }]} />);
  expect(screen.queryByTitle(MISMATCH)).toBeNull();
  view.rerender(<Shield client={client} event={event} />);
  screen.getByTitle(MISMATCH);
  act(() => markDevicesKnown(client, [ID]));
  expect(screen.queryByTitle(MISMATCH)).toBeNull();
});

test("knowing a device does not quiet its other warnings", async () => {
  const event = message(GHOST);
  const { client } = setup([event], { reason: EventShieldReason.VERIFICATION_VIOLATION });
  markDevicesKnown(client, [ID]);
  render(<Shield client={client} event={event} />);
  await screen.findByTitle(/identity has changed/);
});

test("the list marks a chat with a new device", async () => {
  const events = [message(GHOST)];
  const { client, room } = setup(events);
  const devices = new Map([["!r", await newDevices(client, room, events)]]);
  render(
    <ChatList client={client} chats={buildChats(client, devices)} selected={null} onSelect={() => {}} onRenamed={() => {}} />,
  );
  expect(screen.getByRole("img", { name: /New device/ }).textContent).toBe("New device");
});

test("the bar names the device in place of triangles, and can mark it trusted", async () => {
  await openChat([message(GHOST), message(GHOST)]);
  const bar = document.querySelector(".banner");
  expect(bar.textContent).toContain(`New device: ${BOT} encrypts messages sent as Dana Demo`);
  expect(bar.textContent).toContain("Fingerprint abcd efgh ijkl");
  expect(screen.queryByTitle(MISMATCH)).toBeNull();
  expect(screen.queryByText("Block")).toBeNull();
  await act(async () => fireEvent.click(screen.getByText("Mark trusted")));
  expect(knownDevices({ getSafeUserId: () => ME })).toEqual(new Set([ID]));
});

const trustingReplies = () => changeSettings({ autoTrust: true });

test("replying accepts no new device unless you have switched that on", async () => {
  const { client } = await openChat([message(GHOST)]);
  await write("Hello");
  expect(client.sendMessage).toHaveBeenCalled();
  expect(knownDevices(client).size).toBe(0);
});

test("with that switched on, replying here marks the device known", async () => {
  trustingReplies();
  const { client } = await openChat([message(GHOST)]);
  expect(knownDevices(client).size).toBe(0);
  await write("Hello");
  expect(client.sendMessage).toHaveBeenCalled();
  expect(knownDevices(client)).toEqual(new Set([ID]));
});

test("a reply that did not send, or one seeming to come from elsewhere, marks nothing", async () => {
  // Your own message in the chat could be the server's invention, so it accepts nothing.
  trustingReplies();
  const { client } = await openChat([message(GHOST), message(ME, "another-of-mine")]);
  client.sendMessage.mockRejectedValue(new Error("offline"));
  await write("Hello");
  expect(knownDevices(client).size).toBe(0);
});

test("a device that appears after you press Send is not accepted by it", async () => {
  trustingReplies();
  const { client, chat, view } = await openChat([message(GHOST)]);
  let deliver;
  client.sendMessage.mockReturnValue(new Promise((resolve) => (deliver = resolve)));
  await write("Hello");
  const late = { id: "late-key home.test", senders: [GHOST] };
  view.rerender(
    <RoomView client={client} chat={{ ...chat, newDevices: [...chat.newDevices, late] }} version={2} onBack={() => {}} />,
  );
  await act(async () => deliver({}));
  expect(knownDevices(client)).toEqual(new Set([ID]));
});

test("an event with no sender key has no device", () => {
  expect(deviceId(message(GHOST, null))).toBeNull();
});
