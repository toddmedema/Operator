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
/** The chats or messages found, without the rows that act, such as "Show more matches". */
const rows = (section) => [...document.querySelectorAll('[aria-labelledby="spotlight-' + section + '"] .result')];
const options = () => rows("chats").map((o) => o.querySelector(".name").textContent);
const found = () => rows("messages").map((o) => o.querySelector(".excerpt").textContent.trim());
const every = () => screen.getAllByRole("option");
const picked = () => screen.queryByRole("option", { selected: true });
const chosen = () => picked().querySelector(".name").textContent;
const open = () => [...document.querySelectorAll("[data-chat] h2")].map((h) => h.textContent);
const composer = () => screen.getByRole("textbox", { name: "Message" });
// One of the invented messages has no key.
const UNREAD = " 1 message couldn’t be decrypted.";
/** Waits for every chat's history to be read through. */
const searched = (note = "Searched all your chats." + UNREAD) =>
  within(dialog()).findByText(note, { selector: ".note" });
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
  await searched();
  // Past the top is the bottom, among the messages.
  await press("ArrowUp");
  expect(picked()).toBe(every().at(-1));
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
  const mine = { ...client };
  const view = (list) => (
    <Spotlight client={mine} chats={list} open={[]} onSelect={onSelect} onOpenMessage={() => {}} />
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
  const chat = (name, over = {}) => ({ name, originalName: name, network: null, preview: "", newDevices: [], ...over });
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

/** Every chat's room, in the order its history was asked for. */
const asked = (authedRequest) => [
  ...new Set(authedRequest.mock.calls.map(([, path]) => decodeURIComponent(path.split("/")[2]))),
];

async function searching(more = {}) {
  render(<Main client={{ ...client, ...more }} />);
  await act(async () => {});
  await shortcut();
}

test("history is searched as you type, on this computer, and a match opens where it was said", async () => {
  await searching();
  type("drive");
  await searched();
  expect(found()).toEqual(["Alice Example: I can drive if you like."]);
  screen.getByRole("group", { name: "Messages" });
  expect(picked()).toBe(rows("messages")[0]);
  expect(said()).toBe("1 message found. Searched all your chats." + UNREAD);
  await press("Enter");
  expect(dialog()).toBeNull();
  await vi.waitFor(() => expect(document.querySelector(".found").textContent).toContain("I can drive"));
  expect(document.activeElement).toBe(composer());
});

test("chats that aren't on screen are searched too, and open where the words were said, unread", async () => {
  const sendReadReceipt = vi.fn(async () => {});
  await searching({ sendReadReceipt });
  type("bye");
  await searched();
  expect(found()).toEqual(["Carol Placeholder: Bye"]);
  type("number 12");
  expect(screen.queryByRole("group", { name: "Chats" })).toBeNull();
  expect(found()).toEqual(["Bob Sample: Plan number 12"]);
  expect([...picked().querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["number", "12"]);

  sendReadReceipt.mockClear();
  await press("Enter");
  expect(open()).toEqual(["Weekend plans"]);
  await vi.waitFor(() => expect(document.querySelector(".found").textContent).toContain("Plan number 12"));
  expect(sendReadReceipt).not.toHaveBeenCalled();
});

test("nothing is picked until there is a match or all has been read", async () => {
  await searching();
  type("drive");
  expect(said()).toBe("Searching…");
  expect(picked()).toBeNull();
  expect(box().hasAttribute("aria-activedescendant")).toBe(false);
  await press("Enter");
  expect(dialog()).toBeTruthy();
  await searched();
  expect(picked()).toBe(rows("messages")[0]);

  type("nobody at all");
  expect(said()).toBe("No matches in any chat." + UNREAD);
});

test("an unencrypted message found in an encrypted chat is marked as one", async () => {
  await searching();
  type("was not encrypted");
  await searched();
  expect(rows("messages")[0].querySelector(".shield").getAttribute("aria-label")).toBe("Sent without encryption");
});

test("the chats on screen are read first and the archived ones last", async () => {
  const authedRequest = vi.fn(client.http.authedRequest);
  const mine = { ...client, http: { authedRequest } };
  const open = ["!Carol Placeholder"];
  render(
    <Spotlight client={mine} chats={buildChats(client)} open={open} onSelect={() => {}} onOpenMessage={() => {}} />,
  );
  await shortcut();
  expect(authedRequest).not.toHaveBeenCalled();
  type("s");
  await searched();
  expect(asked(authedRequest)).toHaveLength(6);
  expect(asked(authedRequest)[0]).toBe("!Carol Placeholder");
  expect(asked(authedRequest)[5]).toMatch(/^!Old archive/);
});

/** A chat with these messages, newest first, which a test can add to. */
function writing(...numbers) {
  const message = (n) => ({
    event_id: "$" + n,
    sender: "@bob:test",
    type: "m.room.message",
    origin_server_ts: n,
    content: { msgtype: "m.text", body: "noon note " + n },
  });
  const sent = numbers.map(message);
  const room = {
    roomId: "!a",
    getMxcAvatarUrl: () => null,
    getAvatarFallbackMember: () => null,
    getMember: () => null,
    hasEncryptionStateEvent: () => false,
    getLiveTimeline: () => ({ getEvents: () => sent.map((e) => ({ getId: () => e.event_id })).reverse() }),
  };
  const chat = { id: "!a", name: "Chat", originalName: "Chat", network: null, preview: "", ts: 0, room, newDevices: [] };
  const authedRequest = vi.fn(async () => ({ chunk: [...sent] }));
  const writer = { ...client, http: { authedRequest } };
  const view = () => (
    <Spotlight client={writer} chats={[chat]} open={["!a"]} onSelect={() => {}} onOpenMessage={() => {}} />
  );
  return { arrive: (n) => sent.unshift(message(n)), authedRequest, view, room };
}

test("the highlight stays on the top match until you move it, then stays on that message", async () => {
  const { arrive, view } = writing(1);
  const { rerender } = render(view());
  await shortcut();
  type("note");
  await searched("Searched all your chats.");

  arrive(2);
  rerender(view());
  await vi.waitFor(() => expect(found()).toEqual(["@bob:test: noon note 2", "@bob:test: noon note 1"]));
  expect(picked()).toBe(rows("messages")[0]);

  await press("ArrowDown");
  arrive(3);
  rerender(view());
  await vi.waitFor(() => expect(found()).toHaveLength(3));
  expect(picked()).toBe(rows("messages")[2]);
});

test("a chat that was never opened has its members loaded, for their names", async () => {
  const { room, view } = writing(1);
  let load;
  room.loadMembersIfNeeded = () =>
    new Promise((done) => {
      load = () => {
        room.getMember = () => ({ name: "Bob Sample" });
        done(true);
      };
    });
  render(view());
  await shortcut();
  type("note");
  await searched("Searched all your chats.");
  expect(found()).toEqual(["@bob:test: noon note 1"]);
  await act(async () => load());
  expect(found()).toEqual(["Bob Sample: noon note 1"]);
});

test("a chat that couldn't be read says so, and can be tried again from the keyboard", async () => {
  const { authedRequest, view } = writing(1);
  authedRequest.mockRejectedValueOnce(new Error("offline"));
  render(view());
  await shortcut();
  type("note");
  await searched("Couldn’t search all of Chat: offline");
  expect(picked().textContent).toBe("Try again");
  await press("Enter");
  await searched("Searched all your chats.");
  expect(picked()).toBe(rows("messages")[0]);
});

test("how many chats are done shows while the rest are read, and their matches are already there", async () => {
  const chats = buildChats(client);
  const slow = "!Weekend plans";
  let release;
  const held = new Promise((done) => (release = done));
  const authedRequest = async (method, path, params) => {
    if (decodeURIComponent(path).includes(slow)) await held;
    return client.http.authedRequest(method, path, params);
  };
  const mine = { ...client, http: { authedRequest } };
  render(<Spotlight client={mine} chats={chats} open={[]} onSelect={() => {}} onOpenMessage={() => {}} />);
  await shortcut();
  type("e");
  await searched("Searching… 5 of 6 chats done." + UNREAD);
  expect(found().length).toBeGreaterThan(0);
  expect(said()).toBe("Searching…");
  await act(async () => release());
  await searched();
});

test("a long list of matches shows a few, and the rest on request", async () => {
  await searching();
  type("number");
  await searched();
  expect(found()).toHaveLength(5);
  // Past the chat whose last message has the word, to the row under the matches.
  for (let i = 0; i < 6; i++) await press("ArrowDown");
  expect(picked().textContent).toBe("Show more matches");
  await press("Enter");
  expect(found()).toHaveLength(41);
  // Carries on from the first of the ones just shown.
  expect(picked()).toBe(rows("messages")[5]);
});

test("only a few chats show until asked, so messages stay in view, and the picked one is never cut off", async () => {
  const room = (roomId) => ({
    roomId,
    getMxcAvatarUrl: () => null,
    getAvatarFallbackMember: () => null,
    getLiveTimeline: () => ({ getEvents: () => [] }),
  });
  const chats = Array.from({ length: 8 }, (_, i) => ({
    id: "!" + i,
    name: "Chat " + i,
    originalName: "Chat " + i,
    network: null,
    preview: "",
    ts: 0,
    room: room("!" + i),
    newDevices: [],
  }));
  const mine = { ...client, http: { authedRequest: async () => ({ chunk: [] }) } };
  const view = (list) => (
    <Spotlight client={mine} chats={list} open={[]} onSelect={() => {}} onOpenMessage={() => {}} />
  );
  const { rerender } = render(view(chats));
  await shortcut();
  type("chat");
  expect(options()).toHaveLength(3);
  for (let i = 0; i < 2; i++) await press("ArrowDown");
  expect(chosen()).toBe("Chat 2");
  // A new message moves it further down the list.
  rerender(view([...chats.slice(0, 2), ...chats.slice(3), chats[2]]));
  expect(chosen()).toBe("Chat 2");
  rerender(view(chats));

  await press("ArrowDown");
  expect(picked().textContent).toBe("Show 5 more chats");
  await press("Enter");
  expect(options()).toHaveLength(8);
  expect(chosen()).toBe("Chat 3");
  // A new search starts short again.
  type("chat ");
  expect(options()).toHaveLength(3);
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

test("the Enter that ends a composition in Safari doesn't pick anything", async () => {
  await start();
  await shortcut();
  type("alice");
  await press("Enter", { keyCode: 229 });
  expect(dialog()).toBeTruthy();
});

test("picking a chat scrolls the sidebar to it", async () => {
  // jsdom lays nothing out. Here the sidebar's list shows nothing of any row, so each is out of view.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function () {
    const list = this.matches("ul.chats");
    return { top: list ? 0 : 500, height: 100, bottom: list ? 100 : 600 };
  });
  const scrolled = vi.fn();
  const before = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function () {
    if (this.closest("ul.chats")) scrolled(this.querySelector(".name").textContent);
  };
  await start();
  await shortcut();
  type("carol");
  await press("Enter");
  expect(scrolled.mock.calls).toEqual([["Carol Placeholder"]]);
  Element.prototype.scrollIntoView = before;
});
