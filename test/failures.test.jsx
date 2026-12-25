// @vitest-environment jsdom
// A bridge's status events say what it couldn't pass on, which is otherwise shown as sent.
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { createClient, MatrixEvent, Room } from "matrix-js-sdk";
import { bridgeFailure } from "../src/bridges";
import { Message } from "../src/ui/Message";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const ME = "@me:test";
const BOT = "@gvoicebot:test";
const client = createClient({ baseUrl: "http://localhost:1", userId: ME });

let count = 0;
const event = (type, sender, content, over = {}) =>
  new MatrixEvent({ type, sender, content, room_id: "!r", event_id: `$${++count}`, origin_server_ts: count, ...over });
const words = (body, relation) =>
  event("m.room.message", ME, { msgtype: "m.text", body, ...(relation && { "m.relates_to": relation }) });
const report = (target, content, sender = BOT) =>
  event("com.beeper.message_send_status", sender, {
    "m.relates_to": { rel_type: "m.reference", event_id: target.getId() },
    ...content,
  });
const refused = { status: "FAIL_RETRIABLE", message: "media too large" };

/** A bridged room with these in it, gathered into relations by the SDK as they'd be when synced. */
async function chat(...events) {
  const room = new Room("!r", client, ME);
  room.currentState.setStateEvents([
    event("m.bridge", BOT, { bridgebot: BOT, protocol: { id: "gvoice" } }, { state_key: "gvoice" }),
  ]);
  await room.addLiveEvents(events, { addToState: false });
  return room;
}

test("a refusal from the bridge's bot is known, with its reason", async () => {
  const sent = words("hi");
  const room = await chat(sent, report(sent, refused));
  expect(bridgeFailure(room, sent.getId())).toEqual({ unsure: false, why: "media too large" });
});

test("no one else is believed, and success is no failure", async () => {
  const [one, two] = [words("one"), words("two")];
  const room = await chat(one, two, report(one, refused, "@bob:test"), report(two, { status: "SUCCESS" }));
  expect(bridgeFailure(room, one.getId())).toBeNull();
  expect(bridgeFailure(room, two.getId())).toBeNull();
});

test("the bot's latest word counts", async () => {
  const [one, two] = [words("one"), words("two")];
  const room = await chat(
    one,
    two,
    report(one, refused),
    report(one, { status: "SUCCESS" }),
    report(two, { status: "PENDING" }),
    report(two, { status: "FAIL_PERMANENT" }),
  );
  expect(bridgeFailure(room, one.getId())).toBeNull();
  expect(bridgeFailure(room, two.getId())).toEqual({ unsure: false, why: "" });
});

const shown = (room, sent) =>
  render(<Message client={client} room={room} event={sent} grouped onReply={() => {}} onError={() => {}} />);

test("the message is marked", async () => {
  const sent = words("hi");
  shown(await chat(sent, report(sent, refused)), sent);
  expect(screen.getByText("Not delivered: media too large").className).toBe("error");
});

test("one it gave up waiting on may have arrived", async () => {
  const sent = words("hi");
  shown(await chat(sent, report(sent, { status: "FAIL_RETRIABLE", reason: "m.event_too_old" })), sent);
  expect(screen.getByText("May not have been delivered")).toBeTruthy();
});

test("a change that didn't get through says it was the edit", async () => {
  const sent = words("hi");
  const edit = words("* hello", { rel_type: "m.replace", event_id: sent.getId() });
  const room = await chat(sent, edit, report(edit, refused));
  shown(room, sent);
  expect(screen.getByText("Edit not delivered: media too large")).toBeTruthy();
});

test("a delivered message has no mark", async () => {
  const sent = words("hi");
  const { container } = shown(await chat(sent), sent);
  expect(container.querySelector(".error")).toBeNull();
});
