#!/usr/bin/env bash
# Keeps CloudCLI UI up and reachable: a checked start, rollback of a new build that fails it,
# recovery of a server that is gone, hung or on a stale IP, and a report of every intervention.
# Design: ops/SUPERVISOR.md. Production runs the copy in ~/.cloudcli/ops (ops/install-supervisor.sh).
#   supervise.sh restart   stop, then a checked start (ops/restart.sh runs this in its own unit)
#   supervise.sh ensure    the watchdog (cloudcli-watchdog.timer): acts only when the service is
#                          gone, hung, or listening on an IP the machine no longer has
set -euo pipefail

MODE="${1:-}"
[[ "$MODE" == restart || "$MODE" == ensure ]] || { echo "usage: supervise.sh restart|ensure" >&2; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$(cat "$HERE/repo" 2>/dev/null || dirname "$HERE")"   # where live/ tags go
DATA_DIR="$HOME/.cloudcli"
UNIT_FILE="$DATA_DIR/server.unit"
LOG_FILE="$DATA_DIR/server.log"
HOLD_FILE="$DATA_DIR/hold"
GOOD_FILE="$DATA_DIR/good-build"
STATUS_FILE="$DATA_DIR/last-restart.json"
REPORTS="$DATA_DIR/restart-reports"
ROLLBACK="$DATA_DIR/rollback"
WATCH="$DATA_DIR/watch"            # when a hang or an IP mismatch was first seen
PORT="${SERVER_PORT:-3001}"
HEALTH_WAIT="${HEALTH_WAIT:-60}"   # seconds for /health to answer after start.sh
STABLE_WAIT="${STABLE_WAIT:-20}"   # seconds the server must then stay up without a restart
MIN_UPTIME="${MIN_UPTIME:-180}"    # a younger server is still starting, not hung
HANG_AFTER="${HANG_AFTER:-180}"    # seconds of failing /health before a running server is restarted
IP_CHANGE_AFTER="${IP_CHANGE_AFTER:-120}"
BOOT_WINDOW="${BOOT_WINDOW:-600}"  # a start this soon after boot is the boot start, not a recovery
LOG_MAX=$((50 * 1024 * 1024))

export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
nvm use "$(cat "$DATA_DIR/node-version" 2>/dev/null || echo 22)" >/dev/null
PKG="$(npm root -g)/@cloudcli-ai/cloudcli"

mkdir -p "$REPORTS" "$WATCH"
exec 9>"$DATA_DIR/supervise.lock"
if [[ "$MODE" == ensure ]]; then flock -n 9 || exit 0; else flock -w 900 9; fi
export SUPERVISE_LOCK_HELD=1   # start.sh takes this lock itself unless told it is held

unit() { cat "$UNIT_FILE" 2>/dev/null || true; }
unit_prop() { [[ -z "$(unit)" ]] || systemctl --user show -p "$1" --value "$(unit)"; }
unit_env() { unit_prop Environment | tr ' ' '\n' | sed -n "s/^$1=//p"; }
url() { echo "http://$(unit_env HOST):$(unit_env SERVER_PORT)$1"; }
health_ok() { curl -fsS --max-time 5 "$(url /health)" 2>/dev/null | grep -q '"status":"ok"'; }
ui_ok() { curl -fsS --max-time 10 "$(url /)" 2>/dev/null | grep -q 'id="root"'; }
build_of() { cat "$1/.cloudcli-build" 2>/dev/null || echo unknown; }
good_build() { cat "$GOOD_FILE" 2>/dev/null || true; }
stop_service() { HOLD_MIN=0 bash "$HERE/stop.sh" >/dev/null; }
now() { date +%s; }
network_ip() { ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}'; }
unit_alive() { [[ -n "$(unit)" && "$(unit_prop ActiveState)" =~ ^(active|activating|reloading|deactivating)$ ]]; }
hold_active() { [[ -f "$HOLD_FILE" ]] && (( $(cat "$HOLD_FILE") > $(now) )); }
machine_uptime() { cut -d. -f1 /proc/uptime; }

# Seconds since `name` was first seen, recording now as the first sighting when it is new.
seen_for() {
  [[ -f "$WATCH/$1" ]] || now >"$WATCH/$1"
  echo $(( $(now) - $(cat "$WATCH/$1") ))
}
forget() { rm -f "$WATCH/$1"; }

# A rollback swap cut off between its two renames leaves no package: put one back.
restore_interrupted_swap() {
  [[ -d "$PKG" ]] && return 0
  if [[ -d "$PKG.new" ]]; then mv "$PKG.new" "$PKG"; elif [[ -d "$PKG.failed" ]]; then mv "$PKG.failed" "$PKG"; fi
  rm -rf "$PKG.failed"
  echo "restored $PKG after an interrupted rollback: $(build_of "$PKG")"
}

# Only one old log is kept: the log may never fill the disk.
rotate_log() {
  [[ -f "$LOG_FILE" ]] && (( $(stat -c %s "$LOG_FILE") > LOG_MAX )) && mv "$LOG_FILE" "$LOG_FILE.1"
  return 0
}

# What listens on the port, when it is not our unit. Empty when the port is free.
port_holder() { ss -Hltnp "sport = :$PORT" | sed -n 's/.*users:(\(.*\))$/\1/p' | head -n 1; }
port_listening() { ss -Hltn "sport = :$PORT" | grep -q .; }
# A cloudcli someone started by hand: healthy on this machine's network IP.
holder_is_healthy_cloudcli() { curl -fsS --max-time 5 "http://$(network_ip):$PORT/health" 2>/dev/null | grep -q '"status":"ok"'; }

# Starts the service and checks it. On failure, FAIL says which check did not pass.
checked_start() {
  rotate_log
  LOG_FROM="$(stat -c %s "$LOG_FILE" 2>/dev/null || echo 0)"
  FAIL=""
  if ! START_OUT="$(bash "$HERE/start.sh" 2>&1)"; then
    FAIL="start.sh failed (the server did not stay up for its first 3 s)"; return 1
  fi
  local deadline=$(( SECONDS + HEALTH_WAIT )) restarts
  until health_ok; do
    (( SECONDS < deadline )) || { FAIL="/health did not answer ok within ${HEALTH_WAIT} s"; return 1; }
    sleep 2
  done
  ui_ok || { FAIL="GET / did not return the app page (no id=\"root\")"; return 1; }
  restarts="$(unit_prop NRestarts)"
  sleep "$STABLE_WAIT"
  if [[ "$(unit_prop ActiveState)" != active || "$(unit_prop NRestarts)" != "$restarts" ]] || ! health_ok; then
    FAIL="the server crashed or stopped answering within ${STABLE_WAIT} s of starting"; return 1
  fi
  rm -f "$WATCH"/*
}

# The Claude CLI as the server will run it. A miss is the environment, not the build.
cli_check() { CLI_OUT="$(timeout 20 env PATH="$(unit_env PATH)" claude --version 2>&1)"; }

attempt_section() {
  printf '## %s\n\n- build: `%s`\n- failed check: %s\n\n### start.sh output\n\n```\n%s\n```\n\n### server.log from this start\n\n```\n%s\n```\n\n' \
    "$1" "$(build_of "$PKG")" "$FAIL" "$START_OUT" "$(tail -c +"$((LOG_FROM + 1))" "$LOG_FILE" 2>/dev/null | tail -n 150)"
}

write_report() {   # outcome body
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
  echo "$1: $(build_of "$PKG")${2:+ ($2)}${3:+ report $3}"
}

# Records an intervention. In watchdog mode, the same outcome, reason and build as last time
# adds a line to that report instead of writing a new one every minute.
record() {   # outcome reason body
  local report="" count=1
  if [[ "$MODE" == ensure && -f "$STATUS_FILE" && "$(status_field outcome)" == "$1" \
        && "$(status_field reason)" == "$2" && "$(status_field build)" == "$(build_of "$PKG")" \
        && -f "$(status_field report)" ]]; then
    report="$(status_field report)"
    count=$(( $(status_field count) + 1 ))
    printf -- '- again at %s\n' "$(date -Is)" >>"$report"
  elif [[ -n "$3" ]]; then
    report="$(write_report "$1" "$3")"
  fi
  write_status "$1" "$2" "$report" "$count"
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

succeed() {   # outcome reason body
  local outcome="$1" body="$3"
  if ! cli_check; then
    [[ "$outcome" == ok ]] && outcome=degraded
    body+="$(printf '\n## The server runs, but chats will fail\n\n`claude --version` with the service PATH (%s):\n\n```\n%s\n```\n' "$(unit_env PATH)" "$CLI_OUT")"
  fi
  record_good
  record "$outcome" "$2" "$body"
  exit 0
}

fail_final() {   # body
  stop_service   # a clean "down": retrying is the watchdog's job, once a minute
  record failed "$FAIL" "$1"$'\n\n## Outcome\n\nThe service is down. The watchdog tries again every minute.\n'
  exit 1
}

# The port is taken by something that is not our unit: leave a healthy cloudcli alone, never
# kill anything else, and say who holds it.
check_port_free() {
  port_listening || return 0
  holder_is_healthy_cloudcli && { echo "port $PORT is served by a healthy cloudcli outside the supervisor; left alone"; exit 0; }
  local holder
  holder="$(port_holder)"
  FAIL="port $PORT is held by another process"
  record blocked "$FAIL" "$(printf '## Port %s is taken\n\nNot our unit and not a healthy cloudcli, so nothing was started and nothing was killed.\n\n```\n%s\n```\n\nThe watchdog checks again every minute and starts the service once the port is free.\n' \
    "$PORT" "$(ss -Hltnp "sport = :$PORT")")"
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

# Why the watchdog found the service down, and the log it left, for the report.
describe_down() {
  local state result
  state="$(unit_prop ActiveState)"; result="$(unit_prop Result)"
  if [[ -z "$(unit)" ]]; then
    REASON="the service was not running (stopped and never started again)"
  elif [[ "$state" == failed || "$result" == start-limit-hit ]]; then
    REASON="systemd gave up on the server after repeated crashes"
  else
    REASON="the server unit was gone"
  fi
  DETAIL="$(printf -- '- unit: `%s` (%s, %s)\n- machine up: %s (since %s)\n\n### server.log before this start\n\n```\n%s\n```\n' \
    "$(unit)" "${state:-none}" "${result:-none}" "$(uptime -p)" "$(uptime -s)" "$(tail -n 50 "$LOG_FILE" 2>/dev/null)")"
}

# ---------------------------------------------------------------------------------------------
restore_interrupted_swap
REASON=""; DETAIL=""; OUTCOME=ok

if [[ "$MODE" == ensure ]]; then
  if unit_alive; then
    [[ "$(unit_prop ActiveState)" == active ]] || exit 0   # systemd is restarting it
    host="$(unit_env HOST)"; ip_now="$(network_ip)"
    if [[ -n "$ip_now" && "$host" != "$ip_now" ]]; then
      (( $(seen_for ip-mismatch) >= IP_CHANGE_AFTER )) || exit 0
      REASON="the server listens on an IP the machine no longer uses"
      DETAIL="$(printf -- '- listening on: %s\n- machine IP now: %s\n' "$host" "$ip_now")"
    else
      forget ip-mismatch
      if health_ok; then forget hang; exit 0; fi
      started="$(date -d "$(unit_prop ExecMainStartTimestamp)" +%s)"
      (( $(now) - started >= MIN_UPTIME )) || exit 0
      failing="$(seen_for hang)"
      (( failing >= HANG_AFTER )) || exit 0
      REASON="the server stopped answering /health (hung)"
      DETAIL="$(printf -- '- /health failing for: %s s\n- server up since: %s\n\n### server.log before the restart\n\n```\n%s\n```\n' \
        "$failing" "$(unit_prop ExecMainStartTimestamp)" "$(tail -n 50 "$LOG_FILE" 2>/dev/null)")"
    fi
  else
    hold_active && exit 0
    [[ -n "$(network_ip)" ]] || exit 0
    describe_down
    if (( $(machine_uptime) < BOOT_WINDOW )); then REASON="machine booted"; DETAIL="";
    elif [[ -f "$HOLD_FILE" ]]; then REASON="a deliberate stop's hold expired"; DETAIL=""; fi
  fi
  [[ -z "$DETAIL" ]] || OUTCOME=recovered
fi

stop_service
check_port_free
BODY=""; DONE=""
if [[ -n "$DETAIL" ]]; then
  BODY="$(printf '## Why\n\n%s\n\n%s\n' "$REASON" "$DETAIL")"$'\n\n'
  DONE=$'## Outcome\n\nStarted again; it passed the checks.\n'
fi
checked_start && succeed "$OUTCOME" "$REASON" "$BODY$DONE"

CURRENT="$(build_of "$PKG")"
BODY+="$(attempt_section "Start of the installed build")"$'\n\n'
# A complete copy only: build.sh renames it into place once fully copied, and it has package.json.
OLD=""
for d in "$ROLLBACK"/cloudcli-before-*; do
  if [[ -f "$d/package.json" ]]; then OLD="$d"; fi
done
if [[ "$CURRENT" == "$(good_build)" ]]; then
  fail_final "$BODY"$'Not rolled back: this build has passed these checks before, so the build is not the cause.\n\n'
elif [[ -z "$OLD" ]]; then
  fail_final "$BODY"$'Not rolled back: there is no complete previous build (with package.json) in '"$ROLLBACK"$'.\n\n'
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
  succeed rolled_back "$FIRST_FAIL" "$BODY$(printf '## Outcome\n\nRolled back to `%s` (from %s). It passed the checks and is running. The failed build was removed; its commit is still in git.\n' "$(build_of "$PKG")" "$OLD")"
else
  fail_final "$BODY$(attempt_section "Start of the rolled-back build")"
fi
