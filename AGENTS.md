# AGENTS.md

A local Matrix web client (React, Vite, `matrix-js-sdk`). See docs/guide.md for behavior and SECURITY.md for security.

If the main checkout (the first line of `git worktree list`) has an `AGENTS.local.md`, read it before you
start and follow it. It isn't in git, and holds its owner's own instructions, such as how to ship a change.

## How to work

- A question ("why…?", "what is…?") or a request for ideas gets an answer first. Show visual options
  rendered, recommend one, and wait for the pick.
- Don't ship unfinished work or failing checks. Say what's wrong instead.
- Report briefly: what changed, how you checked it, and what you didn't check.

## Check

`npm test` and `npm run build` (it type checks) must both pass. CI runs them too.

## Verify

Port 5180 may be someone's live app: never stop it or test against it (the `operator` entry in
`.claude/launch.json` uses that port). Never sign in to or read a real account, and never put real names
or message text in code, tests or commits.

Use invented data and the cheapest check that can show the change working.

- **Logic:** a vitest test in `test/`.
- **Layout or rendering:** the fake-data preview, the real signed-in screen with no server or sign-in. Start
  `fake-data` from `.claude/launch.json` (or `npx vite --port 5181`) and open `/test/preview/`. Add the case
  you need to `test/preview/Preview.jsx`.
- **Anything CSP could block** (the dev server has none): the built app, with
  `npm run build && npx vite preview --port 5181`, signed in to the local Synapse if it needs a session.
- **Sync, encryption, sign-in, verification:** run `sh test/synapse.sh` in the background and wait for `ready`.
  It starts a throwaway Synapse on 8008 with fake data and a second session; sign your test copy in to
  `localhost:8008` as `tester` (password in `test/seed.mjs`). Stopping it deletes the data. The first run
  installs Synapse into `~/.cache/operator-synapse`.

Other sessions may be testing too. If 5181 is taken, use another port; if 8008 is, wait. Temporary entries
in `.claude/launch.json` are fine; restore the file before committing. Stop the servers you started, and
only those.

## Keep

- The app must stay as secure as Element: strict CSP, no remote code or images from message content,
  and the password and recovery key are never persisted.
- Accepting invites and trusting devices happen on their own only if switched on (`src/settings.ts`). Both
  switches start off.
- The port and `localhost` origin are fixed; the session and keys are stored under that origin.
- Update docs/guide.md when behavior changes, and SECURITY.md when security properties change. README.md is a
  short introduction for newcomers; keep detail out of it.
