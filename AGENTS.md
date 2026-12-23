# AGENTS.md

A local Matrix web client (React, Vite, `matrix-js-sdk`). See README.md for behavior and security.
The person asking is its only user and reads their real messages in it at <http://localhost:5180>.

## How to work

- A request to build or fix something includes shipping it: implement, verify, commit, merge into `main`
  ("master" means `main`), rebuild. Don't stop to ask between those steps. "Can we…?" and "there's a bug…"
  are requests. There is no remote.
- A question ("why…?", "what is…?") or a request for ideas gets an answer first. Show visual options
  rendered, recommend one, and wait for the pick.
- Don't ship unfinished work or failing checks. Say what's wrong instead.
- Ask only when the answer changes what you build, a step can't be undone, or the change could sign them
  out, lose stored keys, add an automatic action on their account, or loosen security.
- Report briefly: what changed, how you checked it, what you didn't check, and what they need to do
  (usually just "reload the tab").

## Ship

Other sessions work in parallel, so `main` may have moved since you branched.

1. In your worktree, commit, then `git merge main` and resolve any conflicts.
2. On the merged result, run `npm test` and `npm run build` (it type checks).
3. `git -C /Users/todd/thematrix status --short --branch` must show `main` and no changes. If not, stop and say so.
4. `git -C /Users/todd/thematrix merge --ff-only <your-branch>`. If it refuses, `main` moved: go back to step 1.
5. `npm --prefix /Users/todd/thematrix run build` (`npm install` there first if dependencies changed).
   The running server serves the new build without a restart. If `vite.config.ts` or dependencies changed, ask them to
   run `launchctl kickstart -k gui/$(id -u)/local.thematrix`.
6. A login item (`scripts/service.sh`) keeps the server running, so don't start your own. If nothing is listening
   on 5180, check `~/Library/Logs/thematrix.log` and run `launchctl kickstart gui/$(id -u)/local.thematrix`.
   If the login item isn't installed, run `sh /Users/todd/thematrix/scripts/service.sh`.

If you're working in the main checkout itself, run the checks, commit, and go to step 5.

## Verify

Port 5180 is the user's live app: never stop it or test against it, and start it only as in step 6
(the `thematrix` entry in `.claude/launch.json` uses that port). Never sign in to or read their real
account, and never put real names or message text in code, tests or commits.

Use invented data and the cheapest check that can show the change working.

- **Logic:** a vitest test in `test/`.
- **Layout or rendering:** the fake-data preview, the real signed-in screen with no server or sign-in. Start
  `fake-data` from `.claude/launch.json` (or `npx vite --port 5181`) and open `/test/preview/`. Add the case
  you need to `test/preview/Preview.jsx`.
- **Anything CSP could block** (the dev server has none): the built app, with
  `npm run build && npx vite preview --port 5181`, signed in to the local Synapse if it needs a session.
- **Sync, encryption, sign-in, verification:** run `sh test/synapse.sh` in the background and wait for `ready`.
  It starts a throwaway Synapse on 8008 with fake data and a second session; sign your test copy in to
  `localhost:8008` as `tester` (password in `test/seed.mjs`). Stopping it deletes the data.

Other sessions test too. If 5181 is taken, use another port; if 8008 is, wait. Temporary entries in
`.claude/launch.json` are fine; restore the file before committing. Stop the servers you started, and only those.

## Keep

- The app must stay as secure as Element: strict CSP, no remote code or images from message content,
  and the password and recovery key are never persisted.
- The port and `localhost` origin are fixed; the session and keys are stored under that origin.
- Update README.md when behavior or security properties change.
