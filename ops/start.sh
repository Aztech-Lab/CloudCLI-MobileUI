#!/usr/bin/env bash
# Start CloudCLI UI (Claude Code session manager).
#   bash ops/start.sh         -> listen on this machine's ASU network IP (reachable over VPN)
#   bash ops/start.sh local   -> listen on 127.0.0.1 only (use for first-time account setup)
# Normally run through ops/supervise.sh (restart.sh, the watchdog), which checks the start and
# rolls back a new build that fails it (ops/SUPERVISOR.md).
set -euo pipefail

PORT="${SERVER_PORT:-3001}"
DATA_DIR="$HOME/.cloudcli"
UNIT_FILE="$DATA_DIR/server.unit"
LOG_FILE="$DATA_DIR/server.log"
HOLD_FILE="$DATA_DIR/hold"
mkdir -p "$DATA_DIR"

export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
# The Node the installed cloudcli lives under: a newer 22.x from nvm has no cloudcli in its prefix.
nvm use "$(cat "$DATA_DIR/node-version" 2>/dev/null || echo 22)" >/dev/null
# The Claude CLI's native installer puts `claude` in ~/.local/bin, which only a login or
# interactive shell adds to PATH. Started by a systemd unit, neither ran, the server
# could not find the CLI, and every chat failed with "Claude Code is not installed".
export PATH="$HOME/.local/bin:$PATH"

# The supervisor (ops/supervise.sh) may be starting or rolling back right now: never race it.
if [[ "${SUPERVISE_LOCK_HELD:-}" != 1 ]]; then
  exec 8>"$DATA_DIR/supervise.lock"
  flock -n 8 || { echo "The supervisor is starting or restarting the service right now; see ~/.cloudcli/last-restart.json." >&2; exit 1; }
fi

# Running means the unit start.sh last named is up, or systemd is restarting it after a crash.
if [[ -f "$UNIT_FILE" ]] \
   && [[ "$(systemctl --user show -p ActiveState --value "$(cat "$UNIT_FILE")")" =~ ^(active|activating|reloading)$ ]]; then
  echo "Already running (unit $(cat "$UNIT_FILE")). Use 'bash ops/restart.sh' to restart it."
  exit 1
fi

if [[ "${1:-}" == "local" ]]; then
  HOST=127.0.0.1
else
  # IP of the interface that carries the default route (the ASU network IP)
  HOST="$(ip -4 route get 1.1.1.1 | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}')"
  if [[ -z "$HOST" ]]; then
    echo "Could not detect this machine's network IP." >&2
    exit 1
  fi
fi

# Run as a transient systemd user unit so it outlives the terminal / Claude app that started it.
# KillMode=process: stopping the service ends the web server only. Experiments a chat started
# (Bash run by Claude lives in this unit's cgroup) keep running across a CloudCLI restart.
# Those leftovers keep the stopped unit loaded, so every start takes a fresh unit name.
# Restart=always: a crashed server is back in 3 s. Past 5 crashes in 5 minutes systemd gives up
# and the watchdog takes over (ops/SUPERVISOR.md).
UNIT="cloudcli-$(date +%s)"
systemd-run --user --unit="$UNIT" --collect --quiet -p KillMode=process \
  -p Restart=always -p RestartSec=3 -p StartLimitIntervalSec=300 -p StartLimitBurst=5 \
  -E HOST="$HOST" -E SERVER_PORT="$PORT" -E PATH="$PATH" -E HOME="$HOME" \
  /bin/sh -c "exec cloudcli start >>'$LOG_FILE' 2>&1"
echo "$UNIT" >"$UNIT_FILE"
rm -f "$HOLD_FILE"
sleep 3

# Up, and not merely restarted by systemd after crashing in the meantime.
if ! systemctl --user is-active --quiet "$UNIT" \
   || [[ "$(systemctl --user show -p NRestarts --value "$UNIT")" != 0 ]]; then
  echo "Server exited. Last log lines:" >&2
  tail -20 "$LOG_FILE" >&2
  exit 1
fi

echo "CloudCLI UI running (unit $UNIT, pid $(systemctl --user show -p MainPID --value "$UNIT"))"
echo "  URL: http://$HOST:$PORT"
echo "  Log: $LOG_FILE"
