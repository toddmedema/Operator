// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { isFlagged, markKnown, NEW_CONTACT } from "../src/contacts";
import { dropOldStorage, moveOldStorage } from "../src/oldStorage";
import { SNOOZED, snoozedIn, snoozeMessage } from "../src/reminders";

// The app was called The Matrix until it became Operator. These are the names it saved under then.
const OLD_NEW_CONTACT = "com.thematrix.new_contact";
const OLD_SNOOZED = "com.thematrix.snoozed_messages";

function chat(data) {
  const room = {
    roomId: "!" + Math.random(),
    getAccountData: (type) => (type in data ? { getContent: () => data[type] } : undefined),
  };
  const client = { setRoomAccountData: vi.fn(async (_, type, content) => void (data[type] = content)) };
  return { room, client };
}

test("a snooze saved under the old name still counts, and goes along with the next one saved", async () => {
  const data = { [OLD_SNOOZED]: { $old: { until: 2e12 } } };
  const { room, client } = chat(data);
  expect(snoozedIn(room)).toEqual({ $old: { until: 2e12 } });

  await snoozeMessage(client, room, "$new", 3e12);

  expect(client.setRoomAccountData).toHaveBeenCalledOnce();
  expect(data[SNOOZED]).toEqual({ $old: { until: 2e12 }, $new: { until: 3e12 } });
});

test("once nothing is snoozed under the new name, the old snoozes stay gone", () => {
  const { room } = chat({ [OLD_SNOOZED]: { $old: { until: 2e12 } }, [SNOOZED]: {} });
  expect(snoozedIn(room)).toEqual({});
});

test("a chat marked New under the old name still is, until marked known under the new one", async () => {
  const data = { [OLD_NEW_CONTACT]: { new: true, inviter: "@bob:test", since: 5 } };
  const { room, client } = chat(data);
  expect(isFlagged(room)).toBe(true);

  await markKnown(client, room);

  expect(data[NEW_CONTACT]).toEqual({ new: false, inviter: "@bob:test", since: 5 });
  expect(isFlagged(room)).toBe(false);
});

test("reading what's under the old name writes nothing", () => {
  const { room, client } = chat({ [OLD_NEW_CONTACT]: { new: true }, [OLD_SNOOZED]: { $old: { until: 1 } } });
  isFlagged(room);
  snoozedIn(room);
  expect(client.setRoomAccountData).not.toHaveBeenCalled();
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

// jsdom has no IndexedDB. This one holds no databases; copying real ones is checked in a browser.
function noDatabases() {
  const open = () => {
    const request = { transaction: { abort() {} }, error: { name: "AbortError" } };
    queueMicrotask(() => request.onerror({ preventDefault() {} }));
    return request;
  };
  vi.stubGlobal("indexedDB", { open, deleteDatabase: vi.fn() });
}

test("settings saved in the browser under the old names are copied once, then dropped", async () => {
  noDatabases();
  localStorage.setItem("tm-settings", "before");
  sessionStorage.setItem("tm-list-search", "noon");
  localStorage.setItem("unrelated", "kept");

  await moveOldStorage();
  expect(localStorage.getItem("op-settings")).toBe("before");
  expect(sessionStorage.getItem("op-list-search")).toBe("noon");
  expect(localStorage.getItem("tm-settings")).toBe("before");

  // Changed since, so a later load mustn't bring the old value back.
  localStorage.setItem("op-settings", "after");
  await moveOldStorage();
  expect(localStorage.getItem("op-settings")).toBe("after");

  await dropOldStorage();
  expect(localStorage.getItem("tm-settings")).toBeNull();
  expect(sessionStorage.getItem("tm-list-search")).toBeNull();
  expect(localStorage.getItem("op-settings")).toBe("after");
  expect(localStorage.getItem("unrelated")).toBe("kept");
});
