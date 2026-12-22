import { afterEach, expect, test, vi } from "vitest";
import { AllDevicesIsolationMode, OnlySignedDevicesIsolationMode } from "matrix-js-sdk/lib/crypto-api";
import { installDeliveryPolicy } from "../src/recipients";
import { boundedSdkFetch } from "../src/media";
import { takeSsoCallback } from "../src/login";

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const confirm = vi.fn(() => true);
  vi.stubGlobal("window", { confirm });
  const delivered = [];
  const devices = new Map([
    ["signed", { getFingerprint: () => "s" }],
    ["other", { getFingerprint: () => "u" }],
  ]);
  const room = {
    roomId: "!a",
    getBlacklistUnverifiedDevices: () => null,
    getEncryptionTargetMembers: async () => [{ userId: "@a:test", membership: "join" }],
  };
  const approved = new Set();
  const crypto = {
    setDeviceIsolationMode(mode) {
      this.mode = mode;
    },
    async encryptEvent(event, room) {
      delivered.push([room.roomId, this.mode, this.globalBlacklistUnverifiedDevices]);
    },
    getUserDeviceInfo: async () => new Map([["@a:test", devices]]),
    getDeviceVerificationStatus: async (_, id) => ({
      signedByOwner: id === "signed",
      localVerified: approved.has(devices.get(id)?.getFingerprint()),
    }),
    setDeviceVerified: vi.fn(async (_, id) => approved.add(devices.get(id).getFingerprint())),
    getUserVerificationStatus: async () => ({ needsUserApproval: false }),
    forceDiscardSession: vi.fn(),
  };
  const client = { getCrypto: () => crypto, isUserIgnored: () => false, getSafeUserId: () => "@me:test" };
  installDeliveryPolicy(client);
  return { client, room, crypto, devices, confirm, delivered, send: () => crypto.encryptEvent({}, room) };
}

test("normal sends exclude extra unsigned devices and restore bridge reading", async () => {
  const { send, delivered, confirm, crypto } = setup();
  await send();
  expect(delivered).toEqual([["!a", expect.any(OnlySignedDevicesIsolationMode), true]]);
  expect(confirm).not.toHaveBeenCalled();
  expect(crypto.mode).toBeInstanceOf(AllDevicesIsolationMode);
  expect(crypto.globalBlacklistUnverifiedDevices).toBe(true);
});

test("bridge approval marks only checked devices locally and keeps the SDK blacklist enabled", async () => {
  const { devices, send, delivered, confirm, crypto } = setup();
  devices.delete("signed");
  confirm.mockReturnValueOnce(false);
  await expect(send()).rejects.toThrow(/not approved/);
  expect(crypto.setDeviceVerified).not.toHaveBeenCalled();
  await Promise.all([send(), send()]);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(crypto.setDeviceVerified).toHaveBeenCalledWith("@a:test", "other", true);
  expect(delivered[0]).toEqual(["!a", expect.any(AllDevicesIsolationMode), true]);
  devices.set("new", { getFingerprint: () => "other" });
  await send();
  expect(crypto.setDeviceVerified).toHaveBeenCalledTimes(1);
  expect(crypto.globalBlacklistUnverifiedDevices).toBe(true);
});

test("mixed rooms stay signed-only and never auto-trust the unsigned participant", async () => {
  const { room, send, delivered, crypto, devices } = setup();
  room.getEncryptionTargetMembers = async () => [{ userId: "@a:test" }, { userId: "@bridge:test" }];
  crypto.getUserDeviceInfo = async () =>
    new Map([
      ["@a:test", devices],
      ["@bridge:test", new Map([["other", devices.get("other")]])],
    ]);
  await send();
  expect(delivered[0][1]).toBeInstanceOf(OnlySignedDevicesIsolationMode);
  expect(crypto.setDeviceVerified).not.toHaveBeenCalled();
});

test("room membership changes during checks stop delivery", async () => {
  const { room, send, crypto, delivered } = setup();
  crypto.forceDiscardSession.mockImplementation(() => (room.getEncryptionTargetMembers = async () => []));
  await expect(send()).rejects.toThrow(/Recipients changed/);
  expect(delivered).toHaveLength(0);
});
test("changed identities and missing trust data fail closed", async () => {
  const { crypto, send, delivered } = setup();
  crypto.getUserVerificationStatus = async () => ({ needsUserApproval: true });
  await expect(send()).rejects.toThrow(/changed identity/);
  crypto.getUserVerificationStatus = async () => ({ needsUserApproval: false });
  crypto.getDeviceVerificationStatus = async () => null;
  await expect(send()).rejects.toThrow(/incomplete/);
  expect(delivered).toHaveLength(0);
});

test("blocked and invited targets require explicit confirmation", async () => {
  const { client, confirm, room, send, delivered } = setup();
  client.isUserIgnored = () => true;
  room.getEncryptionTargetMembers = async () => [{ userId: "@a:test", membership: "invite" }];
  confirm.mockReturnValue(false);
  await expect(send()).rejects.toThrow(/cancelled/);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("@a:test (blocked)"));
  client.isUserIgnored = () => false;
  await expect(send()).rejects.toThrow(/cancelled/);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("@a:test (invited)"));
  expect(delivered).toHaveLength(0);
});

test("SDK history bundles have bounded streaming downloads and sync stays untouched", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response("data", { headers: { "Content-Length": "90000000" } }))
    .mockResolvedValueOnce(new Response("ok"));
  vi.stubGlobal("fetch", fetch);
  await expect(boundedSdkFetch("https://test/_matrix/client/v1/media/download/test/abc")).rejects.toThrow(/limit/);
  expect(await (await boundedSdkFetch("https://test/_matrix/client/v3/sync")).text()).toBe("ok");
});
test("SSO callback is scrubbed before waiting on the tab lock", () => {
  const replaceState = vi.fn();
  vi.stubGlobal("window", { history: { replaceState }, location: { search: "?loginToken=one&state=two" } });
  vi.stubGlobal("sessionStorage", { getItem: () => null, removeItem: vi.fn() });
  takeSsoCallback();
  expect(replaceState).toHaveBeenCalledWith(null, "", "/");
});

test("storage failure cannot leave a callback token in the browser URL", () => {
  const replaceState = vi.fn();
  vi.stubGlobal("window", { history: { replaceState }, location: { search: "?loginToken=test" } });
  vi.stubGlobal("sessionStorage", {
    getItem: () => {
      throw Error("storage");
    },
  });
  expect(() => takeSsoCallback()).toThrow("storage");
  expect(replaceState).toHaveBeenCalledWith(null, "", "/");
});

test("a fingerprint change during approval aborts without trusting a replacement", async () => {
  const { devices, confirm, send, crypto } = setup();
  devices.delete("signed");
  confirm.mockImplementation(() => {
    devices.set("other", { getFingerprint: () => "replacement" });
    return true;
  });
  await expect(send()).rejects.toThrow(/Device changed/);
  expect(crypto.setDeviceVerified).not.toHaveBeenCalled();
});

test("device-less virtual users preserve trusted bridge delivery but missing lists fail closed", async () => {
  const { room, send, delivered, crypto, devices } = setup();
  devices.delete("signed");
  room.getEncryptionTargetMembers = async () => [{ userId: "@a:test" }, { userId: "@ghost:test" }];
  const lists = new Map([
    ["@a:test", devices],
    ["@ghost:test", new Map()],
  ]);
  crypto.getUserDeviceInfo = async () => lists;
  await send();
  expect(delivered[0]).toEqual(["!a", expect.any(AllDevicesIsolationMode), true]);
  lists.delete("@ghost:test");
  await expect(send()).rejects.toThrow(/Missing device list/);
  expect(delivered).toHaveLength(1);
});

test("revoking bridge trust rotates keys and prevents silent reapproval", async () => {
  const { revokeBridgeTrust } = await import("../src/recipients");
  const { client, room, send, crypto, confirm, devices } = setup();
  devices.delete("signed");
  let trusted = false;
  crypto.setDeviceVerified = vi.fn(async (_, id, value) => {
    trusted = value;
  });
  crypto.getDeviceVerificationStatus = async () => ({ localVerified: trusted });
  await send();
  await revokeBridgeTrust(client, room);
  expect(trusted).toBe(false);
  expect(crypto.forceDiscardSession).toHaveBeenCalledTimes(2);
  confirm.mockReturnValue(false);
  await expect(send()).rejects.toThrow(/not approved/);
});
