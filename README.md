# Operator

All your chats in one list. Operator is a [Matrix](https://matrix.org) client that runs on your own computer.
If you've bridged WhatsApp, Google Voice, Discord and the like into Matrix, they sit alongside everything else.

![The chat list beside an open chat, filled with invented people and messages](docs/screenshot.png)

## What you get

- **One flat list** of every person and group. No People/Rooms split, no network sidebar.
- **Search your history**, encrypted messages included, without your search leaving the browser.
- **Snooze** a message, and its chat comes back to the top later.
- **Two chats side by side**, and ⌘K / Ctrl+K to jump anywhere.
- **End-to-end encryption** from the official Matrix SDK, as in Element.

## Should you try it?

It's a good fit if you already use Matrix, especially with bridges, and don't mind starting an app from a terminal.
Operator doesn't connect to other networks itself: the bridges have to be set up already.

Look elsewhere if you need:

- calls, a separate thread view or desktop notifications
- to create rooms, change room settings, browse a people directory or verify other people
- a phone app or a hosted website

This is a personal project with no support and no security audit. It isn't affiliated with or endorsed by
the Matrix.org Foundation or Element.

## Try it

You need Node 22.22.2+, 24.15+ or 26+ (not 23 or 25), and a homeserver with authenticated media (Matrix 1.11).

```bash
git clone https://github.com/toddmedema/operator
cd operator
npm ci
npm start
```

Open <http://localhost:5180> (that exact address, since your session is tied to it) and sign in. Then **verify
the session** with your recovery key or another Element session, or older encrypted messages stay unreadable.

## More

- [How it works](docs/guide.md): every feature in detail, and how to run it from login on a Mac.
- [Security](SECURITY.md): what's protected and what isn't.
- Working on the code: see [AGENTS.md](AGENTS.md).

[Apache-2.0](LICENSE) licensed.
