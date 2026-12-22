// Stands in for the other side during manual tests against the LOCAL homeserver.
// Prints what "friend" can decrypt, and acts as an already verified Element
// session for "tester" that accepts emoji verification. Run seed.mjs setup first.
import { readFileSync } from "node:fs";
import { createClient, ClientEvent, RoomEvent, MatrixEventEvent } from "matrix-js-sdk";
import { CryptoEvent, VerificationPhase, VerifierEvent, decodeRecoveryKey } from "matrix-js-sdk/lib/crypto-api/index.js";

console.debug = console.info = console.log = console.warn = () => {};
const out = (...a) => process.stdout.write(a.join(" ") + "\n");
const baseUrl = "http://localhost:8008";
const PASSWORD = "local-test-only-Pw1!";
const privateKey = decodeRecoveryKey(readFileSync(new URL("./.recovery-key", import.meta.url), "utf8").trim());

async function session(username) {
  const res = await createClient({ baseUrl }).loginRequest({
    type: "m.login.password", identifier: { type: "m.id.user", user: username }, password: PASSWORD,
  });
  const client = createClient({
    baseUrl, userId: res.user_id, deviceId: res.device_id, accessToken: res.access_token,
    cryptoCallbacks: { getSecretStorageKey: async ({ keys }) => [Object.keys(keys)[0], privateKey] },
    verificationMethods: ["m.sas.v1"],
  });
  await client.initRustCrypto({ useIndexedDB: false });
  await client.startClient();
  await new Promise((r) => client.on(ClientEvent.Sync, (s) => s === "PREPARED" && r()));
  return client;
}

const friend = await session("friend");
const tester = await session("tester");
await tester.getCrypto().userHasCrossSigningKeys(undefined, true); // fetch the public identity first
await tester.getCrypto().bootstrapCrossSigning({});
await tester.getCrypto().loadSessionBackupPrivateKeyFromSecretStorage();

const report = async (event) => {
  if (event.getSender() !== "@tester:localhost" || event.getType() !== "m.room.message") return;
  if (Date.now() - event.getTs() > 60_000) return;
  const c = event.getContent();
  out("friend got:", event.isEncrypted() ? "[encrypted]" : "[plain]", c.msgtype, c.body, c.file ? "(encrypted file)" : "");
};
friend.on(RoomEvent.Timeline, (e) => void report(e));
friend.on(MatrixEventEvent.Decrypted, (e) => void report(e));

tester.on(CryptoEvent.VerificationRequestReceived, async (request) => {
  out("verification requested");
  await request.accept();
  let attached = false;
  request.on("change", () => {
    if (request.phase === VerificationPhase.Done) out("verification done");
    if (request.phase === VerificationPhase.Cancelled) out("verification cancelled", request.cancellationCode);
    if (request.verifier && !attached) {
      attached = true;
      request.verifier.on(VerifierEvent.ShowSas, (sas) => {
        out("emoji:", sas.sas.emoji.map((e) => e[1]).join(", "));
        void sas.confirm();
      });
      void request.verifier.verify().catch((e) => out("verify failed", e.message));
    }
  });
});
out("ready");
