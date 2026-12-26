// @vitest-environment jsdom
// Snoozing a message: it comes back under its chat at the time picked, until you've looked at it.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { applyAction, buildChats } from "../src/chats";
import { Drafts } from "../src/drafts";
import { dismissSnooze, SNOOZED, snoozedFinder, snoozeMessage } from "../src/reminders";
import { snoozeChoices, snoozeWhen } from "../src/snooze";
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
  for (const r of preview.getVisibleRooms()) delete r.data[SNOOZED];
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

function message(from, ts, body = `from ${from}`) {
  return {
    getId: () => `$${from}${ts}`,
    getTs: () => ts,
    getType: () => "m.room.message",
    getSender: () => (from === "me" ? ME : `@${from}:test`),
    sender: { name: from[0].toUpperCase() + from.slice(1) },
    getContent: () => ({ msgtype: "m.text", body }),
    status: null,
    isRedacted: () => false,
    isRelation: () => false,
    isDecryptionFailure: () => false,
  };
}

/** A room whose account data can be written to, as the server's echo would change it. */
function room(name, events, { tags = {} } = {}) {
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
      getState: () => ({ getStateEvents: () => [] }),
    }),
    findEventById: (id) => events.find((e) => e.getId() === id),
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

const NOW = 100 * DAY;
const chatNamed = (client, name) => buildChats(client).find((c) => c.name === name);
const order = (client) => buildChats(client).map((c) => c.name);
const ids = (list) => list?.map((m) => m.id);

/** Two chats, the older with two messages, and the clock an hour after the newest. */
function two(options) {
  vi.useFakeTimers({ now: NOW });
  const plan = message("alice", NOW - 3 * HOUR, "Lunch on Friday?");
  const more = message("me", NOW - 2 * HOUR, "Let me check");
  const old = room("Old", [plan, more], options);
  const client = fakeClient([old, room("New", [message("bob", NOW - HOUR)])]);
  return { client, old, plan, more };
}

test("a snoozed message comes back under its chat at its time, which tops the list, until dealt with", async () => {
  const { client, old, plan } = two();
  await snoozeMessage(client, old, plan.getId(), NOW + DAY);
  expect(order(client)).toEqual(["New", "Old"]);
  expect(chatNamed(client, "Old").snoozes).toEqual({
    away: [{ id: plan.getId(), until: NOW + DAY, sender: "Alice", text: "Lunch on Friday?" }],
    back: [],
    returned: 0,
  });

  vi.setSystemTime(NOW + DAY);
  expect(order(client)).toEqual(["Old", "New"]);
  expect(ids(chatNamed(client, "Old").snoozes.back)).toEqual([plan.getId()]);
  // The chat itself has been read.
  expect(chatNamed(client, "Old").unread).toBe(false);

  await dismissSnooze(client, old, plan.getId());
  expect(chatNamed(client, "Old").snoozes).toEqual({ away: [], back: [], returned: NOW + DAY });
  expect(order(client)).toEqual(["Old", "New"]);
});

test("only the message's ID and the time are saved, never what it says", async () => {
  const { client, old, plan } = two();
  await snoozeMessage(client, old, plan.getId(), NOW + DAY);
  expect(client.setRoomAccountData).toHaveBeenLastCalledWith("!Old", SNOOZED, { [plan.getId()]: { until: NOW + DAY } });
});

test("snoozes made before the server answers don't undo each other, and one it refuses is undone", async () => {
  const { client, old, plan, more } = two();
  // The server keeps what it's sent, but the echo that would update the room never comes.
  client.setRoomAccountData = vi.fn(async () => {});
  await Promise.all([
    snoozeMessage(client, old, plan.getId(), NOW + DAY),
    snoozeMessage(client, old, more.getId(), NOW + 2 * DAY),
  ]);
  expect(Object.keys(client.setRoomAccountData.mock.lastCall[2])).toEqual([plan.getId(), more.getId()]);
  expect(ids(chatNamed(client, "Old").snoozes.away)).toEqual([plan.getId(), more.getId()]);

  client.setRoomAccountData = vi.fn(async () => {
    throw new Error("no");
  });
  await expect(snoozeMessage(client, old, plan.getId(), null)).rejects.toThrow("no");
  expect(ids(chatNamed(client, "Old").snoozes.away)).toEqual([plan.getId(), more.getId()]);
});

test("taking a snooze back restores what was there before", async () => {
  const { client, old, plan } = two();
  await snoozeMessage(client, old, plan.getId(), NOW + DAY);
  const undo = await snoozeMessage(client, old, plan.getId(), NOW + 2 * DAY);
  await undo();
  expect(chatNamed(client, "Old").snoozes.away[0].until).toBe(NOW + DAY);
  await (await snoozeMessage(client, old, plan.getId(), null))();
  expect(chatNamed(client, "Old").snoozes.away[0].until).toBe(NOW + DAY);
});

test("archiving a chat is done with what came back, and keeps what's still to come", async () => {
  const { client, old, plan, more } = two();
  await snoozeMessage(client, old, plan.getId(), NOW + DAY);
  await snoozeMessage(client, old, more.getId(), NOW + 3 * DAY);
  vi.setSystemTime(NOW + 2 * DAY);
  await applyAction(client, chatNamed(client, "Old"), "archive");
  expect(chatNamed(client, "Old").snoozes.back).toEqual([]);
  expect(ids(chatNamed(client, "Old").snoozes.away)).toEqual([more.getId()]);
});

test("a message from someone you've blocked isn't brought back up", async () => {
  const { client, old } = two();
  old.events.push(message("blocked", NOW - HOUR));
  await snoozeMessage(client, old, old.events.at(-1).getId(), NOW + 1);
  vi.setSystemTime(NOW + 2);
  expect(chatNamed(client, "Old").snoozes.back).toEqual([]);
});

test("a snoozed message that isn't loaded is fetched once, and says so if it can't be", async () => {
  const { client, old } = two();
  const away = message("carol", NOW - DAY, "From last week");
  old.data[SNOOZED] = { [away.getId()]: { until: NOW + DAY }, $gone: { until: NOW + 2 * DAY } };
  client.fetchRoomEvent = vi.fn(async (_, id) => {
    if (id === "$gone") throw new Error("gone");
    return { id };
  });
  client.getEventMapper = () => () => Object.assign(away, { sender: { name: "Carol" }, getRelation: () => null, replacingEvent: () => null });
  client.decryptEventIfNeeded = async () => {};
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const changed = vi.fn();
  const finder = snoozedFinder(client, changed);
  const texts = () => buildChats(client, undefined, undefined, finder.found).find((c) => c.name === "Old").snoozes.away.map((m) => m.text);
  expect(texts()).toEqual(["Loading…", "Loading…"]);
  finder.look();
  finder.look();
  await vi.advanceTimersByTimeAsync(10);
  expect(client.fetchRoomEvent).toHaveBeenCalledTimes(2);
  expect(changed).toHaveBeenCalledTimes(2);
  expect(texts()).toEqual(["From last week", "Message unavailable"]);
});

test("the times offered follow the day of the week, and never repeat one", () => {
  // 2030-01-07 is a Monday.
  const offered = (date, hour) =>
    snoozeChoices(new Date(2030, 0, date, hour)).map((c) => {
      const d = new Date(c.until);
      return `${c.label} ${d.getDate()}@${d.getHours()}`;
    });
  expect(offered(7, 9)).toEqual(["In 4 hours 7@13", "Later today 7@18", "Tomorrow 8@8", "This weekend 12@8", "Next week 14@8"]);
  expect(offered(7, 17)).toEqual(["In 4 hours 7@21", "Tomorrow 8@8", "This weekend 12@8", "Next week 14@8"]);
  expect(offered(11, 9)).toEqual(["In 4 hours 11@13", "Later today 11@18", "Tomorrow 12@8", "Next week 14@8"]);
  expect(offered(12, 9)).toEqual(["In 4 hours 12@13", "Later today 12@18", "Tomorrow 13@8", "Next week 14@8"]);
  expect(offered(13, 9)).toEqual(["In 4 hours 13@13", "Later today 13@18", "Tomorrow 14@8"]);
  // Late in the evening, four hours on is the next day.
  expect(offered(7, 22)[0]).toBe("In 4 hours 8@2");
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

/** The signed-in screen over invented data, on a Monday morning, so that every time is offered. */
async function screenAt9() {
  vi.useFakeTimers({ now: new Date(2030, 0, 7, 9) });
  const drafts = await Drafts.load();
  render(<Main client={preview} drafts={drafts} />);
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(500)));
  await settle();
  return settle;
}

const reminders = () => [...document.querySelectorAll("aside .chats li.reminder .preview")].map((n) => n.textContent);
const bubble = (words) => [...document.querySelectorAll("[data-chat] .bubble")].find((b) => b.textContent.startsWith(words));
const chatRow = (name) => [...document.querySelectorAll("aside .chats button.chat")].find((b) => b.textContent.includes(name));

test("right-click a message to snooze it; it returns under its chat, and goes once looked at and left", async () => {
  const settle = await screenAt9();
  fireEvent.click(chatRow("Alice Example"));
  await settle();
  const words = "I can drive if you like.";
  fireEvent.contextMenu(bubble(words));
  fireEvent.click(screen.getByRole("menuitem", { name: /^Snooze…/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: /^Later today/ }));
  await settle();
  const note = () => within(bubble(words).closest(".message")).queryByRole("button", { name: /Snoozed until/ });
  expect(note()).not.toBeNull();
  expect(screen.queryByRole("menu")).toBeNull();
  expect(reminders()).toEqual([]);

  // Away, it's listed under Snoozed, which is now a tab beside Unread.
  const tabs = () => [...document.querySelectorAll(".tabs button")].map((b) => b.textContent);
  expect(tabs()).toEqual(["All", "Unread", "Snoozed (1)", ""]);
  fireEvent.click(screen.getByRole("button", { name: "Snoozed (1)" }));
  expect(chatRow("Alice Example").textContent).toContain(words);
  fireEvent.click(screen.getByRole("button", { name: "All" }));

  // Six o'clock comes, and nothing arrives to say so.
  fireEvent.click(chatRow("Weekend plans"));
  await act(async () => void (await vi.advanceTimersByTimeAsync(9 * HOUR)));
  await settle();
  expect(reminders()).toEqual([expect.stringContaining(words)]);
  expect(document.title).toContain("(");

  // Opening its chat isn't looking at it.
  fireEvent.click(chatRow("Alice Example"));
  await settle();
  fireEvent.click(chatRow("Weekend plans"));
  await settle();
  expect(reminders()).toHaveLength(1);

  fireEvent.click(document.querySelector("aside .reminder-open"));
  await settle();
  expect(document.querySelector("[data-chat] .found").textContent).toContain(words);
  expect(reminders()).toHaveLength(1);
  fireEvent.click(chatRow("Weekend plans"));
  await settle();
  expect(reminders()).toEqual([]);
});

test("the button beside a message snoozes it too, with Undo and Unsnooze", async () => {
  const settle = await screenAt9();
  fireEvent.click(chatRow("Alice Example"));
  await settle();
  const message = () => bubble("See you Saturday").closest(".message");
  const snooze = async () => {
    fireEvent.click(within(message()).getByRole("button", { name: "Snooze" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Tomorrow/ }));
    await settle();
  };
  await snooze();
  // Picked by keyboard, as these clicks count, the cursor is back where it was.
  expect(document.activeElement).toBe(within(message()).getByRole("button", { name: "Change snooze time" }));
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await settle();
  expect(within(message()).queryByRole("button", { name: /Snoozed until/ })).toBeNull();

  await snooze();
  fireEvent.click(within(message()).getByRole("button", { name: /Snoozed until/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Unsnooze" }));
  await settle();
  expect(within(message()).queryByRole("button", { name: /Snoozed until/ })).toBeNull();
});

test("right-click leaves the browser's own menu on links, selected words and with Shift", async () => {
  const settle = await screenAt9();
  fireEvent.click(chatRow("Alice Example"));
  await settle();
  // True when nothing stopped the browser's menu.
  expect(fireEvent.contextMenu(bubble("Directions:").querySelector("a"))).toBe(true);
  expect(fireEvent.contextMenu(bubble("See you Saturday"), { shiftKey: true })).toBe(true);
  window.getSelection().selectAllChildren(bubble("See you Saturday"));
  expect(fireEvent.contextMenu(bubble("See you Saturday"))).toBe(true);
  expect(screen.queryByRole("menu")).toBeNull();
  window.getSelection().removeAllRanges();
  expect(fireEvent.contextMenu(bubble("See you Saturday"))).toBe(false);
  // Not on a reaction, which Enter would send.
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Reply" }));
});

test("a picture's own menu can snooze, copy and save it", async () => {
  const settle = await screenAt9();
  fireEvent.click(chatRow("Alice Example"));
  await settle();
  const picture = document.querySelector("[data-chat] img.media");
  let saved;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function () {
    saved = this.download;
  });
  expect(fireEvent.contextMenu(picture)).toBe(false);
  screen.getByRole("menuitem", { name: /^Snooze…/ });
  fireEvent.click(screen.getByRole("menuitem", { name: "Save image" }));
  expect(saved).toBe(picture.alt);
  expect(screen.queryByRole("menu")).toBeNull();
});

/** Makes messages of a preview chat ones that have come back from a snooze. */
function comeBack(name, ...indexes) {
  const room = preview.getVisibleRooms().find((r) => r.name === name);
  const events = room.getLiveTimeline().getEvents();
  room.data[SNOOZED] = Object.fromEntries(indexes.map((i) => [events.at(i).getId(), { until: 1 }]));
}

test("going straight from one returned message to another is done with the first", async () => {
  comeBack("Weekend plans", 10, 33);
  const settle = await screenAt9();
  const open = async (i) => {
    fireEvent.click(document.querySelectorAll("aside .reminder-open")[i]);
    await settle();
  };
  await open(0);
  // The same one again is not moving on.
  await open(0);
  expect(reminders()).toHaveLength(2);
  await open(1);
  expect(reminders()).toEqual([expect.stringContaining("Plan number 34")]);
});

test("searching past a returned message you are reading isn't moving on from it until you pick a result", async () => {
  comeBack("Weekend plans", 20);
  const settle = await screenAt9();
  fireEvent.click(document.querySelector("aside .reminder-open"));
  await settle();
  const search = async (words) => {
    fireEvent.change(document.querySelector("aside input"), { target: { value: words } });
    await settle();
  };
  const press = async (key) => {
    fireEvent.keyDown(document.querySelector("aside input"), { key });
    await settle();
  };

  await search("Dana");
  await press("ArrowDown");
  await press("Escape");
  expect(reminders()).toHaveLength(1);

  await search("Dana");
  await press("ArrowDown");
  await press("Enter");
  expect(reminders()).toEqual([]);
});

test("a returned message is marked in its chat, where its reminder can be removed", async () => {
  comeBack("Weekend plans", -1);
  const settle = await screenAt9();
  fireEvent.click(chatRow("Weekend plans"));
  await settle();
  const message = () => within(bubble("Shall we say noon?").closest(".message"));
  fireEvent.click(message().getByRole("button", { name: "Back from snooze" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Remove reminder" }));
  await settle();
  expect(message().queryByRole("button", { name: "Back from snooze" })).toBeNull();
  expect(reminders()).toEqual([]);
});

test("Undo stays while the keyboard is on it", async () => {
  const settle = await screenAt9();
  fireEvent.click(chatRow("Weekend plans"));
  await settle();
  const later = (ms) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  fireEvent.contextMenu(bubble("Plan number 40"));
  fireEvent.click(screen.getByRole("menuitem", { name: /^Snooze…/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: /^Tomorrow/ }));
  await settle();
  const undo = screen.getByRole("button", { name: "Undo" });
  act(() => undo.focus());
  await later(20_000);
  expect(undo.isConnected).toBe(true);
  act(() => undo.blur());
  await later(3_000);
  expect(undo.isConnected).toBe(false);
});
