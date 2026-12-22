// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { Avatar } from "../src/ui/Avatar";
import { clearAvatarCache, pruneAvatarCache } from "../src/avatars";

const DAY = 24 * 60 * 60 * 1000;
let disk;

beforeEach(() => {
  disk = new Map();
  const cache = {
    match: async (key) => disk.get(key)?.clone(),
    put: async (key, response) => void disk.set(key, response),
    keys: async () => [...disk.keys()],
    delete: async (key) => disk.delete(key),
  };
  vi.stubGlobal("caches", { open: async () => cache, delete: async () => disk.clear() });
  let urls = 0;
  URL.createObjectURL = vi.fn(() => `blob:avatar-${++urls}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Each client stands for one page load: nothing is held in memory for a new one.
const client = () => ({ mxcUrlToHttp: (mxc) => "https://test/" + mxc.slice(6), getAccessToken: () => "fake" });
const png = () => new Response("png", { headers: { "content-type": "image/png" } });
const images = (view) => [...view.container.querySelectorAll("img")].map((i) => i.getAttribute("src"));
const many = (c, mxc, count) =>
  Array.from({ length: count }, (_, i) => <Avatar key={i} client={c} mxc={mxc} name="Scott" />);

test("every copy of an avatar shares one download and appears together", async () => {
  let respond;
  const fetch = vi.fn(() => new Promise((resolve) => (respond = resolve)));
  vi.stubGlobal("fetch", fetch);
  const c = client();
  const view = render(<>{many(c, "mxc://test/scott", 12)}</>);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  expect(images(view)).toEqual([]);
  await act(async () => respond(png()));
  await vi.waitFor(() => expect(images(view)).toHaveLength(12));
  expect(new Set(images(view)).size).toBe(1);

  // A message that appears later has its picture from the first render.
  const later = render(<>{many(c, "mxc://test/scott", 1)}</>);
  expect(images(later)).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(1);

  // A new picture has a new address, so it is fetched despite the cache.
  view.rerender(<>{many(c, "mxc://test/scott-new", 12)}</>);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  await act(async () => respond(png()));
  await vi.waitFor(() => expect(images(view)).toHaveLength(12));
  expect(images(view)[0]).not.toBe(images(later)[0]);
});

test("the placeholder and the picture occupy the same element", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => png()));
  const view = render(<Avatar client={client()} mxc="mxc://test/a" name="Scott" />);
  const box = view.container.firstChild;
  expect(box.textContent).toBe("S");
  await vi.waitFor(() => expect(box.querySelector("img")).toBeTruthy());
  expect(view.container.firstChild).toBe(box);
  expect(box.className).toBe("avatar");
});

test("avatars survive a reload for 30 days, then are fetched again", async () => {
  const fetch = vi.fn(async () => png());
  vi.stubGlobal("fetch", fetch);
  const start = Date.now();
  const now = vi.spyOn(Date, "now");
  const load = async (day) => {
    now.mockReturnValue(start + day * DAY);
    const view = render(<Avatar client={client()} mxc="mxc://test/a" name="Scott" />);
    await vi.waitFor(() => expect(images(view)).toHaveLength(1));
    view.unmount();
  };
  await load(0);
  await load(29);
  expect(fetch).toHaveBeenCalledTimes(1);
  await load(31);
  expect(fetch).toHaveBeenCalledTimes(2);

  await pruneAvatarCache();
  expect(disk.size).toBe(1);
  now.mockReturnValue(start + 62 * DAY);
  await pruneAvatarCache();
  expect(disk.size).toBe(0);
});

test("failures and non-images are not cached, and sign-out empties the cache", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response("", { status: 500 }))
    .mockResolvedValueOnce(new Response("<p>", { headers: { "content-type": "text/html" } }))
    .mockResolvedValue(png());
  vi.stubGlobal("fetch", fetch);
  const c = client();
  const first = render(<Avatar client={c} mxc="mxc://test/a" name="Scott" />);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(first.container.textContent).toBe("S");

  render(<Avatar client={c} mxc="mxc://test/a" name="Scott" />);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(disk.size).toBe(0);

  render(<Avatar client={client()} mxc="mxc://test/b" name="Scott" />);
  await vi.waitFor(() => expect(disk.size).toBe(1));
  await clearAvatarCache();
  expect(disk.size).toBe(0);
});
