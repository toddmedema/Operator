#!/bin/sh
# A throwaway homeserver on localhost:8008 with fake accounts and chats. Ctrl+C stops it.
# Synapse is installed once into ~/.cache/thematrix-synapse; all data is deleted on exit.
set -eu

repo=$(cd "$(dirname "$0")/.." && pwd)
home=$HOME/.cache/thematrix-synapse
py=$home/venv/bin/python

if curl -s -m 2 -o /dev/null http://localhost:8008/; then
  echo "Port 8008 is in use, probably by another session. Wait for it to finish." >&2
  exit 1
fi

if ! "$py" -c 'import synapse' 2>/dev/null; then
  echo "Installing Synapse into $home (first run only)..."
  mkdir -p "$home"
  uv=$(command -v uv || true)
  if [ -z "$uv" ]; then
    python3 -m venv "$home/boot"
    "$home/boot/bin/pip" install -q uv
    uv=$home/boot/bin/uv
  fi
  export UV_PYTHON_INSTALL_DIR="$home/python"
  rm -rf "$home/venv"
  "$uv" venv -q -p 3.13 "$home/venv"
  "$uv" pip install -q -p "$home/venv" matrix-synapse
fi

data=$(mktemp -d)
synapse=
peer=
cleanup() {
  if [ -n "$peer" ]; then kill "$peer" 2>/dev/null || true; fi
  if [ -n "$synapse" ]; then
    kill "$synapse" 2>/dev/null || true
    wait "$synapse" 2>/dev/null || true
  fi
  rm -rf "$data" "$repo/test/.recovery-key"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

cd "$data"
"$py" -m synapse.app.homeserver -c hs.yaml --server-name localhost --generate-config --report-stats=no >/dev/null
# The blank first line matters: the generated file does not end with a newline.
cat >>hs.yaml <<'EOF'

enable_registration: true
enable_registration_without_verification: true
suppress_key_server_warning: true
rc_message: &fast {per_second: 1000, burst_count: 1000}
rc_registration: *fast
rc_login: {address: *fast, account: *fast}
rc_joins: {local: *fast}
rc_invites: {per_room: *fast, per_user: *fast, per_issuer: *fast}
EOF
"$py" -m synapse.app.homeserver -c hs.yaml >synapse.out 2>&1 &
synapse=$!
if ! curl -s -o /dev/null -m 2 --retry 60 --retry-delay 1 --retry-all-errors http://localhost:8008/_matrix/client/versions; then
  echo "Synapse did not start:" >&2
  tail -n 20 synapse.out homeserver.log >&2 || true
  exit 1
fi

cd "$repo"
node test/seed.mjs setup
echo "Sign the app in to localhost:8008 as tester (password in test/seed.mjs). Ctrl+C stops."
# In the background so that a signal reaches this script at once.
node test/peer.mjs &
peer=$!
wait "$peer"
