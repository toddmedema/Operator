// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { chatsIn, completeIn, inLabel, inToken, parseQuery, suggestChats } from "../src/scope";
import { Drafts } from "../src/drafts";
import { Main } from "../src/ui/Main";
import { client as preview } from "./preview/Preview";
import { disk } from "./fake-session";

vi.mock("../src/session", () => import("./fake-session"));

const { createObjectURL, revokeObjectURL } = URL;

beforeEach(() => {
  // jsdom has no canvas, blob URLs or modal dialogs.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,");
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => {};
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  disk.clear();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  delete HTMLDialogElement.prototype.showModal;
  delete HTMLDialogElement.prototype.close;
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});

const chat = (name, over = {}) => ({ id: over.id ?? name, name, originalName: name, network: null, archived: false, failed: null, newDevices: [], ...over });
const names = (chats) => chats.map((c) => c.name);

test("in: and its name are taken out of the words to search for", () => {
  expect(parseQuery("in:alice saturday")).toEqual({ text: "saturday", names: ["alice"] });
  expect(parseQuery('see  In:"Weekend plans" you')).toEqual({ text: "see you", names: ["Weekend plans"] });
  expect(parseQuery("in:“Weekend plans” noon")).toEqual({ text: "noon", names: ["Weekend plans"] });
  // Still being typed.
  expect(parseQuery('noon in:"Weekend pl')).toEqual({ text: "noon", names: ["Weekend pl"] });
  expect(parseQuery("noon in:")).toEqual({ text: "noon", names: [] });
  expect(parseQuery("in:a in:b")).toEqual({ text: "", names: ["a", "b"] });
  // Only at the start of a word, and only with the name against it.
  expect(parseQuery("  within:reach, check in: 3pm ")).toEqual({ text: "within:reach, check in: 3pm", names: [] });
});

test("a whole name means that chat, part of one means any with it, and twins are told apart", () => {
  const chats = [
    chat("Al"),
    chat("Alice"),
    chat("Sam", { id: "1" }),
    chat("Sam", { id: "2", network: "WhatsApp" }),
    chat('Jo "JJ" Sample'),
    chat("Invite", { failed: "no" }),
  ];
  const ids = (...wanted) => chatsIn(chats, wanted).chats.map((c) => c.id);
  expect(ids("al")).toEqual(["Al"]);
  expect(ids("li")).toEqual(["Alice"]);
  expect(ids("sam")).toEqual(["1", "2"]);
  expect(ids("Sam (WhatsApp)")).toEqual(["2"]);
  expect(ids("Sam (Matrix)", "al")).toEqual(["Al", "1"]);
  expect(chatsIn(chats, ["invite", "nobody"])).toEqual({ chats: [], unknown: ["invite", "nobody"] });
  // What is written for a chat means that chat.
  for (const wanted of chats.filter((c) => !c.failed)) expect(ids(inLabel(wanted, chats))).toEqual([wanted.id]);
});

test("the name under the cursor can be completed", () => {
  expect(inToken("in:we", 5)).toEqual({ start: 0, end: 5, typed: "we" });
  expect(inToken("noon in:", 8)).toEqual({ start: 5, end: 8, typed: "" });
  expect(inToken('in:"week', 8).typed).toBe("week");
  for (const [query, caret] of [["in:we noon", 8], ["in:we", 2], ['in:"a b" ', 8], ["plain", 3]])
    expect(inToken(query, caret)).toBeNull();
  const query = "see in:we noon";
  expect(completeIn(query, inToken(query, 9), "Weekend plans")).toEqual({
    value: 'see in:"Weekend plans" noon',
    caret: 23,
  });
  expect(completeIn("in:al", inToken("in:al", 5), "Al")).toEqual({ value: "in:Al ", caret: 6 });
});

test("names are offered by how well they match, archived ones after", () => {
  const chats = [chat("Old Sam", { archived: true }), chat("Flotsam"), chat("Jo Sam"), chat("Sam Sample"), chat("Zed")];
  expect(names(suggestChats(chats, "sam"))).toEqual(["Sam Sample", "Jo Sam", "Old Sam", "Flotsam"]);
  expect(names(suggestChats(chats, ""))).toEqual(["Flotsam", "Jo Sam", "Sam Sample", "Zed", "Old Sam"]);
  expect(suggestChats(chats, "", 2)).toHaveLength(2);
});

const searchBox = () => screen.getByRole("searchbox");
const offered = () =>
  within(screen.queryByRole("listbox", { name: "Chats to search in" }) ?? document.createElement("div"))
    .queryAllByRole("option")
    .map((o) => o.querySelector(".name").textContent);
const press = (el, key, init) => act(async () => void fireEvent.keyDown(el, { key, ...init }));
const type = (el, value) => act(async () => void fireEvent.change(el, { target: { value } }));
const excerpts = () => [...document.querySelectorAll(".excerpt")].map((e) => e.textContent.trim());

/** The app over the invented chats, and the rooms whose history it asks for. */
async function start() {
  const authedRequest = vi.fn(preview.http.authedRequest);
  const drafts = await Drafts.load();
  render(<Main client={{ ...preview, http: { authedRequest } }} drafts={drafts} />);
  await act(async () => {});
  const asked = () => [...new Set(authedRequest.mock.calls.map(([, path]) => decodeURIComponent(path.split("/")[2])))];
  return { asked };
}

test("the chat list's box offers chat names, and then searches only the one taken", async () => {
  const { asked } = await start();
  await type(searchBox(), "in:we");
  expect(offered()).toEqual(["Weekend plans"]);
  expect(searchBox().getAttribute("aria-activedescendant")).toBe(screen.getByRole("option", { selected: true }).id);
  await press(searchBox(), "Enter");
  expect(searchBox().value).toBe('in:"Weekend plans" ');
  expect(searchBox().selectionStart).toBe(searchBox().value.length);
  expect(offered()).toEqual([]);
  // Listed until there is something to find in it, and nothing read for that.
  expect([...document.querySelectorAll(".chats .name")].map((n) => n.textContent)).toEqual(["Weekend plans"]);
  screen.getByText("Type to search the messages in Weekend plans.");
  expect(asked()).toEqual([]);

  await type(searchBox(), 'in:"Weekend plans" number 12');
  await screen.findByText("Searched all of Weekend plans.");
  expect(excerpts()).toEqual(["Bob Sample: Plan number 12"]);
  expect(asked()).toEqual(["!Weekend plans"]);
});

test("the arrows, Tab and a click take a name too, and Escape puts the list away", async () => {
  await start();
  await type(searchBox(), "in:");
  const all = offered();
  expect(all.length).toBeGreaterThan(2);
  await press(searchBox(), "ArrowUp");
  expect(screen.getByRole("option", { selected: true }).textContent).toContain(all.at(-1));
  await press(searchBox(), "ArrowDown");
  await press(searchBox(), "ArrowDown");
  await press(searchBox(), "Tab");
  expect(searchBox().value).toContain(all[1]);

  await type(searchBox(), "in:car");
  await press(searchBox(), "Escape");
  expect(offered()).toEqual([]);
  expect(searchBox().value).toBe("in:car");
  // It stays away for this name, and comes back for the next.
  await type(searchBox(), "in:caro");
  expect(offered()).toEqual([]);
  await type(searchBox(), "");
  await type(searchBox(), "in:bob");
  await act(async () => void fireEvent.click(screen.getByRole("option")));
  expect(searchBox().value).toBe('in:"Bob Sample" ');
});

test("an open chat named by in: keeps a list of its own, and a name that means nothing says so", async () => {
  await start();
  await act(async () => void fireEvent.click(screen.getByText("Weekend plans", { selector: ".name" })));
  await type(searchBox(), "in:weekend noon");
  await screen.findByText("Searched the whole chat.");
  expect([...document.querySelectorAll(".chats .section")].map((s) => s.textContent)).toEqual([
    "In Weekend plans · 1 match",
  ]);
  await type(searchBox(), "in:nobody noon");
  screen.getByText("No chat named “nobody”.");
  expect(excerpts()).toEqual([]);
});

const spotlight = () => screen.getByRole("combobox", { name: "Search chats and messages" });
const groups = () => [...document.querySelectorAll(".spotlight [role=group] > .section")].map((s) => s.textContent);

test("⌘K offers chat names in its results, and then searches only the one taken", async () => {
  const { asked } = await start();
  await act(async () => void fireEvent.keyDown(document.body, { key: "k", ctrlKey: true }));
  await type(spotlight(), "in:we");
  expect(groups()).toEqual(["Search in"]);
  const dialog = () => screen.getByRole("dialog", { name: "Search chats and messages" });
  expect(within(dialog()).getByRole("status").textContent).toBe("1 chat to search in.");
  await press(spotlight(), "Enter");
  expect(spotlight().value).toBe('in:"Weekend plans" ');
  expect(groups()).toEqual(["Chats", "Messages"]);
  screen.getByText("Type to search the messages in Weekend plans.", { selector: ".note" });

  await type(spotlight(), 'in:"Weekend plans" number 12');
  await within(dialog()).findByText("Searched all of Weekend plans.", { selector: ".note" });
  expect(groups()).toEqual(["Messages"]);
  expect(excerpts()).toEqual(["Bob Sample: Plan number 12"]);
  expect(asked()).toEqual(["!Weekend plans"]);

  // Escape puts the list of names away first, then clears, then closes.
  await type(spotlight(), "in:ali");
  await press(spotlight(), "Escape");
  expect(spotlight().value).toBe("in:ali");
  expect(groups()).not.toContain("Search in");
  await press(spotlight(), "Escape");
  expect(spotlight().value).toBe("");
});

test("in ⌘K, Tab takes the highlighted name", async () => {
  await start();
  await act(async () => void fireEvent.keyDown(document.body, { key: "k", ctrlKey: true }));
  await type(spotlight(), "noon in:");
  await press(spotlight(), "ArrowDown");
  const second = screen.getByRole("option", { selected: true }).querySelector(".name").textContent;
  await press(spotlight(), "Tab");
  expect(spotlight().value).toBe(`noon in:${second.includes(" ") ? `"${second}"` : second} `);
});

test("putting ⌘K's names away leaves something for Enter", async () => {
  await start();
  await act(async () => void fireEvent.keyDown(document.body, { key: "k", ctrlKey: true }));
  await type(spotlight(), "in:ali");
  // Moving about in the list of names picks one of them.
  await press(spotlight(), "ArrowDown");
  await press(spotlight(), "Escape");
  expect(groups()).toEqual(["Chats", "Messages"]);
  expect(screen.getByRole("option", { selected: true }).textContent).toContain("Alice Example");
});
