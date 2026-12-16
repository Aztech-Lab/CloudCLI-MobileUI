#!/usr/bin/env bash
# Build this repository's branch bp-night-theme (BP Night built in), smoke-check it,
# install it as the global `cloudcli`, and restart the service through ops/supervise.sh, which
# rolls the install back if the new build fails its checked start (ops/SUPERVISOR.md).
#
#   bash ops/build.sh             # refuses while a session's Claude process is up
#   FORCE=1 bash ops/build.sh     # install anyway (the restart only ends the web
#                                 # server: start.sh runs it with KillMode=process)
#
# Before installing, the running package (with its node_modules) is copied to
# ~/.cloudcli/rollback/cloudcli-before-<stamp>/ and auth.db next to it; only the
# latest copy is kept (auth.db through an online backup). Undo:
#   G="$(npm root -g)/@cloudcli-ai/cloudcli"; rm -rf "$G" \
#     && cp -a ~/.cloudcli/rollback/cloudcli-before-<stamp> "$G" && bash ops/restart.sh
set -euo pipefail
# A deploy usually runs detached; a step that fails must say which one.
trap 'echo "ops/build.sh stopped at line $LINENO: $BASH_COMMAND" >&2' ERR

HERE="$(cd "$(dirname "$0")" && pwd)"   # ops/
SRC="$(dirname "$HERE")"                  # the repository this script lives in
BRANCH=bp-night-theme
ROLLBACK="$HOME/.cloudcli/rollback"

export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
nvm use "$(cat "$HOME/.cloudcli/node-version" 2>/dev/null || echo 22)" >/dev/null

# The supervisor that will restart (and if need be roll back) this build must be current and
# tested first; it refuses to install if its tests fail.
bash "$HERE/install-supervisor.sh"

# The running service's unit (start.sh names one per start; plain "cloudcli" before that).
UNIT="$(cat "$HOME/.cloudcli/server.unit" 2>/dev/null || echo cloudcli)"
held_claude_processes() {
  # pgrep exits 1 when no claude runs at all; under pipefail that would end this script silently.
  { pgrep -x claude || true; } | while read -r pid; do
    if grep -q "/$UNIT\\.service\$" "/proc/$pid/cgroup" 2>/dev/null; then
      local resume
      resume="$(tr '\0' '\n' < "/proc/$pid/cmdline" | grep -m1 -- '^--resume=' || echo 'new session')"
      echo "  pid $pid, up $(ps -o etime= -p "$pid" | tr -d ' '), ${resume#--resume=}"
    fi
  done
}
refuse_if_held() {
  local held
  held="$(held_claude_processes)"
  if [[ -n "$held" && "${FORCE:-}" != 1 ]]; then
    echo "CloudCLI still holds Claude processes (a turn or background work is running):" >&2
    echo "$held" >&2
    echo "Nothing was installed. Rerun when they are done, or FORCE=1." >&2
    exit 1
  fi
}
refuse_if_held

# The build installed now becomes the rollback copy, so it must be one that has passed a checked
# start (ops/SUPERVISOR.md); otherwise a failed deploy would roll back to another broken build.
INSTALLED="$(npm root -g)/@cloudcli-ai/cloudcli"
if [[ -f "$HOME/.cloudcli/good-build" \
      && "$(cat "$INSTALLED/.cloudcli-build" 2>/dev/null || echo unknown)" != "$(cat "$HOME/.cloudcli/good-build")" ]]; then
  echo "The installed build has not passed a checked start (see ~/.cloudcli/last-restart.json);" >&2
  echo "it would become the rollback copy. Get the service healthy first. Nothing was built." >&2
  exit 1
fi

cd "$SRC"
if [[ "$(git branch --show-current)" != "$BRANCH" || -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo "$SRC must be a clean checkout of $BRANCH; refusing to build." >&2
  exit 1
fi

# The build peaks around 2-3 GB; cap it so it never swaps the machine.
# CPU_QUOTA=100% builds gentler (and slower) while experiments run.
run_limited() {
  systemd-run --user --wait --collect --quiet --pipe \
    -p MemoryMax=4G -p MemorySwapMax=0 -p CPUQuota="${CPU_QUOTA:-200%}" \
    --working-directory="$PWD" -E PATH="$PATH" -E HOME="$HOME" "$@"
}
# Reinstall dependencies only when the lockfile changed since the last install.
[[ node_modules/.package-lock.json -nt package-lock.json ]] || run_limited npm ci --no-audit --no-fund
run_limited npm run build

# The built app must actually work before it is installed: open a session, reload
# it, send, at both phone sizes, in an isolated instance (docs/fork/SMOKE.md).
# Unit tests alone once let an empty-transcript bug through. set -e stops here.
npm run --silent smoke

OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
run_limited npm pack --silent --pack-destination "$OUT" >/dev/null
TARBALL="$(ls "$OUT"/*.tgz)"

# Keep what runs now, exactly as installed, so one copy puts it back. (npm pack
# of the installed folder would run its `prepare` script, whose tools are not
# installed there.)
STAMP="$(date +%Y%m%d-%H%M%S)"
# Hold the supervisor's lock while the install is half written: the watchdog must not start it.
exec 9>"$HOME/.cloudcli/supervise.lock"
flock -w 900 9
# Copied under a name supervise.sh ignores, renamed only once complete: a copy cut off halfway
# can never become the rollback target.
rm -rf "$ROLLBACK"
mkdir -p "$ROLLBACK"
cp -a "$INSTALLED" "$ROLLBACK/.incoming-$STAMP"
mv "$ROLLBACK/.incoming-$STAMP" "$ROLLBACK/cloudcli-before-$STAMP"
# auth.db is in WAL mode and open in the server: an online backup, not cp (ops/backup-db.mjs).
node "$HERE/backup-db.mjs" "$HOME/.cloudcli/auth.db" "$ROLLBACK/auth-before-$STAMP.db"

# Checked again right before installing: a turn may have started meanwhile.
refuse_if_held
run_limited npm install -g --no-audit --no-fund "$TARBALL"
# Which build this is: supervise.sh rolls back only a build that has never passed its checks,
# and tags live/<time> when one first does.
printf 'commit=%s installed=%s\n' "$(git rev-parse HEAD)" "$STAMP" >"$INSTALLED/.cloudcli-build"
# The Node it was installed under; start.sh and supervise.sh use exactly this one.
node --version >"$HOME/.cloudcli/node-version"
exec 9>&-   # supervise.sh (the restart below) takes the lock next
# The restart runs in a unit of its own (ops/restart.sh): from a CloudCLI session, this shell
# ends with the service. RESTART_IN=<s> delays it, so a Claude session running this can still
# report back first.
bash "$HERE/restart.sh"
echo "Installed $BRANCH ($(git rev-parse --short HEAD)); the service restarts in ${RESTART_IN:-1}s."
echo "Result: ~/.cloudcli/last-restart.json (rolled back automatically if the new build fails)."
