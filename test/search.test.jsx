// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createClient, Room } from "matrix-js-sdk";
import { loadAround, loadMore } from "../src/history";
import { excerpt } from "../src/search";
import { buildChats } from "../src/chats";
import { ChatList } from "../src/ui/ChatList";
import { Main } from "../src/ui/Main";
import { client as preview } from "./preview/Preview";
import { disk } from "./fake-session";

vi.mock("../src/session", () => import("./fake-session"));

const { createObjectURL, revokeObjectURL } = URL;

beforeEach(() => {
  // jsdom has no canvas; the preview draws its pictures with one. Nor does it make blob URLs.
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
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});

const text = (body, more) => ({ msgtype: "m.text", body, ...more });
const edit = (of, body) => text(`* ${body}`, { "m.new_content": text(body), "m.relates_to": { rel_type: "m.replace", event_id: of } });

test("an excerpt centres on the match and marks parts of words", () => {
  const marked = (parts) => parts.filter((p) => p.hit).map((p) => p.text);
  expect(marked(excerpt("Plan the planet, not the airplane", ["plan"]))).toEqual(["Plan", "plan", "plan"]);
  expect(marked(excerpt("cost (approx.) is fine", ["(approx.)"]))).toEqual(["(approx.)"]);
  const long = `${"filler ".repeat(40)}needle ${"after ".repeat(40)}`;
  const parts = excerpt(long, ["needle"]);
  expect(marked(parts)).toEqual(["needle"]);
  const shown = parts.map((p) => p.text).join("");
  expect(shown.startsWith("…")).toBe(true);
  expect(shown.endsWith("…")).toBe(true);
  expect(shown.length).toBeLessThan(170);
});

test("history loads around a message, apart from the chat's own timeline", async () => {
  const raw = (n, more) => ({
    event_id: `$${n}`,
    room_id: "!a:test",
    sender: "@alice:test",
    type: "m.room.message",
    origin_server_ts: n,
    content: text(`message ${n}`),
    ...more,
  });
  const member = {
    event_id: "$m", room_id: "!a:test", sender: "@alice:test", state_key: "@alice:test",
    type: "m.room.member", origin_server_ts: 0, content: { membership: "join", displayname: "Alice Example" },
  };
  const edited = raw(5, {
    unsigned: {
      "m.relations": {
        "m.replace": raw(9, { content: edit("$5", "message five, edited") }),
      },
    },
  });
  const reaction = raw(7, { type: "m.reaction", content: { "m.relates_to": { rel_type: "m.annotation", event_id: "$5", key: "🎉" } } });
  const pages = {
    context: { events_before: [raw(4), raw(3)], event: edited, events_after: [raw(6), reaction], start: "s3", end: "s7" },
    b: { chunk: [raw(2), raw(1)] },
    f: { chunk: [raw(8), raw(10)], end: "s10" },
  };
  const asked = [];
  const fetchFn = vi.fn(async (input) => {
    const url = new URL(String(input));
    asked.push(url.pathname);
    const page = url.pathname.includes("/context/") ? pages.context : pages[url.searchParams.get("dir")];
    return new Response(JSON.stringify(page), { headers: { "content-type": "application/json" } });
  });
  const client = createClient({ baseUrl: "http://localhost:1", fetchFn, userId: "@me:test", accessToken: "t" });
  const room = new Room("!a:test", client, "@me:test");
  room.currentState.setStateEvents([client.getEventMapper()(member)]);
  const live = client.getEventMapper()(raw(10));
  await room.addLiveEvents([live], { addToState: false });

  let past = await loadAround(client, room, "$5");
  const ids = () => past.events.map((e) => e.getId());
  expect(asked[0]).toContain("/rooms/!a%3Atest/context/%245");
  expect(ids()).toEqual(["$3", "$4", "$5", "$6", "$7"]);
  expect(past.events[0].sender.name).toBe("Alice Example");
  expect(past.events[2].getContent().body).toBe("message five, edited");
  expect(room.relations.getChildEventsForEvent("$5", "m.annotation", "m.reaction").getRelations()).toHaveLength(1);

  past = await loadMore(client, room, past, "b");
  expect(ids()).toEqual(["$1", "$2", "$3", "$4", "$5", "$6", "$7"]);
  expect(past.older).toBeUndefined();
  // Once the chat's latest message is here there is nothing newer to ask for.
  past = await loadMore(client, room, past, "f");
  expect(ids().slice(-2)).toEqual(["$8", "$10"]);
  expect(past.newer).toBeUndefined();
  expect(room.getLiveTimeline().getEvents()).toEqual([live]);
});

const row = (name) => screen.getByText(name, { selector: ".chats .name" }).closest("button");
const searchBox = () => screen.getByRole("searchbox");
const enter = (el) => act(async () => fireEvent.keyDown(el, { key: "Enter" }));
const type = (value) => fireEvent.change(searchBox(), { target: { value } });
// One of the invented messages has no key.
const UNREAD = " 1 message couldn’t be decrypted.";
/** Waits for the chats without a list of their own to be read through. */
const othersSearched = () => screen.findByText("Searched all your other chats." + UNREAD);
const press = (el) => act(async () => fireEvent.click(el));
const results = () => [...document.querySelectorAll(".excerpt")];
const history = () => document.querySelector(".past");

test("chats that aren't on screen are searched as you type, and a result opens one there, unread", async () => {
  const sendReadReceipt = vi.fn(async () => {});
  const sendMessage = vi.fn(async () => {});
  render(<Main client={{ ...preview, sendReadReceipt, sendMessage }} />);
  await screen.findByText("Weekend plans");

  type("number 12");
  await othersSearched();
  expect(results().map((r) => r.textContent.trim())).toEqual(["Bob Sample: Plan number 12"]);
  expect([...results()[0].querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["number", "12"]);

  sendReadReceipt.mockClear();
  await press(results()[0].closest("button"));
  const pane = () => within(document.querySelector("[data-chat]"));
  // The chat's own timeline stays, hidden, while its history shows.
  const view = () => within(document.querySelector(".timeline:not([hidden])"));
  expect(document.querySelector("[data-chat]").dataset.chat).toBe("!Weekend plans");
  const shown = () => [...document.querySelectorAll(".timeline:not([hidden]) .bubble")].map((b) => b.textContent);
  expect(shown()).toContain("Plan number 12");
  expect(shown()).not.toContain("Shall we say noon?");
  expect(document.querySelector(".found").textContent).toContain("Plan number 12");
  expect(sendReadReceipt).not.toHaveBeenCalled();
  // Old messages can be answered, but not changed.
  expect(view().queryByTitle("Edit")).toBeNull();
  expect(view().queryByTitle("Delete")).toBeNull();

  await press(view().getByText("Load older messages"));
  expect(shown()[0]).toBe("Plan number 1");
  await press(pane().getByText("Jump to latest"));
  expect(history()).toBeNull();
  expect(shown()).toContain("Shall we say noon?");
  expect(sendReadReceipt).toHaveBeenCalled();

  // The results are still there. Sending from the history goes back to the latest messages.
  await press(results()[0].closest("button"));
  expect(history()).not.toBeNull();
  await press(within(document.querySelector(".found")).getByTitle("Reply"));
  screen.getByText("Replying to: Plan number 12");
  fireEvent.change(pane().getByRole("textbox"), { target: { value: "yes" } });
  await enter(pane().getByRole("textbox"));
  expect(history()).toBeNull();
  expect(sendMessage.mock.calls[0][1]["m.relates_to"]["m.in_reply_to"].event_id).toBeTruthy();

  // Picking the chat in the list also goes back.
  await press(results()[0].closest("button"));
  expect(history()).not.toBeNull();
  fireEvent.change(searchBox(), { target: { value: "" } });
  expect(results()).toEqual([]);
  await press(row("Weekend plans"));
  expect(history()).toBeNull();
});

const sections = () => [...document.querySelectorAll(".chats .section")].map((li) => li.textContent);
const matched = () => [...document.querySelectorAll(".chats .match .excerpt")].map((e) => e.textContent);

test("the open chat has a list of its own, back to its first message", async () => {
  const authedRequest = vi.fn(preview.http.authedRequest);
  render(<Main client={{ ...preview, http: { authedRequest } }} />);
  await screen.findByText("Weekend plans");
  await press(row("Weekend plans"));

  // One letter would match nearly everything, so nothing is read for it.
  fireEvent.change(searchBox(), { target: { value: "n" } });
  expect(authedRequest).not.toHaveBeenCalled();

  fireEvent.change(searchBox(), { target: { value: "NUMBER 3" } });
  await screen.findByText("Searched the whole chat.");
  expect(sections()).toContain("In Weekend plans · 13 matches");
  expect(matched().slice(0, 2)).toEqual(["Plan number 39", "Plan number 38"]);
  expect(matched()).toHaveLength(8);
  await press(screen.getByText("Show more"));
  expect(matched().at(-1)).toBe("Plan number 3");
  expect(sections()).toContain("Messages in other chats");
  await screen.findByText("No matches in other chats." + UNREAD);

  await press([...document.querySelectorAll(".chats .match")].at(-1));
  expect(document.querySelector(".found").textContent).toContain("Plan number 3");
});

test("opening a result leaves the list as it was", async () => {
  render(<Main client={{ ...preview }} />);
  await screen.findByText("Weekend plans");
  type("number 12");
  await othersSearched();
  const before = sections();
  await press(results().at(-1).closest("button"));
  expect(document.querySelector("[data-chat]").dataset.chat).toBe("!Weekend plans");
  expect(sections()).toEqual(before);
  // Typing again gives the chat now open the list of its own.
  type("number 13");
  await screen.findByText("In Weekend plans · 1 match");
});

test("a chat that can't be read says so, and can be tried again", async () => {
  let offline = true;
  const authedRequest = async (...args) => {
    if (offline) throw new Error("offline");
    return preview.http.authedRequest(...args);
  };
  render(<Main client={{ ...preview, http: { authedRequest } }} />);
  await screen.findByText("Weekend plans");
  await press(row("Weekend plans"));
  fireEvent.change(searchBox(), { target: { value: "noon" } });
  await screen.findByText(/Couldn’t search the whole chat: offline/);
  screen.getByText("Couldn’t search all of 5 chats: offline");
  offline = false;
  await press(screen.getAllByText("Try again")[0]);
  await screen.findByText("Searched the whole chat.");
  expect(matched()).toEqual(["Shall we say noon?"]);
});

test("with nothing open, every chat shares one list, which shows a few and then more", async () => {
  render(<ChatList client={{ ...preview }} chats={buildChats(preview)} selected={null} onOpenMessage={() => {}} />);
  type("number");
  await screen.findByText("Searched all your chats." + UNREAD);
  expect(sections()).toEqual(["Chats", "Messages"]);
  expect(results()).toHaveLength(8);
  await press(screen.getByText("Show more"));
  expect(results()).toHaveLength(41);
});

const key = (name) => act(async () => fireEvent.keyDown(searchBox(), { key: name }));
const onScreen = () => [...document.querySelectorAll("[data-chat]")].map((p) => p.dataset.chat);
const at = () => document.querySelector("li.cursor")?.textContent;
const composer = () => document.querySelector("textarea");

/** The screen on Alice's chat, with the cursor in the search box. */
async function searching(more) {
  const sendReadReceipt = vi.fn(async () => {});
  render(<Main client={{ ...preview, sendReadReceipt, sendMessage: vi.fn(async () => {}), ...more }} />);
  await screen.findByRole("textbox", { name: "Message" });
  await act(async () => searchBox().focus());
  sendReadReceipt.mockClear();
  return { sendReadReceipt };
}

test("arrows show each chat found, unread and with the cursor still in the search box", async () => {
  const { sendReadReceipt } = await searching();
  // Dana Demo, then Weekend plans, which is unread.
  type("whatsapp");
  await key("ArrowDown");
  expect(onScreen()).toEqual(["!Dana Demo"]);
  expect(at()).toContain("Dana Demo");
  expect(document.activeElement).toBe(searchBox());
  await key("ArrowDown");
  expect(onScreen()).toEqual(["!Weekend plans"]);
  await key("ArrowUp");
  expect(onScreen()).toEqual(["!Dana Demo"]);
  await key("ArrowDown");
  expect(document.activeElement).toBe(searchBox());
  expect(sendReadReceipt).not.toHaveBeenCalled();
  // Passing over chats isn't what a reload should bring back.
  expect(JSON.parse(localStorage.getItem("op-split-view")).ids).toEqual(["!Alice Example"]);

  await key("Enter");
  expect(onScreen()).toEqual(["!Weekend plans"]);
  expect(searchBox().value).toBe("");
  expect(document.activeElement).toBe(composer());
  expect(sendReadReceipt).toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem("op-split-view")).ids).toEqual(["!Weekend plans"]);
});

test("Escape, or emptying the box, goes back to what was open, and leaves the cursor there", async () => {
  const { sendReadReceipt } = await searching();
  type("whatsapp");
  await key("ArrowDown");
  await key("Escape");
  expect(searchBox().value).toBe("");
  expect(onScreen()).toEqual(["!Alice Example"]);
  expect(document.activeElement).toBe(searchBox());

  type("whatsapp");
  await key("ArrowDown");
  await act(async () => type(""));
  expect(onScreen()).toEqual(["!Alice Example"]);
  expect(document.activeElement).toBe(searchBox());
  expect(sendReadReceipt).not.toHaveBeenCalled();
});

test("clicking into a chat the arrows are showing picks it", async () => {
  const { sendReadReceipt } = await searching();
  type("weekend");
  await key("ArrowDown");
  await act(async () => fireEvent.pointerDown(document.querySelector("[data-chat]")));
  expect(sendReadReceipt).toHaveBeenCalled();
  expect(searchBox().value).toBe("weekend");
  // It is now what there is to go back to.
  await key("ArrowDown");
  await key("Escape");
  expect(onScreen()).toEqual(["!Weekend plans"]);
});

test("arrows run on from the chats into their messages, showing each where it is", async () => {
  const { sendReadReceipt } = await searching();
  type("number 12");
  await othersSearched();
  await key("ArrowDown");
  expect(at()).toContain("Plan number 12");
  expect(onScreen()).toEqual(["!Weekend plans"]);
  await screen.findByText("You’re viewing earlier messages");
  expect(document.querySelector(".found").textContent).toContain("Plan number 12");
  expect(document.activeElement).toBe(searchBox());

  await key("Enter");
  expect(searchBox().value).toBe("");
  expect(document.querySelector(".found").textContent).toContain("Plan number 12");
  expect(document.activeElement).toBe(composer());
  expect(sendReadReceipt).not.toHaveBeenCalled();
});

test("the lists stay put as the arrows move between chats", async () => {
  await searching();
  type("see you");
  await screen.findByText("Searched all your other chats." + UNREAD);
  const listed = () => [...document.querySelectorAll(".chats .section")].map((s) => s.textContent);
  const before = listed();
  const rows = document.querySelectorAll(".chats [data-room]").length;
  expect(rows).toBeGreaterThan(1);
  for (let i = 0; i < rows; i++) {
    await key("ArrowDown");
    expect(listed()).toEqual(before);
  }
  // Round to the top again, and back to the bottom.
  const last = at();
  await key("ArrowDown");
  await key("ArrowUp");
  expect(at()).toBe(last);
});

test("Enter takes the first result before the arrows have been used", async () => {
  await searching();
  type("whatsapp");
  await key("Enter");
  expect(onScreen()).toEqual(["!Dana Demo"]);
  expect(searchBox().value).toBe("");
  expect(document.activeElement).toBe(composer());
});

test("where only one of the list and a chat fits, the arrows only move through the list", async () => {
  vi.stubGlobal("matchMedia", (media) => ({ matches: true, media, addEventListener() {}, removeEventListener() {} }));
  const sendReadReceipt = vi.fn(async () => {});
  render(<Main client={{ ...preview, sendReadReceipt }} />);
  await screen.findByRole("textbox", { name: "Message" });
  type("whatsapp");
  await key("ArrowDown");
  await key("ArrowDown");
  expect(at()).toContain("Weekend plans");
  expect(onScreen()).toEqual(["!Alice Example"]);
  await key("Enter");
  expect(onScreen()).toEqual(["!Weekend plans"]);
  vi.unstubAllGlobals();
});

test("with two chats open, clicking into the other one drops what the arrows showed", async () => {
  const { sendReadReceipt } = await searching();
  await act(async () => fireEvent.click(row("Carol Placeholder"), { altKey: true }));
  sendReadReceipt.mockClear();
  type("weekend");
  await key("ArrowDown");
  expect(onScreen()).toEqual(["!Alice Example", "!Weekend plans"]);
  await act(async () => fireEvent.pointerDown(document.querySelector("[data-chat]")));
  expect(onScreen()).toEqual(["!Alice Example", "!Carol Placeholder"]);
  // The latest message in Weekend plans, which was only passed over.
  expect(sendReadReceipt.mock.calls.map(([event]) => event.getContent().body)).not.toContain("Shall we say noon?");
});
