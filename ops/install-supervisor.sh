#!/usr/bin/env bash
# Installs the supervisor the service actually runs: a copy of the ops scripts in ~/.cloudcli/ops
# and real watchdog unit files, so editing or moving this repo can never break it
# (ops/SUPERVISOR.md). It never restarts the service: the watchdog leaves a running server alone.
#   bash ops/install-supervisor.sh         # test if the scripts changed, copy, write units, enable
#   bash ops/install-supervisor.sh files   # copy the scripts only (ops/tests/supervise.sh uses it)
set -euo pipefail

MODE="${1:-all}"
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(dirname "$HERE")"
DEST="$HOME/.cloudcli/ops"
UNITS="$HOME/.config/systemd/user"
FILES=(start.sh stop.sh restart.sh supervise.sh)

same_as_installed() {
  [[ "$(cat "$DEST/repo" 2>/dev/null)" == "$REPO" ]] || return 1
  local f
  for f in "${FILES[@]}"; do cmp -s "$HERE/$f" "$DEST/$f" || return 1; done
}

if [[ "$MODE" == all ]] && ! same_as_installed; then
  echo "The supervisor scripts changed; running ops/tests/supervise.sh before installing them."
  bash "$HERE/tests/supervise.sh" || { echo "Tests failed; the installed supervisor was left as it was." >&2; exit 1; }
fi

# Stage next to the live copy, then swap whole directories under the supervisor's lock, so a
# watchdog run never sees half a copy.
mkdir -p "$HOME/.cloudcli"
rm -rf "$DEST.new" "$DEST.old"
mkdir "$DEST.new"
for f in "${FILES[@]}"; do
  bash -n "$HERE/$f"
  cp "$HERE/$f" "$DEST.new/$f"
done
echo "$REPO" >"$DEST.new/repo"
(
  flock -w 900 9
  [[ ! -d "$DEST" ]] || mv "$DEST" "$DEST.old"
  mv "$DEST.new" "$DEST"
  rm -rf "$DEST.old"
) 9>"$HOME/.cloudcli/supervise.lock"
echo "Installed the supervisor scripts in $DEST (repo $REPO)."

[[ "$MODE" == all ]] || exit 0

# Real unit files: links into the repo (the old setup) are removed first, or writing through
# them would edit the repo's templates.
mkdir -p "$UNITS"
for u in cloudcli-watchdog.service cloudcli-watchdog.timer; do
  [[ ! -L "$UNITS/$u" ]] || rm "$UNITS/$u"
  [[ ! -L "$UNITS/timers.target.wants/$u" ]] || rm "$UNITS/timers.target.wants/$u"
  cp "$HERE/$u" "$UNITS/$u"
done
systemctl --user daemon-reload
systemctl --user enable --now cloudcli-watchdog.timer
echo "Watchdog timer enabled: $(systemctl --user is-active cloudcli-watchdog.timer)."
