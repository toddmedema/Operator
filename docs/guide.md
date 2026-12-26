# How Operator works

What differs from Element, in detail. For what's protected and what isn't, see [SECURITY.md](../SECURITY.md).

## The list and bridged chats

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

## Sending and pictures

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

## Invites, settings and startup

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

## Search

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
- ⌘K (Ctrl+K on Windows and Linux) opens a search in the middle of the window, archived chats included. **Chats**
  come first, matched by name, network and latest message, then **Messages** from every chat, from the first character.
  Arrows and Enter, or a click, open a chat or a message. Escape clears the search, then closes it.
  A Mac's Ctrl+K still deletes to the end of the line in the message box.
- Jumping to a chat from either search also scrolls the list to it. After a search in the box above the list, that
  happens once the box is cleared. A filter that doesn't list the chat, such as a network's or Archived, stays as it is.

## Reading and writing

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

## Organizing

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

## New contacts and blocking

- Chats started by someone else's invite show a "New" chip before the message preview (and an icon in the chat header) until you send a new message or mark them as trusted.
  A local fallback keeps the warning visible while the homeserver write is pending or fails. This covers invites
  this app accepts, not ones accepted earlier in another app.
- A bridge encrypts messages with its own device and sends them under other people's names. Such a device gets a
  "New device" chip and a bar naming it, its fingerprint and who it sends as, instead of a warning on every message.
  It stays until you mark it as trusted or, with **Trust new devices when I reply** on, send a message in a chat
  showing it. After that it is quiet in every chat.
  **Mark trusted** only clears these two warnings. It isn't the approval of a bridge device for sending, described
  under [Encrypted recipients and bridges](../SECURITY.md#encrypted-recipients-and-bridges).
- Block someone from a chat's menu, the new-contact banner or the block button on a message. It uses Matrix's ignore list,
  so it applies in Element too. One-to-one chats with blocked people are hidden. In groups, blocking hides their messages. They can still read yours. Unblock under ⋯, then **Blocked**, above the chat list.

## Run from login on a Mac

On a Mac, you can instead have it served from login, with no terminal to keep open. Run this once from
the `operator` folder, after stopping `npm start`:

```bash
sh scripts/service.sh
```

It builds the app, then installs a LaunchAgent (`local.operator`) that serves it and restarts if it exits.
It serves what is in `dist/`, so `npm run build` updates it. After changing `vite.config.ts` or upgrading
dependencies, restart it with `launchctl kickstart -k gui/$(id -u)/local.operator`. Its output goes to
`~/Library/Logs/operator.log`. `sh scripts/service.sh remove` stops and uninstalls it.
It's listed as `operator` under Login Items in System Settings and in Activity Monitor. `lsof` still says `node`.
