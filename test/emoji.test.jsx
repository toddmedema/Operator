// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
  colonOpening,
  colonWord,
  COMMON,
  EMOJI,
  emojiNamed,
  GROUPS,
  keepRecent,
  moveInGrid,
  recentEmoji,
  searchEmoji,
} from "../src/emoji";
import { Main } from "../src/ui/Main";
import { Message } from "../src/ui/Message";
import { client } from "./preview/Preview";

beforeEach(() => {
  // jsdom has no canvas; the preview draws its pictures with one.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,");
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

const chars = (query, limit = 3) => searchEmoji(query, limit).map((m) => m.emoji.char);

test("every emoji has a name and a category, and none is listed twice", () => {
  expect(EMOJI.length).toBeGreaterThan(1800);
  expect(EMOJI.filter((e) => !e.names.length)).toEqual([]);
  expect(new Set(EMOJI.map((e) => e.char)).size).toBe(EMOJI.length);
  expect(new Set(EMOJI.map((e) => e.group))).toEqual(new Set(GROUPS.map((g) => g.id)));
  // Without the selector it doesn't need, and with the one it does.
  expect(emojiNamed("thumbsup")).toBe("👍");
  expect(emojiNamed("heart")).toBe("❤️");
});

test("search puts the familiar names first", () => {
  expect(chars("smile")[0]).toBe("😄");
  expect(chars("joy")[0]).toBe("😂");
  expect(chars("+1")[0]).toBe("👍");
  expect(chars("-1")[0]).toBe("👎");
  expect(chars("tad")[0]).toBe("🎉");
  expect(chars("THUMBS up")[0]).toBe("👍");
  expect(chars("face tears joy", 9)).toContain("😂");
  expect(searchEmoji("tad", 1)[0].name).toBe("tada");
  expect(searchEmoji("qqqqq")).toEqual([]);
  expect(searchEmoji("  ")).toEqual([]);
});

test("among equal matches the much-used come first", () => {
  expect(COMMON.filter((char) => !EMOJI.some((e) => e.char === char))).toEqual([]);
  expect(chars("sm")[0]).toBe("😄");
  // Short names are not crowded out by long second ones.
  expect(chars("sm", 8)).toContain("😃");
  expect(searchEmoji("sm", 8).map((m) => m.name)).not.toContain("smiling_face_with_closed_eyes");
  expect(chars("he", 2)).toEqual(["❤️", "😍"]);
  expect(chars("th", 2)).toEqual(["👍", "🤔"]);
  // Not the flag whose country code it happens to be, though that's still there to find.
  expect(chars("ca")[0]).not.toBe("🇨🇦");
  expect(chars("ca", Infinity)).toContain("🇨🇦");
  // A flag's own name still wins.
  expect(chars("de")[0]).toBe("🇩🇪");
  // Nor a keyword it happens to be, like the "fi" of Wi-Fi.
  expect(chars("fi")[0]).toBe("🔥");
  // One letter is no keyword: T-Rex and T-shirt don't lead.
  expect(chars("t")).toEqual(["😂", "👍", "🎉"]);
});

test("a colon starts a name only where one could be", () => {
  const word = (text, caret = text.length) => colonWord(text, caret)?.query ?? null;
  expect(word(":sm")).toBe("sm");
  expect(word("nice :+1")).toBe("+1");
  expect(word("(:tada")).toBe("tada");
  expect(word("one\n:fire")).toBe("fire");
  expect(word("hi :sm there", 6)).toBe("sm");
  // Too short to tell from an emoticon, or not a name at all.
  for (const text of [":D", ":", "at 10:30", "at :30", "http://ex", "std::vec", "key:value", ":-)", "no"])
    expect(word(text)).toBeNull();
  // The cursor in the middle of a word leaves it alone.
  expect(word(":smile", 3)).toBeNull();
});

test("recently used emoji are kept, the latest first, two rows of them", () => {
  const recent = () => recentEmoji().map((m) => m.emoji.char);
  expect(recent()).toEqual([]);
  keepRecent("🎉");
  keepRecent("🔥");
  keepRecent("🎉");
  expect(recent()).toEqual(["🎉", "🔥"]);
  // With or without the presentation selector, it's the one emoji. Anything else is ignored.
  keepRecent("👍\uFE0F");
  keepRecent("not an emoji");
  expect(recent()).toEqual(["👍", "🎉", "🔥"]);
  for (const { char } of EMOJI.slice(0, 30)) keepRecent(char);
  expect(recent()).toHaveLength(16);
  expect(recent()[0]).toBe(EMOJI[29].char);
  // Nonsense in storage does no harm.
  localStorage.setItem("op-recent-emoji", "{");
  expect(recent()).toEqual([]);
  localStorage.setItem("op-recent-emoji", JSON.stringify([1, "x", "🔥", "🔥"]));
  expect(recent()).toEqual(["🔥"]);
});

test("a bare colon or first letter counts only after a space", () => {
  const word = (text, caret = text.length) => colonOpening(text, caret)?.query ?? null;
  expect(word(":")).toBe("");
  expect(word("so :")).toBe("");
  expect(word("one\n:")).toBe("");
  expect(word("so :t")).toBe("t");
  // A capital makes a face, not a name.
  for (const text of ["note:", "at 10:", "(:", ">:", "::", " ::", " :)", " :-", " :1", " :ta", "http:", " :D", ":P"])
    expect(word(text)).toBeNull();
  expect(word("so :tada", 4)).toBeNull();
});

test("arrows move through rows that restart with each category", () => {
  // Two sections, of 10 and 5, in rows of 8.
  const go = (at, key) => moveInGrid([10, 5], at, key, 8);
  expect(go(0, "ArrowRight")).toBe(1);
  expect(go(0, "ArrowLeft")).toBe(0);
  expect(go(14, "ArrowRight")).toBe(14);
  expect(go(1, "ArrowDown")).toBe(9);
  expect(go(7, "ArrowDown")).toBe(9); // The short row's end.
  expect(go(9, "ArrowDown")).toBe(11); // Same column, next section.
  expect(go(14, "ArrowDown")).toBe(14);
  expect(go(11, "ArrowUp")).toBe(9);
  expect(go(14, "ArrowUp")).toBe(9);
  expect(go(9, "ArrowUp")).toBe(1);
  expect(go(3, "ArrowUp")).toBe(-1);
});

const box = () => screen.getByRole("textbox", { name: "Message" });
/** Types as a person would: the value, with the cursor after it unless told otherwise. */
const type = (value, caret = value.length) =>
  fireEvent.change(box(), { target: { value, selectionStart: caret, selectionEnd: caret } });
const key = (name, init) => act(async () => fireEvent.keyDown(box(), { key: name, ...init }));
const options = () => screen.queryAllByRole("option").map((o) => o.textContent);
const press = (el) => act(async () => fireEvent.click(el));

async function start() {
  const sendMessage = vi.fn(async () => {});
  render(<Main client={{ ...client, sendMessage }} />);
  await act(async () => {});
  return () => sendMessage.mock.calls.map(([, content]) => content.body);
}

test("a name being typed offers emoji, and Enter takes one instead of sending", async () => {
  const sent = await start();
  type("lunch:t");
  expect(options()).toEqual([]);
  type("lunch :tad");
  expect(options()[0]).toBe("🎉:tada:");
  expect(box().getAttribute("aria-activedescendant")).toBe(screen.getAllByRole("option")[0].id);
  await key("Enter");
  expect(box().value).toBe("lunch 🎉 ");
  expect(box().selectionStart).toBe(box().value.length);
  expect(options()).toEqual([]);
  expect(sent()).toEqual([]);
  await key("Enter");
  expect(sent()).toEqual(["lunch 🎉"]);
});

test("arrows choose, Tab takes, a click takes, and Escape puts the list away", async () => {
  const sent = await start();
  type(":smi");
  const [, second] = options();
  await key("ArrowDown");
  expect(screen.getAllByRole("option")[1].getAttribute("aria-selected")).toBe("true");
  await key("Tab");
  expect(box().value).toBe(`${second.split(":")[0]} `);

  type("x :fire then", 7);
  await press(screen.getAllByRole("option")[0]);
  // No second space where there already is one.
  expect(box().value).toBe("x 🔥 then");
  expect(box().selectionStart).toBe("x 🔥".length);

  type(":smi");
  await key("Escape");
  expect(options()).toEqual([]);
  type(":smil");
  expect(options()).toEqual([]);
  await key("Enter");
  expect(sent()).toEqual([":smil"]);
  // A new colon asks again.
  type(":smil");
  expect(options().length).toBeGreaterThan(0);
});

test("a name typed in full becomes its emoji, and anything else is left alone", async () => {
  await start();
  type("ok :+1");
  await key(":");
  expect(box().value).toBe("ok 👍");

  type("ok :nothing_like_it");
  expect(fireEvent.keyDown(box(), { key: ":" })).toBe(true); // Typed as usual.
  expect(box().value).toBe("ok :nothing_like_it");
});

test("the list goes when the box loses the cursor", async () => {
  await start();
  act(() => box().focus());
  type(":smi");
  expect(options().length).toBeGreaterThan(0);
  act(() => box().blur());
  expect(options()).toEqual([]);
});

const chosen = () => screen.queryAllByRole("option", { selected: true }).map((o) => o.textContent);

test("a colon after a space offers what was used last, then the name takes over", async () => {
  const sent = await start();
  type("hi :");
  expect(options()).toEqual([]); // Nothing used yet.

  type(":tada");
  await key("Enter");
  type(":fire");
  await key(":"); // Typed in full.

  type("go :");
  expect(screen.getByRole("listbox", { name: "Recently used emoji" })).toBeTruthy();
  expect(options()).toEqual(["🔥:fire:", "🎉:tada:"]);
  expect(chosen()).toEqual(["🔥:fire:"]);
  await key("ArrowDown");
  await key("Enter");
  expect(box().value).toBe("go 🎉 ");

  // The one just taken now leads, and Enter takes it.
  type(""); // jsdom only: React would miss a change back to what was last typed.
  type("go :");
  expect(chosen()).toEqual(["🎉:tada:"]);
  type("go :smi");
  expect(screen.getByRole("listbox", { name: "Emoji suggestions" })).toBeTruthy();
  expect(options()).not.toContain("🎉:tada:");
  expect(sent()).toEqual([]);
});

test("one letter shows matches but leaves Enter to the message, so emoticons still send", async () => {
  const sent = await start();
  type("yay :D");
  expect(options()).toEqual([]);
  await key("Enter");
  type("yay :p");
  expect(options().length).toBeGreaterThan(0);
  expect(chosen()).toEqual([]);
  expect(box().getAttribute("aria-activedescendant")).toBeNull();
  await key("Enter");
  expect(sent()).toEqual(["yay :D", "yay :p"]);

  type(":t");
  await key("ArrowUp");
  const all = options();
  expect(chosen()).toEqual([all.at(-1)]);
  await key("Enter");
  expect(box().value).toBe(`${all.at(-1).split(":")[0]} `);

  // Not turned into the emoji of that one-letter name.
  type(":x");
  expect(fireEvent.keyDown(box(), { key: ":" })).toBe(true);
});

test("Escape puts the recently used away for that colon", async () => {
  keepRecent("🎉");
  await start();
  type("a :");
  expect(options()).toEqual(["🎉:tada:"]);
  await key("Escape");
  expect(options()).toEqual([]);
  type("a :smi");
  expect(options()).toEqual([]);
});

test("the picker leads with what was used last, in at most two rows", async () => {
  await start();
  await press(opener());
  expect(within(picker()).queryByRole("button", { name: "Recently used" })).toBeNull();
  await press(within(picker()).getByRole("button", { name: "party popper" }));

  await press(opener());
  expect(within(picker()).getAllByRole("heading").map((h) => h.textContent)).toEqual([
    "Recently used",
    ...GROUPS.map((g) => g.title),
  ]);
  expect(cells()[0].textContent).toBe("🎉");
  const tab = within(picker()).getByRole("button", { name: "Recently used" });
  expect(tab.getAttribute("aria-pressed")).toBe("true");
  // Down from the recent row lands on the first category.
  await act(async () => fireEvent.keyDown(search(), { key: "ArrowDown" }));
  await act(async () => fireEvent.keyDown(cells()[0], { key: "ArrowDown" }));
  expect(document.activeElement).toBe(cells()[1]);
});

test("reacting counts as using an emoji, and taking a reaction back does not", async () => {
  await start();
  await press(screen.getAllByRole("button", { name: "React" })[0]);
  await press(screen.getByRole("button", { name: "😮" }));
  expect(recentEmoji().map((m) => m.emoji.char)).toEqual(["😮"]);
});

test("Escape or a press outside closes the reaction picker, and a press inside does not", async () => {
  await start();
  const choice = () => screen.queryByRole("button", { name: "😮" });
  await press(screen.getAllByRole("button", { name: "React" })[0]);
  fireEvent.pointerDown(choice());
  expect(choice()).not.toBeNull();
  fireEvent.pointerDown(document.body);
  expect(choice()).toBeNull();

  await press(screen.getAllByRole("button", { name: "React" })[0]);
  // Prevented, so that the same press doesn't do anything else.
  expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(false);
  expect(choice()).toBeNull();
  expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
  expect(recentEmoji()).toEqual([]);
});

const react = () => press(screen.getAllByRole("button", { name: "React" })[0]);
const plus = () => screen.getByRole("button", { name: "More emoji" });

test("the plus after the quick reactions reacts with any emoji", async () => {
  const sendEvent = vi.fn(async () => {});
  render(<Main client={{ ...client, sendEvent }} />);
  await act(async () => {});
  await react();
  expect(plus().previousElementSibling.textContent).toBe("🎉");
  await press(plus());
  expect(document.activeElement).toBe(search());
  fireEvent.change(search(), { target: { value: "rocket" } });
  await press(cells()[0]);
  expect(sendEvent.mock.calls.map(([, , content]) => content["m.relates_to"].key)).toEqual(["🚀"]);
  expect(picker()).toBeNull();
  expect(screen.queryByRole("button", { name: "😮" })).toBeNull();
  expect(recentEmoji().map((m) => m.emoji.char)).toEqual(["🚀"]);
});

test("the picker over the quick reactions closes back to them on Escape, and with them otherwise", async () => {
  await start();
  const quick = () => screen.queryByRole("button", { name: "😮" });
  await react();
  await press(plus());
  await act(async () => fireEvent.keyDown(search(), { key: "Escape" }));
  expect(picker()).toBeNull();
  expect(document.activeElement).toBe(plus());
  await act(async () => fireEvent.keyDown(plus(), { key: "Escape" }));
  expect(quick()).toBeNull();

  // The plus toggles it, and a press on a quick one leaves that to be picked.
  await react();
  await press(plus());
  await press(plus());
  expect(picker()).toBeNull();
  await press(plus());
  await act(async () => fireEvent.pointerDown(quick()));
  expect(quick()).not.toBeNull();

  await act(async () => fireEvent.pointerDown(document.body));
  expect(picker()).toBeNull();
  expect(quick()).toBeNull();

  // Scrolling its own list leaves it open, and scrolling the chat closes it.
  await react();
  await press(plus());
  await act(async () => fireEvent.wheel(cells()[0]));
  expect(picker()).not.toBeNull();
  await act(async () => fireEvent.wheel(document.body));
  expect(picker()).toBeNull();
  expect(quick()).toBeNull();
});

test("a message deleted while its picker is open takes the picker with it", async () => {
  const room = client.getRoom("!Alice Example");
  let deleted = false;
  const event = { ...room.getLiveTimeline().getEvents()[0], isRedacted: () => deleted };
  const message = () => <Message client={client} room={room} event={event} onReply={() => {}} />;
  const { rerender } = render(message());
  await react();
  await press(plus());
  deleted = true;
  // Twice: the row it was anchored to goes on the first.
  await act(async () => rerender(message()));
  await act(async () => rerender(message()));
  expect(picker()).toBeNull();
});

test("the right-click menu's plus opens the same picker", async () => {
  await start();
  fireEvent.contextMenu(document.querySelector(".message"));
  await press(within(screen.getByRole("menu")).getByRole("menuitem", { name: "More emoji" }));
  expect(screen.queryByRole("menu")).toBeNull();
  expect(picker()).not.toBeNull();
  expect(document.activeElement).toBe(search());
});

test("a reaction shows its count only when there is more than one", async () => {
  await start();
  const chips = [...document.querySelectorAll(".reactions button")];
  expect(chips.map((chip) => chip.textContent)).toEqual(["🎉", "👍 2", "💯"]);
});

/** Opens the preview's first chat with these `[key, sender]` reactions on its first message. */
async function reacted(...list) {
  const room = client.getRoom("!Alice Example");
  const first = room.getLiveTimeline().getEvents()[0].getId();
  const relations = list.map(([key, sender], i) => ({
    getContent: () => ({ "m.relates_to": { key } }),
    getSender: () => sender,
    getId: () => `$r${i}`,
    isRedacted: () => false,
  }));
  vi.spyOn(room.relations, "getChildEventsForEvent").mockImplementation((id) =>
    id === first ? { getRelations: () => relations } : undefined,
  );
  const sendEvent = vi.fn(async () => {});
  const redactEvent = vi.fn(async () => {});
  render(<Main client={{ ...client, sendEvent, redactEvent }} />);
  await act(async () => {});
  const chips = () => [...document.querySelectorAll(".reactions button")];
  const sentKeys = () => sendEvent.mock.calls.map(([, , content]) => content["m.relates_to"].key);
  return { chips, sentKeys, redactEvent };
}

test("an emoji with and without its invisible selector is one reaction", async () => {
  const thumb = "👍\uFE0F";
  const { chips, sentKeys } = await reacted([thumb, "@a:test"], ["👍", "@b:test"], ["❤", "@a:test"], ["lol", "@a:test"]);
  expect(chips().map((chip) => chip.textContent)).toEqual(["👍 2", "❤️", "lol"]);
  expect(chips().map((chip) => chip.disabled)).toEqual([false, false, true]);
  // Joining sends the form that was received, from the chip or from the picker.
  await press(chips()[0]);
  await press(screen.getAllByRole("button", { name: "React" })[0]);
  await press(screen.getByRole("button", { name: "👍" }));
  expect(sentKeys()).toEqual([thumb, thumb]);
});

test("any built-in emoji already there can be joined, without what's hidden in it", async () => {
  const padded = "🚀\uFE0F\uFE0F\uFE0F";
  const { chips, sentKeys } = await reacted(["💯", "@a:test"], [padded, "@a:test"]);
  expect(chips().map((chip) => chip.textContent)).toEqual(["💯", "🚀"]);
  await press(chips()[0]);
  await press(chips()[1]);
  expect(sentKeys()).toEqual(["💯", "🚀"]);
});

test("taking a reaction back removes both forms of yours", async () => {
  const { chips, sentKeys, redactEvent } = await reacted(["👍", "@me:test"], ["👍\uFE0F", "@me:test"]);
  expect(chips().map((chip) => chip.textContent)).toEqual(["👍"]);
  await press(chips()[0]);
  expect(redactEvent.mock.calls.map(([, id]) => id)).toEqual(["$r0", "$r1"]);
  expect(sentKeys()).toEqual([]);
});

const picker = () => screen.queryByRole("dialog", { name: "Emoji" });
const opener = () => screen.getByRole("button", { name: "Emoji" });
const search = () => screen.getByRole("searchbox", { name: "Search emoji" });
const cells = () => [...picker().querySelectorAll("[data-cell]")];

test("the picker sits before the paperclip and puts the emoji where the cursor was", async () => {
  const sent = await start();
  const row = opener().parentElement;
  expect(opener().nextElementSibling).toBe(row.querySelector(".attach"));

  type("ab", 1);
  await press(opener());
  expect(document.activeElement).toBe(search());
  expect(within(picker()).getAllByRole("heading").map((h) => h.textContent)).toEqual(GROUPS.map((g) => g.title));
  await press(within(picker()).getByRole("button", { name: "party popper" }));
  expect(picker()).toBeNull();
  expect(box().value).toBe("a🎉b");
  expect(document.activeElement).toBe(box());
  await key("Enter");
  expect(sent()).toEqual(["a🎉b"]);
});

test("the picker searches, moves with the keyboard, and closes", async () => {
  await start();
  await press(opener());
  fireEvent.change(search(), { target: { value: "zzzzzz" } });
  screen.getByText("No emoji found");
  fireEvent.change(search(), { target: { value: "tada" } });
  expect(cells()[0].textContent).toBe("🎉");
  await act(async () => fireEvent.keyDown(search(), { key: "Enter" }));
  expect(box().value).toBe("🎉");
  expect(picker()).toBeNull();

  localStorage.clear(); // Without a recently used section, to count cells from the first category.
  await press(opener());
  await act(async () => fireEvent.keyDown(search(), { key: "ArrowDown" }));
  expect(document.activeElement).toBe(cells()[0]);
  await act(async () => fireEvent.keyDown(cells()[0], { key: "ArrowRight" }));
  expect(document.activeElement).toBe(cells()[1]);
  await act(async () => fireEvent.keyDown(cells()[1], { key: "ArrowUp" }));
  expect(document.activeElement).toBe(search());
  await act(async () => fireEvent.keyDown(search(), { key: "Escape" }));
  expect(picker()).toBeNull();
  expect(document.activeElement).toBe(box());

  // A press on a tab leaves the cursor in the search box, and typing there goes back to it.
  await press(opener());
  const tab = within(picker()).getByRole("button", { name: "Flags" });
  expect(fireEvent.mouseDown(tab)).toBe(false);
  act(() => tab.focus());
  fireEvent.keyDown(tab, { key: "a" });
  expect(document.activeElement).toBe(search());
  await act(async () => fireEvent.keyDown(search(), { key: "Escape" }));

  // The button toggles it, and a press elsewhere closes it.
  await press(opener());
  await press(opener());
  expect(picker()).toBeNull();
  await press(opener());
  await act(async () => fireEvent.pointerDown(document.body));
  expect(picker()).toBeNull();
});
