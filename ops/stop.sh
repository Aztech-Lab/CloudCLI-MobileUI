#!/usr/bin/env bash
# Stop CloudCLI UI started by ops/start.sh. Only the web server is stopped: anything a chat
# started keeps running (start.sh runs the unit with KillMode=process).
PID_FILE="$HOME/.cloudcli/server.pid"
UNIT_FILE="$HOME/.cloudcli/server.unit"
# Before start.sh named its units, the unit was plain "cloudcli".
UNIT="$(cat "$UNIT_FILE" 2>/dev/null || echo cloudcli)"

# A Claude session hosted by CloudCLI runs its commands inside the service's cgroup. Stopping the
# service from there ends that session, and whatever the shell meant to run next never runs.
if grep -q "/$UNIT\\.service\$" /proc/$$/cgroup; then
  echo "This shell runs inside $UNIT (a CloudCLI chat); stopping it here would end this shell." >&2
  echo "Use 'bash ops/restart.sh', which restarts the service from a unit of its own." >&2
  exit 1
fi

if systemctl --user is-active --quiet "$UNIT"; then
  systemctl --user stop "$UNIT"
  echo "Stopped."
elif [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  kill "$(cat "$PID_FILE")"
  echo "Stopped."
else
  echo "Not running."
fi
rm -f "$PID_FILE" "$UNIT_FILE"
