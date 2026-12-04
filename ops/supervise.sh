#!/usr/bin/env bash
# Keeps CloudCLI UI up: a checked start, rollback of a new build that fails it, and a report of
# every failure. Design: ops/SUPERVISOR.md.
#   supervise.sh restart   stop, then a checked start (ops/restart.sh runs this in its own unit)
#   supervise.sh ensure    the watchdog (cloudcli-watchdog.timer): a checked start only when the
#                          service is gone; it never touches a server that is still running
set -euo pipefail

MODE="${1:-}"
[[ "$MODE" == restart || "$MODE" == ensure ]] || { echo "usage: supervise.sh restart|ensure" >&2; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$(dirname "$HERE")"
DATA_DIR="$HOME/.cloudcli"
UNIT_FILE="$DATA_DIR/server.unit"
LOG_FILE="$DATA_DIR/server.log"
HOLD_FILE="$DATA_DIR/hold"
GOOD_FILE="$DATA_DIR/good-build"
STATUS_FILE="$DATA_DIR/last-restart.json"
REPORTS="$DATA_DIR/restart-reports"
ROLLBACK="$DATA_DIR/rollback"
HEALTH_WAIT="${HEALTH_WAIT:-60}"   # seconds for /health to answer after start.sh
STABLE_WAIT="${STABLE_WAIT:-20}"   # seconds the server must then stay up without a restart

export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
nvm use 22 >/dev/null
PKG="$(npm root -g)/@cloudcli-ai/cloudcli"

mkdir -p "$REPORTS"
exec 9>"$DATA_DIR/supervise.lock"
if [[ "$MODE" == ensure ]]; then flock -n 9 || exit 0; else flock -w 900 9; fi

unit() { cat "$UNIT_FILE" 2>/dev/null || true; }
unit_state() { systemctl --user show -p ActiveState --value "$(unit)"; }
unit_prop() { systemctl --user show -p "$1" --value "$(unit)"; }
unit_env() { unit_prop Environment | tr ' ' '\n' | sed -n "s/^$1=//p"; }
health_ok() { curl -fsS --max-time 5 "http://$(unit_env HOST):$(unit_env SERVER_PORT)/health" 2>/dev/null | grep -q '"status":"ok"'; }
build_of() { cat "$1/.cloudcli-build" 2>/dev/null || echo unknown; }
good_build() { cat "$GOOD_FILE" 2>/dev/null || true; }
stop_service() { HOLD_MIN=0 bash "$HERE/stop.sh" >/dev/null; }

# Alive: systemd still runs (or is restarting) the unit, or something serves the port.
alive() {
  [[ -n "$(unit)" && "$(unit_state)" =~ ^(active|activating|reloading|deactivating)$ ]] \
    || ss -Hltn "sport = :${SERVER_PORT:-3001}" | grep -q .
}
hold_active() { [[ -f "$HOLD_FILE" ]] && (( $(cat "$HOLD_FILE") > $(date +%s) )); }
network_up() { ip -4 route get 1.1.1.1 >/dev/null 2>&1; }

# Starts the service and checks it. On failure, FAIL says which check did not pass.
checked_start() {
  LOG_FROM="$(stat -c %s "$LOG_FILE" 2>/dev/null || echo 0)"
  FAIL=""
  if ! START_OUT="$(bash "$HERE/start.sh" 2>&1)"; then
    FAIL="start.sh failed (the server did not stay up for its first 3 s)"; return 1
  fi
  local deadline=$((SECONDS + HEALTH_WAIT)) restarts
  until health_ok; do
    (( SECONDS < deadline )) || { FAIL="/health did not answer ok within ${HEALTH_WAIT} s"; return 1; }
    sleep 2
  done
  restarts="$(unit_prop NRestarts)"
  sleep "$STABLE_WAIT"
  if [[ "$(unit_state)" != active || "$(unit_prop NRestarts)" != "$restarts" ]] || ! health_ok; then
    FAIL="the server crashed or stopped answering within ${STABLE_WAIT} s of starting"; return 1
  fi
}

# The Claude CLI as the server will run it. A miss is the environment, not the build.
cli_check() { CLI_OUT="$(timeout 20 env PATH="$(unit_env PATH)" claude --version 2>&1)"; }

attempt_section() {
  printf '## %s\n\n- build: `%s`\n- failed check: %s\n\n### start.sh output\n\n```\n%s\n```\n\n### server.log from this start\n\n```\n%s\n```\n\n' \
    "$1" "$(build_of "$PKG")" "$FAIL" "$START_OUT" "$(tail -c +"$((LOG_FROM + 1))" "$LOG_FILE" 2>/dev/null | tail -n 150)"
}

write_report() {
  local file
  file="$REPORTS/$(date +%Y%m%d-%H%M%S).md"
  printf '# CloudCLI %s\n\n- when: %s\n- trigger: %s\n- build now installed: `%s`\n\n%s\n' \
    "$1" "$(date -Is)" "$MODE" "$(build_of "$PKG")" "$2" >"$file"
  ls -1t "$REPORTS"/*.md | tail -n +31 | xargs -r rm -f
  echo "$file"
}

status_field() { node -p "require(process.argv[1]).$1" "$STATUS_FILE"; }
write_status() {   # outcome reason report count
  node -e '
    const [file, at, trigger, outcome, build, reason, report, count] = process.argv.slice(1);
    const fs = require("fs");
    fs.writeFileSync(file + ".tmp", JSON.stringify({ at, trigger, outcome, build, reason, report, count: Number(count) }, null, 1) + "\n");
    fs.renameSync(file + ".tmp", file);' \
    "$STATUS_FILE" "$(date -Is)" "$MODE" "$1" "$(build_of "$PKG")" "$2" "$3" "$4"
  echo "$1: $(build_of "$PKG")${3:+ (report $3)}"
}

# A build that passes for the first time becomes the known-good one and gets a live/ tag.
# The tag is bookkeeping: if git cannot write it, say so and carry on.
record_good() {
  local build commit
  build="$(build_of "$PKG")"
  [[ "$build" == "$(good_build)" ]] && return 0
  echo "$build" >"$GOOD_FILE"
  commit="${build#commit=}"; commit="${commit%% *}"
  git -C "$SRC" cat-file -e "$commit^{commit}" 2>/dev/null || return 0
  git -C "$SRC" tag -a "live/$(date +%Y-%m-%d-%H%M%S)" -m "running in the CloudCLI service" "$commit" \
    || echo "could not tag live/ on $commit" >&2
}

succeed() {   # outcome report-body
  local outcome="$1" body="$2" report=""
  if ! cli_check; then
    [[ "$outcome" == ok ]] && outcome=degraded
    body+="$(printf '\n## The server runs, but chats will fail\n\n`claude --version` with the service PATH (%s):\n\n```\n%s\n```\n' "$(unit_env PATH)" "$CLI_OUT")"
  fi
  record_good
  [[ -z "$body" ]] || report="$(write_report "$outcome" "$body")"
  write_status "$outcome" "${FAIL:-}" "$report" 1
}

fail_final() {   # report-body
  local report count=1
  stop_service   # a clean "down": retrying is the watchdog's job, once a minute
  if [[ "$MODE" == ensure && -f "$STATUS_FILE" && "$(status_field outcome)" == failed \
        && "$(status_field build)" == "$(build_of "$PKG")" ]]; then
    report="$(status_field report)"
    count=$(( $(status_field count) + 1 ))
    printf -- '- failed again at %s: %s\n' "$(date -Is)" "$FAIL" >>"$report"
  else
    report="$(write_report failed "$1"$'\n\n## Outcome\n\nThe service is down. The watchdog tries again every minute.\n')"
  fi
  write_status failed "$FAIL" "$report" "$count"
  exit 1
}

has_room() {
  (( $(df --output=avail -B1 "$(dirname "$PKG")" | tail -n 1) > $(du -sb "$1" | cut -f1) + 1073741824 ))
}

# Copy first, while the failed build is still in place; only the two renames swap them.
copy_old() { rm -rf "$PKG.new" "$PKG.failed" && cp -a "$1" "$PKG.new"; }
swap_in() {
  mv "$PKG" "$PKG.failed"
  mv "$PKG.new" "$PKG"
  rm -rf "$PKG.failed"
}

if [[ "$MODE" == ensure ]]; then
  alive && exit 0
  hold_active && exit 0
  network_up || exit 0
fi

stop_service
checked_start && { succeed ok ""; exit 0; }

CURRENT="$(build_of "$PKG")"
BODY="$(attempt_section "Start of the installed build")"$'\n\n'
OLD="$(ls -d "$ROLLBACK"/cloudcli-before-* 2>/dev/null | tail -n 1 || true)"
if [[ "$CURRENT" == "$(good_build)" ]]; then
  fail_final "$BODY"$'Not rolled back: this build has passed these checks before, so the build is not the cause.\n\n'
elif [[ -z "$OLD" ]]; then
  fail_final "$BODY"$'Not rolled back: there is no previous build in '"$ROLLBACK"$'.\n\n'
elif [[ "$(build_of "$OLD")" == "$CURRENT" && "$CURRENT" != unknown ]]; then
  fail_final "$BODY"$'Not rolled back: the copy in '"$ROLLBACK"$' is this same build.\n\n'
elif ! has_room "$OLD"; then
  fail_final "$BODY"$'Not rolled back: not enough free disk space to copy the previous build.\n\n'
elif ! COPY_OUT="$(copy_old "$OLD" 2>&1)"; then
  rm -rf "$PKG.new"
  fail_final "$BODY"$'Not rolled back: copying the previous build failed:\n\n```\n'"$COPY_OUT"$'\n```\n\n'
fi

stop_service
swap_in
FIRST_FAIL="$FAIL"
if checked_start; then
  FAIL="$FIRST_FAIL"
  succeed rolled_back "$BODY$(printf '## Outcome\n\nRolled back to `%s` (from %s). It passed the checks and is running. The failed build was removed; its commit is still in git.\n' "$(build_of "$PKG")" "$OLD")"
else
  fail_final "$BODY$(attempt_section "Start of the rolled-back build")"
fi
