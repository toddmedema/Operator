// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { excerpt, fold } from "../src/search";
import { keepSavedHistory, readerOf, Transcript, transcriptOf } from "../src/transcript";
import { disk, keepSealed, written } from "./fake-session";

vi.mock("../src/session", () => import("./fake-session"));
beforeEach(() => disk.clear());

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

  await transcript.update(() => authedRequest.mock.calls.length < 1, () => {});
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

// As after a reload: nothing held but what is on disk.
const again = async (client) => {
  const transcript = new Transcript(client, "!a");
  await transcript.update(always, () => {});
  return transcript;
};
const partly = (client, authedRequest) =>
  new Transcript(client, "!a").update(() => authedRequest.mock.calls.length < 1, () => {});
const asked = (authedRequest) => authedRequest.mock.calls.map((call) => call[2].from);
const notes = (count) => Array.from({ length: count }, (_, i) => event(`$${i}`, `note ${i}`));

test("what was read is saved, so only what is new is fetched after a reload", async () => {
  const events = [...notes(8), sealed("$lost"), edit("$e", "$0", "note zero")];
  const { client, authedRequest } = server(events);
  await again(client);
  authedRequest.mockClear();

  events.push(event("$new", "note new"));
  const transcript = new Transcript(client, "!a");
  const behind = [];
  await transcript.update(always, () => behind.push([transcript.find(["note"]).length, transcript.behind]));
  // What was saved shows before the server is asked, marked as not yet up to date.
  expect(behind[0]).toEqual([8, true]);
  expect(transcript.behind).toBe(false);
  expect(asked(authedRequest)).toEqual([undefined]);
  expect(transcript.complete).toBe(true);
  expect(transcript.unreadable).toBe(1);
  expect(found(transcript, "note")).toHaveLength(9);
  expect(found(transcript, "zero")).toEqual([["$0", "note zero"]]);
});

test("a message saved unreadable is opened once there is a key, and saved that way", async () => {
  const events = [sealed("$lost")];
  const { client, authedRequest } = server(events);
  const opening = client.decryptEventIfNeeded;
  expect((await again(client)).unreadable).toBe(1);

  client.decryptEventIfNeeded = (e) => {
    e.getWireContent().plain = "note at last";
    return opening(e);
  };
  expect((await again(client)).unreadable).toBe(0);
  // Read back from the disk alone, without opening it again.
  client.decryptEventIfNeeded = opening;
  authedRequest.mockClear();
  expect(found(await again(client), "last")).toEqual([["$lost", "note at last"]]);
});

test("reading that was cut off carries on from the disk", async () => {
  const { client, authedRequest } = server(notes(9));
  await partly(client, authedRequest);
  authedRequest.mockClear();
  const transcript = await again(client);
  expect(asked(authedRequest)).toEqual([undefined, "6", "3"]);
  expect(found(transcript, "note")).toHaveLength(9);
});

test("a deleted message comes off the disk, its edits with it", async () => {
  const events = [event("$a", "secret plan"), edit("$b", "$a", "secret scheme"), event("$c", "lunch plan")];
  const { client } = server(events);
  const transcript = await again(client);
  expect(written()).toContain("secret scheme");

  await transcript.remove("$a");
  expect(written()).not.toContain("secret");
  expect(written()).toContain("lunch plan");

  // One found to be deleted when catching up is taken out just the same.
  events.push(event("$r", "", { type: "m.room.redaction", content: { redacts: "$c" } }));
  await again(client);
  expect(written()).not.toContain("lunch");
  expect(found(await again(client), "plan")).toEqual([]);
});

test("many saved pieces become one, and a piece gone missing means reading again", async () => {
  const events = notes(1);
  const { client, authedRequest } = server(events);
  const more = async () => {
    events.push(event(`$more${events.length}`, "note"));
    await again(client);
  };
  await again(client);
  for (let i = 0; i < 101; i++) await more();
  expect(disk.size).toBeLessThan(5);

  await more();
  await more();
  disk.delete([...disk.keys()].sort().at(-2));
  authedRequest.mockClear();
  expect(found(await again(client), "note")).toHaveLength(events.length);
  expect(asked(authedRequest).length).toBeGreaterThan(30);
});

test("what fails to save is saved with what comes next", async () => {
  const { client, authedRequest } = server(notes(9));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  keepSealed.mockRejectedValueOnce(new Error("full"));
  await again(client);
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
  authedRequest.mockClear();
  expect(found(await again(client), "note")).toHaveLength(9);
  expect(asked(authedRequest)).toEqual([undefined]);
});

test("a saved place the server no longer knows is given up, and the chat read afresh", async () => {
  const { client, authedRequest } = server(notes(6));
  await partly(client, authedRequest);
  const answer = authedRequest.getMockImplementation();
  authedRequest.mockImplementation(async (method, path, params) => {
    if (params.from !== "3") return answer(method, path, params);
    authedRequest.mockImplementation(answer);
    throw Object.assign(new Error("bad token"), { httpStatus: 400 });
  });
  const transcript = await again(client);
  expect(transcript.complete).toBe(true);
  expect(found(transcript, "note")).toHaveLength(6);
});

test("saved history follows deletions, and leaving a chat", async () => {
  const listeners = {};
  const rooms = { "!a": "join", "!b": "join" };
  const { client } = server([event("$a", "secret"), event("$c", "lunch")]);
  Object.assign(client, {
    on: (name, listener) => (listeners[name] ??= []).push(listener),
    getRoom: (id) => rooms[id] && { roomId: id, getMyMembership: () => rooms[id] },
  });
  const emit = (name, ...args) => listeners[name]?.forEach((listener) => listener(...args));
  const redaction = { getType: () => "m.room.redaction", event: { redacts: "$a" } };
  const saved = () => [...new Set([...disk.keys()].map((name) => name.split(" ")[0]))];
  const secrets = () => written().split("secret").length - 1;

  for (const id of ["!a", "!b", "!gone"]) await new Transcript(client, id).update(always, () => {});
  keepSavedHistory(client);
  // What the sync cache replays was dealt with when it first arrived.
  emit("Room.timeline", redaction, { roomId: "!a" }, false);
  emit("sync", "PREPARED", null, { fromCache: true });
  expect(saved()).toEqual(["history:!a", "history:!b", "history:!gone"]);
  expect(secrets()).toBe(3);

  // The server answers: a chat left while the app was closed goes.
  emit("sync", "PREPARED", null, {});
  await vi.waitFor(() => expect(saved()).toEqual(["history:!a", "history:!b"]));

  emit("Room.timeline", redaction, { roomId: "!a" }, false);
  await vi.waitFor(() => expect(secrets()).toBe(1));

  rooms["!b"] = "leave";
  emit("Room.myMembership", { roomId: "!b" }, "leave");
  await vi.waitFor(() => expect(saved()).toEqual(["history:!a"]));
  expect(found(transcriptOf(client, "!a"), "secret")).toEqual([]);
});

test("words sent without encryption are told apart, and stay so after a reload", async () => {
  const { client } = server([
    event("$open", "tea at four"),
    sealed("$secret", "tea at five"),
    // Encrypted, then reworded without: it is the new words that are shown.
    sealed("$reworded", "tea at six"),
    edit("$edit", "$reworded", "tea at seven"),
  ]);
  const plain = (transcript) => transcript.find(["tea"]).map((line) => [line.eventId, line.plain]);
  const expected = [["$reworded", true], ["$secret", false], ["$open", true]];
  const transcript = new Transcript(client, "!a");
  await transcript.update(always, () => {});
  expect(plain(transcript)).toEqual(expected);

  const reloaded = new Transcript(client, "!a");
  await reloaded.update(always, () => {});
  expect(plain(reloaded)).toEqual(expected);
});

test("history saved without saying which words were unencrypted is read again", async () => {
  const { client, authedRequest } = server([event("$a", "tea")]);
  const old = { entries: [["$a", "@alice:test", 1, "tea"]], complete: true, oldest: 1 };
  await keepSealed("history:!a 000000000", [new TextEncoder().encode(JSON.stringify(old))]);

  const transcript = new Transcript(client, "!a");
  await transcript.update(always, () => {});
  expect(authedRequest).toHaveBeenCalled();
  expect(transcript.find(["tea"])[0].plain).toBe(true);
  expect(written()).toContain('["$a","@alice:test",');
  expect(written()).toContain('"tea",null,1]');
});

/** Several chats on one server, which hands out one message at a time. */
function many(ids) {
  const chats = new Map(ids.map((id) => [id, [event(`${id}1`, "older"), event(`${id}2`, "latest")]]));
  const load = { running: 0, most: 0 };
  const authedRequest = vi.fn(async (method, path, { from }) => {
    load.most = Math.max(load.most, ++load.running);
    await new Promise((done) => setTimeout(done, 1));
    load.running--;
    const events = chats.get(decodeURIComponent(path.split("/")[2]));
    if (!events) throw new Error("offline");
    const to = from === undefined ? events.length : Number(from);
    return { chunk: events.slice(to - 1, to), end: to > 1 ? String(to - 1) : undefined };
  });
  const live = (id) => (chats.get(id) ?? []).map((e) => ({ getId: () => e.event_id, getWireType: () => e.type }));
  const rooms = ids.map((roomId) => ({ roomId, getLiveTimeline: () => ({ getEvents: () => live(roomId) }) }));
  const client = { ...server([]).client, http: { authedRequest }, getRoom: (id) => rooms.find((r) => r.roomId === id) };
  const complete = () => ids.every((id) => transcriptOf(client, id).complete);
  return { chats, rooms, client, authedRequest, load, complete };
}

const paths = (authedRequest) => authedRequest.mock.calls.map((call) => call[1].split("/")[2]);

test("many chats are read a page of each in turn, three at once, and not again until they move on", async () => {
  const ids = ["!a", "!b", "!c", "!d"];
  const { chats, rooms, client, authedRequest, load, complete } = many(ids);
  const reader = readerOf(client);
  const watcher = vi.fn();
  reader.watch(watcher);
  reader.read(rooms);
  await vi.waitFor(() => expect(complete()).toBe(true));
  expect(watcher).toHaveBeenCalled();
  expect(load.most).toBe(3);
  // Every chat's latest page before any chat's older one.
  expect(asked(authedRequest)).toEqual([...Array(4).fill(undefined), ...Array(4).fill("1")]);

  authedRequest.mockClear();
  chats.get("!b").push(event("!b3", "newest"));
  reader.read(rooms);
  await vi.waitFor(() => expect(found(transcriptOf(client, "!b"), "newest")).toHaveLength(1));
  // One page for the new message, and one to meet what was already there. None for the other chats.
  expect(paths(authedRequest)).toEqual(["!b", "!b"]);
});

test("chats a search names are read ahead of those already waiting", async () => {
  const { rooms, client, authedRequest, complete } = many(["!a", "!b", "!c", "!d", "!e"]);
  const reader = readerOf(client);
  reader.read(rooms);
  reader.read([rooms[4]], 0, true);
  await vi.waitFor(() => expect(complete()).toBe(true));
  // Three were under way. The named one goes next, and for its second page doesn't queue behind the others.
  const order = paths(authedRequest);
  expect(order[3]).toBe("!e");
  for (const other of ["!b", "!c"]) expect(order.lastIndexOf("!e")).toBeLessThan(order.lastIndexOf(other));
});

test("a chat that fails doesn't stop the rest, and one that was left isn't read", async () => {
  const { rooms, client, authedRequest } = many(["!a"]);
  const reader = readerOf(client);
  const left = { roomId: "!gone", getMyMembership: () => "leave" };
  reader.read([left, { roomId: "!broken" }, ...rooms]);
  await vi.waitFor(() => expect(transcriptOf(client, "!a").complete).toBe(true));
  expect([...reader.errors]).toEqual([["!broken", "offline"]]);
  expect(paths(authedRequest)).not.toContain("!gone");
});

test("nothing is read once signed out", async () => {
  const { rooms, client, authedRequest } = many(["!a"]);
  client.clientRunning = false;
  readerOf(client).read(rooms);
  await new Promise((done) => setTimeout(done, 5));
  expect(authedRequest).not.toHaveBeenCalled();
});
