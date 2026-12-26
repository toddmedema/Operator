# Security

This is a personal project, with no support or release schedule. Fixes go to the latest `main` only.

## Reporting a problem

Use GitHub's private vulnerability reporting: the **Security** tab, then **Report a vulnerability**.
Please don't open a public issue, and don't include real messages, recovery keys or access tokens.

## What it assumes

- It runs on your own computer, at `http://localhost:5180`. Hosting it for others takes the steps in
  [Before serving publicly](#before-serving-publicly).
- Your browser ties the saved session and keys to that address. Whatever program answers there can use
  them, so another program that takes the port, while the app's server is stopped for instance, can read
  your account. Don't use it on a computer shared with people you don't trust.
- Someone who can copy your browser profile, or run code as you, is not defended against.
- It has not had an independent security audit.

## What is protected and what isn't

- End-to-end encryption is the official `matrix-js-sdk` Rust crypto, as in Element.
- The crypto database is encrypted. Its key and your access token are stored encrypted under a
  non-extractable browser key. Same-origin JavaScript can still use this key, so keep localhost:5180 dedicated to this app.
  Your password and recovery key are never persisted.
- Unsent drafts, attached files included, are saved encrypted the same way, so what you type into an encrypted chat
  is not left readable on disk. Which chats are open, the list's tab and the search text are saved unencrypted.
  Signing out deletes all of it.
- Searching messages saves the text of every chat's whole history, encrypted the same way (Element Web keeps no
  decrypted messages). Like your session and drafts, this doesn't protect against someone who can copy the whole
  browser profile. A message deleted elsewhere is taken out when the app hears of it, at the latest the next time you
  search. Leaving a chat deletes what was saved of it, and signing out deletes all of it.
- As in Element, the local sync cache is not encrypted: messages from **unencrypted** chats
  (often bridged ones) sit readable in this browser profile. Signing out attempts to delete the session and databases before navigation. Incomplete cleanup is retried on startup.
  Retry any failed cleanup. If remote sign-out fails, revoke the session from another client.
- Avatars are cached unencrypted in this browser profile for 30 days (Matrix never encrypts them), so each is
  downloaded once. A changed avatar shows immediately. Signing out deletes the cache.
- The built app has a strict Content Security Policy, loads no third-party code or remote images
  from messages, and listens on localhost only. `npm run dev` has no such policy; use it only for development.
- SSO callbacks are single-use and expire after ten minutes. The browser removes callback parameters before waiting for another tab.
- Shared-history downloads are limited to 50 MiB each and use the media download slots.
  Where invites are accepted automatically, joins run serially in batches of up to 64 queued rooms. Invitations beyond
  the batch stay in the SDK room list.
- Media downloads are limited to four at once, 50 MiB per file, and 128 MiB of live blobs.
  Automatic downloads are limited to 1 MiB for avatars and 5 MiB for images. Images with
  unknown or larger declared sizes require a click.
- The attachments grid fetches a small picture for each tile as it comes into view, within those limits. For an
  unencrypted picture your homeserver scales it down first, so this covers ones of any size. Opening a tile downloads
  the whole file. Nothing fetched for the grid is saved to disk.
- Nothing is joined without your say unless you switch **Accept invites automatically** on. A waiting invite shows the
  name its sender chose and their ID, and no picture. With the switch on, anyone who can invite you appears in your
  list and can see that you joined, and if their chat is at the top when you first open the app after signing in, it
  opens by itself and sends them a read receipt. Block a user to stop their invites.
- With two chats open, both are marked read as messages arrive, even while you're looking at only one of them.
- Snoozes are saved in each chat's account data on your homeserver, which isn't end-to-end encrypted, so the server
  sees which messages you snoozed and until when. Only their IDs and those times are saved, never what they say. A
  snoozed message that isn't loaded is fetched from the server by its ID and decrypted here.
- Snoozes and "New" marks are saved under `com.operator.*`. Those saved under `com.thematrix.*`, when the app was
  called The Matrix, are still read where a chat has nothing newer, and stay on your homeserver.
- As in Element, others see how far you have read (an open chat counts) and that you are typing a new
  message. You see theirs: their picture under your latest message they have read, and "… is typing". Neither is
  end-to-end encrypted, even in encrypted chats. The homeserver, and any bridge, sees them.
- Warnings shown: unverified or unknown sender devices, unencrypted messages in encrypted chats,
  and changed user identities.
- A device that sends under another account's name is the one warning you can switch off. Once it is trusted, nothing
  flags messages it encrypts for users of the same server, you included, so whoever controls that device can write
  as them unnoticed. A server could put its own device in a chat this way, so it is trusted only when you press
  **Mark trusted**. **Trust new devices when I reply**, which starts off, also accepts what a chat's bar names when
  you reply there from this app: with it on, check the bar first. **Mark trusted** on selected chats first lists the
  new devices it would accept, with their fingerprints, and does nothing if you cancel. From one chat's menu it
  accepts them straight away. The list of trusted devices stays in this browser until you sign out, and trusting a
  device this way changes nothing about who your messages are encrypted to.

## Encrypted recipients and bridges

Select the info button at the right of an encrypted chat's top bar to review eligible recipients, their
Matrix IDs and invitees. The top bar itself warns while a blocked member can still read. The room's history settings can include
pending invitees. Sending requires confirmation for invited or blocked targets and pauses on changed
identities or failed checks. Already encrypted failed messages must be discarded and composed again.
Reactions are visible to the homeserver. Only the emoji bundled with the app can be sent as a reaction, so one that
is other text can’t be sent on under your name by clicking it.

Outgoing encryption normally uses owner-signed devices. Incoming unsigned messages remain readable for
bridge compatibility. For a recipient with only unsigned devices, independently verify the user ID, device ID
and fingerprint with the bridge operator before approving any device. Approval marks that specific device
locally trusted across rooms in this browser. It does not cross-sign it. Review or revoke trust from
**Review trusted bridge devices** below the recipient list. Revocation cannot recall previously shared keys.
When bridge compatibility is needed, the SDK shares only with trusted devices. If that would exclude
other signed recipients, the app offers signed-only delivery and warns that unsigned devices will miss it.

The SDK version is pinned because the outgoing policy relies on synchronous strategy selection in
RustCrypto.encryptEvent. Recheck that integration and repeat the signed/unsigned peer tests before upgrading.

## Before serving publicly

- Serve only the built `dist/` on a dedicated HTTPS origin with HSTS. Keep user uploads, unrelated apps,
  development tools, third-party analytics, session replay and external scripts off that origin.
- Apply the response headers from `vite.config.ts` at the host, including CSP `frame-ancestors 'none'`.
  Remove the loopback exceptions from the public response CSP. Restrict HTTPS connections to approved
  homeservers and media endpoints if the deployment has a fixed server list. Test login, WASM and media.
- Configure the public SSO return URL. Disable caching of the callback and redact query strings (including
  loginToken and state) from proxy, CDN, origin, monitoring and error logs before collection.
- Protect release access with MFA and review. Build with `npm ci` and publish immutable artifacts.
  Anyone able to replace JavaScript on this origin can read user sessions and secrets as they are entered.
- Test real bridge/device configurations and external SSO in staging. Publish privacy, retention and
  security contact information before onboarding other people.
