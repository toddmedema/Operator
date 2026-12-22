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
2. On the merged result, run `npx vitest run --dir test` and `npm run build` (it type checks). Plain
   `npm test` in the main checkout would also run every worktree's tests.
3. `git -C /Users/todd/thematrix status --short --branch` must show `main` and no changes. If not, stop and say so.
4. `git -C /Users/todd/thematrix merge --ff-only <your-branch>`. If it refuses, `main` moved: go back to step 1.
5. `npm --prefix /Users/todd/thematrix run build` (`npm install` there first if dependencies changed).
   The running server serves the new build without a restart. If `vite.config.ts` changed, ask them to restart it.
6. If nothing is listening on 5180, run `npm --prefix /Users/todd/thematrix start` in the Terminal panel,
   not as your own background task, so it keeps running.

If you're working in the main checkout itself, run the checks, commit, and go to step 5.

## Verify

Port 5180 is the user's live app: never stop it or test against it, and start it only as in step 6
(the `thematrix` entry in `.claude/launch.json` uses that port). Never sign in to or read their real
account, and never put real names or message text in code, tests or commits.

Use invented data and the cheapest check that can show the change working.

- **Logic:** a vitest test in `test/`.
- **Layout or rendering:** a temporary `zz-harness/index.html` and `main.tsx` that render the real component
  with fake events, served by `npx vite --port 5181` at `/zz-harness/`. Delete it before committing.
- **Anything CSP could block** (the dev server has none): the built app, with
  `npm run build && npx vite preview --port 5181`, signed in to the local Synapse if it needs a session.
- **Sync, encryption, sign-in, verification:** the local Synapse below.

Other sessions test too: if a port is taken, use another. Temporary entries in `.claude/launch.json` are fine;
restore the file before committing. Stop the servers you started, and only those.

### Local Synapse

Its port, 8008, is fixed. If it's taken, another session is using it: wait, and don't seed against it.

Install once, if `~/.cache/thematrix-synapse/venv` is missing:

```bash
mkdir -p ~/.cache/thematrix-synapse && cd ~/.cache/thematrix-synapse
python3 -m venv boot && boot/bin/pip install -q uv
boot/bin/uv venv -p 3.13 venv && boot/bin/uv pip install -q -p venv matrix-synapse
```

Run this in the background from a new, empty scratch folder (`seed.mjs setup` fails on a used database):

```bash
PY=~/.cache/thematrix-synapse/venv/bin/python
$PY -m synapse.app.homeserver -c hs.yaml --server-name localhost --generate-config --report-stats=no
cat >> hs.yaml <<'EOF'

enable_registration: true
enable_registration_without_verification: true
rc_message: &fast {per_second: 1000, burst_count: 1000}
rc_registration: *fast
rc_login: {address: *fast, account: *fast}
rc_joins: {local: *fast}
rc_invites: {per_room: *fast, per_user: *fast, per_issuer: *fast}
EOF
$PY -m synapse.app.homeserver -c hs.yaml
```

Once it's up, run `node test/seed.mjs setup` in your worktree and leave `node test/peer.mjs` running as the other
side. Sign your test copy of the app in to `localhost:8008` as `tester` (password in `test/seed.mjs`).

## Keep

- The app must stay as secure as Element: strict CSP, no remote code or images from message content,
  and the password and recovery key are never persisted.
- The port and `localhost` origin are fixed; the session and keys are stored under that origin.
- Update README.md when behavior or security properties change.
