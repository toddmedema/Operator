# Operator

A local [Matrix](https://matrix.org) web client with one flat list of every person and chat, including
those bridged from WhatsApp, Google Voice, Discord and the like.

![The chat list beside an open chat, filled with invented people and messages](docs/screenshot.png)

It's a personal project: it runs on your own computer, there is no hosted version, and it comes with no
support. It isn't affiliated with or endorsed by the Matrix.org Foundation or Element. It has not been
audited; see [SECURITY.md](SECURITY.md).

## Run

You need Node 22.22.2 or later in the 22 series, 24.15 or later in the 24 series, or 26 or later.

```bash
git clone https://github.com/toddmedema/operator
```

```bash
cd operator
```

```bash
npm ci
```

```bash
npm start
```

Then open <http://localhost:5180> (use that exact address: your session and keys are tied to it).
Sign in with your homeserver (`matrix.org`, your own domain, or your full `@name:server` ID),
then **verify the session** with another Element session (emoji) or your recovery key.
Without that, older encrypted messages stay unreadable.
Your homeserver has to support authenticated media (Matrix 1.11), or pictures and files won't load.

On a Mac, you can instead have it served from login, with no terminal to keep open. Run this once from
this folder, after stopping `npm start`:

```bash
sh scripts/service.sh
```

It builds the app, then installs a LaunchAgent (`local.operator`) that serves it and restarts if it exits.
It serves what is in `dist/`, so `npm run build` updates it. After changing `vite.config.ts` or upgrading
dependencies, restart it with `launchctl kickstart -k gui/$(id -u)/local.operator`. Its output goes to
`~/Library/Logs/operator.log`. `sh scripts/service.sh remove` stops and uninstalls it.
It's listed as `operator` under Login Items in System Settings and in Activity Monitor. `lsof` still says `node`.

## What differs from Element

- One list. No People/Rooms split, no network sidebar. Spaces are not listed. A Discord server's channel shows the server's name in grey after its own and, having no icon of its own, the server's. Bridged chats show the network name the room supplies. Anyone allowed to edit room state can claim a bridge, so for new contacts the chat header and a tooltip call the label unverified.
- What you send from another app, such as WhatsApp on your phone, reaches a bridged chat under an account the bridge
  keeps for you, or, on Google Voice, under the bridge's bot, unless the bridge has
  [double puppeting](https://docs.mau.fi/bridges/general/double-puppeting.html) on.
  A bar in a bridged chat asks which member is you until you've picked one on that network, or pressed **Don't ask
  again** for it. It isn't shown in a chat marked "New". Rest the pointer on the member count in the chat's top bar, or
  click it, to list the members with their IDs, and press **This is me**, once for each network. From then on those
  messages sit on your side, show who has seen them, and don't make the chat unread. A bot's notices, such as one saying
  a message didn't go through, stay the bot's. **Not me**, in the same list, undoes it. It's kept only in this browser,
  is lost when you sign out, and is never guessed from a name, which anyone can copy.
- On Google Voice, an iPhone's reaction arrives as a text, such as `Liked “See you”`. It's shown as a reaction on the
  latest earlier message with those words, not as a message of its own, and the chat list and search follow suit.
  A later one from the same person takes its place, and `Removed a like from “See you”` takes it back. `Liked an image`
  doesn't say which, so it goes to the latest earlier picture the reactor didn't send, which is a guess. Only what you
  see changes: nothing is sent or deleted, and other apps still show the text. It stays a message if nothing matches,
  if you wrote it, while it's snoozed, or if it would carry a warning triangle.
- Chats are ordered by their latest message, not by changes to members or settings, which bridges make in many chats
  at once when they reconnect. Where what's loaded of a chat has no message, the app asks your server for the latest one,
  so after a reload such chats can take a few seconds to settle into place. A chat with no message at all goes by when
  it was made, unless a bridge made it, which can be long after the conversation: that one goes below every chat with a
  message, dated like the oldest of them.
- A message you're sending is faded until the homeserver has it. No "Sending…" line is added, so the chat doesn't move.
  Files, and words sent with them, show as soon as you press Send, and a picture is drawn from the copy you attached.
- Google Voice takes only pictures, up to 2 MB, and its bridge resizes nothing. So there a bigger picture, or one in
  a format such as WebP, is sent as a JPEG copy made in this browser to fit, without its location and other camera
  details. One that already fits goes as it is, details included. GIFs over 2 MB, videos and other files aren't sent:
  they stay in the message box, which says why.
- Some bridges say what became of what you send in a status event, which other apps may not show. Where one says your
  message or edit didn't get through, it's marked **Not delivered** under it, with the bridge's reason. Only the chat's
  bridge bot is believed. A mautrix bridge sends these only with `message_status_events` on; otherwise it posts a warning
  as a message, which shows as before. The chat list isn't marked.
- A picture's room is held while it loads. Pictures you send carry their width and height for that, as Element's do.
  One whose sender left them out grows into place the first time it loads.
- An invite waits for you. A bar under the chat list counts them, and **Review** lists who sent each, to
  accept, decline or block. Invites from people you've blocked, and to spaces, aren't listed. Since a bridge
  starts each new conversation with an invite, you may want the first of the settings below.
- **Settings**, under the gear beside **Sign out**, has two switches. Both start off, are kept only in this
  browser and are lost when you sign out.
  **Accept invites automatically** joins every room you're invited to, including those already waiting, once
  the server has confirmed each is still open. **Trust new devices when I reply** is described below.
- After signing in, the app opens the chat at the top of the list, once the server has answered, and marks it read.
  From then on a reload brings back the chats you had open and how they were arranged, plus the list's tab and, in the
  same browser tab, its search. They're marked read as any open chat is. If none of them is still there, the top chat opens.
- Typing in the search box filters chats by name, network and latest message. From two characters it also searches
  messages: each chat you have open gets its own list of matches, and all the others share one below.
- Messages are searched entirely in this browser, encrypted ones included, so what you type isn't sent anywhere.
  The search covers what has been downloaded to this computer, and downloads what isn't here yet: your first search
  fetches the whole history of every chat, a few chats at a time, the ones on screen first and archived ones last.
  Matches show as they're found, with a count of the chats done, and the downloading carries on after you clear or
  close the search, until the page is reloaded. History is saved encrypted, so that later only what's new is fetched.
  It matches parts of words, ignoring capitals and accents, and every word has to appear. Messages this browser has no
  key for can't be searched, and it says how many. A result that was sent unencrypted in an encrypted chat is marked
  with a warning.
- In the box above the list, ↑ and ↓ move through the results, chats and messages alike, showing each beside the list
  without marking it read. Enter picks the one you're on, or the first before you've moved: it puts the cursor in the
  message box and clears the search. So does clicking into what's shown, though the search stays. Esc, or emptying the
  box, goes back to what was open. In a window too narrow for both, the arrows only move through the list.
- `in:` narrows either search box to a chat, as in `in:alice saturday` or `in:"Weekend plans" noon`. Typing it lists
  matching chat names to take with Enter, Tab or a click (↑ and ↓ choose, Esc puts the list away). A whole name means
  that chat, and part of one means every chat with it in its name. More than one `in:` searches all of those named.
  Only the chats named are searched, and they're downloaded ahead of the rest.
- A search result opens the chat at that message without marking anything read; **Jump to latest** goes back. Old
  messages there can't be edited or deleted.
- The picture button at the top of a chat shows everything shared in it (pictures, videos, audio and files) as a grid,
  newest first. It reads back through the history as you scroll, encrypted messages included. Click one to see it large
  and download it; ← and → step through them, and Esc closes. Stickers aren't listed, nor is anything in messages this
  browser has no key for. Looking there marks nothing as read.
- Click a picture in a chat to see it large the same way, with its download. ← and → step through the pictures in the
  messages loaded there; the attachments grid reads back further. Stickers don't open.
- Two chats at once: ⌥-click (Alt-click) a chat, drag it onto the open one, or pick **Open beside** from its menu.
  Where you drop it puts them side by side or stacked, and a button in either top bar switches. A click in the list
  replaces the side you're working in, marked by a line along its top. Drag the line between them to resize (side by side, it stops before either gets too narrow to use), and ✕ closes a side.
  An open chat's menu starts with **Close**, which also closes the only one, leaving none open.
  A narrow window stacks them, and at phone width only one shows.
- Files you attach with the paperclip or drag onto a chat, and copied images you paste, wait in the message box,
  pictures with a preview. Nothing is sent until you press Send or Enter. Anything you typed with them follows as its own
  message. Drop them anywhere on a chat; with two open, the one you drop them on gets them. Folders can't be attached.
- Unsent text, attached files, replies and edits are kept for each chat, through reloads and restarts, until you send
  them or sign out. A file over 50 MiB is not kept through a reload, and the box says so. Neither is something
  already on its way when you reload.
- The smiley button beside the paperclip opens an emoji picker with categories and search, topped by up to two rows of
  the emoji you used last: picked, typed by name, or added as a reaction. In the message box, a `:` at the start or
  after a space lists the latest eight, and typing a name turns the list into matches: ↑ and ↓ choose, Enter or Tab
  inserts, Esc dismisses. After a single letter nothing is chosen until you pick one, so Enter still sends an emoticon
  like `:p`, and a capital, as in `:D`, brings up no list. A name typed in full, such as `:tada:`, becomes its emoji.
  Emoji and names are bundled with the app, so nothing is fetched. Which ones you used is kept only in this browser,
  until you sign out.
- ⌘K (Ctrl+K on Windows and Linux) opens a search in the middle of the window, archived chats included. **Chats**
  come first, matched by name, network and latest message, then **Messages** from every chat, from the first character.
  Arrows and Enter, or a click, open a chat or a message. Escape clears the search, then closes it.
  A Mac's Ctrl+K still deletes to the end of the line in the message box.
- Jumping to a chat from either search also scrolls the list to it. After a search in the box above the list, that
  happens once the box is cleared. A filter that doesn't list the chat, such as a network's or Archived, stays as it is.
- Per chat (right-click it, or use ⋯, shown when you point at it): pin, mute, mark read or unread, archive,
  rename, mark trusted, leave. Shift-click or Ctrl/⌘-click chats to select several and do any of these but rename to all
  of them. Leaving always asks first, for one chat or many.
- Right-click a message, or point at it for buttons, to react, reply, edit and so on. Reacting offers six quick emoji,
  and a **+** that opens the emoji picker to search for any other. Google Voice chats offer no
  reacting, since its bridge can’t pass a reaction on. A picture's menu can also copy
  or save it. Links, video and audio, selected words and Shift-right-click get your browser's own menu.
- Snooze a message, from the clock button or that menu, until four hours from now, later today, tomorrow, the weekend,
  next week or a time you pick. It stays in the chat, marked **Snoozed until**, and **Undo** appears for a few seconds. When the time comes, its
  chat moves to the top of the list with the message in a row of its own underneath. Click that row to see the message
  among those around it. The row goes once you've looked and moved on (to another row or chat, or to
  **Jump to latest**); opening the chat alone leaves it. Its menu can snooze it again or remove it, as can
  **Back from snooze** under the message, and archiving the chat removes it too.
  A message from an archived or muted chat is listed like any other. **Snoozed** lists the messages still
  away, the next one back first, and there you can change the time or **Unsnooze**. Other apps such as Element don't
  show snoozes or act on them. Nothing runs at that time: the app shows the message whenever it's next open.
- Drag the chat list's right edge to resize it. At its narrowest it shows only the avatars; double-click the edge to reset.
- Pin and archive are stored as Matrix's Favourite and Low priority tags, so they also show in Element.
  Archived chats stay archived when new messages arrive.
- A muted chat keeps its place in the list, but new messages don't make it look unread: its name is grey, it gets only a
  small grey dot, and it's left out of **Unread**. A message that mentions you, or marking it unread yourself, makes it
  look unread like any other. Muting is stored on your server, so other apps follow it. A chat muted with Element's own
  **Mute** stays quiet even for mentions.
- The browser tab's title and icon show how many chats are unread, leaving out archived ones and muted ones that don't
  look unread. A chat with a message back from snooze counts, muted or archived too, and so does each invite waiting.
- The chat list has **All** and **Unread** tabs, and a **Snoozed** tab while any message is snoozed. Archived chats and
  blocked people are behind the ⋯ beside them, as is **Snoozed** when there's nothing in it. So is a filter for each bridged network your unarchived chats name, such as WhatsApp or Google Voice, so a new
  bridge gets one by itself.
- Custom names are kept only in this browser and are lost when you sign out.
- Chats started by someone else's invite show a "New" chip before the message preview (and an icon in the chat header) until you send a new message or mark them as trusted.
  A local fallback keeps the warning visible while the homeserver write is pending or fails. This covers invites
  this app accepts, not ones accepted earlier in another app.
- A bridge encrypts messages with its own device and sends them under other people's names. Such a device gets a
  "New device" chip and a bar naming it, its fingerprint and who it sends as, instead of a warning on every message.
  It stays until you mark it as trusted or, with **Trust new devices when I reply** on, send a message in a chat
  showing it. After that it is quiet in every chat.
  **Mark trusted** only clears these two warnings. It isn't the approval of a bridge device for sending, described
  under Encrypted recipients and bridges.
- Block someone from a chat's menu, the new-contact banner or the block button on a message. It uses Matrix's ignore list,
  so it applies in Element too. One-to-one chats with blocked people are hidden. In groups, blocking hides their messages. They can still read yours. Unblock under ⋯, then **Blocked**, above the chat list.

Not included: calls, separate thread view, room settings and creation, people directory,
verifying *other* users, desktop notifications.

## Security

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

### Encrypted recipients and bridges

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

### Before serving publicly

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

## Testing

Run `npm test` for offline security regressions and `npm run build` for type checking and a production build.

To see the signed-in screen with invented data and no server, run `npx vite --port 5181` and open
<http://localhost:5181/test/preview/>.

`sh test/synapse.sh` starts a throwaway Synapse at `http://localhost:8008` with fake accounts, then runs
`test/seed.mjs` and `test/peer.mjs` against it. The first run installs Synapse into `~/.cache/operator-synapse`.
Those scripts create fake accounts and messages, so never point them at a real account.

## License

[Apache-2.0](LICENSE).
