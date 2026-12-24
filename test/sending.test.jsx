// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MatrixEvent } from "matrix-js-sdk";
import { fileContent, noteFile } from "../src/media";
import { addOutgoing, removeOutgoing, withOutgoing } from "../src/outgoing";
import { Main } from "../src/ui/Main";
import { Message } from "../src/ui/Message";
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

const ME = "@me:home.test";
const room = {
  roomId: "!r",
  getLiveTimeline: () => ({ getState: () => ({ getStateEvents: () => [] }) }),
  hasEncryptionStateEvent: () => false,
  findEventById: () => undefined,
  relations: { getChildEventsForEvent: () => undefined },
};
const client = {
  on() {},
  off() {},
  getSafeUserId: () => ME,
  getCrypto: () => undefined,
  getRoom: () => room,
  isUserIgnored: () => false,
};

/** Your message at one step of being sent. `null` is one that has come back from the server. */
const message = (status) => {
  const event = {
    status,
    getType: () => "m.room.message",
    getSender: () => ME,
    getId: () => (status && status !== "sent" ? "~!r:1" : "$1"),
    getTs: () => 1000,
    getRoomId: () => "!r",
    getContent: () => ({ msgtype: "m.text", body: "ok" }),
    getWireContent: () => ({}),
    sender: null,
    isRedacted: () => false,
    isEncrypted: () => false,
    isDecryptionFailure: () => false,
    replacingEvent: () => null,
    replacingEventId: () => undefined,
  };
  return (
    <Message client={client} room={room} event={event} grouped onReply={() => {}} onEdit={() => {}} onError={() => {}} />
  );
};
const bubble = () => screen.getByText("ok").closest(".bubble");

test.each(["encrypting", "queued", "sending"])("a message that is %s is faded, with no line added", (status) => {
  const { container } = render(message(status));
  expect(bubble().classList.contains("sending")).toBe(true);
  expect(bubble().title).toBe("Sending…");
  // Only a screen reader gets the word. Anything that takes up room would move the chat.
  expect(screen.getByText("Sending…").className).toBe("sr-only");
  expect(container.querySelector(".flags").childNodes).toHaveLength(0);
});

test.each(["sent", null])("it is solid once the server has it (status %s)", (status) => {
  const view = render(message("sending"));
  view.rerender(message(status));
  expect(bubble().classList.contains("sending")).toBe(false);
  expect(screen.queryByText("Sending…")).toBeNull();
});

test("one that did not send says so instead of fading", () => {
  render(message("not_sent"));
  expect(bubble().classList.contains("sending")).toBe(false);
  expect(screen.getByText("Not sent")).toBeTruthy();
  expect(screen.getByText("Discard")).toBeTruthy();
});

const sender = { ...client, makeTxnId: () => "m1.0", mxcUrlToHttp: vi.fn() };
const show = (event) => (
  <Message client={sender} room={room} event={event} grouped onReply={() => {}} onEdit={() => {}} onError={() => {}} />
);
const picture = () => new File(["pixels"], "cat.png", { type: "image/png" });

test("a picture being sent is drawn once, from the file, at the size it will stay", () => {
  const file = picture();
  noteFile(file, { naturalWidth: 640, naturalHeight: 420 });
  const txnId = addOutgoing(sender, "!r", fileContent(file), file);
  const [waiting] = withOutgoing("!r", []);
  const view = render(show(waiting));
  expect(fileContent(file).info).toMatchObject({ w: 640, h: 420 });
  const img = screen.getByAltText("cat.png");
  expect([img.getAttribute("src"), img.getAttribute("width"), img.getAttribute("height")]).toEqual(["blob:test", "420", "276"]);
  expect(img.closest(".bubble").classList.contains("sending")).toBe(true);

  // The SDK's own copy: the same transaction ID, but now with an address, and later a new event ID.
  const made = new MatrixEvent({
    type: "m.room.message",
    room_id: "!r",
    sender: ME,
    event_id: "$sent",
    content: { ...fileContent(file), url: "mxc://test/up" },
  });
  made.setTxnId(txnId);
  expect(withOutgoing("!r", [made])).toEqual([made]);
  removeOutgoing([txnId]);
  view.rerender(show(made));
  expect(screen.getByAltText("cat.png")).toBe(img);
  expect(img.closest(".bubble").classList.contains("sending")).toBe(false);
  expect(screen.queryByText("Loading image…")).toBeNull();
  expect(sender.mxcUrlToHttp).not.toHaveBeenCalled();
});

test("a video being uploaded has nothing to load yet", () => {
  const file = new File(["frames"], "clip.mp4", { type: "video/mp4" });
  const txnId = addOutgoing(sender, "!r", fileContent(file), file);
  render(show(withOutgoing("!r", [])[0]));
  expect(screen.getByRole("button", { name: /Load video/ }).disabled).toBe(true);
  removeOutgoing([txnId]);
});

/** The signed-in screen with one picture and some words waiting, and an upload that waits to be told. */
async function sending() {
  let count = 0;
  let upload;
  const sendMessage = vi.fn(async () => {});
  const uploadContent = vi.fn(() => new Promise((resolve, reject) => (upload = { resolve, reject })));
  render(<Main client={{ ...preview, sendMessage, uploadContent, makeTxnId: () => `m2.${count++}` }} />);
  await act(async () => {});
  const box = screen.getByRole("textbox", { name: "Message" });
  fireEvent.paste(box, { clipboardData: { files: [picture()], getData: () => "" } });
  fireEvent.change(box, { target: { value: "look at this" } });
  await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
  return { box, sendMessage, upload: () => upload };
}
const faded = () => [...document.querySelectorAll(".bubble.sending")];

test("files and their words show as soon as you press Send, under the IDs they're sent with", async () => {
  const { sendMessage, upload } = await sending();
  expect(sendMessage).not.toHaveBeenCalled();
  expect(faded()).toHaveLength(2);
  expect(faded()[0].querySelector("img.media")).toBeTruthy();
  expect(faded()[1].textContent).toContain("look at this");

  await act(async () => upload().resolve({ content_uri: "mxc://test/up" }));
  expect(sendMessage.mock.calls.map(([, content, txnId]) => [content.msgtype, txnId])).toEqual([
    ["m.image", "m2.0"],
    ["m.text", "m2.1"],
  ]);
  expect(faded()).toHaveLength(0);
});

test("an upload that fails takes them out of the chat and puts them back in the box", async () => {
  const { box, upload } = await sending();
  await act(async () => upload().reject(new Error("No room on the server")));
  expect(faded()).toHaveLength(0);
  expect(box.value).toBe("look at this");
  expect(document.querySelectorAll(".staged figure")).toHaveLength(1);
});

/** A picture someone has sent, drawn while its download waits to be told. */
function received(url, info) {
  let download;
  vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => (download = resolve))));
  const event = new MatrixEvent({
    type: "m.room.message",
    room_id: "!r",
    sender: "@them:home.test",
    event_id: "$" + url,
    content: { msgtype: "m.image", body: "dog.png", url, info: { size: 10, mimetype: "image/png", ...info } },
  });
  const getter = { ...client, mxcUrlToHttp: () => "https://home.test/dog", getAccessToken: () => "fake" };
  const view = render(
    <Message client={getter} room={room} event={event} grouped onReply={() => {}} onEdit={() => {}} onError={() => {}} />,
  );
  const arrive = async () => {
    await vi.waitFor(() => expect(download).toBeTruthy());
    await act(async () => download(new Response("pixels", { headers: { "content-type": "image/png" } })));
    await screen.findByAltText("dog.png");
  };
  return { view, arrive };
}
const boxOf = (el) => [el.getAttribute("width"), el.getAttribute("height")];
const load = (img, naturalWidth, naturalHeight) => {
  Object.defineProperties(img, { naturalWidth: { value: naturalWidth }, naturalHeight: { value: naturalHeight } });
  fireEvent.load(img);
};

test("a picture's room is held from the start, at the size its sender says", async () => {
  const { arrive } = received("mxc://test/sized", { w: 1200, h: 600 });
  expect(boxOf(screen.getByRole("img", { name: "Loading dog.png" }))).toEqual(["420", "210"]);
  await arrive();
  const img = screen.getByAltText("dog.png");
  expect(boxOf(img)).toEqual(["420", "210"]);
  load(img, 1200, 600);
  expect(boxOf(img)).toEqual(["420", "210"]);
});

test("a wrong size is put right once the picture is here, and remembered", async () => {
  const first = received("mxc://test/wrong", { w: 400, h: 400 });
  await first.arrive();
  const img = screen.getByAltText("dog.png");
  load(img, 100, 50);
  expect(boxOf(img)).toEqual(["100", "50"]);
  first.view.unmount();
  received("mxc://test/wrong", { w: 400, h: 400 });
  expect(boxOf(screen.getByRole("img", { name: "Loading dog.png" }))).toEqual(["100", "50"]);
});

test("sizes that make no sense hold no room", () => {
  for (const info of [{}, { w: "640", h: "480" }, { w: -1, h: 5 }, { w: 1e999, h: 5 }]) {
    received("mxc://test/odd", info);
    expect(screen.getByText("Loading image…").tagName).toBe("SPAN");
    cleanup();
  }
});
