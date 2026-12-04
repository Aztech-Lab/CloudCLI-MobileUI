#!/usr/bin/env bash
# Restart CloudCLI UI: stop.sh, then start.sh, in a systemd user unit of their own.
#   bash ops/restart.sh                 # restart in 1 s
#   RESTART_IN=600 bash ops/restart.sh  # restart in 10 min
#   systemctl --user stop cloudcli-restart.timer   # cancel a pending restart
#
# Always restart through this script, never `stop.sh && start.sh` in one shell. A Claude session
# hosted by CloudCLI runs its commands inside the service's cgroup: stopping the service ends that
# session, and the shell dies before it reaches start.sh, leaving the service down.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"

systemctl --user reset-failed cloudcli-restart.timer cloudcli-restart.service 2>/dev/null || true
systemd-run --user --unit=cloudcli-restart --collect --quiet --on-active="${RESTART_IN:-1}s" --timer-property=AccuracySec=1s \
  -E PATH="$PATH" -E HOME="$HOME" \
  /bin/sh -c "bash '$HERE/stop.sh'; sleep 2; bash '$HERE/start.sh' $*"
echo "CloudCLI restarts in ${RESTART_IN:-1}s (unit cloudcli-restart)."
