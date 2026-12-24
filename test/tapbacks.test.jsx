// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { EventShieldColour, EventShieldReason } from "matrix-js-sdk/lib/crypto-api";
import { buildChats } from "../src/chats";
import { SNOOZED } from "../src/reminders";
import { foldTapbacks, parseTapback } from "../src/tapbacks";
import { Transcript } from "../src/transcript";
import { RoomView } from "../src/ui/RoomView";
import { disk } from "./fake-session";

vi.mock("../src/session", () => import("./fake-session"));

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  disk.clear();
  vi.restoreAllMocks();
});

const ME = "@me:home.test";
const GHOST = "@gvoice_1:home.test";

let sent = 0;
const message = (sender, body, over = {}) => {
  const id = `$${++sent}`;
  const content = typeof body === "string" ? { msgtype: "m.text", body } : body;
  return {
    getType: () => "m.room.message",
    getSender: () => sender,
    getId: () => id,
    getTxnId: () => undefined,
    getTs: () => 1000 + sent,
    getRoomId: () => "!r",
    getContent: () => content,
    getWireContent: () => content,
    sender: null,
    status: null,
    isRedacted: () => false,
    isRelation: () => false,
    isEncrypted: () => false,
    isDecryptionFailure: () => false,
    replacingEvent: () => null,
    replacingEventId: () => undefined,
    ...over,
  };
};
const mine = (body, over) => message(ME, body, over);
const theirs = (body, over) => message(GHOST, body, over);
const image = (sender) => message(sender, { msgtype: "m.image", body: "photo.jpg" });

const fold = (events) => {
  const { shown, reactions } = foldTapbacks(events, (e) => e.getSender() !== ME);
  return {
    shown: shown.map((e) => e.getContent().body),
    on: (event) => Object.fromEntries(reactions.get(event.getId()) ?? []),
  };
};

test("an iPhone's reaction texts are told apart from what someone wrote", () => {
  const given = { Liked: "👍", Loved: "❤️", Disliked: "👎", "Laughed at": "😂", Emphasized: "‼️", Questioned: "❓" };
  for (const [words, emoji] of Object.entries(given)) {
    expect(parseTapback(`${words} “Noon?”`)).toEqual({ emoji, removed: false, quote: "Noon?" });
  }
  const taken = ["a like", "a heart", "a dislike", "a laugh", "an exclamation", "a question mark"];
  expect(taken.map((what) => parseTapback(`Removed ${what} from “Noon?”`)?.emoji)).toEqual(Object.values(given));
  expect(parseTapback("Removed a like from “Noon?”").removed).toBe(true);
  expect(parseTapback("Reacted 🎉 to “Two\nlines”")).toMatchObject({ emoji: "🎉", quote: "Two\nlines" });
  expect(parseTapback("Removed 🎉 from “Noon?”")).toMatchObject({ emoji: "🎉", removed: true });
  expect(parseTapback("Loved an image")).toMatchObject({ emoji: "❤️", attachment: "an image" });
  for (const own of [
    'Liked "Noon?"',
    "Liked “Noon?” a lot",
    "I Liked “Noon?”",
    "Liked it",
    "Reacted badly to “Noon?”",
    "Reacted with a sticker to “Noon?”",
    "Removed everything from “Noon?”",
  ]) {
    expect(parseTapback(own), own).toBeNull();
  }
});

test("a reaction goes to the latest earlier message it quotes", () => {
  const first = mine("Noon?");
  const second = mine("Noon?");
  const later = mine("Later");
  const reaction = theirs("Liked “Noon?”");
  const after = mine("Noon?");
  const chat = fold([first, second, later, reaction, after]);
  expect(chat.shown).toEqual(["Noon?", "Noon?", "Later", "Noon?"]);
  expect(chat.on(first)).toEqual({});
  expect(chat.on(second)).toEqual({ [GHOST]: "👍" });
  expect(chat.on(after)).toEqual({});
});

test("a new reaction takes the old one's place, and taking it back removes it", () => {
  const noon = mine("Noon?");
  expect(fold([noon, theirs("Liked “Noon?”"), theirs("Loved “Noon?”")]).on(noon)).toEqual({ [GHOST]: "❤️" });
  // Taking back one that was already replaced leaves the new one.
  const changed = fold([noon, theirs("Liked “Noon?”"), theirs("Loved “Noon?”"), theirs("Removed a like from “Noon?”")]);
  expect(changed.on(noon)).toEqual({ [GHOST]: "❤️" });
  const gone = fold([noon, theirs("Loved “Noon?”"), theirs("Removed a heart from “Noon?”")]);
  expect(gone.on(noon)).toEqual({});
  expect(gone.shown).toEqual(["Noon?"]);
});

test("one that quotes nothing here stays a message", () => {
  const events = [theirs("Liked “Noon?”"), mine("Noon?"), theirs("Liked “Midnight?”"), mine("Liked “Noon?”")];
  expect(fold(events).shown).toEqual(["Liked “Noon?”", "Noon?", "Liked “Midnight?”", "Liked “Noon?”"]);
});

test("a long quote that was cut short is matched by its start", () => {
  const long = mine("Here is the long plan for Saturday, with every stop along the way");
  expect(fold([long, theirs("Liked “Here is the long plan for Saturday…”")]).on(long)).toEqual({ [GHOST]: "👍" });
  // Too little to tell which message it was.
  expect(fold([long, theirs("Liked “Here is…”")]).shown).toHaveLength(2);
});

test("a reaction to a picture goes to the latest one the reactor didn't send", () => {
  const ours = image(ME);
  const own = image(GHOST);
  const chat = fold([ours, own, theirs("Loved an image")]);
  expect(chat.on(ours)).toEqual({ [GHOST]: "❤️" });
  expect(chat.on(own)).toEqual({});
  expect(fold([own, theirs("Loved an image")]).shown).toHaveLength(2);
});

function setup(events, { network = "Google Voice", encrypted = false, reason, snoozed } = {}) {
  const id = network === "Google Voice" ? "gvoice" : network.toLowerCase();
  const room = {
    roomId: "!r",
    name: "Gus",
    tags: {},
    isSpaceRoom: () => false,
    getMyMembership: () => "join",
    getAccountData: (type) => (snoozed && type === SNOOZED ? { getContent: () => snoozed } : undefined),
    getLiveTimeline: () => ({
      getEvents: () => events,
      getPaginationToken: () => null,
      getState: () => ({
        getStateEvents: (type) =>
          type === "m.bridge" ? [{ getContent: () => ({ protocol: { id, displayname: network } }) }] : [],
      }),
    }),
    getUnreadNotificationCount: () => 0,
    getLastActiveTimestamp: () => 0,
    getJoinedMemberCount: () => 2,
    getInvitedMemberCount: () => 0,
    getEncryptionTargetMembers: async () => [{ userId: ME, membership: "join" }],
    hasEncryptionStateEvent: () => encrypted,
    hasUserReadEvent: () => true,
    getEventReadUpTo: () => null,
    loadMembersIfNeeded: async () => {},
    getMembers: () => [],
    getMember: (id) => (id === GHOST ? { name: "Gus Fixture" } : null),
    getMxcAvatarUrl: () => null,
    getAvatarFallbackMember: () => null,
    findEventById: (id) => events.find((e) => e.getId() === id),
    relations: { getChildEventsForEvent: () => undefined },
  };
  const client = {
    on() {},
    off() {},
    getSafeUserId: () => ME,
    getDeviceId: () => "HERE",
    getCrypto: () => ({
      isEncryptionEnabledInRoom: async () => encrypted,
      getUserVerificationStatus: async () => ({ needsUserApproval: false }),
      getEncryptionInfoForEvent: async () => ({ shieldColour: EventShieldColour.RED, shieldReason: reason }),
      getUserDeviceInfo: async () => new Map(),
    }),
    getRoom: () => room,
    getVisibleRooms: () => [room],
    getIgnoredUsers: () => [],
    isUserIgnored: () => false,
    sendTyping: vi.fn(async () => {}),
    sendReadReceipt: vi.fn(async () => {}),
    setRoomReadMarkers: vi.fn(async () => {}),
    setRoomAccountData: vi.fn(async () => {}),
    scrollback: vi.fn(async () => {}),
  };
  return { client, room };
}

async function open(events, options) {
  const made = setup(events, options);
  const chat = buildChats(made.client)[0];
  const view = render(<RoomView client={made.client} chat={chat} version={1} onBack={() => {}} />);
  await act(async () => {});
  const bubbles = () => [...view.container.querySelectorAll(".bubble .text")].map((b) => b.textContent);
  const chips = () => [...view.container.querySelectorAll(".reactions button")].map((b) => [b.textContent, b.title]);
  return { ...made, chat, bubbles, chips };
}

test("a Google Voice chat shows a reaction text as a reaction", async () => {
  const { bubbles, chips, chat } = await open([mine("Noon?"), theirs("Liked “Noon?”")]);
  expect(bubbles()).toEqual(["Noon?"]);
  expect(chips()).toEqual([["👍", "By text from Gus Fixture"]]);
  expect(chat.preview).toBe(`${GHOST}: 👍 “Noon?”`);
});

test("other chats show it as it was sent", async () => {
  const { bubbles, chips, chat } = await open([mine("Noon?"), theirs("Liked “Noon?”")], { network: "WhatsApp" });
  expect(bubbles()).toEqual(["Noon?", "Liked “Noon?”"]);
  expect(chips()).toEqual([]);
  expect(chat.preview).toBe(`${GHOST}: Liked “Noon?”`);
});

test("a reaction text that would carry a warning stays a message", async () => {
  const unencrypted = await open([mine("Noon?"), theirs("Liked “Noon?”")], { encrypted: true });
  expect(unencrypted.bubbles()).toContain("Liked “Noon?”");
  screen.getAllByTitle("Sent without encryption");
  cleanup();

  const secure = { isEncrypted: () => true, getSenderKey: () => "key", getWireContent: () => ({ session_id: "s" }) };
  const events = () => [mine("Noon?"), theirs("Liked “Noon?”", secure)];
  const warned = await open(events(), { encrypted: true, reason: EventShieldReason.VERIFICATION_VIOLATION });
  expect(warned.bubbles()).toContain("Liked “Noon?”");
  expect(warned.chips()).toEqual([]);
});

test("a snoozed reaction text stays a message", async () => {
  const reaction = theirs("Liked “Noon?”");
  const snoozed = { [reaction.getId()]: { until: Date.now() + 60_000 } };
  const { bubbles } = await open([mine("Noon?"), reaction], { snoozed });
  expect(bubbles()).toContain("Liked “Noon?”");
});

test("search leaves out a reaction text that only repeats what it quotes", async () => {
  const raw = (id, sender, body, ts) => ({
    event_id: id,
    sender,
    type: "m.room.message",
    origin_server_ts: ts,
    content: { msgtype: "m.text", body },
  });
  const events = [
    raw("$a", ME, "Lunch at noon", 1),
    raw("$b", GHOST, "Liked “Lunch at noon”", 2),
    raw("$c", GHOST, "Liked “a lunch from somewhere else”", 3),
    raw("$d", ME, "Liked “Lunch at noon”", 4),
  ];
  const find = async (network) => {
    const { client } = setup([], { network });
    client.http = { authedRequest: async () => ({ chunk: [...events].reverse() }) };
    client.decryptEventIfNeeded = async () => {};
    const transcript = new Transcript(client, "!r");
    await transcript.update(() => true, () => {});
    disk.clear();
    return transcript.find(["lunch"]).map((line) => line.eventId);
  };
  expect(await find("Google Voice")).toEqual(["$d", "$c", "$a"]);
  expect(await find("WhatsApp")).toEqual(["$d", "$c", "$b", "$a"]);
});
