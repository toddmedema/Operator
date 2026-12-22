// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createClient, Room } from "matrix-js-sdk";
import { loadAround, loadMore } from "../src/history";
import { excerpt, searchMessages } from "../src/search";
import { Main } from "../src/ui/Main";
import { client as preview } from "./preview/Preview";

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
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});

const found = (id, content, over = {}) => ({
  result: {
    event_id: id,
    room_id: "!a",
    sender: "@alice:test",
    type: "m.room.message",
    origin_server_ts: 1,
    content,
    ...over,
  },
});
const text = (body, more) => ({ msgtype: "m.text", body, ...more });
const edit = (of, body) => text(`* ${body}`, { "m.new_content": text(body), "m.relates_to": { rel_type: "m.replace", event_id: of } });

test("a search asks only about the listed chats, and shows each message's latest words once", async () => {
  const bundled = (sender) => ({ unsigned: { "m.relations": { "m.replace": { sender, content: edit("$x", "newer words") } } } });
  const results = [
    found("$edit", edit("$old", "fixed words")),
    found("$old", text("typo words")),
    found("$bundled", text("older words"), bundled("@alice:test")),
    found("$forged", text("honest words"), bundled("@mallory:test")),
    found("$reply", text("> <@b:test> quoted\n\nanswer words", { "m.relates_to": { "m.in_reply_to": { event_id: "$q" } } })),
    found("$ignored", text("blocked words"), { sender: "@dave:test" }),
    found("$sealed", { ciphertext: "…" }, { type: "m.room.encrypted" }),
    { result: null },
  ];
  const search = vi.fn(async () => ({ search_categories: { room_events: { results, next_batch: "more" } } }));
  const client = { search, getIgnoredUsers: () => ["@dave:test"], isUserIgnored: (id) => id === "@dave:test" };

  const page = await searchMessages(client, ["!a", "!b"], "some words");
  expect(search.mock.calls[0][0].body.search_categories.room_events.filter).toEqual({
    rooms: ["!a", "!b"],
    limit: 20,
    not_senders: ["@dave:test"],
  });
  expect(page.hits.map((h) => [h.eventId, h.text])).toEqual([
    ["$old", "fixed words"],
    ["$bundled", "newer words"],
    ["$forged", "honest words"],
    ["$reply", "answer words"],
  ]);
  expect(page.words).toEqual(["some", "words"]);
  expect(page.next).toBe("more");

  search.mockClear();
  expect((await searchMessages(client, [], "words")).hits).toEqual([]);
  expect(search).not.toHaveBeenCalled();
});

test("an excerpt centres on the match and marks only the starts of words", () => {
  const marked = (parts) => parts.filter((p) => p.hit).map((p) => p.text);
  expect(marked(excerpt("Plan the planet, not the airplane", ["plan"]))).toEqual(["Plan", "plan"]);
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
const press = (el) => act(async () => fireEvent.click(el));
const results = () => [...document.querySelectorAll(".excerpt")];
const history = () => document.querySelector(".past");

test("search runs only when asked, and a result opens the chat there without marking it read", async () => {
  const search = vi.fn(preview.search);
  const sendReadReceipt = vi.fn(async () => {});
  const sendMessage = vi.fn(async () => {});
  render(<Main client={{ ...preview, search, sendReadReceipt, sendMessage }} />);
  await screen.findByText("Weekend plans");

  fireEvent.change(searchBox(), { target: { value: "number 12" } });
  expect(search).not.toHaveBeenCalled();
  screen.getByText("No chats match");
  await enter(searchBox());
  expect(search).toHaveBeenCalledTimes(1);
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

test("a homeserver without search says so", async () => {
  const search = vi.fn(async () => {
    throw Object.assign(new Error("nope"), { errcode: "M_UNRECOGNIZED", httpStatus: 404 });
  });
  render(<Main client={{ ...preview, search }} />);
  await screen.findByText("Weekend plans");
  fireEvent.change(searchBox(), { target: { value: "noon" } });
  await press(screen.getByText("Search messages for “noon”"));
  screen.getByText("Your homeserver doesn’t support message search.");
  await press(screen.getByText("Try again"));
  expect(search).toHaveBeenCalledTimes(2);
});
