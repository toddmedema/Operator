// The real signed-in screen over invented data, for checking layout without a server.
// Actions such as send, pin or leave do nothing. Snoozing works, until the page is reloaded. Open it with
// ?snoozed to start with some messages snoozed and some come back, ?invites to have some invites waiting
// (answering them does nothing), ?reactions to add a Google Voice
// chat whose reactions arrived as texts, ?failed to add one whose bridge couldn't deliver some messages,
// ?muted to add two muted chats, one of which mentions you, or
// ?discord to add channels of two Discord servers, one with an icon, and a Discord direct message.
// ?readme opens the short conversation shown in README.md's screenshot.
import { Main } from "../../src/ui/Main";
import { EventShieldColour, EventShieldReason } from "matrix-js-sdk/lib/crypto-api";
import { NEW_CONTACT } from "../../src/contacts";
import { SNOOZED } from "../../src/reminders";

const ME = "@me:test";
const NAMES = { [ME]: "Me", "@alice:test": "Alice Example", "@bob:test": "Bob Sample", "@carol:test": "Carol Placeholder", "@dana:test": "Dana Demo", "@erin:test": "Erin Texting", "@frank:test": "Frank Fixture", "@myphone:test": "Me (WA)", "@whatsappbot:test": "WhatsApp bridge bot" };
const start = Date.now() - 2 * 24 * 60 * 60_000;
let count = 0;

/** A plain picture with a disc on it, coloured by what it's called. */
function picture(width, height, name = "") {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width, height });
  const g = canvas.getContext("2d");
  if (g) {
    const hue = [...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 160);
    Object.assign(g, { fillStyle: `hsl(${hue} 55% 40%)` }).fillRect(0, 0, width, height);
    g.fillStyle = `hsl(${hue} 70% 75%)`;
    g.beginPath();
    g.arc(width / 2, height / 2, Math.min(width, height) / 4, 0, 2 * Math.PI);
    g.fill();
  }
  return canvas.toDataURL() ?? "";
}

/** A message from "alice", "bob", "carol" or "me". Strings become text. */
function say(who, body, over = {}) {
  const sender = `@${who}:test`;
  const content = typeof body === "string" ? { msgtype: "m.text", body } : body;
  const id = `$${++count}`;
  const ts = start + count * 7 * 60_000;
  return {
    getId: () => id,
    getTxnId: () => undefined,
    getTs: () => ts,
    getType: () => "m.room.message",
    getRoomId: () => "!preview",
    getSender: () => sender,
    sender: { name: NAMES[sender], getMxcAvatarUrl: () => (who === "alice" ? "mxc://test/alice" : null) },
    getContent: () => content,
    getWireContent: () => content,
    getRelation: () => null,
    status: null,
    isRedacted: () => false,
    isRelation: () => false,
    isEncrypted: () => false,
    isDecryptionFailure: () => false,
    replacingEvent: () => null,
    replacingEventId: () => undefined,
    ...over,
  };
}

/** A message a bridge sent: under `who`'s name, encrypted by its own bot's device. */
const bridged = (who, body) =>
  say(who, body, {
    getRoomId: () => "!Dana Demo",
    getWireContent: () => ({ session_id: "bridge" }),
    getSenderKey: () => "bridge-key",
    isEncrypted: () => true,
  });

function chat(name, events, { roomId = `!${name}`, bridge, server, bridgebot, tags = {}, unread = 0, data = {}, reactions = {}, reports = {}, encrypted = false, people = [], read = {}, typing = [], highlight = 0 } = {}) {
  const id = { "Google Voice": "gvoice", Discord: "discordgo" }[bridge];
  const state = bridge ? [{ getContent: () => ({ protocol: { id, displayname: bridge }, network: server, bridgebot }) }] : [];
  // Whoever has written, read or is writing, and the bridge's bot.
  const present = [
    ...new Set([
      ME,
      ...events.map((e) => e.getSender()),
      ...[...Object.keys(read), ...typing].map((who) => `@${who}:test`),
      ...(bridgebot ? [bridgebot] : []),
    ]),
  ];
  const member = (userId) => ({
    userId,
    name: NAMES[userId] ?? userId,
    membership: "join",
    typing: typing.includes(userId.slice(1, -":test".length)),
    getMxcAvatarUrl: () => (userId === "@alice:test" ? "mxc://test/alice" : undefined),
  });
  return {
    roomId,
    name,
    tags,
    data,
    isSpaceRoom: () => false,
    getMyMembership: () => "join",
    getAccountData: (type) => (data[type] ? { getContent: () => data[type] } : undefined),
    getLiveTimeline: () => ({
      getEvents: () => events,
      getPaginationToken: () => null,
      getState: () => ({ getStateEvents: (type) => (type === "m.bridge" ? state : []) }),
    }),
    getUnreadNotificationCount: (kind) => (kind ? highlight : unread),
    getLastActiveTimestamp: () => 0,
    getJoinedMemberCount: () => present.length,
    getInvitedMemberCount: () => 0,
    getMembers: () => present.map(member),
    getMember: (id) => (id !== ME && present.includes(id) ? member(id) : null),
    getEventReadUpTo: (userId) => read[userId.slice(1, -":test".length)] ?? null,
    getEncryptionTargetMembers: async () => people.map((userId) => ({ userId, membership: "join" })),
    hasEncryptionStateEvent: () => encrypted,
    hasUserReadEvent: () => !unread,
    loadMembersIfNeeded: async () => {},
    getMxcAvatarUrl: () => null,
    getAvatarFallbackMember: () => null,
    findEventById: (id) => events.find((e) => e.getId() === id),
    relations: {
      // `reports` is what the bridge bot says became of a message.
      getChildEventsForEvent: (id, _, type) => {
        if (type === "com.beeper.message_send_status")
          return reports[id] && {
            getRelations: () => [
              { getContent: () => reports[id], getSender: () => bridgebot, getTs: () => 0, isRedacted: () => false },
            ],
          };
        return reactions[id] && {
          getRelations: () =>
            reactions[id].map((key, i) => ({
              getContent: () => ({ "m.relates_to": { key } }),
              getSender: () => `@bob${i}:test`,
              getId: () => `${id}${key}${i}`,
              isRedacted: () => false,
            })),
        };
      },
    },
  };
}

const question = say("alice", "Are we still on for Saturday?");
const shared = (who, msgtype, body, info = {}) =>
  say(who, { msgtype, body, url: `mxc://test/${body}`, info: { size: 240_000, ...info } });
// Enough to fill the attachments grid. Made when used, like `last`.
const album = () => [
  shared("alice", "m.file", "itinerary.pdf"),
  ...["hills", "lake", "garden", "harbour", "market", "station"].map((name, i) =>
    shared(i % 2 ? "me" : "alice", "m.image", `${name}.png`, { mimetype: "image/png", w: 320, h: 200 }),
  ),
  shared("alice", "m.video", "waves.mp4", { thumbnail_url: "mxc://test/waves-still" }),
];
// An iPhone's reactions, as Google Voice passes them on: texts that quote what they react to. The last
// two quote nothing here, one in words and one in a picture, so they stay messages.
const reacted = () => [
  say("me", "Dinner at seven?"),
  say("me", { msgtype: "m.image", body: "menu.png", url: "mxc://test/menu", info: { size: 1000, w: 320, h: 200 } }),
  say("me", "I can pick you up on the way"),
  say("erin", "Liked “Dinner at seven?”"),
  say("erin", "Loved an image"),
  say("erin", "Questioned “I can pick you up on the way”"),
  say("erin", "Liked “Something sent before this chat began”"),
  say("erin", "Laughed at a movie"),
  say("me", "See you then"),
  say("erin", "Reacted 🎉 to “See you then”"),
];
// Made when used, so they land after what comes before them.
let last, noon, fromPhone;
const rooms = [
  chat(
    "Alice Example",
    [
      question,
      say("alice", "I can drive if you like."),
      say("me", "Yes please. Any time after half past eight works, and I can meet you on the way if that saves a detour."),
      say("me", { msgtype: "m.text", body: "Great", "m.relates_to": { "m.in_reply_to": { event_id: question.getId() } } }),
      say("alice", { msgtype: "m.image", body: "map.png", url: "mxc://test/map", info: { size: 1000 } }),
      say("alice", "Directions: https://example.com/a/rather/long/address/that/has/to/wrap/somewhere/sensible"),
      say("me", {
        msgtype: "m.text",
        body: "Gate code",
        format: "org.matrix.custom.html",
        formatted_body: "<p>Gate code:</p><pre><code>0000 then the green button, then wait for the buzzer</code></pre>",
      }),
      say("alice", "👍"),
      ...album(),
      (last = say("me", "See you Saturday")),
    ],
    { tags: { "m.favourite": {} }, reactions: { [question.getId()]: ["🎉", "👍\uFE0F", "👍", "💯"] }, read: { alice: last.getId() }, typing: ["alice"] },
  ),
  chat(
    "Weekend plans",
    [
      ...Array.from({ length: 40 }, (_, i) => say(["bob", "carol", "me"][Math.floor(i / 3) % 3], `Plan number ${i + 1}`)),
      (noon = say("me", "Shall we say noon?")),
    ],
    { bridge: "WhatsApp", unread: 3, read: { bob: noon.getId(), carol: noon.getId() } },
  ),
  chat("Bob Sample", [say("bob", "Hi, is this the right number?")], {
    bridge: "Google Voice",
    unread: 1,
    data: { [NEW_CONTACT]: { new: true, inviter: "@bob:test" } },
  }),
  chat(
    "Carol Placeholder",
    [
      say("carol", "", { isDecryptionFailure: () => true, getType: () => "m.room.encrypted" }),
      // These claim Carol's encrypted room, so each gets a warning shield.
      say("carol", "This one was not encrypted", { getRoomId: () => "!Carol Placeholder" }),
      say(
        "carol",
        "A longer unencrypted message that runs on for a while, to see where the warning sits once the text has wrapped onto a second line.",
        { getRoomId: () => "!Carol Placeholder", replacingEventId: () => "$edit" },
      ),
      say(
        "carol",
        { msgtype: "m.text", body: "Two", format: "org.matrix.custom.html", formatted_body: "<p>First paragraph</p><p>and a second</p>" },
        { getRoomId: () => "!Carol Placeholder" },
      ),
      say("carol", { msgtype: "m.file", body: "plain.txt", url: "mxc://test/plain" }, { getRoomId: () => "!Carol Placeholder" }),
      say("carol", { msgtype: "m.video", body: "clip.mp4", url: "mxc://test/clip" }),
      say("carol", { msgtype: "m.audio", body: "voice.ogg", url: "mxc://test/voice" }),
      say("carol", { msgtype: "m.file", body: "notes.pdf", url: "mxc://test/notes" }),
      say("carol", { msgtype: "m.image", body: "huge.png", url: "mxc://test/huge" }),
      say("me", "This one did not send", { status: "not_sent" }),
      say("me", "ok", { status: "sending" }),
    ],
    // A blocked member who can still read, for the header warning.
    { encrypted: true, people: ["@carol:test", "@dave:test"] },
  ),
  chat(
    "Dana Demo",
    [
      bridged("dana", "Running ten minutes late"),
      bridged("me", "No problem, I sent this from here"),
      bridged("dana", "See you soon"),
      // Sent from a phone by a bridge that has no account for you, so under its bot. Its notices stay its own.
      bridged("whatsappbot", "This left my phone by way of the bot"),
      bridged("whatsappbot", { msgtype: "m.notice", body: "Your last message was not delivered" }),
      // Sent from the other network's own app, so under the account the bridge keeps for you.
      bridged("myphone", "And I sent this from my phone"),
      (fromPhone = bridged("myphone", "So did I send this")),
    ],
    {
      bridge: "WhatsApp",
      bridgebot: "@whatsappbot:test",
      encrypted: true,
      people: ["@dana:test"],
      get read() {
        return { dana: fromPhone.getId() };
      },
    },
  ),
  chat("Old archive with a very long name that has to be cut off somewhere", [say("carol", "Bye")], {
    tags: { "m.lowpriority": {} },
  }),
];

if (location.search.includes("reactions")) rooms.unshift(chat("Erin Texting", reacted(), { bridge: "Google Voice" }));

if (location.search.includes("failed")) {
  const photo = say("me", { msgtype: "m.image", body: "view.png", url: "mxc://test/view", info: { size: 1000, w: 320, h: 200 } });
  const words = say("me", "Here's the view");
  rooms.unshift(
    chat("Frank Fixture", [say("frank", "Send me a picture?"), photo, words], {
      bridge: "Google Voice",
      bridgebot: "@gvoicebot:test",
      reports: {
        [photo.getId()]: { status: "FAIL_RETRIABLE", message: "media too large: 3.4 MiB is larger than the maximum of 2.0 MiB" },
        [words.getId()]: { status: "FAIL_RETRIABLE", reason: "m.event_too_old" },
      },
    }),
  );
}

if (location.search.includes("muted")) {
  rooms.unshift(
    chat("Soccer Parents", [say("carol", "Me, can you drive on Saturday?")], { unread: 1, highlight: 1 }),
    chat("Neighborhood Group", [say("bob", "Has anyone lost a grey cat?")], { unread: 4 }),
  );
}

if (location.search.includes("discord")) {
  const makers = { displayname: "Example Makers", avatar_url: "mxc://test/makers" };
  const society = { displayname: "The Sample Society of Placeholder Enthusiasts" };
  rooms.unshift(
    chat("#general", [say("bob", "The laser cutter is free again")], { bridge: "Discord", server: makers, unread: 2 }),
    chat("#general", [say("carol", "Game night moves to Friday")], { roomId: "!general-society", bridge: "Discord", server: society }),
    chat("Frank Fixture", [say("frank", "Sent you the file")], { bridge: "Discord" }),
  );
}

if (location.search.includes("readme")) {
  const ask = say("bob", "Anyone up for a walk on Saturday?");
  const route = say("carol", "Yes! The reservoir loop? It’s about two hours, and mostly flat.");
  const offer = say("me", "Count me in. I can bring coffee.");
  const end = say("me", { msgtype: "m.text", body: "Nine at the north gate?", "m.relates_to": { "m.in_reply_to": { event_id: route.getId() } } });
  rooms.unshift(
    chat(
      "Saturday walk",
      [ask, route, offer, say("alice", "Perfect. I’ll bring something to eat."), end, say("bob", "See you there")],
      {
        tags: { "m.favourite": {} },
        reactions: { [offer.getId()]: ["☕", "☕", "🎉"] },
        read: { alice: end.getId(), carol: end.getId() },
        typing: ["carol"],
      },
    ),
  );
}

/** A room you've been invited to and haven't joined. */
export const invitation = (name, inviter) => ({
  ...chat(name, []),
  getMyMembership: () => "invite",
  getMember: () => ({ events: { member: { getSender: () => inviter, getTs: () => 0 } } }),
});

if (location.search.includes("invites")) {
  rooms.push(
    invitation("Gus Example", "@gus:test"),
    invitation("A group with a very long name that has to wrap onto more than one line somewhere", "@whatsappbot:test"),
  );
}

if (location.search.includes("snoozed")) {
  const hour = 60 * 60_000;
  /** Snoozes the message at `index` of a chat for `hours` from now. Past ones have come back. */
  const snooze = (name, index, hours) => {
    const room = rooms.find((r) => r.name === name);
    const id = room.getLiveTimeline().getEvents().at(index).getId();
    room.data[SNOOZED] = { ...room.data[SNOOZED], [id]: { until: Date.now() + hours * hour } };
  };
  snooze("Alice Example", 1, -2);
  snooze("Alice Example", 2, 20);
  snooze("Weekend plans", 10, -1);
  snooze("Weekend plans", 33, -3);
  snooze("Bob Sample", 0, 3);
  snooze("Dana Demo", 0, 72);
}

// A stand-in for the homeserver's history, over the same invented messages.
const timeline = (room) => room.getLiveTimeline().getEvents();

// An event as a server sends it.
const raw = (event) => ({
  event_id: event.getId(),
  sender: event.getSender(),
  type: event.getType(),
  origin_server_ts: event.getTs(),
  content: event.getContent(),
});

// Pages are small here, so there is something to load in both directions. A token is a position.
const authedRequest = async (method, path, params) => {
  const [, , roomId, what, eventId] = path.split("/").map(decodeURIComponent);
  const events = timeline(rooms.find((r) => r.roomId === roomId));
  if (what === "context") {
    const at = events.findIndex((e) => e.getId() === eventId);
    const from = Math.max(0, at - 8);
    return {
      events_before: events.slice(from, at).reverse(),
      event: events[at],
      events_after: events.slice(at + 1, at + 9),
      start: from > 0 ? String(from) : undefined,
      end: String(Math.min(events.length, at + 9)),
    };
  }
  // Searching a chat reads it from the latest message back.
  if (params.filter.includes("types")) {
    const to = params.from === undefined ? events.length : Number(params.from);
    const start = Math.max(0, to - 10);
    return { chunk: events.slice(start, to).reverse().map(raw), end: start > 0 ? String(start) : undefined };
  }
  const from = Number(params.from);
  if (params.dir === "b") {
    const to = Math.max(0, from - 10);
    return { chunk: events.slice(to, from).reverse(), end: to > 0 ? String(to) : undefined };
  }
  const chunk = events.slice(from, from + 10);
  return { chunk, end: chunk.length ? String(from + chunk.length) : undefined };
};

const nothing = async () => {};
const accountDataListeners = new Set();
export const client = {
  on: (event, listener) => event === "accountData" && accountDataListeners.add(listener),
  off: (event, listener) => accountDataListeners.delete(listener),
  getSafeUserId: () => ME,
  makeTxnId: () => `preview-${++count}`,
  getUserId: () => ME,
  getDeviceId: () => "PREVIEW",
  getSyncState: () => "SYNCING",
  pushRules: {
    global: {
      room: ["!Carol Placeholder", "!Neighborhood Group", "!Soccer Parents"].map((rule_id) => ({ enabled: true, rule_id, actions: [] })),
    },
  },
  getVisibleRooms: () => rooms,
  getRoom: (id) => rooms.find((r) => r.roomId === id),
  getIgnoredUsers: () => [],
  isUserIgnored: (id) => id === "@dave:test",
  getCrypto: () => ({
    getDeviceVerificationStatus: async () => ({ crossSigningVerified: true }),
    getKeyBackupInfo: async () => null,
    getUserVerificationStatus: async () => ({ needsUserApproval: false }),
    isEncryptionEnabledInRoom: async (id) => id === "!Carol Placeholder" || id === "!Dana Demo",
    // Only the bridged chat's messages are marked encrypted, so only they are ever asked about.
    getEncryptionInfoForEvent: async () => ({
      shieldColour: EventShieldColour.RED,
      shieldReason: EventShieldReason.MISMATCHED_SENDER,
    }),
    getUserDeviceInfo: async () =>
      new Map([
        [
          "@whatsappbot:test",
          new Map([["BOT", { getIdentityKey: () => "bridge-key", getFingerprint: () => "Xq7rT2mVb9KdLpW4sNf0HcYj8uZaEo3GiR6nQv1tMx5" }]]),
        ],
      ]),
  }),
  mxcUrlToHttp: (mxc) => (mxc.endsWith("alice") ? picture(72, 72) : picture(320, 200, mxc)),
  getAccessToken: () => "none",
  http: { authedRequest },
  // Searching and listing attachments get events as a server sends them, the rest as they are.
  getEventMapper: () => (data) => (data.getId ? data : rooms.flatMap(timeline).find((e) => e.getId() === data.event_id)),
  decryptEventIfNeeded: async () => {},
  ...Object.fromEntries(
    [
      "scrollback",
      "sendReadReceipt",
      "setRoomReadMarkers",
      "setIgnoredUsers",
      "setRoomTag",
      "deleteRoomTag",
      "setRoomMutePushRule",
      "sendMessage",
      "sendTyping",
      "sendEvent",
      "redactEvent",
      "uploadContent",
      "leave",
      "forget",
      "joinRoom",
    ].map((name) => [name, nothing]),
  ),
  async setRoomAccountData(roomId, type, content) {
    if (type !== SNOOZED) return;
    rooms.find((r) => r.roomId === roomId).data[type] = content;
    accountDataListeners.forEach((listener) => listener());
  },
};

export const Preview = () => <Main client={client} />;
