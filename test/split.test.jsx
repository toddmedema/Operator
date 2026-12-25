// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { beside, close, nearestEdge, NOTHING, replace, show } from "../src/split";
import { Main } from "../src/ui/Main";
import { client } from "./preview/Preview";

beforeEach(() => {
  // jsdom has no canvas; the preview draws its pictures with one.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,");
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

test("a click replaces the side being worked in, and opening beside takes the other", () => {
  const one = show(NOTHING, "a");
  expect(one).toEqual({ ids: ["a"], active: "a" });
  const two = beside(one, "b");
  expect(two).toEqual({ ids: ["a", "b"], active: "b" });
  expect(beside(one, "b", true).ids).toEqual(["b", "a"]);
  // Never the same chat twice.
  expect(show(two, "a")).toEqual({ ids: ["a", "b"], active: "a" });
  expect(beside(two, "a")).toEqual({ ids: ["a", "b"], active: "a" });
  expect(show(two, "c").ids).toEqual(["a", "c"]);
  expect(beside(two, "c")).toEqual({ ids: ["c", "b"], active: "c" });
  expect(replace(two, "a", "c")).toEqual({ ids: ["c", "b"], active: "c" });
  expect(close(two, ["b"])).toEqual({ ids: ["a"], active: "a" });
  expect(close(two, ["a", "b"])).toEqual(NOTHING);
});

test("a dropped chat goes to the nearest edge, or above or below where there's no room beside", () => {
  expect(nearestEdge(0.9, 0.5)).toBe("right");
  expect(nearestEdge(0.1, 0.5)).toBe("left");
  expect(nearestEdge(0.5, 0.9)).toBe("bottom");
  expect(nearestEdge(0.5, 0.1)).toBe("top");
  expect(nearestEdge(0.95, 0.4, false)).toBe("top");
});

const panes = () => [...document.querySelectorAll("[data-chat]")];
const names = () => panes().map((p) => p.querySelector("h2").textContent);
const row = (name) => screen.getByText(name, { selector: ".chats .name" }).closest("button");
const box = (i) => within(panes()[i]).getByRole("textbox");
const type = (i, value) => fireEvent.change(box(i), { target: { value } });
const press = (el, init) => act(async () => fireEvent.click(el, init));

/** The signed-in screen, once it has opened the top chat by itself. */
async function start(over = {}) {
  const sendMessage = vi.fn(async () => {});
  render(<Main client={{ ...client, sendMessage, ...over }} />);
  await act(async () => {});
  return { sendMessage };
}

test("Alt-click opens a second chat, and each box sends to its own", async () => {
  const { sendMessage } = await start();
  await press(row("Weekend plans"), { altKey: true });
  expect(names()).toEqual(["Alice Example", "Weekend plans"]);
  expect(document.activeElement).toBe(box(1));
  expect(box(0).placeholder).toBe("Message Alice Example");
  expect(panes()[1].classList.contains("active")).toBe(true);

  type(0, "to Alice");
  type(1, "to the group");
  await act(async () => fireEvent.keyDown(box(0), { key: "Enter" }));
  expect(sendMessage.mock.calls.map(([room, content]) => [room, content.body])).toEqual([["!Alice Example", "to Alice"]]);
  await act(async () => fireEvent.keyDown(box(1), { key: "Enter" }));
  expect(sendMessage.mock.calls.at(-1).slice(0, 1)).toEqual(["!Weekend plans"]);
});

test("a click in the list replaces the side you're in, and drafts wait for their chat", async () => {
  await start();
  await press(row("Weekend plans"), { altKey: true });
  type(0, "half a thought");
  type(1, "another");
  const [first] = panes();

  // Working in the second side, so that's the one replaced. The first isn't rebuilt.
  act(() => box(1).focus());
  await press(row("Bob Sample"));
  expect(names()).toEqual(["Alice Example", "Bob Sample"]);
  expect(panes()[0]).toBe(first);
  expect(box(0).value).toBe("half a thought");
  expect(box(1).value).toBe("");

  await press(row("Weekend plans"));
  expect(box(1).value).toBe("another");
  expect(box(1).selectionStart).toBe("another".length);

  // A chat that's already up only takes the cursor.
  await press(row("Alice Example"));
  expect(names()).toEqual(["Alice Example", "Weekend plans"]);
  expect(document.activeElement).toBe(box(0));

  // Closing a side leaves the other as it was, and its draft stays for later.
  await press(within(panes()[0]).getByRole("button", { name: "Close" }));
  expect(names()).toEqual(["Weekend plans"]);
  expect(box(0).value).toBe("another");
  expect(box(0).placeholder).toBe("Message");
  await press(row("Alice Example"));
  expect(box(0).value).toBe("half a thought");
});

test("the ⋯ menu opens beside, the header switches to stacked, and a drag can replace a side", async () => {
  await start();
  await press(screen.getByLabelText("Options for Bob Sample"));
  await press(screen.getByRole("menuitem", { name: /Open beside/ }));
  expect(names()).toEqual(["Alice Example", "Bob Sample"]);
  expect(document.activeElement).toBe(box(1));

  const split = document.querySelector(".split");
  expect(split.classList.contains("stacked")).toBe(false);
  await press(within(panes()[0]).getByRole("button", { name: "Stack" }));
  expect(split.classList.contains("stacked")).toBe(true);

  const dataTransfer = { types: ["application/x-op-chat"], setData: vi.fn() };
  fireEvent.dragStart(row("Weekend plans"), { dataTransfer });
  fireEvent.dragOver(box(0), { dataTransfer });
  expect(panes()[0].querySelector(".drop-hint")).not.toBeNull();
  await act(async () => fireEvent.drop(box(0), { dataTransfer }));
  expect(names()).toEqual(["Weekend plans", "Bob Sample"]);
  expect(document.querySelector(".drop-hint")).toBeNull();
});

test("an open chat's menu closes it, down to none, and it stays closed after a reload", async () => {
  await start();
  const options = (name) => press(screen.getByLabelText(`Options for ${name}`));
  const closeItem = () => screen.queryByRole("menuitem", { name: "Close" });

  // Only an open chat can be closed.
  await options("Bob Sample");
  expect(closeItem()).toBeNull();
  await press(screen.getByRole("menuitem", { name: /Open beside/ }));

  // Closing the side you're not in leaves you in the other.
  await options("Alice Example");
  expect(screen.getAllByRole("menuitem")[0]).toBe(closeItem());
  await press(closeItem());
  expect(names()).toEqual(["Bob Sample"]);
  expect(document.activeElement).toBe(box(0));

  await options("Bob Sample");
  await press(closeItem());
  expect(panes()).toHaveLength(0);
  expect(screen.getByText("Select a chat")).not.toBeNull();

  cleanup();
  await start();
  expect(panes()).toHaveLength(0);
});

test("a chat dragged onto the only one opens beside it, but dragged text does nothing", async () => {
  await start();
  const split = document.querySelector(".split");
  const text = { types: ["text/plain"] };
  fireEvent.dragStart(row("Weekend plans"), { dataTransfer: { types: [], setData: vi.fn() } });
  fireEvent.drop(split, { dataTransfer: text });
  expect(names()).toEqual(["Alice Example"]);
  await act(async () => fireEvent.drop(split, { dataTransfer: { types: ["application/x-op-chat"] } }));
  expect(panes()).toHaveLength(2);
});

test("a narrow window shows only one chat, so the other isn't marked read", async () => {
  let narrow = false;
  const listeners = new Set();
  window.matchMedia = () => ({
    get matches() {
      return narrow;
    },
    addEventListener: (_, listener) => listeners.add(listener),
    removeEventListener: (_, listener) => listeners.delete(listener),
  });
  try {
    await start();
    await press(row("Weekend plans"), { altKey: true });
    act(() => {
      narrow = true;
      listeners.forEach((listener) => listener());
    });
    expect(names()).toEqual(["Weekend plans"]);
    act(() => {
      narrow = false;
      listeners.forEach((listener) => listener());
    });
    expect(names()).toEqual(["Alice Example", "Weekend plans"]);
    // The one that was hidden comes back without taking the cursor or the focus.
    expect(panes()[1].classList.contains("active")).toBe(true);
  } finally {
    delete window.matchMedia;
  }
});

test("a chat that shrinks while a scroll is still on its way stays on its newest message", async () => {
  const observers = [];
  window.ResizeObserver = class {
    constructor(notify) {
      this.observe = () => observers.push(notify);
      this.disconnect = () => {};
    }
  };
  try {
    await start();
    const timeline = document.querySelector(".timeline");
    let height = 600;
    let top = 0;
    Object.defineProperties(timeline, {
      clientHeight: { get: () => height },
      clientWidth: { get: () => 400 },
      scrollHeight: { get: () => 1000 },
      scrollTop: { get: () => top, set: (value) => (top = Math.min(value, 1000 - height)) },
    });
    const resized = () => act(() => observers.forEach((notify) => notify()));
    resized();
    expect(top).toBe(400);
    height = 200;
    fireEvent.scroll(timeline); // Arrives before the resize is noticed.
    resized();
    expect(top).toBe(800);

    // Scrolling up by hand still lets go of the newest message.
    top = 300;
    fireEvent.scroll(timeline);
    height = 250;
    resized();
    expect(top).toBe(300);
  } finally {
    delete window.ResizeObserver;
  }
});

test("the line between two chats stops before either gets too narrow to use", async () => {
  await start();
  await press(row("Weekend plans"), { altKey: true });
  const line = screen.getByRole("separator", { name: "Resize chats" });
  const at = (width, key) => {
    Object.defineProperty(document.querySelector(".split"), "clientWidth", { configurable: true, value: width });
    fireEvent.keyDown(line, { key });
    return line.getAttribute("aria-valuenow");
  };
  expect([at(650, "Home"), at(650, "End")]).toEqual(["40", "60"]);
  // With room to spare, the usual quarter is the limit.
  expect([at(1600, "Home"), at(1600, "End")]).toEqual(["25", "75"]);
});
