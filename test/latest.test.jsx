// @vitest-environment jsdom
// A bridge that reconnects updates members and settings in chat after chat. That must not move them.
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MatrixEvent, RoomEvent } from "matrix-js-sdk";
import { buildChats, when } from "../src/chats";
import { latestFinder } from "../src/latest";
import { Main } from "../src/ui/Main";
import { client as preview } from "./preview/Preview";

vi.mock("../src/session", () => import("./fake-session"));

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.useRealTimers();
});

const ME = "@me:test";
const GHOST = "@gus:test";
const CREATED = Date.UTC(2024, 0, 5);
const SAID = Date.UTC(2025, 2, 9);
const RECONNECTED = Date.UTC(2026, 11, 22);

let sent = 0;
const raw = (type, ts, content, over = {}) => ({
  event_id: `$${++sent}`,
  room_id: "!gus",
  sender: GHOST,
  origin_server_ts: ts,
  type,
  content,
  ...over,
});
const said = (body, ts = SAID, over) => raw("m.room.message", ts, { msgtype: "m.text", body }, over);
const update = () => new MatrixEvent(raw("m.room.member", RECONNECTED, { membership: "join" }, { state_key: GHOST }));

/** A chat whose loaded timeline holds what's given, with more on the server behind `token`. */
function chat({ events = [update()], token = null, id = "!gus", madeAt = CREATED, bridged = false } = {}) {
  const created = new MatrixEvent(raw("m.room.create", madeAt, {}, { state_key: "" }));
  const bridge = new MatrixEvent(raw("m.bridge", madeAt, { protocol: { id: "facebook" } }, { state_key: "x" }));
  const state = (type, key) => {
    if (key !== undefined) return type === "m.room.create" ? created : null;
    return bridged && type === "m.bridge" ? [bridge] : [];
  };
  const room = {
    roomId: id,
    name: "Gus Example",
    tags: {},
    events,
    token,
    isSpaceRoom: () => false,
    getMyMembership: () => "join",
    getAccountData: () => undefined,
    getLiveTimeline: () => ({
      getEvents: () => room.events,
      getPaginationToken: () => room.token,
      getState: () => ({ getStateEvents: state }),
    }),
    currentState: { setUnknownStateEvents: () => {}, getMember: () => null, getSentinelMember: () => null },
    relations: { aggregateChildEvent: () => {}, getChildEventsForEvent: () => undefined },
    getUnreadNotificationCount: () => 0,
    getLastActiveTimestamp: () => room.events.at(-1)?.getTs() ?? 0,
    getJoinedMemberCount: () => 2,
    getInvitedMemberCount: () => 0,
    getEncryptionTargetMembers: async () => [],
    getEventReadUpTo: () => null,
    hasEncryptionStateEvent: () => false,
    hasUserReadEvent: () => false,
    loadMembersIfNeeded: async () => {},
    getMembers: () => [],
    getMember: () => null,
    getMxcAvatarUrl: () => null,
    getAvatarFallbackMember: () => null,
    findEventById: () => undefined,
  };
  return room;
}

function server(room, chunk) {
  const listeners = new Map();
  const authedRequest = vi.fn(async () => ({ chunk }));
  const client = {
    ...preview,
    getSafeUserId: () => ME,
    getUserId: () => ME,
    getVisibleRooms: () => [room],
    getRoom: () => room,
    http: { authedRequest },
    getEventMapper: () => (data) => new MatrixEvent(data),
    on: (name, fn) => listeners.set(name, fn),
    off: () => {},
  };
  return { client, authedRequest, emit: (name, ...args) => listeners.get(name)?.(...args) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("updates to members and settings don't move a chat with no messages", () => {
  const room = chat();
  const [built] = buildChats(server(room, []).client);
  expect(built.ts).toBe(CREATED);
  expect(built.preview).toBe("");
});

test("an empty bridged chat counts as old as the oldest here, below every chat with a message", () => {
  const ago = SAID + 12 * 3600_000;
  // The bridge made this room today, long after whatever conversation it stands for.
  const portal = chat({ id: "!portal", madeAt: RECONNECTED, bridged: true });
  const older = chat({ events: [new MatrixEvent(said("Long ago", ago))] });
  // Made in Matrix itself, so its date is true.
  const fresh = chat({ id: "!new", madeAt: RECONNECTED });
  const built = buildChats({ ...server(older, []).client, getVisibleRooms: () => [portal, older, fresh] });
  expect(built.map((c) => c.id)).toEqual(["!new", "!gus", "!portal"]);
  expect(when(built[2].ts)).toBe(when(ago));
});

test("the server is asked for a latest message that isn't loaded, which orders the chat without marking it unread", async () => {
  vi.useFakeTimers();
  const room = chat({ token: "t1" });
  const original = said("See you there");
  // Newest first, as the server lists them, with an edit ahead of the message it changes.
  const edit = said("* See you there!", SAID + 1000, {
    content: { msgtype: "m.text", body: "* See you there!", "m.relates_to": { rel_type: "m.replace", event_id: original.event_id } },
  });
  const { client, authedRequest } = server(room, [edit, original]);
  const changed = vi.fn();
  const finder = latestFinder(client, changed);

  finder.look();
  await vi.advanceTimersByTimeAsync(1000);
  expect(changed).toHaveBeenCalledTimes(1);
  const [built] = buildChats(client, undefined, finder.messages);
  expect(built.ts).toBe(SAID);
  expect(built.preview).toMatch(/: See you there$/);
  expect(built.unread).toBe(false);
  expect(JSON.parse(authedRequest.mock.lastCall[2].filter).types).toContain("m.room.encrypted");

  finder.look();
  expect(authedRequest).toHaveBeenCalledTimes(1);
  // The timeline started over, so there may be something newer behind it.
  room.token = "t2";
  finder.look();
  await vi.advanceTimersByTimeAsync(1000);
  expect(authedRequest).toHaveBeenCalledTimes(2);
});

test("a chat keeps its place while asking again after its timeline starts over", () => {
  const room = chat({ events: [new MatrixEvent(said("Loaded"))], token: "t1" });
  const { client, authedRequest } = server(room, []);
  const finder = latestFinder(client, () => {});
  finder.look();
  expect(authedRequest).not.toHaveBeenCalled();
  room.events = [update()];
  room.token = "t2";
  expect(buildChats(client, undefined, finder.messages)[0].ts).toBe(SAID);
});

test("a deletion has a fetched message asked for again", async () => {
  const room = chat({ token: "t1" });
  const message = said("Oops");
  const { client, authedRequest, emit } = server(room, [message]);
  const finder = latestFinder(client, () => {});
  finder.listen();
  finder.look();
  await settle();
  emit(RoomEvent.Timeline, new MatrixEvent(raw("m.room.redaction", RECONNECTED, {}, { redacts: message.event_id })), room);
  finder.look();
  await settle();
  expect(authedRequest).toHaveBeenCalledTimes(2);
});

test("opening a chat buried under updates reads back until a message shows", async () => {
  const room = chat({ token: "t1" });
  const { client } = server(room, []);
  let pages = 0;
  client.scrollback = vi.fn(async () => {
    room.events = [...(++pages < 3 ? [update()] : [new MatrixEvent(said("Buried treasure"))]), ...room.events];
  });
  render(<Main client={client} />);
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
  expect(client.scrollback).toHaveBeenCalledTimes(3);
  expect(screen.getAllByText(/Buried treasure/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(when(SAID)).length).toBeGreaterThan(0);
});
