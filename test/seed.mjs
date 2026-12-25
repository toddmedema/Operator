// Fills a LOCAL test homeserver with fake data. Never point this at a real account.
//   node test/seed.mjs setup   then sign in to the app as tester
//   node test/seed.mjs live    sends new invites and messages
import { writeFileSync } from "node:fs";
import { createClient, ClientEvent } from "matrix-js-sdk";
import { logger } from "matrix-js-sdk/lib/logger.js";

logger.disableAll?.();
console.debug = console.info = console.log = () => {};
const out = (...a) => process.stdout.write(a.join(" ") + "\n");

const baseUrl = "http://localhost:8008";
const PASSWORD = "local-test-only-Pw1!";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let recoveryKey;

async function session(username) {
  const anon = createClient({ baseUrl });
  await anon.registerRequest({ username, password: PASSWORD, auth: { type: "m.login.dummy" }, inhibit_login: true }).catch(() => {});
  const res = await anon.loginRequest({ type: "m.login.password", identifier: { type: "m.id.user", user: username }, password: PASSWORD });
  const client = createClient({
    baseUrl, userId: res.user_id, deviceId: res.device_id, accessToken: res.access_token,
    cryptoCallbacks: { getSecretStorageKey: async ({ keys }) => [Object.keys(keys)[0], recoveryKey.privateKey] },
  });
  await client.initRustCrypto({ useIndexedDB: false });
  await client.startClient();
  await new Promise((r) => client.on(ClientEvent.Sync, (s) => s === "PREPARED" && r()));
  return client;
}

const encryption = { type: "m.room.encryption", state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" } };
const bridge = (name, id = name.toLowerCase()) => ({ type: "m.bridge", state_key: "test", content: { protocol: { id, displayname: name } } });
const text = (body) => ({ msgtype: "m.text", body });

async function room(from, to, opts) {
  const { room_id } = await from.createRoom({ invite: [to], preset: "trusted_private_chat", ...opts });
  await sleep(800);
  return room_id;
}

const mode = process.argv[2];
const friend = await session("friend");

if (mode === "setup") {
  await friend.setDisplayName("Alice Example");
  const tester = await session("tester");
  const crypto = tester.getCrypto();
  await crypto.bootstrapCrossSigning({ authUploadDeviceSigningKeys: (make) => make(null) });
  recoveryKey = await crypto.createRecoveryKeyFromPassphrase();
  await crypto.bootstrapSecretStorage({ createSecretStorageKey: async () => recoveryKey, setupNewSecretStorage: true, setupNewKeyBackup: true });
  writeFileSync(new URL("./.recovery-key", import.meta.url), recoveryKey.encodedPrivateKey);
  const me = tester.getUserId();

  const join = async (id) => { await tester.joinRoom(id); await sleep(800); };
  const secret = await room(friend, me, { name: "Encrypted history", initial_state: [encryption] });
  await join(secret);
  await friend.sendMessage(secret, text("This was sent encrypted before the web app signed in"));
  const gv = await room(friend, me, { name: "Mom (+1 555 0100)", initial_state: [bridge("Google Voice", "gvoice")] });
  await join(gv);
  await friend.sendMessage(gv, text("Call me when you can"));
  await friend.createRoom({ invite: [me], name: "My Space", creation_content: { type: "m.space" } });
  await friend.createRoom({ invite: [me], is_direct: true, preset: "trusted_private_chat" });
  const group = await room(friend, me, { name: "Weekend plans", initial_state: [bridge("WhatsApp")] });
  for (let i = 1; i <= 50; i++) await friend.sendMessage(group, text(`Plan number ${i}`));
  await friend.sendMessage(group, {
    ...text("bold and a link"), format: "org.matrix.custom.html",
    formatted_body: '<b>bold</b> <a href="https://example.com">a link</a> <img src="https://example.com/track.gif" onerror="window.pwned=1"><script>window.pwned=1</script><form action="x"><input></form><p style="position:fixed">styled</p>',
  });
  await sleep(8000); // let the key backup upload
} else {
  const me = "@tester:localhost";
  const fresh = await room(friend, me, { name: "Brand new invite", initial_state: [encryption] });
  await sleep(3000); // give the app time to join, if it accepts invites automatically
  await friend.sendMessage(fresh, text("Hello from a room you were just invited to"));
  const { content_uri } = await friend.uploadContent(
    new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC", "base64")], { type: "image/png" }),
    { type: "image/png" });
  const sent = await friend.sendMessage(fresh, { msgtype: "m.image", body: "red.png", url: content_uri, info: { mimetype: "image/png" } });
  await friend.sendEvent(fresh, "m.reaction", { "m.relates_to": { rel_type: "m.annotation", event_id: sent.event_id, key: "🎉" } });
  const a = await friend.sendMessage(fresh, text("typo mesage"));
  await friend.sendMessage(fresh, { ...text("* typo message, fixed"), "m.new_content": text("typo message, fixed"), "m.relates_to": { rel_type: "m.replace", event_id: a.event_id } });
  await sleep(3000);
}
out("done", mode);
process.exit(0);
