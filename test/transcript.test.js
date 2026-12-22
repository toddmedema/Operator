// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { excerpt, fold } from "../src/search";
import { Transcript } from "../src/transcript";

let ts = 0;
const event = (id, body, over = {}) => ({
  event_id: id,
  sender: "@alice:test",
  type: "m.room.message",
  origin_server_ts: ++ts,
  content: { msgtype: "m.text", body },
  ...over,
});
const edit = (id, of, body, over) =>
  event(id, "", {
    content: { body: `* ${body}`, "m.new_content": { body }, "m.relates_to": { rel_type: "m.replace", event_id: of } },
    ...over,
  });
/** Encrypted. With `plain`, there is a key for it. */
const sealed = (id, plain) => event(id, "", { type: "m.room.encrypted", content: { ciphertext: "…", plain } });

/** A server holding `events`, oldest first, that hands them out `size` at a time. */
function server(events, size = 3) {
  const authedRequest = vi.fn(async (method, path, { from }) => {
    const to = from === undefined ? events.length : Number(from);
    const start = Math.max(0, to - size);
    return { chunk: events.slice(start, to).reverse(), end: start > 0 ? String(start) : undefined };
  });
  const client = {
    http: { authedRequest },
    isUserIgnored: (id) => id === "@dave:test",
    decryptEventIfNeeded: async (e) => {
      const { plain } = e.getWireContent();
      if (plain) e.setClearData({ clearEvent: { type: "m.room.message", content: { msgtype: "m.text", body: plain } } });
    },
  };
  return { client, authedRequest };
}

const always = () => true;
const found = (transcript, term) => transcript.find(fold(term).split(" ")).map((line) => [line.eventId, line.text]);

test("a chat is read back to its start, and searched as it stands now", async () => {
  const { client, authedRequest } = server([
    event("$first", "The very first Café booking"),
    event("$typo", "cafe at sevn"),
    edit("$fix", "$typo", "cafe at seven"),
    edit("$forged", "$typo", "cafe cancelled", { sender: "@mallory:test" }),
    event("$gone", "cafe secret"),
    event("$redaction", "", { type: "m.room.redaction", content: { redacts: "$gone" } }),
    event("$deleted", "", { content: {}, unsigned: { redacted_because: {} } }),
    event("$reply", "> <@b:test> cafe?\n\nyes please", {
      content: { body: "> <@b:test> cafe?\n\nyes please", "m.relates_to": { "m.in_reply_to": { event_id: "$x" } } },
    }),
    event("$blocked", "cafe spam", { sender: "@dave:test" }),
    sealed("$secret", "The cafe’s door code"),
    sealed("$lost"),
  ]);
  const transcript = new Transcript(client, "!a");
  const changed = vi.fn();
  await transcript.update(always, changed);

  expect(transcript.complete).toBe(true);
  expect(changed).toHaveBeenCalled();
  expect(authedRequest.mock.calls[0][1]).toBe("/rooms/!a/messages");
  expect(found(transcript, "cafe")).toEqual([
    ["$secret", "The cafe’s door code"],
    ["$typo", "cafe at seven"],
    ["$first", "The very first Café booking"],
  ]);
  // Parts of words, every word, and straight quotes for curly ones.
  expect(found(transcript, "afé ven")).toEqual([["$typo", "cafe at seven"]]);
  expect(found(transcript, "cafe's")).toEqual([["$secret", "The cafe’s door code"]]);
  expect(found(transcript, "yes")).toEqual([["$reply", "yes please"]]);
  expect(found(transcript, "sevn")).toEqual([]);
  expect(transcript.unreadable).toBe(1);
});

test("reading stops when not wanted, resumes where it was, and catches up with new messages", async () => {
  const events = Array.from({ length: 9 }, (_, i) => event(`$${i}`, `note ${i}`));
  const { client, authedRequest } = server(events);
  const transcript = new Transcript(client, "!a");

  let pages = 0;
  await transcript.update(() => pages < 1, () => pages++);
  expect(transcript.complete).toBe(false);
  expect(found(transcript, "note")).toHaveLength(3);

  events.push(event("$new", "note new"));
  authedRequest.mockClear();
  await transcript.update(always, () => {});
  expect(transcript.complete).toBe(true);
  expect(found(transcript, "note")).toHaveLength(10);
  expect(found(transcript, "note")[0]).toEqual(["$new", "note new"]);
  // One request for what is new, then on from where it left off.
  expect(authedRequest.mock.calls.map((call) => call[2].from)).toEqual([undefined, "6", "3"]);
});

test("a server asking for a breather is waited for", async () => {
  vi.useFakeTimers();
  const { client, authedRequest } = server([event("$a", "hello")]);
  authedRequest.mockRejectedValueOnce(Object.assign(new Error("slow down"), { httpStatus: 429, data: { retry_after_ms: 5000 } }));
  const transcript = new Transcript(client, "!a");
  const done = transcript.update(always, () => {});
  await vi.advanceTimersByTimeAsync(5000);
  await done;
  expect(found(transcript, "hello")).toHaveLength(1);
  vi.useRealTimers();
});

test("matches are marked in the message as written, accents and all", () => {
  const marked = (text, words) => excerpt(text, words, true).filter((p) => p.hit).map((p) => p.text);
  expect(marked("Le Café crème", ["cafe", "rem"])).toEqual(["Café", "rèm"]);
  expect(marked("Cafe\u0301 here", ["cafe"])).toEqual(["Cafe\u0301"]);
  expect(marked("banana", ["ana", "nan"])).toEqual(["anan"]);
  const long = `${"x ".repeat(100)}needle ${"y ".repeat(100)}`;
  const parts = excerpt(long, ["needle"], true);
  expect(parts.map((p) => p.hit)).toEqual([false, true, false]);
  expect(parts.map((p) => p.text).join("").length).toBeLessThan(170);
});

test("what couldn't be decrypted is tried again once keys are restored", async () => {
  const message = sealed("$a");
  const { client } = server([message]);
  const transcript = new Transcript(client, "!a");
  await transcript.update(always, () => {});
  expect(transcript.unreadable).toBe(1);
  // Tried once more on the next look, then left alone for a while.
  await transcript.update(always, () => {});
  message.content.plain = "found at last";
  await transcript.update(always, () => {});
  expect(transcript.unreadable).toBe(1);
  const changed = vi.fn();
  await transcript.update(always, changed, 1);
  expect(changed).toHaveBeenCalled();
  expect(transcript.unreadable).toBe(0);
  expect(found(transcript, "last")).toEqual([["$a", "found at last"]]);
});

test("a chat that was empty when first searched picks up what comes later", async () => {
  const events = [];
  const { client } = server(events);
  const transcript = new Transcript(client, "!a");
  await transcript.update(always, () => {});
  expect(transcript.complete).toBe(true);
  events.push(event("$a", "hello"));
  await transcript.update(always, () => {});
  expect(found(transcript, "hello")).toHaveLength(1);
});

test("matches show up newest first as they're read, starting with a small page", async () => {
  const { client, authedRequest } = server(
    Array.from({ length: 500 }, (_, i) => event(`$${i}`, "note")),
    250,
  );
  const transcript = new Transcript(client, "!a");
  const seen = [];
  await transcript.update(always, () => {
    const lines = transcript.find(["note"]);
    if (seen.at(-1)?.[0] !== lines.length) seen.push([lines.length, lines[0].eventId]);
  });
  expect(seen).toEqual([100, 200, 250, 350, 450, 500].map((count) => [count, "$499"]));
  expect(authedRequest.mock.calls.map((call) => call[2].limit)).toEqual(["100", "1000"]);
});
