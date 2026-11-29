#!/usr/bin/env bash
# Stop CloudCLI UI started by ops/start.sh. Only the web server is stopped: anything a chat
# started keeps running (start.sh runs the unit with KillMode=process).
PID_FILE="$HOME/.cloudcli/server.pid"
UNIT_FILE="$HOME/.cloudcli/server.unit"
# Before start.sh named its units, the unit was plain "cloudcli".
UNIT="$(cat "$UNIT_FILE" 2>/dev/null || echo cloudcli)"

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
