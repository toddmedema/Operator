import { expect, test, vi } from "vitest";
import { isFlagged, markKnown, NEW_CONTACT } from "../src/contacts";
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
