// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EventEmitter } from "node:events";
import { ClientEvent, RoomEvent } from "matrix-js-sdk";
import { NEW_CONTACT } from "../src/contacts";
import { pendingInvites } from "../src/invites";
import { autoAccept, failedInvites } from "../src/matrix";
import { changeSettings, settings } from "../src/settings";
import { Invites } from "../src/ui/Invites";
import { Main } from "../src/ui/Main";
import { client as preview, invitation } from "./preview/Preview";

// jsdom has no modal dialogs.
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

const stops = [];
afterEach(() => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
  delete HTMLDialogElement.prototype.showModal;
  delete HTMLDialogElement.prototype.close;
  failedInvites.clear();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

const ME = "@me:test";
const FRIEND = "@friend:test";
const EVIL = "@evil:test";

const invite = (roomId, inviter = FRIEND, { space = false, ts = 0 } = {}) => ({
  roomId,
  name: `Room ${roomId}`,
  getMyMembership: () => "invite",
  isSpaceRoom: () => space,
  getMember: () => ({ events: { member: { getSender: () => inviter, getTs: () => ts } } }),
  getMxcAvatarUrl: () => "mxc://test/unwanted",
  // What blocking asks of a room.
  getLiveTimeline: () => ({ getState: () => undefined }),
});

function fakeClient(rooms, ignored = []) {
  return Object.assign(new EventEmitter(), {
    getSafeUserId: () => ME,
    getRooms: () => rooms,
    getVisibleRooms: () => rooms,
    getIgnoredUsers: () => ignored,
    isUserIgnored: (id) => ignored.includes(id),
    setIgnoredUsers: vi.fn(async () => {}),
    joinRoom: vi.fn(async () => {}),
    leave: vi.fn(async () => {}),
    forget: vi.fn(async () => {}),
    setRoomAccountData: vi.fn(async () => {}),
  });
}

/** Following the server's invites, as the app does once signed in. */
function following(client) {
  stops.push(autoAccept(client));
  client.emit(ClientEvent.Sync, "PREPARED");
}

const settle = () => new Promise((resolve) => setTimeout(resolve));

test("both settings start off, and anything unreadable counts as off", () => {
  expect(settings()).toEqual({ autoJoin: false, autoTrust: false });
  for (const saved of ["{", "null", '"yes"', '{"autoJoin":"true","autoTrust":1}']) {
    localStorage.setItem("op-settings", saved);
    expect(settings()).toEqual({ autoJoin: false, autoTrust: false });
  }
  changeSettings({ autoTrust: true });
  expect(settings()).toEqual({ autoJoin: false, autoTrust: true });
});

test("invites are left alone until you switch accepting on, and again once you switch it off", async () => {
  const rooms = [invite("!a"), invite("!b", EVIL)];
  const client = fakeClient(rooms, [EVIL]);
  following(client);
  client.emit(RoomEvent.MyMembership, rooms[0]);
  await settle();
  expect(client.joinRoom).not.toHaveBeenCalled();
  expect(client.leave).not.toHaveBeenCalled();

  // Switching it on answers the ones already waiting.
  changeSettings({ autoJoin: true });
  await vi.waitFor(() => expect(client.leave).toHaveBeenCalledWith("!b"));
  expect(client.joinRoom.mock.calls).toEqual([["!a", { acceptSharedHistory: true }]]);

  changeSettings({ autoJoin: false });
  client.emit(RoomEvent.MyMembership, invite("!c"));
  await settle();
  expect(client.joinRoom).toHaveBeenCalledTimes(1);
});

test("an invite that failed to join is yours to answer once accepting is switched off", async () => {
  changeSettings({ autoJoin: true });
  const client = fakeClient([invite("!a")]);
  client.joinRoom.mockRejectedValue(new Error("Nobody left in the room"));
  following(client);
  await vi.waitFor(() => expect(failedInvites.get("!a")).toBe("Nobody left in the room"));
  expect(pendingInvites(client)).toEqual([]);

  changeSettings({ autoJoin: false });
  expect(failedInvites.size).toBe(0);
  expect(pendingInvites(client).map((i) => i.id)).toEqual(["!a"]);
});

test("waiting invites are newest first, without spaces or people you have blocked", () => {
  const client = fakeClient(
    [invite("!old", FRIEND, { ts: 1 }), invite("!space", FRIEND, { space: true }), invite("!evil", EVIL), invite("!new", FRIEND, { ts: 2 })],
    [EVIL],
  );
  expect(pendingInvites(client).map((i) => [i.id, i.inviter])).toEqual([
    ["!new", FRIEND],
    ["!old", FRIEND],
  ]);
});

const openInvites = (client) => {
  render(<Invites client={client} invites={pendingInvites(client)} />);
  fireEvent.click(screen.getByRole("button", { name: /1 invite/ }));
};

test("accepting an invite joins and marks a new contact, without loading a picture first", async () => {
  const client = fakeClient([invite("!a")]);
  openInvites(client);
  screen.getByText(`Invited by ${FRIEND}`);
  expect(document.querySelector("dialog img")).toBeNull();
  expect(client.joinRoom).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Accept Room !a" })));
  expect(client.joinRoom).toHaveBeenCalledWith("!a", { acceptSharedHistory: true });
  await waitFor(() =>
    expect(client.setRoomAccountData).toHaveBeenCalledWith(
      "!a",
      NEW_CONTACT,
      expect.objectContaining({ new: true, inviter: FRIEND }),
    ),
  );
});

test("an invite can be declined, and says why if that fails", async () => {
  const client = fakeClient([invite("!a")]);
  client.leave.mockRejectedValueOnce(new Error("offline"));
  openInvites(client);
  const decline = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Decline Room !a" })));
  await decline();
  expect(screen.getByRole("alert").textContent).toBe("offline");
  await decline();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(client.leave).toHaveBeenCalledTimes(2);
  expect(client.joinRoom).not.toHaveBeenCalled();
});

test("blocking from an invite asks first", async () => {
  const client = fakeClient([invite("!a")]);
  openInvites(client);
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  const block = () => act(async () => fireEvent.click(screen.getByRole("button", { name: `Block ${FRIEND}` })));
  await block();
  expect(client.setIgnoredUsers).not.toHaveBeenCalled();
  await block();
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(client.setIgnoredUsers).toHaveBeenCalledWith([FRIEND]);
  expect(client.leave).toHaveBeenCalledWith("!a");
});

test("the list's foot counts waiting invites, and the gear beside Sign out switches accepting on", async () => {
  vi.useFakeTimers();
  // jsdom has no canvas; the preview draws its pictures with one.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,");
  const rooms = [...preview.getVisibleRooms(), invitation("Gus Example", "@gus:test")];
  render(<Main client={{ ...preview, getVisibleRooms: () => rooms }} />);
  await act(() => vi.advanceTimersByTimeAsync(200));

  screen.getByRole("button", { name: /1 invite/ });
  const withInvite = Number(/^\((\d+)\)/.exec(document.title)[1]);

  const gear = screen.getByRole("button", { name: "Settings" });
  expect(gear.nextElementSibling.textContent).toBe("Sign out");
  fireEvent.click(gear);
  const join = screen.getByRole("checkbox", { name: "Accept invites automatically" });
  const trust = screen.getByRole("checkbox", { name: "Trust new devices when I reply" });
  expect([join.checked, trust.checked]).toEqual([false, false]);

  fireEvent.click(join);
  expect(join.checked).toBe(true);
  expect(settings()).toEqual({ autoJoin: true, autoTrust: false });
  expect(screen.queryByRole("button", { name: /1 invite/ })).toBeNull();
  expect(Number(/^\((\d+)\)/.exec(document.title)?.[1] ?? 0)).toBe(withInvite - 1);

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("checkbox")).toBeNull();
  vi.useRealTimers();
});
