// @vitest-environment jsdom
// Google Voice's bridge turns away pictures over 2 MiB and most other files, so what goes there is made to fit.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { sendFile } from "../src/media";

let drawn;
beforeEach(() => {
  // jsdom decodes and draws nothing. This stands in for a camera's picture, and for a JPEG of
  // whatever size it's drawn at taking half a byte a pixel.
  drawn = [];
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 4032, height: 3024, close() {} })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ fillRect() {}, drawImage() {} });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (done, type) {
    drawn.push([this.width, this.height]);
    done(new Blob([new Uint8Array((this.width * this.height) / 2)], { type }));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function send(file, protocol = "gvoice") {
  const bridge = [{ getContent: () => ({ protocol: { id: protocol } }) }];
  const room = {
    roomId: "!r",
    hasEncryptionStateEvent: () => false,
    getLiveTimeline: () => ({ getState: () => ({ getStateEvents: (type) => (type === "m.bridge" ? bridge : []) }) }),
  };
  const client = {
    getRoom: () => room,
    getCrypto: () => ({ isEncryptionEnabledInRoom: async () => false }),
    uploadContent: vi.fn(async () => ({ content_uri: "mxc://home.test/a" })),
    sendMessage: vi.fn(async () => {}),
  };
  await sendFile(client, "!r", file);
  return { uploaded: client.uploadContent.mock.calls[0][0], content: client.sendMessage.mock.calls[0][1] };
}
const file = (name, type, bytes) => new File([new Uint8Array(bytes)], name, { type });

test("a picture Google Voice would take goes as it is", async () => {
  const photo = file("cat.png", "image/png", 2_000_000);
  expect((await send(photo)).uploaded).toBe(photo);
  expect(drawn).toEqual([]);
});

test("a bigger one is sent as a smaller JPEG", async () => {
  const { uploaded, content } = await send(file("IMG.0001.jpeg", "image/jpeg", 3_500_000));
  expect(drawn).toEqual([
    [2560, 1920],
    [1920, 1440],
  ]);
  expect(uploaded.size).toBeLessThanOrEqual(2_000_000);
  expect(content).toMatchObject({
    msgtype: "m.image",
    body: "IMG.0001.jpg",
    info: { mimetype: "image/jpeg", size: uploaded.size, w: 1920, h: 1440 },
  });
});

test("so is one in a format it doesn't take", async () => {
  const { content } = await send(file("cat.webp", "image/webp", 1000));
  expect(content).toMatchObject({ body: "cat.jpg", info: { mimetype: "image/jpeg" } });
});

test.each([
  ["clip.mp4", "video/mp4", 1000, "only takes pictures"],
  ["notes.pdf", "application/pdf", 1000, "only takes pictures"],
  ["dance.gif", "image/gif", 2_000_001, "takes GIFs up to 2.0 MB"],
])("%s is refused rather than sent where it can't arrive", async (name, type, bytes, why) => {
  await expect(send(file(name, type, bytes))).rejects.toThrow(why);
});

test("one the browser can't read is refused", async () => {
  createImageBitmap.mockRejectedValue(new Error("bad"));
  await expect(send(file("a.heic", "image/heic", 1000))).rejects.toThrow("Couldn’t make a JPEG of a.heic");
});

test("other networks get files as attached", async () => {
  const clip = file("clip.mp4", "video/mp4", 3_500_000);
  expect((await send(clip, "whatsapp")).uploaded).toBe(clip);
});
