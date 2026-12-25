// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { attachmentOf, attachmentsIn, loadAttachmentPage } from "../src/attachments";
import { buildChats } from "../src/chats";
import { Main } from "../src/ui/Main";
import { RoomView } from "../src/ui/RoomView";
import { client } from "./preview/Preview";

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
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  delete HTMLDialogElement.prototype.showModal;
  delete HTMLDialogElement.prototype.close;
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});

let count = 0;
/** A message carrying a file, as far as the collector needs one. */
function sent(content, over = {}) {
  const id = `$a${++count}`;
  return {
    getId: () => id,
    getTs: () => count * 1000,
    getType: () => "m.room.message",
    getSender: () => "@alice:test",
    getContent: () => content,
    getRelation: () => null,
    isRelation: () => false,
    isRedacted: () => false,
    isDecryptionFailure: () => false,
    replacingEvent: () => null,
    replacingEventId: () => undefined,
    isEncrypted: () => false,
    getRoomId: () => "!old",
    sender: { name: "Alice Example" },
    status: null,
    event: {},
    ...over,
  };
}
const picture = (name, extra = {}) => ({ msgtype: "m.image", body: name, url: `mxc://test/${name}`, ...extra });
const sealed = (name) => ({ url: `mxc://test/${name}`, key: {}, iv: "x", hashes: {} });

test("only messages that carry a file count, with a caption kept apart from the name", () => {
  expect(attachmentOf(sent(picture("a.png", { info: { size: 5 } })))).toMatchObject({ kind: "image", name: "a.png", size: 5 });
  expect(attachmentOf(sent(picture("Look!", { filename: "b.png" })))).toMatchObject({ name: "b.png", caption: "Look!" });
  expect(attachmentOf(sent({ msgtype: "m.text", body: "hello" }))).toBeUndefined();
  expect(attachmentOf(sent({ msgtype: "m.file", body: "x", url: "https://elsewhere/x" }))).toBeUndefined();
  expect(attachmentOf(sent(picture("c"), { isRedacted: () => true }))).toBeUndefined();
  expect(attachmentOf(sent(picture("d"), { isRelation: () => true }))).toBeUndefined();
  expect(attachmentOf(sent(picture("e"), { status: "sending" }))).toBeUndefined();
});

test("a tile's picture is only fetched by itself when it's small or can be scaled down", () => {
  const thumb = (content) => attachmentOf(sent(content)).thumb;
  const encrypted = (info) => ({ msgtype: "m.image", body: "a", file: sealed("full"), info });
  expect(thumb(encrypted({ size: 1e8, thumbnail_file: sealed("small") })).source.file.url).toBe("mxc://test/small");
  expect(thumb(encrypted({ size: 1000 })).source.file.url).toBe("mxc://test/full");
  expect(thumb(encrypted({ size: 6 * 1024 ** 2 }))).toBeUndefined();
  expect(thumb(encrypted({}))).toBeUndefined();
  expect(thumb(picture("big", { info: { size: 1e8 } }))).toEqual({ source: { url: "mxc://test/big" }, server: 320 });
  expect(thumb({ msgtype: "m.video", body: "v", url: "mxc://test/v" })).toBeUndefined();
});

test("they come newest first, without deleted ones or those from blocked people", () => {
  const first = sent(picture("first"));
  const gone = sent(picture("gone"));
  const blocked = sent(picture("blocked"), { getSender: () => "@dave:test" });
  const last = sent(picture("last"));
  const deletion = sent({}, { getType: () => "m.room.redaction", event: { redacts: gone.getId() } });
  const found = attachmentsIn([last, first, gone, blocked, last, deletion], (id) => id === "@dave:test");
  expect(found.map((a) => a.name)).toEqual(["last", "first"]);
});

test("the server is only asked to pick out files where it can see them", async () => {
  const authedRequest = vi.fn(async () => ({ chunk: [], end: "next" }));
  const asked = () => JSON.parse(authedRequest.mock.lastCall[2].filter);
  const room = (encrypted) => ({ roomId: "!r", hasEncryptionStateEvent: () => encrypted });
  const fake = { ...client, http: { authedRequest } };
  expect((await loadAttachmentPage(fake, room(false))).next).toBe("next");
  expect(asked().contains_url).toBe(true);
  expect((await loadAttachmentPage(fake, room(true), "next")).next).toBeUndefined();
  expect(asked().contains_url).toBeUndefined();
});

const press = (el, init) => act(async () => void fireEvent.click(el, init));
const key = (name) => act(async () => void fireEvent.keyDown(document.activeElement, { key: name }));
const button = () => screen.getByRole("button", { name: "Attachments" });
const grid = () => screen.queryByRole("region", { name: "Attachments" });
const tiles = () => within(grid()).queryAllByRole("button", { name: /^(Picture|Video|Audio|File) / });
const names = () => tiles().map((tile) => tile.getAttribute("aria-label").split(" ")[1]);
const viewer = () => screen.queryByRole("dialog");
/** Lets pictures and pages of history arrive. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

/** The signed-in screen, with a picture further back than the chat has loaded. */
async function start() {
  const old = sent(picture("ancient.png"), { getTs: () => 0 });
  const real = client.http.authedRequest;
  const authedRequest = async (method, path, params) =>
    params.filter.includes("contains_url") && params.from === "0" && decodeURIComponent(path).includes("Alice")
      ? { chunk: [old] }
      : real(method, path, params).then((res) => ({ ...res, end: res.end ?? "0" }));
  const mapper = client.getEventMapper();
  const fake = {
    ...client,
    http: { authedRequest },
    getEventMapper: () => (data) => (data === old ? old : mapper(data)),
  };
  render(<Main client={fake} />);
  await act(async () => {});
}

test("the header button shows everything shared, newest first, and reads back through the history", async () => {
  await start();
  expect(grid()).toBeNull();
  await press(button());
  await settle();
  expect(button().getAttribute("aria-pressed")).toBe("true");
  expect(names()).toEqual([
    "waves.mp4,",
    "station.png,",
    "market.png,",
    "harbour.png,",
    "garden.png,",
    "lake.png,",
    "hills.png,",
    "itinerary.pdf,",
    "map.png,",
    "ancient.png,",
  ]);
  expect(tiles()[0].querySelector("img")).not.toBeNull();
  expect(tiles()[7].querySelector("img")).toBeNull();
  // The messages underneath are out of reach.
  expect(document.querySelector(".room-chat").hasAttribute("inert")).toBe(true);
  await press(button());
  expect(grid()).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
});

test("a tile opens large, with a download, and the arrows step through them", async () => {
  await start();
  await press(button());
  await settle();
  tiles()[0].focus();
  await press(tiles()[0]);
  await settle();
  const link = () => within(viewer()).getByRole("link", { name: "Download" });
  expect(viewer().getAttribute("aria-label")).toBe("waves.mp4");
  expect(link().getAttribute("download")).toBe("waves.mp4");
  expect(link().getAttribute("href")).toBe("blob:test");
  // In the top bar, before the arrows, with the file's name and size under who sent it.
  const bar = viewer().querySelector("header");
  expect(bar.contains(link())).toBe(true);
  expect(link().compareDocumentPosition(within(viewer()).getByRole("button", { name: "Newer" }))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(bar.textContent).toContain("waves.mp4 · 240 KB");
  expect(within(viewer()).getByRole("button", { name: "Newer" }).disabled).toBe(true);

  await press(within(viewer()).getByRole("button", { name: "Older" }));
  await settle();
  expect(link().getAttribute("download")).toBe("station.png");
  await act(async () => void fireEvent.keyDown(viewer(), { key: "ArrowLeft" }));
  expect(viewer().getAttribute("aria-label")).toBe("waves.mp4");

  // Escape closes the preview, then the grid.
  await act(async () => void fireEvent.keyDown(viewer(), { key: "Escape" }));
  expect(viewer()).toBeNull();
  expect(grid()).not.toBeNull();
  await act(async () => void fireEvent.keyDown(grid(), { key: "Escape" }));
  expect(grid()).toBeNull();
});

test("a picture in a chat opens large, with a download, and the arrows step through the others", async () => {
  await start();
  await settle();
  const picture = (name) => screen.getByRole("button", { name: `Open ${name}` });
  picture("lake.png").focus();
  await press(picture("lake.png"));
  await settle();
  const link = () => within(viewer()).getByRole("link", { name: "Download" });
  expect(viewer().getAttribute("aria-label")).toBe("lake.png");
  expect(link().getAttribute("download")).toBe("lake.png");
  expect(link().getAttribute("href")).toBe("blob:test");

  // Only pictures are stepped through, not the file or the video either side of them.
  await act(async () => void fireEvent.keyDown(viewer(), { key: "ArrowLeft" }));
  expect(viewer().getAttribute("aria-label")).toBe("garden.png");
  await press(within(viewer()).getByRole("button", { name: "Older" }));
  await press(within(viewer()).getByRole("button", { name: "Older" }));
  await press(within(viewer()).getByRole("button", { name: "Older" }));
  expect(viewer().getAttribute("aria-label")).toBe("map.png");
  expect(within(viewer()).getByRole("button", { name: "Older" }).disabled).toBe(true);

  await act(async () => void fireEvent.keyDown(viewer(), { key: "Escape" }));
  expect(viewer()).toBeNull();
  expect(grid()).toBeNull();
});

test("a sticker doesn't open, and a picture opens only once it has been sent", async () => {
  const chat = buildChats(client).find((c) => c.name === "Weekend plans");
  // What the chat itself asks of a message, beyond what the grid does.
  const shown = {
    getWireContent: () => ({}),
    getTxnId: () => undefined,
    sender: { name: "Alice Example", getMxcAvatarUrl: () => null },
  };
  const events = [
    sent(picture("wave.png", { info: { size: 5 } }), { ...shown, getType: () => "m.sticker" }),
    sent(picture("going.png", { info: { size: 5 } }), { ...shown, status: "sent" }),
  ];
  const room = { ...chat.room, getLiveTimeline: () => ({ ...chat.room.getLiveTimeline(), getEvents: () => events }) };
  render(<RoomView client={client} chat={{ ...chat, room }} version={0} onBack={() => {}} />);
  await settle();
  expect(screen.getByRole("img", { name: "wave.png" }).closest("button")).toBeNull();
  await press(screen.getByRole("button", { name: "Open going.png" }));
  expect(viewer()).toBeNull();
});

test("picking the chat in the list goes back to its messages", async () => {
  await start();
  await press(button());
  await press(screen.getByText("Alice Example", { selector: ".chats .name" }).closest("button"));
  expect(grid()).toBeNull();
});

test("a chat with nothing shared says so", async () => {
  await start();
  await press(screen.getByText("Bob Sample", { selector: ".chats .name" }).closest("button"));
  await press(button());
  await settle();
  expect(tiles()).toEqual([]);
  expect(within(grid()).getByRole("status").textContent).toBe("Nothing has been shared in this chat yet.");
});

test("looking at attachments doesn't mark the chat read", async () => {
  const sendReadReceipt = vi.fn(async () => {});
  const fake = { ...client, sendReadReceipt };
  const chat = buildChats(client).find((c) => c.name === "Weekend plans");
  const view = (media) => <RoomView client={fake} chat={chat} version={0} onBack={() => {}} media={media} />;
  const { rerender } = render(view(true));
  await settle();
  expect(sendReadReceipt).not.toHaveBeenCalled();
  rerender(view(false));
  await settle();
  expect(sendReadReceipt).toHaveBeenCalled();
});
