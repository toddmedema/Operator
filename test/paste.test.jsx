// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { pastedImages } from "../src/media";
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

const image = (name = "image.png", type = "image/png") => new File(["pixels"], name, { type });
const clipboard = (files, text = "") => ({ files, getData: () => text });

test("a paste adds images only when it isn't really text", () => {
  const png = image();
  expect(pastedImages(clipboard([png]))).toEqual([png]);
  expect(pastedImages(clipboard([], "hello"))).toEqual([]);
  // A spreadsheet puts a picture of the cells beside them.
  expect(pastedImages(clipboard([png], "Total\t42"))).toEqual([]);
  // A copied file brings its name, and a copied web image may bring its address.
  expect(pastedImages(clipboard([image("cat.png"), image("dog.png")], "cat.png\ndog.png"))).toHaveLength(2);
  expect(pastedImages(clipboard([png], "https://example.com/cat.png"))).toEqual([png]);
  expect(pastedImages(clipboard([new File(["x"], "a.pdf", { type: "application/pdf" })]))).toEqual([]);
});

const panes = () => [...document.querySelectorAll("[data-chat]")];
const row = (name) => screen.getByText(name, { selector: ".chats .name" }).closest("button");
const box = (i = 0) => within(panes()[i]).getByRole("textbox");
const staged = (i = 0) => panes()[i].querySelectorAll(".staged figure").length;
const paste = (files, i = 0, text = "") => fireEvent.paste(box(i), { clipboardData: clipboard(files, text) });
const type = (value, i = 0) => fireEvent.change(box(i), { target: { value } });
const enter = (i = 0) => act(async () => fireEvent.keyDown(box(i), { key: "Enter" }));
const press = (el, init) => act(async () => fireEvent.click(el, init));

/** The signed-in screen, noting everything that would leave it. */
async function start(over = {}) {
  const sendMessage = vi.fn(async () => {});
  const uploadContent = vi.fn(async () => ({ content_uri: "mxc://test/up" }));
  render(<Main client={{ ...client, sendMessage, uploadContent, ...over }} />);
  await act(async () => {});
  const sent = () => sendMessage.mock.calls.map(([room, content]) => [room, content.msgtype, content.body]);
  return { sendMessage, uploadContent, sent };
}

test("a pasted image waits for Enter, then goes to that chat, followed by the words", async () => {
  const { uploadContent, sent } = await start();
  // Falls through to the browser, which pastes the text.
  expect(paste([], 0, "hello")).toBe(true);
  expect(paste([image()])).toBe(false);
  expect(staged()).toBe(1);
  expect(uploadContent).not.toHaveBeenCalled();
  expect(sent()).toEqual([]);

  type("look at this");
  await enter();
  expect(sent()).toEqual([
    ["!Alice Example", "m.image", "image.png"],
    ["!Alice Example", "m.text", "look at this"],
  ]);
  expect(staged()).toBe(0);
  expect(box().value).toBe("");
});

test("an image alone can be sent with the button, or taken out again", async () => {
  const { uploadContent, sent } = await start();
  const send = screen.getByRole("button", { name: "Send" });
  paste([image()]);
  expect(send.disabled).toBe(false);
  await press(screen.getByRole("button", { name: "Remove image.png" }));
  expect(staged()).toBe(0);
  expect(send.disabled).toBe(true);
  expect(document.activeElement).toBe(box());

  paste([image("two.png")]);
  await press(send);
  expect(uploadContent).toHaveBeenCalledTimes(1);
  expect(sent()).toEqual([["!Alice Example", "m.image", "two.png"]]);
});

test("a pasted image stays with its chat, never the one beside or after it", async () => {
  const { sent } = await start();
  await press(row("Weekend plans"), { altKey: true });
  paste([image()], 1);
  expect([staged(0), staged(1)]).toEqual([0, 1]);
  type("only words", 0);
  await enter(0);
  expect(sent()).toEqual([["!Alice Example", "m.text", "only words"]]);

  await press(row("Bob Sample"));
  expect(staged(1)).toBe(0);
  await press(row("Weekend plans"));
  expect(staged(1)).toBe(1);
});

test("an upload that fails after you've moved on is waiting in its chat when you come back", async () => {
  let fail;
  const { sent } = await start({ uploadContent: () => new Promise((_, reject) => (fail = reject)) });
  paste([image()]);
  type("caption");
  await enter();
  await press(row("Weekend plans"));
  await act(async () => fail(new Error("Server said no")));
  expect(staged()).toBe(0);
  await press(row("Alice Example"));
  expect(staged()).toBe(1);
  expect(box().value).toBe("caption");
  screen.getByText("Server said no");
  expect(sent()).toEqual([]);
});

test("a reply carries the image when there are no words, and an edit takes no image", async () => {
  const { sendMessage } = await start();
  await press(screen.getAllByRole("button", { name: "Edit" })[0]);
  paste([image()]);
  expect(staged()).toBe(0);
  screen.getByText("Cancel the edit before adding a file.");
  await press(screen.getByRole("button", { name: "Cancel" }));

  await press(screen.getAllByRole("button", { name: "Reply" })[0]);
  paste([image()]);
  await enter();
  expect(sendMessage.mock.calls[0][1]["m.relates_to"]["m.in_reply_to"].event_id).toBeTruthy();
});

test("an image type the app won't draw is turned away with a reason", async () => {
  await start();
  paste([image("logo.svg", "image/svg+xml")]);
  expect(staged()).toBe(0);
  screen.getByText(/can’t be pasted/);
});

const pick = (files, i = 0) => fireEvent.change(within(panes()[i]).getByLabelText("Attach files"), { target: { files } });
const file = (name, type) => new File(["x".repeat(2000)], name, { type });

test("attached files wait like pasted images, and go with Enter", async () => {
  const { uploadContent, sent } = await start();
  pick([file("report.pdf", "application/pdf"), file("cat.png", "image/png")]);
  expect(staged()).toBe(2);
  // Only a picture gets a preview; anything else is named, with its size.
  expect(panes()[0].querySelectorAll(".staged img")).toHaveLength(1);
  screen.getByText("report.pdf");
  screen.getByText("2 KB");
  expect(document.activeElement).toBe(box());
  expect(uploadContent).not.toHaveBeenCalled();
  expect(sent()).toEqual([]);

  type("as promised");
  await enter();
  expect(sent()).toEqual([
    ["!Alice Example", "m.file", "report.pdf"],
    ["!Alice Example", "m.image", "cat.png"],
    ["!Alice Example", "m.text", "as promised"],
  ]);
  expect(staged()).toBe(0);
});

test("a picture the app won't draw can still be attached, without a preview", async () => {
  await start();
  pick([file("logo.svg", "image/svg+xml")]);
  expect(staged()).toBe(1);
  expect(panes()[0].querySelector(".staged img")).toBeNull();
});

test("an edit takes no attachment", async () => {
  const { uploadContent } = await start();
  await press(screen.getAllByRole("button", { name: "Edit" })[0]);
  pick([file("report.pdf", "application/pdf")]);
  expect(staged()).toBe(0);
  screen.getByText("Cancel the edit before adding a file.");
  expect(uploadContent).not.toHaveBeenCalled();
});

test("Send shows that files are on their way, and more can be attached meanwhile", async () => {
  let finish;
  await start({ uploadContent: () => new Promise((resolve) => (finish = resolve)) });
  pick([file("big.zip", "application/zip")]);
  await enter();
  expect(screen.getByRole("button", { name: "Uploading…" }).disabled).toBe(true);
  pick([file("next.zip", "application/zip")]);
  expect(staged()).toBe(1);
  expect(screen.getByRole("button", { name: "Send" }).disabled).toBe(false);
  await act(async () => finish({ content_uri: "mxc://test/big" }));
});
