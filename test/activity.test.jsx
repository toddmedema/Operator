// @vitest-environment jsdom
// "Seen" notes and typing indicators.
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EventEmitter } from "node:events";
import { seenNotes, typingText } from "../src/chats";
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
  Object.fromEntries([...seenNotes(client, room)].map(([id, note]) => [id, note.text]));

const history = [say("me", "$m1"), say("alice", "$a1"), say("me", "$m2"), say("me", "$m3")];

test("each reader is noted under the latest of your messages they have read", () => {
  const room = fakeRoom({ events: history, people: ["alice", "bob"], read: { alice: "$m2", bob: "$a1" } });
  expect(notes(room)).toEqual({ $m2: "Seen by Alice", $m1: "Seen by Bob" });
});

test("with one other person the note is just Seen", () => {
  expect(notes(fakeRoom({ events: history, read: { alice: "$m3" } }))).toEqual({ $m3: "Seen" });
});

test("a long list of readers is shortened", () => {
  const room = fakeRoom({
    events: history,
    people: ["alice", "bob", "carol", "dan"],
    read: { alice: "$m3", bob: "$m3", carol: "$m3", dan: "$m3" },
  });
  expect(seenNotes(fakeClient(), room).get("$m3")).toEqual({
    text: "Seen by Alice, Bob and 2 others",
    names: "Alice, Bob, Carol, Dan",
  });
});

test("no note once they have replied, nor for a message that has not gone yet", () => {
  const replied = [...history, say("alice", "$a2")];
  expect(notes(fakeRoom({ events: replied, read: { alice: "$a2" } }))).toEqual({});
  const sending = [...history, say("me", "$m4", { status: "sending" })];
  expect(notes(fakeRoom({ events: sending, read: { alice: "$m4" } }))).toEqual({ $m3: "Seen" });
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
  expect(screen.queryByText("Seen")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();

  room.read.alice = "$m1";
  rerender(view(2));
  screen.getByText("Seen");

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
