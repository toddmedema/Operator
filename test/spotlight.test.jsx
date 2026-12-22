// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { searchChats } from "../src/chats";
import { Drafts } from "../src/drafts";
import { Main } from "../src/ui/Main";
import { client } from "./preview/Preview";

// Stands in for the encrypted store, which needs a real browser.
vi.mock("../src/session", () => ({
  keepSealed: vi.fn(async () => {}),
  dropSealed: vi.fn(async () => {}),
  readSealed: vi.fn(async () => []),
}));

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
const dialog = () => screen.queryByRole("dialog", { name: "Search chats" });
const box = () => screen.getByRole("combobox", { name: "Search chats" });
const type = (value) => fireEvent.change(box(), { target: { value } });
const press = (key, init) => act(async () => void fireEvent.keyDown(box(), { key, ...init }));
const options = () => screen.queryAllByRole("option").map((o) => o.querySelector(".name").textContent);
const chosen = () => screen.getByRole("option", { selected: true }).querySelector(".name").textContent;
const open = () => [...document.querySelectorAll("[data-chat] h2")].map((h) => h.textContent);
const composer = () => screen.getByRole("textbox", { name: "Message" });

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
  await press("ArrowUp");
  expect(chosen()).toBe(all.at(-1));
  await press("ArrowDown");
  await press("ArrowDown");
  expect(chosen()).toBe(all[1]);
  type("weekend");
  expect(options()).toEqual(["Weekend plans"]);
  expect(box().getAttribute("aria-activedescendant")).toBe(screen.getByRole("option").id);
  await press("Enter");
  expect(dialog()).toBeNull();
  expect(open()).toEqual(["Weekend plans"]);
  expect(document.activeElement).toBe(composer());
  // It starts afresh next time.
  await shortcut();
  expect(box().value).toBe("");
});

test("a click picks a chat too, and archived chats are found", async () => {
  await start();
  await shortcut();
  type("old arch");
  await act(async () => void fireEvent.click(screen.getByRole("option")));
  expect(open()[0]).toMatch(/^Old archive/);
  expect(dialog()).toBeNull();
});

test("Escape clears the search, then closes it, and so does a press outside", async () => {
  await start();
  await shortcut();
  type("nobody at all");
  screen.getByText("No chats found");
  await press("Enter");
  expect(dialog()).toBeTruthy();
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
  const list = screen.getByRole("listbox", { name: "Chats" });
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
  const modal = document.body.appendChild(document.createElement("div"));
  modal.className = "modal";
  await shortcut();
  expect(dialog()).toBeNull();
  modal.remove();
});

test("a chat's menu and the emoji picker don't stay open under the search", async () => {
  await start();
  fireEvent.click(screen.getByLabelText("Options for Weekend plans"));
  screen.getByRole("menu");
  await shortcut();
  expect(screen.queryByRole("menu")).toBeNull();
  expect(dialog()).toBeTruthy();
  await shortcut();
  fireEvent.click(screen.getByRole("button", { name: "Emoji" }));
  screen.getByRole("dialog", { name: "Emoji" });
  await shortcut();
  expect(screen.queryByRole("dialog", { name: "Emoji" })).toBeNull();
  expect(dialog()).toBeTruthy();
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
