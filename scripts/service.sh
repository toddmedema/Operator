#!/bin/sh
# A macOS login item (LaunchAgent) that serves the built app: it starts at login and restarts if it exits.
#   sh scripts/service.sh          build, install and start
#   sh scripts/service.sh remove   stop and uninstall
set -eu

label=local.operator
root=$(cd "$(dirname "$0")/.." && pwd)
plist="$HOME/Library/LaunchAgents/$label.plist"
log="$HOME/Library/Logs/operator.log"
domain="gui/$(id -u)"

stop() {
  launchctl bootout "$domain/$1" 2>/dev/null || true
  # bootout returns before the job is gone, and it can't be loaded again until then.
  while launchctl print "$domain/$1" >/dev/null 2>&1; do sleep 0.2; done
}

# Stops this login item, and the one from when the app was called The Matrix, which would hold the port.
stop_all() {
  stop "$label"
  stop local.thematrix
  rm -f "$HOME/Library/LaunchAgents/local.thematrix.plist"
}

if [ "${1:-}" = remove ]; then
  stop_all
  rm -f "$plist"
  exit
fi

# A worktree is deleted once its work is merged, and would take the server with it.
[ -d "$root/.git" ] || { echo "Run this from the main checkout, not a worktree." >&2; exit 1; }
node=$(command -v node)
(cd "$root" && npm run build)

stop_all
if lsof -nP -iTCP:5180 -sTCP:LISTEN >/dev/null; then
  echo "Port 5180 is in use. Stop npm start (Ctrl-C) and run this again." >&2
  exit 1
fi

mkdir -p "$(dirname "$plist")"
cat >"$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>$root/scripts/operator</string>
    <string>$node</string>
  </array>
  <key>WorkingDirectory</key><string>$root</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$log</string>
  <key>StandardErrorPath</key><string>$log</string>
</dict>
</plist>
EOF
launchctl bootstrap "$domain" "$plist"
# Loading it says nothing about whether the server came up, so wait for an answer.
tries=0
until curl -sf -m 2 -o /dev/null http://localhost:5180/; do
  tries=$((tries + 1))
  [ "$tries" -lt 20 ] || { echo "Installed, but the server didn't start. See $log" >&2; exit 1; }
  sleep 0.5
done
echo "Serving http://localhost:5180 from $root (log: $log)"
