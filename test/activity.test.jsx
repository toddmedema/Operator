// @vitest-environment jsdom
// Read receipts and typing indicators.
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EventEmitter } from "node:events";
import { buildChats, seenNotes, typingText } from "../src/chats";
import { myIds, setOwnAccount } from "../src/own";
import { MatrixEvent, Room, ReceiptType } from "matrix-js-sdk";
import { RoomView } from "../src/ui/RoomView";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.useRealTimers();
});

const ME = "@me:test";
const who = (name) => (name === "me" ? ME : `@${name}:test`);

function say(name, id, over = {}) {
  return {
    getId: () => id,
    getTxnId: () => undefined,
    getTs: () => 0,
    getType: () => "m.room.message",
    getRoomId: () => "!room",
    getSender: () => who(name),
    getContent: () => ({ msgtype: "m.text", body: id }),
    getWireContent: () => ({ msgtype: "m.text", body: id }),
    status: null,
    isRedacted: () => false,
    isRelation: () => false,
    isEncrypted: () => false,
    isDecryptionFailure: () => false,
    replacingEvent: () => null,
    replacingEventId: () => undefined,
    ...over,
  };
}

/** A room holding `events`, where `read` says which event each person has read up to. */
function fakeRoom({ events = [], people = ["alice"], read = {}, bot } = {}) {
  const members = ["me", ...people].map((name) => ({
    userId: who(name),
    name: name[0].toUpperCase() + name.slice(1),
    membership: "join",
    typing: false,
    getMxcAvatarUrl: () => undefined,
  }));
  const state = bot ? [{ getContent: () => ({ bridgebot: who(bot) }) }] : [];
  return {
    roomId: "!room",
    members,
    read,
    getMembers: () => members,
    getMember: (id) => members.find((m) => m.userId === id) ?? null,
    getJoinedMemberCount: () => members.length,
    getEventReadUpTo: (userId) => read[userId.slice(1, -":test".length)] ?? null,
    getLiveTimeline: () => ({
      getEvents: () => events,
      getPaginationToken: () => null,
      getState: () => ({ getStateEvents: (type) => (type === "m.bridge" ? state : []) }),
    }),
    hasEncryptionStateEvent: () => false,
    hasUserReadEvent: () => true,
    loadMembersIfNeeded: async () => {},
    getAccountData: () => undefined,
    getMxcAvatarUrl: () => null,
    getAvatarFallbackMember: () => null,
    findEventById: (id) => events.find((e) => e.getId() === id),
    relations: { getChildEventsForEvent: () => undefined },
  };
}

const fakeClient = (ignored = []) =>
  Object.assign(new EventEmitter(), {
    getSafeUserId: () => ME,
    isUserIgnored: (id) => ignored.includes(id),
    getRoom: () => undefined,
    getCrypto: () => ({ isEncryptionEnabledInRoom: async () => false }),
    scrollback: vi.fn(async () => {}),
    sendMessage: vi.fn(async () => {}),
    sendTyping: vi.fn(async () => {}),
  });

const notes = (room, client = fakeClient()) =>
  Object.fromEntries([...seenNotes(client, room)].map(([id, readers]) => [id, readers.map((m) => m.name)]));

const history = [say("me", "$m1"), say("alice", "$a1"), say("me", "$m2"), say("me", "$m3")];

test("each reader is noted under the latest of your messages they have read", () => {
  const room = fakeRoom({ events: history, people: ["alice", "bob"], read: { alice: "$m2", bob: "$a1" } });
  expect(notes(room)).toEqual({ $m2: ["Alice"], $m1: ["Bob"] });
});

test("readers show as pictures, named on hover, with the rest of a crowd counted", async () => {
  const people = ["alice", "bob", "carol", "dan", "erin", "frank", "gail"];
  const room = fakeRoom({ events: history, people, read: Object.fromEntries(people.map((p) => [p, "$m3"])) });
  render(<RoomView client={fakeClient()} chat={{ room, name: "Plans", newDevices: [] }} version={1} />);
  await act(async () => {});
  const row = screen.getByRole("img", { name: "Seen by Alice, Bob, Carol, Dan, Erin, Frank, Gail" });
  expect(row.title).toBe(row.getAttribute("aria-label"));
  expect(row.querySelectorAll(".avatar")).toHaveLength(5);
  expect(row.textContent).toBe("ABCDE+2");
});

test("no note once they have replied, nor for a message that has not gone yet", () => {
  const replied = [...history, say("alice", "$a2")];
  expect(notes(fakeRoom({ events: replied, read: { alice: "$a2" } }))).toEqual({});
  const sending = [...history, say("me", "$m4", { status: "sending" })];
  expect(notes(fakeRoom({ events: sending, read: { alice: "$m4" } }))).toEqual({ $m3: ["Alice"] });
});

test("bridge bots, blocked people and receipts outside the loaded history are left out", () => {
  const room = fakeRoom({
    events: history,
    people: ["alice", "bot", "carol"],
    bot: "bot",
    read: { alice: "$older", bot: "$m3", carol: "$m3" },
  });
  expect(notes(room, fakeClient([who("carol")]))).toEqual({});
});

test("an account you point out counts as you: seen, not a reader, not typing", () => {
  // Sent from another app, so under the account a bridge keeps for you, which may also read and type.
  const events = [say("alice", "$a1"), say("phone", "$p1")];
  const room = fakeRoom({ events, people: ["alice", "phone", "bot"], bot: "bot", read: { alice: "$p1", phone: "$p1" } });
  expect(notes(room)).toEqual({});

  setOwnAccount(fakeClient(), who("phone"), true);
  expect(notes(room)).toEqual({ $p1: ["Alice"] });
  room.members.forEach((m) => (m.typing = m.name === "Phone"));
  expect(typingText(fakeClient(), room)).toBe("");

  setOwnAccount(fakeClient(), who("phone"), false);
  expect([...myIds(fakeClient())]).toEqual([ME]);
  expect(notes(room)).toEqual({});
});

test("what you sent from another app doesn't leave the chat unread", () => {
  const room = Object.assign(fakeRoom({ events: [say("alice", "$a1"), say("phone", "$p1")] }), {
    name: "Alice",
    tags: {},
    isSpaceRoom: () => false,
    getMyMembership: () => "join",
    getUnreadNotificationCount: () => 2,
    getLastActiveTimestamp: () => 0,
    getInvitedMemberCount: () => 0,
    hasUserReadEvent: () => false,
  });
  const client = Object.assign(fakeClient(), { getVisibleRooms: () => [room], getIgnoredUsers: () => [] });
  expect(buildChats(client)[0]).toMatchObject({ unread: true, count: 2 });
  setOwnAccount(client, who("phone"), true);
  expect(buildChats(client)[0]).toMatchObject({ unread: false, count: 0, preview: "You: $p1" });
});

test("a bridge bot you claim is you, but not when it posts a notice", async () => {
  const notice = { getContent: () => ({ msgtype: "m.notice", body: "Not delivered" }) };
  const events = [say("alice", "$a1"), say("bot", "$p1")];
  const room = Object.assign(fakeRoom({ events, people: ["alice", "bot"], bot: "bot" }), {
    name: "Alice",
    tags: {},
    isSpaceRoom: () => false,
    getMyMembership: () => "join",
    getUnreadNotificationCount: () => 1,
    getLastActiveTimestamp: () => 0,
    getInvitedMemberCount: () => 0,
  });
  const client = Object.assign(fakeClient(), { getVisibleRooms: () => [room], getIgnoredUsers: () => [] });
  vi.spyOn(window, "confirm").mockReturnValue(true);
  let version = 1;
  const view = () => <RoomView client={client} chat={{ room, name: "Alice", newDevices: [] }} version={version++} />;
  const { container, rerender } = render(view());
  await act(async () => {});

  // Alice's message comes first, then the bot's.
  fireEvent.click(screen.getAllByRole("button", { name: "This is me" })[1]);
  expect(window.confirm.mock.calls[0][0]).toContain("other than notices");
  expect(buildChats(client)[0]).toMatchObject({ unread: false, preview: "You: $p1" });

  events.push(say("bot", "$n1", notice));
  rerender(view());
  expect([...container.querySelectorAll(".message")].map((m) => m.classList.contains("mine"))).toEqual([
    false,
    true,
    false,
  ]);
  // Grouping would hide that the notice is the bridge talking, and there is nothing to claim on it.
  expect(container.querySelectorAll(".message.grouped")).toHaveLength(0);
  expect(screen.queryAllByRole("button", { name: "This is me" })).toHaveLength(1);
  expect(buildChats(client)[0]).toMatchObject({ unread: true, count: 1, preview: "@bot:test: Not delivered" });
  window.confirm.mockRestore();
});

test("This is me moves an account's messages to your side once you confirm, and Not me undoes it", async () => {
  const client = fakeClient();
  const room = fakeRoom({ events: [say("phone", "$p1")], people: ["phone"] });
  room.getLiveTimeline().getState = () => undefined;
  const bridge = { getStateEvents: (type) => (type === "m.bridge" ? [{ getContent: () => ({}) }] : []) };
  const timeline = room.getLiveTimeline();
  room.getLiveTimeline = () => ({ ...timeline, getState: () => bridge });
  const event = room.getLiveTimeline().getEvents()[0];
  event.getId = () => "$p1";
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  let version = 1;
  const view = () => <RoomView client={client} chat={{ room, name: "Alice", newDevices: [] }} version={version++} />;
  const { container, rerender } = render(view());
  await act(async () => {});
  const mine = () => !!container.querySelector(".message.mine");

  fireEvent.click(screen.getByRole("button", { name: "This is me" }));
  expect([...myIds(client)]).toEqual([ME]);
  fireEvent.click(screen.getByRole("button", { name: "This is me" }));
  rerender(view());
  expect(confirm.mock.calls[0][0]).toContain(who("phone"));
  expect(mine()).toBe(true);
  // Yours to look at, but it was not sent by this account, so it can't be changed from here.
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Not me" }));
  rerender(view());
  expect(mine()).toBe(false);
  confirm.mockRestore();
});

test("read receipts follow the SDK's own receipts, on a message sent from another app", () => {
  const client = Object.assign(fakeClient(), {
    getUserId: () => ME,
    supportsThreads: () => false,
    isInitialSyncComplete: () => true,
  });
  const room = new Room("!real:test", client, ME, { timelineSupport: true });
  const member = (userId) =>
    new MatrixEvent({
      type: "m.room.member",
      state_key: userId,
      sender: userId,
      room_id: room.roomId,
      event_id: `$join-${userId}`,
      content: { membership: "join", displayname: userId },
    });
  room.currentState.setStateEvents([member(ME), member(who("alice")), member(who("phone"))]);
  const sent = new MatrixEvent({
    type: "m.room.message",
    sender: who("phone"),
    room_id: room.roomId,
    event_id: "$fromphone",
    origin_server_ts: 1,
    content: { msgtype: "m.text", body: "Hello" },
  });
  room.addLiveEvents([sent], { addToState: false });
  room.addReceipt(
    new MatrixEvent({
      type: "m.receipt",
      room_id: room.roomId,
      content: { $fromphone: { [ReceiptType.Read]: { [who("alice")]: { ts: 2 } } } },
    }),
  );
  setOwnAccount(client, who("phone"), true);
  expect([...seenNotes(client, room).keys()]).toEqual(["$fromphone"]);
});

test("says who is typing, leaving out you and blocked people", () => {
  const room = fakeRoom({ people: ["alice", "bob", "carol"] });
  const typing = (...names) => room.members.forEach((m) => (m.typing = names.includes(m.name)));
  const text = (ignored) => typingText(fakeClient(ignored), room);
  expect(text()).toBe("");
  typing("Me", "Alice");
  expect(text()).toBe("Alice is typing…");
  typing("Alice", "Bob");
  expect(text()).toBe("Alice and Bob are typing…");
  expect(text([who("bob")])).toBe("Alice is typing…");
  typing("Alice", "Bob", "Carol");
  expect(text()).toBe("Several people are typing…");
});

test("the open chat shows both as they change", async () => {
  const client = fakeClient();
  const room = fakeRoom({ events: [say("me", "$m1")] });
  const view = (version) => <RoomView client={client} chat={{ room, name: "Alice", newDevices: [] }} version={version} />;
  const { rerender } = render(view(1));
  await act(async () => {});
  expect(screen.queryByRole("img", { name: /^Seen/ })).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();

  room.read.alice = "$m1";
  rerender(view(2));
  screen.getByRole("img", { name: "Seen by Alice" });

  // A redraw is all it takes: no member event, which the SDK can fail to send.
  room.members[1].typing = true;
  rerender(view(3));
  expect(screen.getByRole("status").textContent).toBe("Alice is typing…");
  room.members[1].typing = false;
  rerender(view(4));
  expect(screen.queryByRole("status")).toBeNull();
});

async function compose() {
  const client = fakeClient();
  const room = fakeRoom({ events: [say("me", "$m1")] });
  const view = render(<RoomView client={client} chat={{ room, name: "Alice", newDevices: [] }} version={1} />);
  await act(async () => {});
  vi.useFakeTimers();
  const box = screen.getByRole("textbox", { name: "Message" });
  const type = (value) => fireEvent.change(box, { target: { value } });
  const wait = (ms) => act(() => void vi.advanceTimersByTime(ms));
  const sent = () => client.sendTyping.mock.calls.map(([, typing]) => typing);
  return { client, view, box, type, wait, sent };
}

test("typing is announced once, renewed while it goes on, and withdrawn after a pause", async () => {
  const { client, type, wait, sent } = await compose();
  type("H");
  type("He");
  expect(client.sendTyping.mock.calls).toEqual([["!room", true, 30_000]]);
  for (let i = 0; i < 5; i++) {
    wait(5_000);
    type("Hello" + i);
  }
  expect(sent()).toEqual([true, true]);
  wait(10_000);
  expect(sent()).toEqual([true, true, false]);
  type("Hello again");
  expect(sent()).toEqual([true, true, false, true]);
});

test("typing is withdrawn when the draft is emptied, sent, or the chat closed", async () => {
  const { view, box, type, sent } = await compose();
  type("a");
  type("");
  type("b");
  fireEvent.keyDown(box, { key: "Enter" });
  await act(async () => {});
  type("c");
  view.unmount();
  expect(sent()).toEqual([true, false, true, false, true, false]);
});

test("rewriting an old message is not announced", async () => {
  const { type, sent } = await compose();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  type("fixed");
  expect(sent()).toEqual([]);
});
