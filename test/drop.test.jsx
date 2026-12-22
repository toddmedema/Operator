// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import { droppedFiles } from "../src/ui/FileDrop";
import { Main } from "../src/ui/Main";
import { client } from "./preview/Preview";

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

const file = (name, type = "application/pdf") => new File(["x".repeat(2000)], name, { type });
const carrying = (...files) => ({ types: ["Files"], files, dropEffect: "none" });

const panes = () => [...document.querySelectorAll("[data-chat]")];
const row = (name) => screen.getByText(name, { selector: ".chats .name" }).closest("button");
const box = (i = 0) => within(panes()[i]).getByRole("textbox");
const staged = (i = 0) => [...panes()[i].querySelectorAll(".staged figure")].length;
const targets = () => [...document.querySelectorAll(".file-drop")];
const target = (i = 0) => panes()[i].querySelector(".file-drop");
const press = (el, init) => act(async () => fireEvent.click(el, init));

/** Files arriving over the window, from outside it. */
const enter = (dataTransfer = carrying(file("a.pdf")), over = document.body) =>
  act(async () => fireEvent.dragEnter(over, { dataTransfer }));
/** jsdom has no drag events, so where the pointer went is set by hand. */
const leave = (el, to = null) => {
  const event = createEvent.dragLeave(el);
  Object.defineProperty(event, "relatedTarget", { value: to });
  return act(async () => fireEvent(el, event));
};
const drop = (el, ...files) => act(async () => fireEvent.drop(el, { dataTransfer: carrying(...files) }));

/** The signed-in screen, noting what it sends. */
async function start() {
  const sendMessage = vi.fn(async () => {});
  const uploadContent = vi.fn(async () => ({ content_uri: "mxc://test/up" }));
  render(<Main client={{ ...client, sendMessage, uploadContent }} />);
  await act(async () => {});
  const sent = () => sendMessage.mock.calls.map(([room, content]) => [room, content.msgtype, content.body]);
  return { uploadContent, sent };
}

test("files dropped anywhere on a chat wait in its box, and go with Enter", async () => {
  const { uploadContent, sent } = await start();
  expect(targets()).toHaveLength(0);
  await enter();
  // The target covers the whole chat, header and all, and names it.
  expect(target().parentElement).toBe(panes()[0].querySelector(".room"));
  within(target()).getByText("Alice Example");

  const dataTransfer = carrying(file("a.pdf"));
  expect(fireEvent.dragOver(target(), { dataTransfer })).toBe(false); // Accepted.
  expect(dataTransfer.dropEffect).toBe("copy");

  await drop(target(), file("report.pdf"), file("cat.png", "image/png"));
  expect(targets()).toHaveLength(0);
  expect(staged()).toBe(2);
  expect(document.activeElement).toBe(box());
  expect(uploadContent).not.toHaveBeenCalled();
  expect(sent()).toEqual([]);

  await act(async () => fireEvent.keyDown(box(), { key: "Enter" }));
  expect(sent()).toEqual([
    ["!Alice Example", "m.file", "report.pdf"],
    ["!Alice Example", "m.image", "cat.png"],
  ]);
});

test("with two chats open each has a target, and the one dropped on gets the files", async () => {
  await start();
  await press(row("Weekend plans"), { altKey: true });
  act(() => box(1).focus());
  await enter();
  expect(targets()).toHaveLength(2);

  // Only the one under the pointer lights up.
  fireEvent.dragOver(target(0), { dataTransfer: carrying() });
  expect([target(0), target(1)].map((t) => t.classList.contains("over"))).toEqual([true, false]);
  await leave(target(0), target(1));
  fireEvent.dragOver(target(1), { dataTransfer: carrying() });
  expect([target(0), target(1)].map((t) => t.classList.contains("over"))).toEqual([false, true]);
  // No chat is rearranged by it, as dragging a chat would.
  expect(document.querySelector(".drop-hint")).toBeNull();

  // A window behind another app's sends no focus events, so the drop alone has to say which chat is in use.
  const focus = vi.spyOn(HTMLTextAreaElement.prototype, "focus").mockImplementation(() => {});
  await drop(target(0), file("left.pdf"));
  expect(panes()[0].classList.contains("active")).toBe(true);
  focus.mockRestore();
  expect([staged(0), staged(1)]).toEqual([1, 0]);

  await enter();
  await drop(target(1), file("right.pdf"));
  expect([staged(0), staged(1)]).toEqual([1, 1]);
  within(panes()[1]).getByText("right.pdf");
});

test("the targets go when the files leave the window, but not while they move within it", async () => {
  await start();
  await enter();
  await leave(document.querySelector(".timeline"), target());
  expect(targets()).toHaveLength(1);
  await leave(target());
  expect(targets()).toHaveLength(0);

  // Ended without a word, as a cancelled drag can: the mouse moving again is proof enough.
  await enter();
  await act(async () => fireEvent.mouseMove(document.body));
  expect(targets()).toHaveLength(0);
  expect(staged()).toBe(0);
});

test("a file dropped outside a chat does nothing, instead of opening in place of the app", async () => {
  await start();
  const list = document.querySelector("aside");
  await enter(carrying(file("a.pdf")), list);
  const dataTransfer = carrying(file("a.pdf"));
  dataTransfer.dropEffect = "copy";
  expect(fireEvent.dragOver(list, { dataTransfer })).toBe(false);
  expect(dataTransfer.dropEffect).toBe("none");
  expect(fireEvent.drop(list, { dataTransfer })).toBe(false);
  expect(staged()).toBe(0);
  // Anything else is left to the browser.
  expect(fireEvent.dragOver(list, { dataTransfer: { types: ["text/plain"] } })).toBe(true);
});

test("dragged text, chats and pictures from this page show no target", async () => {
  await start();
  await enter({ types: ["text/plain"] });
  await enter({ types: ["application/x-tm-chat"] });
  expect(targets()).toHaveLength(0);

  // A picture dragged out of the timeline claims to be a file.
  const picture = document.querySelector(".timeline img") ?? document.querySelector(".timeline");
  fireEvent.dragStart(picture, { dataTransfer: { types: ["Files"] } });
  await enter();
  expect(targets()).toHaveLength(0);

  // Once that drag is over, files from outside work again.
  await act(async () => fireEvent.dragEnd(picture));
  await enter();
  expect(targets()).toHaveLength(1);
});

test("folders are left out, and said so", async () => {
  const item = (isDirectory) => ({ kind: "file", webkitGetAsEntry: () => ({ isDirectory }) });
  const files = [file("Photos", ""), file("a.pdf")];
  const data = { files, items: [{ kind: "string" }, item(true), item(false)] };
  expect(droppedFiles(data)).toEqual({ files: [files[1]], folders: 1 });

  await start();
  await enter();
  await act(async () => fireEvent.drop(target(), { dataTransfer: { types: ["Files"], ...data } }));
  expect(staged()).toBe(1);
  screen.getByText(/Folders can’t be attached/);
});

test("while editing, the target says why it can't take a file", async () => {
  await start();
  await press(screen.getAllByRole("button", { name: "Edit" })[0]);
  await enter();
  within(target()).getByText("Cancel the edit before adding a file");
  await drop(target(), file("a.pdf"));
  expect(staged()).toBe(0);
  screen.getByText("Cancel the edit before adding a file.");
});
