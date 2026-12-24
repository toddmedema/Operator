// @vitest-environment jsdom
// A network with no reactions of its own, as Google Voice has none, is not offered them.
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { bridgeSupport } from "../src/bridges";
import { Message } from "../src/ui/Message";
import { client } from "./preview/Preview";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

/** A room bridged to `protocol`, declared in a `type` state event. None without one. */
const roomOn = (protocol, type = "m.bridge") => ({
  getLiveTimeline: () => ({
    getState: () => ({
      getStateEvents: (asked) => (protocol && asked === type ? [{ getContent: () => ({ protocol: { id: protocol } }) }] : []),
    }),
  }),
});

test("reactions are offered everywhere but on Google Voice", () => {
  expect(bridgeSupport(roomOn()).reactions).toBe(true);
  expect(bridgeSupport(roomOn("whatsapp")).reactions).toBe(true);
  expect(bridgeSupport(roomOn("gvoice")).reactions).toBe(false);
  expect(bridgeSupport(roomOn("gvoice", "uk.half-shot.bridge")).reactions).toBe(false);
});

/** A message in the preview's Google Voice chat with these `[key, sender]` reactions on it. */
async function shown(...list) {
  const room = client.getRoom("!Bob Sample");
  const [event] = room.getLiveTimeline().getEvents();
  const relations = list.map(([key, sender], i) => ({
    getContent: () => ({ "m.relates_to": { key } }),
    getSender: () => sender,
    getId: () => `$r${i}`,
    isRedacted: () => false,
  }));
  vi.spyOn(room.relations, "getChildEventsForEvent").mockReturnValue({ getRelations: () => relations });
  const sendEvent = vi.fn(async () => {});
  const redactEvent = vi.fn(async () => {});
  render(<Message client={{ ...client, sendEvent, redactEvent }} room={room} event={event} onReply={() => {}} />);
  await act(async () => {});
  return { sendEvent, redactEvent };
}

test("a Google Voice message has no way to react, by button or right-click", async () => {
  await shown();
  expect(screen.queryByRole("button", { name: "React" })).toBeNull();
  expect(screen.getByRole("button", { name: "Reply" })).toBeTruthy();

  fireEvent.contextMenu(document.querySelector(".message"));
  expect(screen.getByRole("menuitem", { name: "Reply" })).toBeTruthy();
  expect(screen.queryByRole("group", { name: "React" })).toBeNull();
  expect(screen.getByRole("menu").firstElementChild.tagName).not.toBe("HR");
});

test("a reaction already there can't be joined, though yours can be taken back", async () => {
  const { sendEvent, redactEvent } = await shown(["👍", "@bob:test"], ["🎉", "@me:test"]);
  const [theirs, yours] = document.querySelectorAll(".reactions button");
  expect([theirs.disabled, yours.disabled]).toEqual([true, false]);
  await act(async () => fireEvent.click(yours));
  expect(redactEvent).toHaveBeenCalledOnce();
  expect(sendEvent).not.toHaveBeenCalled();
});
