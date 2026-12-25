// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, act } from "@testing-library/react";
import { EventEmitter } from "node:events";
import { CryptoEvent, EventShieldColour, EventShieldReason } from "matrix-js-sdk/lib/crypto-api";
import { Shield, Message } from "../src/ui/Message";
import { sendFile } from "../src/media";
import { completeSso } from "../src/login";
import { Login } from "../src/ui/Login";
import { Verification } from "../src/ui/Verification";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const client = (declared, enabled) => ({
  getRoom: () => ({ roomId: "!id", hasEncryptionStateEvent: () => declared }),
  getCrypto: () => ({ isEncryptionEnabledInRoom: async () => enabled }),
  uploadContent: vi.fn(async () => ({ content_uri: "mxc://test/file" })),
  sendMessage: vi.fn(),
});

test("no upload when encryption is declared but unavailable", async () => {
  const c = client(true, false);
  await expect(sendFile(c, "!id", new File([], "private"))).rejects.toThrow(/encryption/);
  expect(c.uploadContent).not.toHaveBeenCalled();
  c.getCrypto = () => undefined;
  await expect(sendFile(c, "!id", new File([], "private"))).rejects.toThrow();
  expect(c.uploadContent).not.toHaveBeenCalled();
});

test("plaintext room uploads still work", async () => {
  const c = client(false, false);
  const file = new File([], "plain");
  await sendFile(c, "!id", file);
  expect(c.uploadContent).toHaveBeenCalledWith(file);
});

test("edits have their own shield, refreshed after trust changes", async () => {
  const edit = { isEncrypted: () => true, isRedacted: () => false, getType: () => "m.room.message" };
  const original = { getRoomId: () => "!id", replacingEvent: () => edit };
  const check = vi.fn().mockResolvedValue({
    shieldColour: EventShieldColour.RED,
    shieldReason: EventShieldReason.VERIFICATION_VIOLATION,
  });
  const c = Object.assign(new EventEmitter(), client(true, true), {
    getCrypto: () => ({ getEncryptionInfoForEvent: check }),
  });
  const view = render(<Shield client={c} event={original} />);
  await screen.findByTitle(/identity has changed/);
  expect(check).toHaveBeenCalledWith(edit);
  check.mockResolvedValue({ shieldColour: EventShieldColour.RED, shieldReason: EventShieldReason.MISMATCHED_SENDER });
  act(() => {
    c.emit(CryptoEvent.DevicesUpdated);
  });
  await screen.findByTitle(/does not match/);
  view.rerender(
    <Shield client={c} event={{ ...original, replacingEvent: () => ({ ...edit, isEncrypted: () => false }) }} />,
  );
  screen.getByTitle("Sent without encryption");
});

test("grey shields are hidden", async () => {
  const event = { getRoomId: () => "!id", replacingEvent: () => null, isEncrypted: () => true, isRedacted: () => false, getType: () => "m.room.message" };
  const check = vi.fn().mockResolvedValue({
    shieldColour: EventShieldColour.GREY,
    shieldReason: EventShieldReason.AUTHENTICITY_NOT_GUARANTEED,
  });
  const c = Object.assign(new EventEmitter(), client(true, true), {
    getCrypto: () => ({ getEncryptionInfoForEvent: check }),
  });
  const view = render(<Shield client={c} event={event} />);
  await act(async () => {});
  expect(check).toHaveBeenCalled();
  expect(view.container.innerHTML).toBe("");
});

test("malformed reactions and media fields do not break rendering", async () => {
  const event = {
    getContent: () => ({ msgtype: "m.image", url: {}, filename: {}, body: {}, info: { size: 10 } }),
    getType: () => "m.room.message",
    isDecryptionFailure: () => false,
    getSender: () => "@a:test",
    getWireContent: () => ({}),
    getId: () => "$a",
    getTxnId: () => undefined,
    getRoomId: () => "!id",
    replacingEvent: () => null,
    replacingEventId: () => null,
    isEncrypted: () => false,
    isRedacted: () => false,
  };
  const reaction = { getContent: () => ({ "m.relates_to": { key: {} } }), isRedacted: () => false };
  const room = { relations: { getChildEventsForEvent: () => ({ getRelations: () => [reaction] }) } };
  const c = Object.assign(new EventEmitter(), client(false, false), { getSafeUserId: () => "@b:test" });
  render(<Message client={c} room={room} event={event} grouped />);
  await screen.findByText(/Invalid media/);
});

test("rejects abandoned, expired, mismatched and repeated SSO callbacks", async () => {
  for (const [state, expires] of [
    ["other", Date.now() + 5000],
    ["ok", 1],
  ]) {
    sessionStorage.setItem("op-sso-homeserver", JSON.stringify({ baseUrl: "https://example.org", state, expires }));
    history.replaceState(null, "", "/?state=ok&loginToken=secret");
    expect(await completeSso()).toBeNull();
    expect(location.search).toBe("");
    expect(sessionStorage.length).toBe(0);
    history.replaceState(null, "", "/?state=ok&loginToken=secret");
    expect(await completeSso()).toBeNull();
  }
});

test("changing server discards credentials", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ flows: [{ type: "m.login.password" }] })),
  );
  render(<Login onSession={vi.fn()} />);
  for (const host of ["localhost:8008", "localhost:8009"]) {
    fireEvent.change(screen.getByLabelText(/Homeserver/), { target: { value: host } });
    fireEvent.click(screen.getByText("Continue"));
    const password = await screen.findByLabelText("Password");
    expect(password.value).toBe("");
    fireEvent.change(password, { target: { value: "sensitive" } });
    fireEvent.click(screen.getByText("change"));
  }
});

test("cancelling recovery clears the key", async () => {
  const c = Object.assign(new EventEmitter(), {
    getSafeUserId: () => "me",
    getDeviceId: () => "d",
    getCrypto: () => ({ getDeviceVerificationStatus: async () => null }),
  });
  const { container } = render(<Verification client={c} />);
  fireEvent.click(await screen.findByText("Use recovery key"));
  fireEvent.change(container.querySelector("input"), { target: { value: "sensitive" } });
  fireEvent.click(screen.getByText("Cancel"));
  fireEvent.click(screen.getByText("Use recovery key"));
  expect(container.querySelector("input").value).toBe("");
});

test("identity checks include members beyond the first 200", async () => {
  const { RoomView } = await import("../src/ui/RoomView");
  const room = {
    roomId: "!test",
    hasEncryptionStateEvent: () => true,
    getJoinedMemberCount: () => 201,
    getEncryptionTargetMembers: async () => Array.from({ length: 201 }, (_, i) => ({ userId: "@user" + i })),
    getLiveTimeline: () => ({ getEvents: () => [], getPaginationToken: () => null, getState: () => undefined }),
    getMxcAvatarUrl: () => null,
    getAvatarFallbackMember: () => null,
    loadMembersIfNeeded: async () => {},
    getAccountData: () => null,
    getMembers: () => [],
    getMember: () => null,
  };
  const c = Object.assign(new EventEmitter(), {
    isUserIgnored: () => false,
    scrollback: async () => {},
    getSafeUserId: () => "@me:test",
    getCrypto: () => ({
      isEncryptionEnabledInRoom: async () => true,
      getUserVerificationStatus: async (userId) => ({ needsUserApproval: userId === "@user200" }),
    }),
  });
  render(<RoomView client={c} chat={{ room, name: "test", newDevices: [] }} version={1} />);
  await screen.findByText("@user200", {selector: ".banner strong"});
});

test("recipients sit behind the info button, but the blocked-member warning does not", async () => {
  const { RoomView } = await import("../src/ui/RoomView");
  const room = {
    roomId: "!test",
    hasEncryptionStateEvent: () => true,
    getJoinedMemberCount: () => 2,
    getEncryptionTargetMembers: async () => [{ userId: "@me:test" }, { userId: "@them:test", membership: "invite" }],
    getLiveTimeline: () => ({ getEvents: () => [], getPaginationToken: () => null, getState: () => undefined }),
    getMxcAvatarUrl: () => null,
    getAvatarFallbackMember: () => null,
    loadMembersIfNeeded: async () => {},
    getAccountData: () => null,
    getMembers: () => [],
    getMember: () => null,
  };
  const c = Object.assign(new EventEmitter(), {
    isUserIgnored: (userId) => userId === "@them:test",
    scrollback: async () => {},
    getSafeUserId: () => "@me:test",
    getCrypto: () => ({
      isEncryptionEnabledInRoom: async () => true,
      getUserVerificationStatus: async () => ({ needsUserApproval: false }),
    }),
  });
  render(<RoomView client={c} chat={{ room, name: "test", newDevices: [] }} version={1} />);
  const button = await screen.findByRole("button", { name: "Eligible recipients" });
  screen.getByText(/Blocked members can\s+still read messages/);
  expect(screen.queryByText(/eligible recipients including you/)).toBeNull();
  fireEvent.click(button);
  screen.getByText("2 eligible recipients including you · 1 invited");
  screen.getByText("@them:test (invited) (blocked)");
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});
