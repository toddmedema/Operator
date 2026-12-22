// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { buildChats, searchChats } from "../src/chats";
import { Drafts } from "../src/drafts";
import { Main } from "../src/ui/Main";
import { Spotlight } from "../src/ui/Spotlight";
import { client } from "./preview/Preview";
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
    this.before = document.activeElement;
    this.open = true;
  };
  // As Chrome does: closing hands focus back, with a text box's cursor at its start until it is focused again.
  HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.open = false;
    const box = this.before;
    box.focus();
    const at = box.selectionStart;
    if (!at) return;
    box.setSelectionRange(0, 0);
    box.addEventListener("focus", () => box.setSelectionRange(at, at), { once: true });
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

const sendMessage = vi.fn(async () => {});

async function start() {
  const drafts = await Drafts.load();
  render(<Main client={{ ...client, sendMessage }} drafts={drafts} />);
  await act(async () => {});
}

const shortcut = (init = { ctrlKey: true }) =>
  act(async () => void fireEvent.keyDown(document.activeElement, { key: "k", ...init }));
const dialog = () => screen.queryByRole("dialog", { name: "Search chats and messages" });
const box = () => screen.getByRole("combobox", { name: "Search chats and messages" });
const type = (value) => fireEvent.change(box(), { target: { value } });
const press = (key, init) => act(async () => void fireEvent.keyDown(box(), { key, ...init }));
/** The chats or messages found, without the rows that act, such as "Show older results". */
const rows = (section) => [...document.querySelectorAll('[aria-labelledby="spotlight-' + section + '"] .result')];
const options = () => rows("chats").map((o) => o.querySelector(".name").textContent);
const excerpts = (section) => rows(section).map((o) => o.querySelector(".excerpt").textContent.trim());
/** Matches from the chats on screen, and from the others, which the homeserver searches. */
const found = () => excerpts("here");
const elsewhere = () => excerpts("others");
const picked = () => screen.queryByRole("option", { selected: true });
const chosen = () => picked().querySelector(".name").textContent;
const open = () => [...document.querySelectorAll("[data-chat] h2")].map((h) => h.textContent);
const composer = () => screen.getByRole("textbox", { name: "Message" });
/** Waits for the open chat's history to be read through. */
const searched = (note = "Searched the whole chat.") => within(dialog()).findByText(note, { selector: ".note" });
const nothingHere = () => searched("No matches in the whole chat.");
/** What a screen reader is told about the message search. */
const said = () => within(dialog()).getByRole("status").textContent;

test("Ctrl+K opens the search with the cursor in it, and closes it again", async () => {
  await start();
  expect(screen.getByRole("searchbox").placeholder).toBe("Search (Ctrl + k)");
  expect(dialog()).toBeNull();
  await shortcut();
  expect(dialog()).toBeTruthy();
  expect(document.activeElement).toBe(box());
  // Just the bar until something is typed.
  expect(options()).toEqual([]);
  expect(screen.queryByText("No chats found")).toBeNull();
  await shortcut({ ctrlKey: true, repeat: true });
  expect(dialog()).toBeTruthy();
  await shortcut();
  expect(dialog()).toBeNull();
  for (const init of [{}, { ctrlKey: true, shiftKey: true }, { ctrlKey: true, altKey: true }, { metaKey: true }]) {
    await shortcut(init);
    expect(dialog()).toBeNull();
  }
});

test("a Mac uses ⌘K, and keeps Ctrl+K for the message box", async () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  await start();
  expect(screen.getByRole("searchbox").placeholder).toBe("Search (⌘ + k)");
  await shortcut({ ctrlKey: true });
  expect(dialog()).toBeNull();
  await shortcut({ metaKey: true });
  expect(dialog()).toBeTruthy();
});

test("arrows and Enter pick a chat, which opens with the cursor in its message box", async () => {
  await start();
  await shortcut();
  type("e");
  const all = options();
  expect(all.length).toBeGreaterThan(2);
  expect(chosen()).toBe(all[0]);
  // Past the top is the bottom, where the offer to search the other chats is.
  await press("ArrowUp");
  expect(chosen()).toBe("Search other chats for “e”");
  await press("ArrowDown");
  await press("ArrowDown");
  expect(chosen()).toBe(all[1]);
  type("weekend");
  expect(options()).toEqual(["Weekend plans"]);
  expect(box().getAttribute("aria-activedescendant")).toBe(picked().id);
  await press("Enter");
  expect(dialog()).toBeNull();
  expect(open()).toEqual(["Weekend plans"]);
  expect(document.activeElement).toBe(composer());
  // It starts afresh next time.
  await shortcut();
  expect(box().value).toBe("");
});

test("picking the chat already open leaves the cursor in its message box", async () => {
  await start();
  screen.getByRole("searchbox").focus();
  await shortcut();
  type("alice");
  await press("Enter");
  expect(document.activeElement).toBe(composer());
});

test("the cursor goes back to where it was in the draft, however the search closes", async () => {
  await start();
  act(() => composer().focus());
  fireEvent.change(composer(), { target: { value: "see you" } });
  composer().setSelectionRange(3, 3);
  const closes = [
    () => press("Escape"),
    () => shortcut(),
    () => act(async () => void fireEvent.mouseDown(dialog())),
    async () => {
      type("alice");
      await press("Enter");
    },
  ];
  for (const close of closes) {
    await shortcut();
    await close();
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(composer());
    expect(composer().selectionStart).toBe(3);
  }
});

test("closing the search gives the message box its cursor back, and it knows", async () => {
  await start();
  act(() => composer().focus());
  fireEvent.change(composer(), { target: { value: ":ta", selectionStart: 3, selectionEnd: 3 } });
  const suggestions = () => screen.queryByRole("listbox", { name: "Emoji suggestions" });
  expect(suggestions()).toBeTruthy();
  for (const close of [() => press("Escape"), () => shortcut()]) {
    await shortcut();
    expect(suggestions()).toBeNull();
    await close();
    expect(document.activeElement).toBe(composer());
    expect(suggestions()).toBeTruthy();
  }
});

test("a chat that moves while the search is open is still the one Enter opens", async () => {
  const onSelect = vi.fn();
  const chats = buildChats(client);
  const view = (list) => (
    <Spotlight client={client} chats={list} open={[]} onSelect={onSelect} onOpenMessage={() => {}} />
  );
  const { rerender } = render(view(chats));
  await shortcut();
  type("e");
  await press("ArrowDown");
  const id = chats.find((c) => c.name === chosen()).id;
  rerender(view([...chats].reverse()));
  await press("Enter");
  expect(onSelect).toHaveBeenCalledWith(id);
});

test("a click picks a chat too, and archived chats are found", async () => {
  await start();
  await shortcut();
  type("old arch");
  await act(async () => void fireEvent.click(picked()));
  expect(open()[0]).toMatch(/^Old archive/);
  expect(dialog()).toBeNull();
});

test("Escape clears the search, then closes it, and so does a press outside", async () => {
  await start();
  await shortcut();
  type("nobody at all");
  expect(screen.queryByRole("group", { name: "Chats" })).toBeNull();
  await press("Escape");
  expect(box().value).toBe("");
  await press("Escape");
  expect(dialog()).toBeNull();
  await shortcut();
  fireEvent.mouseDown(box());
  expect(dialog()).toBeTruthy();
  await act(async () => void fireEvent.mouseDown(dialog()));
  expect(dialog()).toBeNull();
});

test("a new search starts at the top, and a press on the panel leaves the cursor in the box", async () => {
  await start();
  await shortcut();
  type("e");
  const list = screen.getByRole("listbox", { name: "Results" });
  list.scrollTop = 100;
  type("e ");
  expect(list.scrollTop).toBe(0);
  // False means the press was cancelled, so focus stays where it is.
  expect(fireEvent.mouseDown(list)).toBe(false);
  expect(fireEvent.mouseDown(box())).toBe(true);
  expect(dialog()).toBeTruthy();
});

test("a held Enter that picks a chat doesn't send its draft", async () => {
  await start();
  fireEvent.change(composer(), { target: { value: "not ready" } });
  await act(async () => void fireEvent.keyDown(composer(), { key: "Enter", repeat: true }));
  expect(sendMessage).not.toHaveBeenCalled();
  expect(composer().value).toBe("not ready");
});

test("it stays behind a dialog that needs an answer", async () => {
  await start();
  const modal = document.createElement("div");
  modal.className = "modal";
  document.body.append(modal);
  await shortcut();
  expect(dialog()).toBeNull();
  modal.remove();
  // One that turns up while the search is open: the shortcut still gets it out of the way.
  await shortcut();
  document.body.append(modal);
  await shortcut();
  expect(dialog()).toBeNull();
  modal.remove();
});

test("Tab leaves the cursor in the search box", async () => {
  await start();
  await shortcut();
  // False means the press was cancelled.
  expect(fireEvent.keyDown(box(), { key: "Tab" })).toBe(false);
});

test("a chat's menu and the emoji picker don't stay open under the search", async () => {
  await start();
  fireEvent.click(screen.getByLabelText("Options for Weekend plans"));
  screen.getByRole("menu");
  await shortcut();
  expect(screen.queryByRole("menu")).toBeNull();
  expect(dialog()).toBeTruthy();
  await shortcut();
  expect(document.activeElement).toBe(screen.getByLabelText("Options for Weekend plans"));
  fireEvent.click(screen.getByRole("button", { name: "Emoji" }));
  screen.getByRole("dialog", { name: "Emoji" });
  await shortcut();
  expect(screen.queryByRole("dialog", { name: "Emoji" })).toBeNull();
  expect(dialog()).toBeTruthy();
  await shortcut();
  expect(document.activeElement).toBe(composer());
});

test("chats named for the search come first, and otherwise keep the list's order", () => {
  const chat = (name, over = {}) => ({ name, originalName: name, network: null, preview: "", ...over });
  const chats = [
    chat("Zed", { preview: "ask Sam" }),
    chat("Flotsam"),
    chat("Jo Sampson"),
    chat("Nickname", { originalName: "Sam Real" }),
    chat("Sam"),
    chat("Nobody"),
  ];
  expect(searchChats(chats, " SAM ").map((c) => c.name)).toEqual(["Nickname", "Sam", "Jo Sampson", "Flotsam", "Zed"]);
  expect(searchChats(chats, "  ")).toEqual([]);
});

/** The server's answer for these messages, all in one chat. */
const answer = (ids, next_batch) => ({
  search_categories: {
    room_events: {
      next_batch,
      results: ids.map((n) => ({
        result: {
          event_id: "$" + n,
          room_id: "!Weekend plans",
          sender: "@bob:test",
          type: "m.room.message",
          origin_server_ts: n,
          content: { msgtype: "m.text", body: "noon note " + n },
        },
        context: { profile_info: { "@bob:test": { displayname: "Bob Sample" } } },
      })),
    },
  },
});

async function searching(search, more = {}) {
  render(<Main client={{ ...client, search, ...more }} />);
  await act(async () => {});
  await shortcut();
}

test("the open chat's history is searched as you type, and a match opens where it was said", async () => {
  const search = vi.fn(client.search);
  await searching(search);
  type("d");
  await searched();
  expect(found().length).toBeGreaterThan(1);

  type("drive");
  expect(found()).toEqual(["Alice Example: I can drive if you like."]);
  screen.getByRole("group", { name: "Messages in Alice Example" });
  expect(picked()).toBe(rows("here")[0]);
  expect(said()).toBe("1 message found. Searched the whole chat.");
  await press("Enter");
  expect(dialog()).toBeNull();
  await vi.waitFor(() => expect(document.querySelector(".found").textContent).toContain("I can drive"));
  expect(document.activeElement).toBe(composer());
  expect(search).not.toHaveBeenCalled();
});

test("nothing is picked until there is a match, so Enter can't send the words by surprise", async () => {
  const search = vi.fn(client.search);
  await searching(search);
  type("drive");
  expect(said()).toBe("Searching…");
  expect(picked()).toBeNull();
  expect(box().hasAttribute("aria-activedescendant")).toBe(false);
  await press("Enter");
  expect(dialog()).toBeTruthy();
  await searched();
  expect(picked()).toBe(rows("here")[0]);
  expect(search).not.toHaveBeenCalled();
});

test("other chats are searched only when asked, then open where the words were said, unread", async () => {
  const search = vi.fn(client.search);
  const sendReadReceipt = vi.fn(async () => {});
  await searching(search, { sendReadReceipt });
  type("number 12");
  expect(screen.queryByRole("group", { name: "Chats" })).toBeNull();
  await nothingHere();
  expect(chosen()).toBe("Search other chats for “number 12”");
  expect(search).not.toHaveBeenCalled();

  await press("Enter");
  expect(search).toHaveBeenCalledTimes(1);
  const { rooms } = search.mock.calls[0][0].body.search_categories.room_events.filter;
  expect(rooms).toContain("!Weekend plans");
  expect(rooms).not.toContain("!Alice Example");
  expect(elsewhere()).toEqual(["Bob Sample: Plan number 12"]);
  expect([...picked().querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["number", "12"]);

  sendReadReceipt.mockClear();
  await press("Enter");
  expect(dialog()).toBeNull();
  expect(open()).toEqual(["Weekend plans"]);
  await vi.waitFor(() => expect(document.querySelector(".found").textContent).toContain("Plan number 12"));
  expect(sendReadReceipt).not.toHaveBeenCalled();
});

test("Ctrl+Enter asks the other chats from anywhere, and they follow the open one", async () => {
  const search = vi.fn(client.search);
  await searching(search);
  type("noon");
  expect(options()).toEqual(["Weekend plans"]);
  expect(chosen()).toBe("Weekend plans");
  await press("Enter", { ctrlKey: true });
  expect(search).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeTruthy();
  expect(screen.getAllByRole("group").map((g) => g.getAttribute("aria-labelledby"))).toEqual([
    "spotlight-chats",
    "spotlight-here",
    "spotlight-others",
  ]);
  expect(elsewhere()).toEqual(["You: Shall we say noon?"]);
  expect(picked()).toBe(rows("others")[0]);

  // Back up in the chats, the same key returns to the messages without asking again.
  await press("ArrowUp");
  expect(picked()).toBe(rows("chats")[0]);
  await press("Enter", { ctrlKey: true });
  expect(picked()).toBe(rows("others")[0]);
  expect(search).toHaveBeenCalledTimes(1);

  // Other words are another question, which waits to be asked.
  type("noon?");
  expect(elsewhere()).toEqual([]);
  screen.getByText("Search other chats for “noon?”");
  expect(search).toHaveBeenCalledTimes(1);
});

test("nothing is picked while the other chats' matches are on the way, and a late answer is dropped", async () => {
  let answered;
  const search = vi.fn(() => new Promise((resolve) => (answered = resolve)));
  await searching(search);
  type("noon");
  await nothingHere();
  await press("Enter", { ctrlKey: true });
  expect(said()).toBe("No matches in the whole chat. Searching…");
  expect(picked()).toBeNull();
  await press("Enter");
  expect(dialog()).toBeTruthy();
  await press("ArrowUp");
  expect(picked()).toBe(rows("chats")[0]);

  type("other");
  await act(async () => answered(answer([1])));
  expect(elsewhere()).toEqual([]);
  expect(search.mock.calls[0][1].aborted).toBe(true);
});

test("older results and another try are picked like any other row", async () => {
  const search = vi.fn(async () => answer([2], "page2"));
  await searching(search);
  type("note");
  await nothingHere();
  await press("Enter");
  expect(elsewhere()).toEqual(["Bob Sample: noon note 2"]);
  search.mockRejectedValueOnce(new Error("offline"));
  await press("ArrowDown");
  expect(picked().textContent).toBe("Show older results");
  await press("Enter");
  expect(said()).toBe("No matches in the whole chat. Search failed: offline");
  expect(elsewhere()).toHaveLength(1);
  // What went wrong comes before the row that tries again.
  const retry = screen.getByRole("option", { name: "Try again" });
  expect(retry.previousElementSibling.textContent).toBe("Search failed: offline");

  search.mockResolvedValueOnce(answer([1]));
  await press("ArrowDown");
  expect(picked().textContent).toBe("Try again");
  await press("Enter");
  expect(search.mock.calls[2][0].next_batch).toBe("page2");
  expect(elsewhere()).toEqual(["Bob Sample: noon note 2", "Bob Sample: noon note 1"]);
  // Still by the old ones, with the new ones below.
  expect(picked()).toBe(rows("others")[0]);
  expect(said()).toBe(
    "No matches in the whole chat. 2 messages found. No older results. Encrypted messages aren’t searched.",
  );
});

test("an unencrypted message found in an encrypted chat is marked as one, wherever it was found", async () => {
  const shield = (section) => rows(section)[0].querySelector(".shield").getAttribute("aria-label");
  await searching(client.search);
  type("was not encrypted");
  await nothingHere();
  await press("Enter");
  expect(shield("others")).toBe("Sent without encryption");
  await shortcut();

  await act(async () => void fireEvent.click(screen.getByText("Carol Placeholder", { selector: ".name" })));
  await shortcut();
  type("was not encrypted");
  await searched("Searched the whole chat. 1 message couldn’t be decrypted.");
  expect(shield("here")).toBe("Sent without encryption");
});

/** A chat with these messages, newest first, which a test can add to. */
function writing(...numbers) {
  const sent = numbers.map((n) => answer([n]).search_categories.room_events.results[0].result);
  const room = {
    roomId: "!a",
    getMxcAvatarUrl: () => null,
    getAvatarFallbackMember: () => null,
    getMember: () => null,
    hasEncryptionStateEvent: () => false,
    getLiveTimeline: () => ({ getEvents: () => sent.map((e) => ({ getId: () => e.event_id })).reverse() }),
  };
  const chat = { id: "!a", name: "Chat", originalName: "Chat", network: null, preview: "", ts: 0, room };
  const authedRequest = vi.fn(async () => ({ chunk: [...sent] }));
  const writer = { ...client, http: { authedRequest } };
  const view = () => (
    <Spotlight client={writer} chats={[chat]} open={["!a"]} onSelect={() => {}} onOpenMessage={() => {}} />
  );
  return { sent, authedRequest, view };
}

test("the highlighted match stays put when a newer one turns up above it", async () => {
  const { sent, view } = writing(1);
  const { rerender } = render(view());
  await shortcut();
  type("note");
  await searched();
  expect(picked()).toBe(rows("here")[0]);

  sent.unshift(answer([2]).search_categories.room_events.results[0].result);
  rerender(view());
  await vi.waitFor(() => expect(found()).toEqual(["@bob:test: noon note 2", "@bob:test: noon note 1"]));
  expect(picked()).toBe(rows("here")[1]);
});

test("a chat that couldn't be read says so, and can be tried again from the keyboard", async () => {
  const { authedRequest, view } = writing(1);
  authedRequest.mockRejectedValueOnce(new Error("offline"));
  render(view());
  await shortcut();
  type("note");
  await searched("Couldn’t search the whole chat: offline");
  expect(picked().textContent).toBe("Try again");
  await press("Enter");
  await searched();
  expect(picked()).toBe(rows("here")[0]);
});

test("a long list of matches shows a few, and the rest on request", async () => {
  await searching(client.search);
  await shortcut();
  await act(async () => void fireEvent.click(screen.getByText("Weekend plans", { selector: ".name" })));
  await shortcut();
  type("number");
  await searched();
  expect(found()).toHaveLength(5);
  for (let i = 0; i < 6; i++) await press("ArrowDown");
  expect(picked().textContent).toBe("Show more matches");
  await press("Enter");
  expect(found()).toHaveLength(40);
  // Carries on from the first of the ones just shown.
  expect(picked()).toBe(rows("here")[5]);
});

test("with two chats on screen, both are searched, newest matches first", async () => {
  const chats = buildChats(client);
  const both = ["!Alice Example", "!Weekend plans"];
  render(
    <Spotlight client={{ ...client }} chats={chats} open={both} onSelect={() => {}} onOpenMessage={() => {}} />,
  );
  await shortcut();
  type("say");
  await searched("Searched both chats.");
  screen.getByRole("group", { name: "Messages in your open chats" });
  expect(found()).toEqual(["You: Shall we say noon?"]);
  type("s");
  const names = rows("here").map((row) => row.querySelector(".name").textContent);
  expect(new Set(names)).toEqual(new Set(["Weekend plans", "Alice Example"]));
});

test("only a few chats show until asked, so messages stay in view, and the picked one is never cut off", async () => {
  const room = { getMxcAvatarUrl: () => null, getAvatarFallbackMember: () => null };
  const chats = Array.from({ length: 8 }, (_, i) => ({
    id: "!" + i,
    name: "Chat " + i,
    originalName: "Chat " + i,
    network: null,
    preview: "",
    ts: 0,
    room,
  }));
  const view = (list) => (
    <Spotlight client={client} chats={list} open={[]} onSelect={() => {}} onOpenMessage={() => {}} />
  );
  const { rerender } = render(view(chats));
  await shortcut();
  type("chat");
  expect(options()).toHaveLength(5);
  for (let i = 0; i < 4; i++) await press("ArrowDown");
  expect(chosen()).toBe("Chat 4");
  // A new message moves it further down the list.
  rerender(view([...chats.slice(0, 4), ...chats.slice(5), chats[4]]));
  expect(chosen()).toBe("Chat 4");
  rerender(view(chats));

  await press("ArrowDown");
  expect(picked().textContent).toBe("Show 3 more chats");
  await press("Enter");
  expect(options()).toHaveLength(8);
  expect(chosen()).toBe("Chat 5");
  // A new search starts short again.
  type("chat ");
  expect(options()).toHaveLength(5);
  // Once messages are asked for, they need the room.
  await press("Enter", { ctrlKey: true });
  expect(options()).toHaveLength(3);
});

test("a message can't pass itself off as another row by the id it claims to edit", async () => {
  // An edit's target is whatever its sender wrote there: here a chat's id, and another row's.
  const page = answer([2, 1], "page2");
  for (const [i, of] of ["!Weekend plans", "further"].entries()) {
    const { content } = page.search_categories.room_events.results[i].result;
    Object.assign(content, {
      "m.new_content": { body: content.body },
      "m.relates_to": { rel_type: "m.replace", event_id: of },
    });
  }
  await searching(vi.fn(async () => page));
  type("noon");
  await press("Enter", { ctrlKey: true });
  expect(picked()).toBe(rows("others")[0]);
  await press("ArrowDown");
  expect(picked()).toBe(rows("others")[1]);
  await press("ArrowDown");
  expect(picked().textContent).toBe("Show older results");
  fireEvent.pointerMove(rows("others")[0]);
  expect(picked()).toBe(rows("others")[0]);
});

test("after older results are asked for, a message that has a row stays picked", async () => {
  // The server also searches the rooms a chat was upgraded from, which aren't listed.
  const page = answer([2, 1], "page2");
  page.search_categories.room_events.results[1].result.room_id = "!Before the upgrade";
  const search = vi.fn(async () => answer([])).mockResolvedValueOnce(page);
  await searching(search);
  type("note");
  await nothingHere();
  await press("Enter");
  await press("ArrowDown");
  expect(picked().textContent).toBe("Show older results");
  await press("Enter");
  expect(search).toHaveBeenCalledTimes(2);
  expect(picked()).toBe(rows("others")[0]);
});

test("arrows with Shift or ⌘ are left to the text box", async () => {
  await start();
  await shortcut();
  type("e");
  const before = chosen();
  // True means the press was not cancelled.
  expect(fireEvent.keyDown(box(), { key: "ArrowUp", shiftKey: true })).toBe(true);
  expect(fireEvent.keyDown(box(), { key: "ArrowDown", metaKey: true })).toBe(true);
  expect(chosen()).toBe(before);
});

test("the Enter that ends a composition in Safari doesn't send the words anywhere", async () => {
  const search = vi.fn(client.search);
  await searching(search);
  type("にほん");
  await nothingHere();
  expect(picked().textContent).toContain("Search other chats");
  await press("Enter", { keyCode: 229 });
  await press("Enter", { keyCode: 229, ctrlKey: true });
  expect(search).not.toHaveBeenCalled();
});
