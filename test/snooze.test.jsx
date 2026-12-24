// @vitest-environment jsdom
// Snoozing: a chat leaves the list until a time, or until someone writes there.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { applyAction, buildChats, markRead, SNOOZE, snoozeChat } from "../src/chats";
import { Drafts } from "../src/drafts";
import { snoozeChoices, snoozeWhen } from "../src/snooze";
import { ChatList } from "../src/ui/ChatList";
import { Main } from "../src/ui/Main";
import { client as preview } from "./preview/Preview";
import { disk } from "./fake-session";

vi.mock("../src/session", () => import("./fake-session"));

const { createObjectURL, revokeObjectURL } = URL;

beforeEach(() => {
  // jsdom has no canvas or blob URLs.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,");
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => {};
});

afterEach(() => {
  cleanup();
  disk.clear();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const ME = "@me:test";

function message(from, ts, content = {}) {
  return {
    getId: () => `$${from}${ts}`,
    getTs: () => ts,
    getType: () => "m.room.message",
    getSender: () => (from === "me" ? ME : `@${from}:test`),
    getContent: () => ({ msgtype: "m.text", body: `from ${from}`, ...content }),
    status: null,
    isRedacted: () => false,
    isRelation: () => false,
    isDecryptionFailure: () => false,
  };
}

/** A room with account data and tags that can be written to, as the server's echo would change them. */
function room(name, events, { bot, tags = {} } = {}) {
  const state = bot ? [{ getContent: () => ({ bridgebot: `@${bot}:test` }) }] : [];
  return {
    roomId: `!${name}`,
    name,
    tags: { ...tags },
    data: {},
    events,
    isSpaceRoom: () => false,
    getMyMembership: () => "join",
    getAccountData(type) {
      return this.data[type] ? { getContent: () => this.data[type] } : undefined;
    },
    getLiveTimeline: () => ({
      getEvents: () => events,
      getState: () => ({ getStateEvents: (type) => (type === "m.bridge" ? state : []) }),
    }),
    getUnreadNotificationCount: () => 0,
    getLastActiveTimestamp: () => 0,
    hasUserReadEvent: () => true,
  };
}

function fakeClient(rooms) {
  const find = (id) => rooms.find((r) => r.roomId === id);
  return {
    rooms,
    getSafeUserId: () => ME,
    getVisibleRooms: () => rooms,
    getIgnoredUsers: () => [],
    isUserIgnored: (id) => id === "@blocked:test",
    pushRules: {},
    setRoomAccountData: vi.fn(async (id, type, content) => void (find(id).data[type] = content)),
    setRoomTag: vi.fn(async (id, tag) => void (find(id).tags[tag] = {})),
    deleteRoomTag: vi.fn(async (id, tag) => void delete find(id).tags[tag]),
  };
}

const chatNamed = (client, name) => buildChats(client).find((c) => c.name === name);
const order = (client) => buildChats(client).map((c) => c.name);

/** Two chats an hour apart, with the clock an hour after the newer one. The older is snoozed for a day. */
async function snoozed(options) {
  vi.useFakeTimers({ now: 10 * DAY });
  const old = room("Old", [message("alice", 10 * DAY - 2 * HOUR)], options);
  const client = fakeClient([old, room("New", [message("bob", 10 * DAY - HOUR)])]);
  const undo = await snoozeChat(client, chatNamed(client, "Old"), 11 * DAY);
  return { client, old, undo };
}

test("a snoozed chat is away until its time, then back at the top and unread until opened", async () => {
  const { client, old } = await snoozed();
  expect(chatNamed(client, "Old")).toMatchObject({ snoozed: 11 * DAY, returned: null, reminder: false, unread: false });

  vi.setSystemTime(11 * DAY);
  expect(order(client)).toEqual(["Old", "New"]);
  expect(chatNamed(client, "Old")).toMatchObject({ snoozed: null, returned: 11 * DAY, reminder: true, unread: true });

  // Opening it keeps its place, as though it had just arrived, and nothing else is marked.
  await markRead(client, old);
  expect(order(client)).toEqual(["Old", "New"]);
  expect(chatNamed(client, "Old")).toMatchObject({ reminder: false, unread: false, returned: 11 * DAY });
  client.setRoomAccountData.mockClear();
  old.hasUserReadEvent = () => true;
  await markRead(client, old);
  expect(client.setRoomAccountData).not.toHaveBeenCalled();
});

test("someone writing brings a chat back early, and you writing, a blocked person or a bot's notice doesn't", async () => {
  const { client, old } = await snoozed({ bot: "bridgebot" });
  old.events.push(
    message("me", 10 * DAY + 1),
    message("blocked", 10 * DAY + 2),
    message("bridgebot", 10 * DAY + 3, { msgtype: "m.notice" }),
  );
  expect(chatNamed(client, "Old").snoozed).toBe(11 * DAY);
  // Looking at it while it's away changes nothing.
  await markRead(client, old);
  expect(chatNamed(client, "Old").snoozed).toBe(11 * DAY);

  old.events.push(message("alice", 10 * DAY + 4));
  expect(order(client)).toEqual(["Old", "New"]);
  expect(chatNamed(client, "Old")).toMatchObject({ snoozed: null, returned: null, reminder: false });
  await markRead(client, old);
  expect(old.data[SNOOZE]).toEqual({});
  // Once the time passes, there is nothing left to come back from.
  vi.setSystemTime(12 * DAY);
  expect(chatNamed(client, "Old").reminder).toBe(false);
});

test("snoozing takes a chat out of the archive, and undo puts it back there", async () => {
  const { client, old, undo } = await snoozed({ tags: { "m.lowpriority": {} } });
  expect(old.tags).toEqual({});
  expect(chatNamed(client, "Old").snoozed).toBe(11 * DAY);
  await undo();
  expect(Object.keys(old.tags)).toEqual(["m.lowpriority"]);
  expect(chatNamed(client, "Old").snoozed).toBeNull();
});

test("Unsnooze and Archive both call a snooze off", async () => {
  const { client, old } = await snoozed();
  await applyAction(client, chatNamed(client, "Old"), "unsnooze");
  expect(order(client)).toEqual(["New", "Old"]);
  expect(chatNamed(client, "Old").snoozed).toBeNull();

  await snoozeChat(client, chatNamed(client, "Old"), 11 * DAY);
  await applyAction(client, chatNamed(client, "Old"), "archive");
  expect(old.data[SNOOZE]).toEqual({});
  expect(chatNamed(client, "Old")).toMatchObject({ snoozed: null, archived: true });
});

test("the times offered follow the day of the week, and never repeat one", () => {
  // 2030-01-07 is a Monday.
  const offered = (date, hour) =>
    snoozeChoices(new Date(2030, 0, date, hour)).map((c) => {
      const d = new Date(c.until);
      return `${c.label} ${d.getDate()}@${d.getHours()}`;
    });
  expect(offered(7, 9)).toEqual(["Later today 7@18", "Tomorrow 8@8", "This weekend 12@8", "Next week 14@8"]);
  expect(offered(7, 17)).toEqual(["Tomorrow 8@8", "This weekend 12@8", "Next week 14@8"]);
  expect(offered(11, 9)).toEqual(["Later today 11@18", "Tomorrow 12@8", "Next week 14@8"]);
  expect(offered(12, 9)).toEqual(["Later today 12@18", "Tomorrow 13@8", "Next week 14@8"]);
  expect(offered(13, 9)).toEqual(["Later today 13@18", "Tomorrow 14@8"]);
});

test("a time is written with as much of its date as it needs", () => {
  const now = new Date(2030, 0, 7, 9);
  const written = (year, month, date) => snoozeWhen(new Date(year, month, date, 8).getTime(), now);
  const time = new Date(2030, 0, 7, 8).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  expect(written(2030, 0, 7)).toBe(time);
  expect(written(2030, 0, 8)).toContain(new Date(2030, 0, 8).toLocaleDateString([], { weekday: "short" }));
  expect(written(2030, 0, 14)).toContain("14");
  expect(written(2031, 0, 14)).toContain("31");
});

test("the list's menu offers times, and Snoozed lists what's away, soonest first", () => {
  const chat = (name, over) => ({
    id: `!${name}`,
    name,
    originalName: name,
    preview: "",
    network: null,
    ts: 0,
    newDevices: [],
    snoozed: null,
    room: { tags: {}, getMxcAvatarUrl: () => null, getAvatarFallbackMember: () => null },
    ...over,
  });
  const later = Date.now() + 2 * DAY;
  const chats = [chat("Ann"), chat("Ben", { snoozed: later }), chat("Cat", { snoozed: later - HOUR })];
  const onSnooze = vi.fn();
  render(
    <ChatList
      client={{ getIgnoredUsers: () => [] }}
      chats={chats}
      selected={null}
      onSelect={() => {}}
      onClose={() => {}}
      onRenamed={() => {}}
      onSnooze={onSnooze}
    />,
  );
  const names = () => [...document.querySelectorAll(".chats .name")].map((n) => n.textContent);
  expect(names()).toEqual(["Ann"]);

  fireEvent.click(screen.getByLabelText("Options for Ann"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Snooze…" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /^Tomorrow/ }));
  expect(screen.queryByRole("menu")).toBeNull();
  expect(onSnooze).toHaveBeenLastCalledWith([chats[0]], snoozeChoices().find((c) => c.label === "Tomorrow").until);

  // A time of your own, from a box that starts at tomorrow morning and won't take the past.
  fireEvent.click(screen.getByLabelText("Options for Ann"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Snooze…" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /Pick date/ }));
  const box = screen.getByLabelText("Snooze until", { selector: "input" });
  expect(box.value).toMatch(/T08:00$/);
  fireEvent.change(box, { target: { value: "2000-01-01T08:00" } });
  expect(screen.getByRole("button", { name: "Snooze" }).disabled).toBe(true);
  // The arrows are the box's own.
  expect(fireEvent.keyDown(box, { key: "ArrowDown" })).toBe(true);
  fireEvent.change(box, { target: { value: "2099-03-04T15:30" } });
  fireEvent.click(screen.getByRole("button", { name: "Snooze" }));
  expect(onSnooze).toHaveBeenLastCalledWith([chats[0]], new Date(2099, 2, 4, 15, 30).getTime());
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(screen.getByLabelText("More filters"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Snoozed (2)" }));
  expect(names()).toEqual(["Cat", "Ben"]);
  fireEvent.click(screen.getByLabelText("Options for Cat"));
  screen.getByRole("menuitem", { name: "Change snooze time…" });
  screen.getByRole("menuitem", { name: "Unsnooze" });
});

test("snoozing the open chat closes it, Undo brings it back, and it returns by itself on time", async () => {
  // Morning, so that every time is offered.
  vi.useFakeTimers({ now: new Date(2030, 0, 7, 9) });
  const drafts = await Drafts.load();
  render(<Main client={preview} drafts={drafts} />);
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(500)));
  await settle();
  const open = () => [...document.querySelectorAll("[data-chat] h2")].map((h) => h.textContent);
  const listed = () => [...document.querySelectorAll("aside .chats .name")].map((n) => n.textContent);
  const [top] = open();
  expect(listed()[0]).toBe(top);

  const snooze = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Snooze" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Later today/ }));
    await settle();
  };
  await snooze();
  expect(open()).toEqual([]);
  expect(listed()).not.toContain(top);
  expect(screen.getByRole("status", { name: "" }).textContent).toContain("Snoozed until");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await settle();
  expect(listed()[0]).toBe(top);
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();

  fireEvent.click(document.querySelector("aside .chats button.chat"));
  await settle();
  await snooze();
  expect(listed()).not.toContain(top);
  // Six o'clock comes, and nothing arrives to say so.
  await act(async () => void (await vi.advanceTimersByTimeAsync(9 * HOUR)));
  await settle();
  expect(listed()[0]).toBe(top);
  expect(document.querySelector("aside .chats li").textContent).toContain("Snoozed");
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});
