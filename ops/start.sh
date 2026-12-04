#!/usr/bin/env bash
# Start CloudCLI UI (Claude Code session manager).
#   bash ops/start.sh         -> listen on this machine's ASU network IP (reachable over VPN)
#   bash ops/start.sh local   -> listen on 127.0.0.1 only (use for first-time account setup)
# At boot, ops/cloudcli-boot.service runs it (enabled once; see ops/README.md).
set -euo pipefail

PORT="${SERVER_PORT:-3001}"
DATA_DIR="$HOME/.cloudcli"
PID_FILE="$DATA_DIR/server.pid"
UNIT_FILE="$DATA_DIR/server.unit"
LOG_FILE="$DATA_DIR/server.log"
mkdir -p "$DATA_DIR"

export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
nvm use 22 >/dev/null
# The Claude CLI's native installer puts `claude` in ~/.local/bin, which only a login or
# interactive shell adds to PATH. At boot (ops/cloudcli-boot.service) neither ran, the server
# could not find the CLI, and every chat failed with "Claude Code is not installed".
export PATH="$HOME/.local/bin:$PATH"

# Running means the unit start.sh last named is active. A pid file alone is not proof:
# after a reboot its pid can belong to some other process.
if [[ -f "$UNIT_FILE" ]] && systemctl --user is-active --quiet "$(cat "$UNIT_FILE")"; then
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
UNIT="cloudcli-$(date +%s)"
systemd-run --user --unit="$UNIT" --collect --quiet -p KillMode=process \
  -E HOST="$HOST" -E SERVER_PORT="$PORT" -E PATH="$PATH" -E HOME="$HOME" \
  /bin/sh -c "exec cloudcli start >>'$LOG_FILE' 2>&1"
sleep 3
echo "$UNIT" >"$UNIT_FILE"
systemctl --user show -p MainPID --value "$UNIT" >"$PID_FILE"

if ! kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "Server exited. Last log lines:" >&2
  tail -20 "$LOG_FILE" >&2
  exit 1
fi

echo "CloudCLI UI running (pid $(cat "$PID_FILE"))"
echo "  URL: http://$HOST:$PORT"
echo "  Log: $LOG_FILE"
