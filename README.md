# The Matrix

A local Matrix web client with one flat list of every person and chat.

## Run

```bash
npm install
```

```bash
npm start
```

Then open <http://localhost:5180> (use that exact address: your session and keys are tied to it).
Sign in with your homeserver (`matrix.org`, your own domain, or your full `@name:server` ID),
then **verify the session** with another Element session (emoji) or your recovery key.
Without that, older encrypted messages stay unreadable.

## What differs from Element

- One list. No People/Rooms split, no network sidebar. Spaces are not listed. Bridged chats show a small network label.
- Every invite is accepted automatically.
- Opening the app opens the chat at the top of the list, once the server has answered, and marks it read.
- Per chat (⋯, shown when you point at it): pin, mute, mark read or unread, archive, rename, leave. Shift-click or Ctrl/⌘-click chats to
  select several and do any of these but rename to all of them.
- Drag the chat list's right edge to resize it. At its narrowest it shows only the avatars; double-click the edge to reset.
- Pin and archive are stored as Matrix's Favourite and Low priority tags, so they also show in Element.
  Archived chats stay archived when new messages arrive.
- Custom names are kept only in this browser and are lost when you sign out.
- Chats started by someone else's invite show 🆕 until you reply or mark them as known. This covers invites
  this app accepts, not ones accepted earlier in another app.
- Block someone from a chat's ⋯ menu, the new-contact banner or 🚫 on a message. It uses Matrix's ignore list,
  so it applies in Element too. One-to-one chats with blocked people are hidden. Unblock from the Blocked tab.

Not included: calls, separate thread view, room settings and creation, people directory,
verifying *other* users, desktop notifications.

## Security

- End-to-end encryption is the official `matrix-js-sdk` Rust crypto, as in Element.
- The crypto database is encrypted. Its key and your access token are stored encrypted under a
  non-extractable browser key. Same-origin JavaScript can still use this key, so keep localhost:5180 dedicated to this app.
  Your password and recovery key are never persisted.
- As in Element, the local sync cache is not encrypted: messages from **unencrypted** chats
  (often bridged ones) sit readable in this browser profile. Signing out clears the local session and databases on reload.
  Retry any failed cleanup. If remote sign-out fails, revoke the session from another client.
- Avatars are cached unencrypted in this browser profile for 30 days (Matrix never encrypts them), so each is
  downloaded once. A changed avatar shows immediately. Signing out deletes the cache.
- The built app has a strict Content Security Policy, loads no third-party code or remote images
  from messages, and listens on localhost only. `npm run dev` has no such policy; use it only for development.
- SSO callbacks are single-use and expire after ten minutes.
- Media downloads are limited to four at once, 50 MiB per file, and 128 MiB of live blobs.
  Automatic downloads are limited to 1 MiB for avatars and 5 MiB for images. Images with
  unknown or larger declared sizes require a click.
- Auto-accept means anyone who can invite you appears in your list, and can see that you joined.
  Block a user to stop their invites. If their chat is at the top when you open the app, it opens by
  itself and sends them a read receipt.
- Warnings shown: unverified or unknown sender devices, unencrypted messages in encrypted chats,
  and changed user identities.

## Testing

Run `npm test` for offline security regressions and `npm run build` for type checking and a production build.

To see the signed-in screen with invented data and no server, run `npx vite --port 5181` and open
<http://localhost:5181/test/preview/>.

`sh test/synapse.sh` starts a throwaway Synapse at `http://localhost:8008` with fake accounts, then runs
`test/seed.mjs` and `test/peer.mjs` against it. The first run installs Synapse into `~/.cache/thematrix-synapse`.
Those scripts create fake accounts and messages, so never point them at a real account.
