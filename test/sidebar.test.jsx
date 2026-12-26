// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChatList } from "../src/ui/ChatList";
import { ICONS_ONLY, snapWidth } from "../src/ui/sidebar";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

const chat = (name, over = {}) => ({
  id: `!${name}`,
  name,
  originalName: name,
  network: null,
  preview: "",
  ts: 0,
  unread: false,
  loud: !!over.unread,
  count: 0,
  highlight: false,
  pinned: false,
  archived: false,
  muted: false,
  isNew: false,
  newDevices: [],
  failed: null,
  room: { tags: {}, getMxcAvatarUrl: () => null, getAvatarFallbackMember: () => null },
  ...over,
});

const CHATS = ["Ann", "Ben", "Cat", "Dan"].map((n) => chat(n));

function list(props = {}) {
  const client = { getIgnoredUsers: () => [], setRoomTag: vi.fn(async () => {}) };
  const onSelect = vi.fn();
  render(<ChatList client={client} chats={CHATS} selected={null} onSelect={onSelect} onRenamed={() => {}} {...props} />);
  return { client, onSelect };
}

const row = (name) => screen.getByText(name, { selector: ".name" }).closest("button");
const picked = () => [...document.querySelectorAll("li.picked .name")].map((n) => n.textContent);

test("Ctrl/⌘-click picks chats without opening them, and a plain click opens and clears", () => {
  const { onSelect } = list();
  expect(screen.queryByText("Select")).toBeNull();
  fireEvent.click(row("Ben"), { metaKey: true });
  fireEvent.click(row("Dan"), { ctrlKey: true });
  expect(picked()).toEqual(["Ben", "Dan"]);
  screen.getByText("2 selected");
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(row("Dan"), { ctrlKey: true });
  expect(picked()).toEqual(["Ben"]);
  fireEvent.click(row("Cat"));
  expect(onSelect).toHaveBeenCalledWith("!Cat");
  expect(picked()).toEqual([]);
  expect(screen.queryByText(/selected$/)).toBeNull();
});

test("a new selection includes the open chat, and Shift-click takes the range from it", () => {
  list({ selected: "!Ben" });
  fireEvent.click(row("Dan"), { metaKey: true });
  expect(picked()).toEqual(["Ben", "Dan"]);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(picked()).toEqual([]);
  fireEvent.click(row("Ann"));
  fireEvent.click(row("Cat"), { shiftKey: true });
  expect(picked()).toEqual(["Ann", "Ben", "Cat"]);
  // Shift again re-measures from the same start.
  fireEvent.click(row("Ben"), { shiftKey: true });
  expect(picked()).toEqual(["Ann", "Ben"]);
});

test("the row just picked is kept in view when the action bar appears", () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  list();
  fireEvent.click(row("Dan"), { metaKey: true });
  expect(scroll.mock.contexts).toEqual([row("Dan")]);
  delete Element.prototype.scrollIntoView;
});

test("a bulk action reaches every picked chat and then clears the selection", async () => {
  const { client } = list();
  fireEvent.click(row("Ann"), { metaKey: true });
  fireEvent.click(row("Cat"), { metaKey: true });
  await act(async () => fireEvent.click(screen.getByText("Pin")));
  expect(client.setRoomTag.mock.calls.map((c) => c[0])).toEqual(["!Ann", "!Cat"]);
  expect(picked()).toEqual([]);
});

test("leaving several chats asks first, and saying no leaves all of them in place", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const client = { getIgnoredUsers: () => [], leave: vi.fn(async () => {}), forget: vi.fn(async () => {}) };
  const onClose = vi.fn();
  list({ client, onClose });
  fireEvent.click(row("Ann"), { metaKey: true });
  fireEvent.click(row("Cat"), { metaKey: true });
  await act(async () => fireEvent.click(screen.getByText("Leave")));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Leave 2 chats?"));
  expect(client.leave).not.toHaveBeenCalled();
  expect(client.forget).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(picked()).toEqual(["Ann", "Cat"]);

  confirm.mockReturnValue(true);
  await act(async () => fireEvent.click(screen.getByText("Leave")));
  expect(client.leave.mock.calls).toEqual([["!Ann"], ["!Cat"]]);
  expect(onClose).toHaveBeenCalledWith(["!Ann", "!Cat"]);
});

test("Mark trusted covers the picked chats with something new, and only those", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const client = { getIgnoredUsers: () => [], getSafeUserId: () => "@me:test", setRoomAccountData: vi.fn(async () => {}) };
  const room = (roomId) => ({ ...CHATS[0].room, roomId, getAccountData: () => undefined });
  const device = { id: "key test", senders: ["@ghost:test", "@me:test"], owner: "@bot:test", fingerprint: "abcdefgh" };
  // A name can't add lines of its own to the question.
  const ghosts = { ...CHATS[0].room, getMember: () => ({ name: "Gail\n\nGhost" }) };
  const chats = [
    chat("Ann", { isNew: true, room: room("!Ann") }),
    chat("Ben", { newDevices: [device], room: ghosts }),
    chat("Cat"),
    chat("Dan", { isNew: true, failed: "No longer invited" }),
  ];
  list({ client, chats });
  fireEvent.click(row("Cat"), { metaKey: true });
  const trust = () => screen.getByText("Mark trusted");
  // Nothing in the selection is new.
  expect(picked()).toEqual(["Cat"]);
  expect(trust().disabled).toBe(true);
  for (const name of ["Ann", "Ben", "Dan"]) fireEvent.click(row(name), { metaKey: true });
  await act(async () => fireEvent.click(trust()));
  expect(confirm.mock.calls[0][0]).toBe(
    "Trust this new device? Check that you expect it.\n\n" +
      "@bot:test encrypts messages sent as Gail Ghost and you, as a bridge does.\nFingerprint abcd efgh\n\n" +
      "It won’t be flagged again in any chat.",
  );
  // Saying no leaves the new contact and the device as they were, and the chats picked.
  expect(client.setRoomAccountData).not.toHaveBeenCalled();
  expect(localStorage.getItem("op-known-devices:@me:test")).toBeNull();
  expect(picked()).toEqual(["Ann", "Ben", "Cat", "Dan"]);

  confirm.mockReturnValue(true);
  await act(async () => fireEvent.click(trust()));
  expect(client.setRoomAccountData.mock.calls.map((c) => c[0])).toEqual(["!Ann"]);
  expect(JSON.parse(localStorage.getItem("op-known-devices:@me:test"))).toEqual(["key test"]);
  expect(picked()).toEqual([]);

  // A new contact alone has no device to show, so nothing is asked.
  confirm.mockClear();
  fireEvent.click(row("Ann"), { metaKey: true });
  await act(async () => fireEvent.click(trust()));
  expect(confirm).not.toHaveBeenCalled();
});

test("the ⋯ button opens a floating menu that Escape and an outside press close", () => {
  list();
  const more = screen.getByLabelText("Options for Ann");
  fireEvent.click(more);
  const menu = screen.getByRole("menu");
  expect(more.closest("li").contains(menu)).toBe(false);
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement.textContent).toBe("Pin to top");
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(more);
  fireEvent.click(more);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("menu")).toBeNull();
});

test("the menu survives another pane scrolling, and closes when the list does", () => {
  list();
  const more = screen.getByLabelText("Options for Ann");
  fireEvent.click(more);
  const elsewhere = document.body.appendChild(document.createElement("div"));
  fireEvent.scroll(elsewhere);
  screen.getByRole("menu");
  fireEvent.scroll(more.closest("ul"));
  expect(screen.queryByRole("menu")).toBeNull();
  elsewhere.remove();
});

const items = () => screen.getAllByRole("menuitem").map((n) => n.textContent);

test("right-clicking a chat opens the ⋯ menu at the pointer, without opening or picking the chat", () => {
  const { onSelect } = list();
  fireEvent.click(screen.getByLabelText("Options for Ben"));
  const fromButton = items();
  fireEvent.pointerDown(document.body);
  // false means the browser's own menu was stopped.
  expect(fireEvent.contextMenu(row("Ben"), { clientX: 40, clientY: 90 })).toBe(false);
  const menu = screen.getByRole("menu");
  expect(menu.getAttribute("aria-label")).toBe("Options for Ben");
  expect(items()).toEqual(fromButton);
  expect([menu.style.left, menu.style.top]).toEqual(["40px", "90px"]);
  expect(onSelect).not.toHaveBeenCalled();
  expect(picked()).toEqual([]);
  // The row stays marked while the pointer is off it and on the menu.
  const marked = () => [...document.querySelectorAll("li.menu-open .name")].map((n) => n.textContent);
  expect(marked()).toEqual(["Ben"]);
  fireEvent.keyDown(document.activeElement, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(marked()).toEqual([]);
  expect(document.activeElement).toBe(row("Ben"));
});

test("a right-click menu closes on a press anywhere else, its own row included, and acts on that chat", async () => {
  const { client } = list();
  fireEvent.contextMenu(row("Ben"));
  fireEvent.pointerDown(row("Ben"));
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.contextMenu(row("Ben"));
  fireEvent.pointerDown(row("Cat"));
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.contextMenu(row("Cat"));
  expect(screen.getByRole("menu").getAttribute("aria-label")).toBe("Options for Cat");
  await act(async () => fireEvent.click(screen.getByText("Pin to top")));
  expect(client.setRoomTag.mock.calls.map((c) => c[0])).toEqual(["!Cat"]);
  expect(screen.queryByRole("menu")).toBeNull();
});

test("Control-click, which a Mac reports as a right-click, still picks instead of opening the menu", () => {
  list();
  fireEvent.contextMenu(row("Ben"), { ctrlKey: true });
  expect(picked()).toEqual(["Ben"]);
  expect(screen.queryByRole("menu")).toBeNull();
});

test("right-clicking works on the icons-only strip, which has no ⋯", () => {
  list({ compact: true });
  fireEvent.contextMenu(row("Ann"));
  expect(screen.getByRole("menu").getAttribute("aria-label")).toBe("Options for Ann");
});

test("Snoozed, Archived and Blocked wait behind More filters, and show as a tab only while open", () => {
  list({ chats: [chat("Ann"), chat("Old", { archived: true, unread: true })] });
  const tabs = () => [...document.querySelectorAll(".tabs button")].map((b) => b.textContent);
  expect(tabs()).toEqual(["All", "Unread", ""]);
  fireEvent.click(screen.getByLabelText("More filters"));
  expect(screen.getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["Snoozed", "Archived (1)", "Blocked"]);
  fireEvent.click(screen.getByRole("menuitem", { name: "Archived (1)" }));
  expect(screen.queryByRole("menu")).toBeNull();
  expect(tabs()).toEqual(["All", "Unread", "Archived (1)", ""]);
  expect(row("Old")).toBeTruthy();
  fireEvent.click(screen.getByText("All"));
  expect(tabs()).toEqual(["All", "Unread", ""]);
});

test("Snoozed is a tab beside Unread while a message waits there, and goes back behind the ⋯ after", () => {
  const snoozes = { away: [{ id: "$a", until: 1, sender: "Ann", text: "later" }], back: [], returned: 0 };
  const props = { client: { getIgnoredUsers: () => [] }, selected: null, onSelect: () => {}, onRenamed: () => {} };
  const tabs = () => [...document.querySelectorAll(".tabs button")].map((b) => b.textContent);
  const menu = () => {
    const more = screen.getByRole("button", { name: "More filters" });
    fireEvent.click(more);
    const items = screen.getAllByRole("menuitem").map((b) => b.textContent);
    fireEvent.click(more);
    return items;
  };
  const view = render(<ChatList {...props} chats={[chat("Ann", { snoozes })]} />);
  expect(tabs()).toEqual(["All", "Unread", "Snoozed (1)", ""]);
  expect(menu()).toEqual(["Archived", "Blocked"]);

  // The last one goes while you're looking: the tab stays until you leave it.
  fireEvent.click(screen.getByText("Snoozed (1)"));
  view.rerender(<ChatList {...props} chats={[chat("Ann")]} />);
  expect(tabs()).toEqual(["All", "Unread", "Snoozed", ""]);
  fireEvent.click(screen.getByText("All"));
  expect(tabs()).toEqual(["All", "Unread", ""]);
  expect(menu()).toEqual(["Snoozed", "Archived", "Blocked"]);
});

test("each network the chats name gets a filter, which leaves out archived chats and is remembered", () => {
  const chats = [
    chat("Ann", { network: "WhatsApp" }),
    chat("Ben", { network: "Signal" }),
    chat("Cat"),
    chat("Dan", { network: "WhatsApp", archived: true }),
    chat("Eve", { network: "Telegram", archived: true }),
  ];
  const props = { client: { getIgnoredUsers: () => [] }, selected: null, onSelect: () => {}, onRenamed: () => {} };
  const names = () => [...document.querySelectorAll(".chats .name")].map((n) => n.textContent);
  const items = () => screen.getAllByRole("menuitem").map((b) => b.textContent);
  const pick = (name) => {
    fireEvent.click(screen.getByLabelText("More filters"));
    fireEvent.click(screen.getByRole("menuitem", { name }));
  };
  const view = render(<ChatList {...props} chats={chats} />);
  pick("WhatsApp");
  expect(names()).toEqual(["Ann"]);
  expect([...document.querySelectorAll(".tabs button")].map((b) => b.textContent)).toEqual(["All", "Unread", "WhatsApp", ""]);

  view.unmount();
  const again = render(<ChatList {...props} chats={chats} />);
  expect(names()).toEqual(["Ann"]);

  // A bridge added later needs nothing but a chat that names it, even one calling itself after another filter.
  again.rerender(<ChatList {...props} chats={[...chats, chat("Fay", { network: "Blocked" })]} />);
  fireEvent.click(screen.getByLabelText("More filters"));
  expect(items()).toEqual(["Blocked", "Signal", "WhatsApp", "Snoozed", "Archived", "Blocked"]);
  fireEvent.click(screen.getAllByRole("menuitem", { name: "Blocked" })[0]);
  expect(names()).toEqual(["Fay"]);
});

test("icons only drops the search, tabs and ⋯, and keeps names and unread counts", () => {
  const chats = [chat("Ann", { unread: true, count: 120 })];
  list({ chats, compact: true });
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.queryByLabelText("More filters")).toBeNull();
  expect(screen.queryByLabelText("Options for Ann")).toBeNull();
  expect(row("Ann").title).toBe("Ann");
  screen.getByText("99+");
});

test("narrow widths snap to icons only, the rest stay readable", () => {
  expect(snapWidth(0)).toBe(ICONS_ONLY);
  expect(snapWidth(171)).toBe(ICONS_ONLY);
  expect(snapWidth(180)).toBe(280);
  expect(snapWidth(333)).toBe(333);
  expect(snapWidth(5000)).toBe(600);
  expect(snapWidth(500, 400)).toBe(400);
});

test("only a new chat gets the New chip, before its preview, and an unverified tooltip on its network label", () => {
  list({ chats: [chat("Ann", { network: "WhatsApp" }), chat("Ben", { network: "WhatsApp", isNew: true, preview: "Hi" })] });
  const labels = (name) => [...row(name).querySelectorAll(".net")].map((n) => n.textContent);
  expect(labels("Ann")).toEqual(["WhatsApp"]);
  expect(labels("Ben")).toEqual(["WhatsApp"]);
  expect(row("Ann").querySelector(".net").title).toBe("");
  expect(row("Ben").querySelector(".net").title).toMatch(/Unverified/);
  expect(row("Ann").querySelector(".new-chip")).toBeNull();
  expect(row("Ben").querySelector(".new-chip").nextElementSibling.textContent).toBe("Hi");
});

test("the search has an X for as long as there is a search, in use or not", () => {
  list();
  const box = screen.getByRole("searchbox");
  const x = () => screen.queryByRole("button", { name: "Clear search" });
  expect(x()).toBeNull();
  fireEvent.change(box, { target: { value: "be" } });
  expect(screen.queryByText("Ann", { selector: ".name" })).toBeNull();
  box.blur();
  fireEvent.click(x());
  expect(box.value).toBe("");
  expect(x()).toBeNull();
  expect(document.activeElement).toBe(box);
  screen.getByText("Ann", { selector: ".name" });
});

// jsdom lays nothing out. Here the list has room for two rows of 50, and hasn't been scrolled.
function layOut() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function () {
    const top = this.matches("ul.chats") ? 0 : [...this.parentElement.children].indexOf(this) * 50;
    const height = this.matches("ul.chats") ? 100 : 50;
    return { top, height, bottom: top + height };
  });
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = function () {
    scrolled(this.querySelector(".name").textContent);
  };
  return scrolled;
}

const search = (value) => fireEvent.change(screen.getByRole("searchbox", { name: "Search" }), { target: { value } });
const press = (key) => fireEvent.keyDown(screen.getByRole("searchbox", { name: "Search" }), { key });

test("Enter on a chat found by searching scrolls the whole list to it", () => {
  const scrolled = layOut();
  list();
  search("Dan");
  expect(scrolled).not.toHaveBeenCalled();
  press("Enter");
  expect(scrolled.mock.calls).toEqual([["Dan"]]);
});

test("clicking a chat found by searching scrolls to it once the search is cleared", () => {
  const scrolled = layOut();
  list();
  search("Dan");
  fireEvent.click(row("Dan"));
  expect(scrolled).not.toHaveBeenCalled();
  press("Escape");
  expect(scrolled.mock.calls).toEqual([["Dan"]]);
  // Once: a later search that leads nowhere leaves the list be.
  search("Cat");
  press("Escape");
  expect(scrolled).toHaveBeenCalledTimes(1);
});

test("a plain click, a search that leads nowhere and a chat already in view don't scroll the list", () => {
  const scrolled = layOut();
  list();
  fireEvent.click(row("Dan"));
  search("Cat");
  press("Escape");
  search("Ben");
  press("Enter");
  expect(scrolled).not.toHaveBeenCalled();
});
