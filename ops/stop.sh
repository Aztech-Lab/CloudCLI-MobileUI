#!/usr/bin/env bash
# Stop CloudCLI UI started by ops/start.sh. Only the web server is stopped: anything a chat
# started keeps running (start.sh runs the unit with KillMode=process).
# A stop is a deliberate one: the watchdog leaves the service stopped for HOLD_MIN minutes
# (default 20, at most 120; 0 = no hold, which ops/supervise.sh uses), then brings it back
# (ops/SUPERVISOR.md).
DATA_DIR="$HOME/.cloudcli"
UNIT_FILE="$DATA_DIR/server.unit"
HOLD_FILE="$DATA_DIR/hold"
UNIT="$(cat "$UNIT_FILE" 2>/dev/null || true)"
HOLD_MIN="${HOLD_MIN:-20}"
(( HOLD_MIN <= 120 )) || HOLD_MIN=120   # a forgotten hold must not keep the phone locked out

# A Claude session hosted by CloudCLI runs its commands inside the service's cgroup. Stopping the
# service from there ends that session, and whatever the shell meant to run next never runs.
if [[ -n "$UNIT" ]] && grep -q "/$UNIT\\.service\$" /proc/$$/cgroup; then
  echo "This shell runs inside $UNIT (a CloudCLI chat); stopping it here would end this shell." >&2
  echo "Use 'bash ops/restart.sh', which restarts the service from a unit of its own." >&2
  exit 1
fi

if (( HOLD_MIN > 0 )); then
  echo $(( $(date +%s) + HOLD_MIN * 60 )) >"$HOLD_FILE"
fi
if [[ -n "$UNIT" && "$(systemctl --user show -p ActiveState --value "$UNIT")" =~ ^(active|activating|reloading)$ ]]; then
  systemctl --user stop "$UNIT"
  echo "Stopped."
else
  echo "Not running."
fi
(( HOLD_MIN > 0 )) && echo "The watchdog brings it back in $HOLD_MIN min, or now: bash ops/start.sh"
rm -f "$UNIT_FILE"
