// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Message } from "../src/ui/Message";

afterEach(cleanup);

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
