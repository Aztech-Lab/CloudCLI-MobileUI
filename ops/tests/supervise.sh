#!/usr/bin/env bash
# End-to-end test of the supervisor (ops/SUPERVISOR.md) against a fake CloudCLI: a fake home, a
# fake npm global root with a tiny server as the "build", a fake claude, and a throwaway git repo
# for the live/ tags. The scripts are installed into the fake home by install-supervisor.sh and
# run from there, as in production. The real service, ~/.cloudcli, port 3001 and the real repo
# are never touched.
#   bash ops/tests/supervise.sh      (about 6 minutes)
set -uo pipefail

OPS="$(cd "$(dirname "$0")/.." && pwd)"
T="$(mktemp -d)"
H="$T/home"; PREFIX="$T/prefix"; PKG="$PREFIX/lib/node_modules/@cloudcli-ai/cloudcli"
DATA="$H/.cloudcli"; REPO="$T/repo"
HOST="$(ip -4 route get 1.1.1.1 | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}')"
PORT=$((39000 + RANDOM % 900))
NODE="$(command -v node)"
FAILED=0; RUN=0; IMPOSTOR=""; LONER=""

cleanup() {
  [[ -n "$IMPOSTOR" ]] && kill "$IMPOSTOR" 2>/dev/null
  [[ -n "$LONER" ]] && kill "$LONER" 2>/dev/null
  # Only units of this test: their environment carries the fake home.
  systemctl --user list-units 'cloudcli-*' --all --plain --no-legend | awk '{print $1}' | while read -r u; do
    systemctl --user show -p Environment --value "$u" | grep -q "HOME=$H" && systemctl --user stop "$u"
  done
  rm -rf "$T"
}
trap cleanup EXIT

check() { if eval "$2"; then echo "  ok    $1"; else echo "  FAIL  $1"; FAILED=1; fi; }
outcome() { "$NODE" -p "require('$DATA/last-restart.json').$1"; }
reports() { ls "$DATA/restart-reports" 2>/dev/null | wc -l; }
health() { curl -fsS --max-time 3 "http://$HOST:$PORT/health" 2>/dev/null | grep -q '"status":"ok"'; }
unit() { cat "$DATA/server.unit"; }

supervise() {   # mode [NAME=value ...]: run the installed supervisor in a unit of its own
  local mode="$1" extra=() kv
  shift
  for kv in "$@"; do extra+=(-E "$kv"); done
  RUN=$((RUN + 1))
  timeout 180 systemd-run --user --wait --pipe --quiet --collect --unit="cloudcli-test-sv-$$-$RUN" \
    -E HOME="$H" -E PATH=/usr/bin:/bin -E SERVER_PORT="$PORT" -E HEALTH_WAIT=15 -E STABLE_WAIT=10 \
    "${extra[@]}" /bin/bash "$OPSI/supervise.sh" "$mode"
}
fake() { env HOME="$H" PATH=/usr/bin:/bin SERVER_PORT="$PORT" "$@"; }

# A "build": its server.js behaves as `mode` says: ok, exit (at once), crash-later (after 6 s), or
# no-ui (/health but no app page). A file `hang` in its folder, made after it started, makes
# /health stop answering; a fresh start clears it.
make_build() {   # dir mode installed-label
  rm -rf "$1"; mkdir -p "$1"
  echo "$2" >"$1/mode"
  echo '{"name":"@cloudcli-ai/cloudcli"}' >"$1/package.json"
  echo "commit=$COMMIT installed=$3" >"$1/.cloudcli-build"
  cat >"$1/server.js" <<'JS'
const fs = require('fs');
const mode = fs.readFileSync(__dirname + '/mode', 'utf8').trim();
const hang = __dirname + '/hang';
fs.rmSync(hang, { force: true });
if (mode === 'exit') { console.log('fake build: exits at start'); process.exit(1); }
require('http').createServer((q, r) => {
  if (q.url === '/health') { if (!fs.existsSync(hang)) r.end('{"status":"ok"}'); return; }
  if (q.url === '/' && mode !== 'no-ui') return r.end('<div id="root"></div>');
  r.statusCode = 404; r.end('not found');
}).listen(Number(process.env.SERVER_PORT), process.env.HOST, () => console.log('fake build: up'));
if (mode === 'crash-later') setTimeout(() => { console.log('fake build: crashes'); process.exit(1); }, 6000);
JS
}
install_build() {   # mode label, with the known-good build as the rollback copy
  rm -rf "$DATA/rollback"; mkdir -p "$DATA/rollback"
  cp -a "$PKG" "$DATA/rollback/cloudcli-before-$2"
  make_build "$PKG" "$1" "$2"
}

# The fake world.
mkdir -p "$H/.nvm" "$H/.local/bin" "$PREFIX/bin" "$DATA"
cat >"$H/.nvm/nvm.sh" <<EOF
nvm() { export PATH="$PREFIX/bin:\$PATH"; }
EOF
printf '#!/bin/sh\necho "%s/lib/node_modules"\n' "$PREFIX" >"$PREFIX/bin/npm"
printf '#!/bin/sh\nexec node "%s/server.js"\n' "$PKG" >"$PREFIX/bin/cloudcli"
ln -s "$NODE" "$PREFIX/bin/node"
printf '#!/bin/sh\necho "2.1.0 (Claude Code)"\n' >"$H/.local/bin/claude"
chmod +x "$PREFIX/bin/npm" "$PREFIX/bin/cloudcli" "$H/.local/bin/claude"
mkdir -p "$REPO" && cp -a "$OPS" "$REPO/ops" && git -C "$REPO" init -q \
  && git -C "$REPO" config user.name test && git -C "$REPO" config user.email test@localhost \
  && git -C "$REPO" add -A && git -C "$REPO" commit -qm test
COMMIT="$(git -C "$REPO" rev-parse HEAD)"
make_build "$PKG" ok good-1
fake bash "$REPO/ops/install-supervisor.sh" files >/dev/null
OPSI="$DATA/ops"   # the installed copy, which everything below runs
echo "fake service on $HOST:$PORT"

echo "0. the installer put a copy in the fake home"
check "scripts installed" '[[ -f $OPSI/supervise.sh && -f $OPSI/start.sh && -f $OPSI/stop.sh && -f $OPSI/restart.sh ]]'
check "repo recorded for live/ tags" '[[ $(cat $OPSI/repo) == "$REPO" ]]'

echo "1. restart, good build"
supervise restart
check "outcome ok" '[[ $(outcome outcome) == ok ]]'
check "serves /health" health
check "known-good build recorded" '[[ $(cat $DATA/good-build) == *installed=good-1 ]]'
check "live/ tag on its commit, in the recorded repo" '[[ $(git -C $REPO tag -l "live/*" | wc -l) == 1 ]]'
check "no report for a clean start" '[[ $(reports) == 0 ]]'

echo "2. the server is killed: systemd restarts it"
kill -9 "$(systemctl --user show -p MainPID --value "$(unit)")"; sleep 6
check "restarted once" '[[ $(systemctl --user show -p NRestarts --value $(unit)) == 1 ]]'
check "serves /health" health

echo "3. claude missing: degraded, not rolled back"
mv "$H/.local/bin/claude" "$T/claude"
supervise restart
check "outcome degraded" '[[ $(outcome outcome) == degraded ]]'
check "report says chats will fail" 'grep -q "chats will fail" "$(outcome report)"'
check "still the same build" '[[ $(cat $PKG/.cloudcli-build) == *installed=good-1 ]]'
mv "$T/claude" "$H/.local/bin/claude"

echo "4. a new build that exits at start: rolled back"
install_build exit bad-2
supervise restart
check "outcome rolled_back" '[[ $(outcome outcome) == rolled_back ]]'
check "the good build is installed again" '[[ $(cat $PKG/.cloudcli-build) == *installed=good-1 ]]'
check "serves /health" health
check "report names the failed check" 'grep -q "start.sh failed" "$(outcome report)"'
check "report has the server log" 'grep -q "fake build: exits at start" "$(outcome report)"'
check "no leftovers next to the package" '[[ ! -e $PKG.new && ! -e $PKG.failed ]]'
check "no live/ tag for a failed build" '[[ $(git -C $REPO tag -l "live/*" | wc -l) == 1 ]]'

echo "5. a new build that crashes after 6 s: rolled back"
install_build crash-later bad-3
supervise restart
check "outcome rolled_back" '[[ $(outcome outcome) == rolled_back ]]'
check "report names the crash" 'grep -q "crashed or stopped answering" "$(outcome report)"'
check "the good build is installed again" '[[ $(cat $PKG/.cloudcli-build) == *installed=good-1 ]]'
check "serves /health" health

echo "6. a new build with /health but no app page: rolled back"
install_build no-ui bad-5
supervise restart
check "outcome rolled_back" '[[ $(outcome outcome) == rolled_back ]]'
check "report names the missing page" 'grep -q "did not return the app page" "$(outcome report)"'
check "the good build is installed again" '[[ $(cat $PKG/.cloudcli-build) == *installed=good-1 ]]'

echo "7. a half-copied rollback copy (no package.json) is never used"
install_build exit bad-6; rm "$DATA/rollback/cloudcli-before-bad-6/package.json"
supervise restart
check "outcome failed" '[[ $(outcome outcome) == failed ]]'
check "report says there was no complete copy" 'grep -q "no complete previous build" "$(outcome report)"'
check "the broken copy was not installed" '[[ $(cat $PKG/.cloudcli-build) == *installed=bad-6 ]]'
make_build "$PKG" ok good-1; rm -rf "$DATA/rollback"
supervise ensure
check "the good build is running again" health

echo "8. the port is taken by an unknown process: blocked, nothing killed; then recovered"
fake env HOLD_MIN=0 bash "$OPSI/stop.sh" >/dev/null
python3 -m http.server "$PORT" --bind "$HOST" >/dev/null 2>&1 & IMPOSTOR=$!; sleep 1
supervise restart
check "outcome blocked" '[[ $(outcome outcome) == blocked ]]'
check "report names the holder" 'grep -q "python" "$(outcome report)"'
check "the unknown process is still alive" 'kill -0 $IMPOSTOR'
n="$(reports)"; supervise ensure
check "watchdog repeats are counted, no new report" '[[ $(outcome outcome) == blocked && $(outcome count) == 2 && $(reports) == $n ]]'
kill "$IMPOSTOR"; IMPOSTOR=""; sleep 1
supervise ensure
check "watchdog brought it back: recovered" '[[ $(outcome outcome) == recovered && $(outcome trigger) == ensure ]]'
check "serves /health" health

echo "9. a healthy cloudcli started by hand holds the port: left alone"
fake env HOLD_MIN=0 bash "$OPSI/stop.sh" >/dev/null
env HOST="$HOST" SERVER_PORT="$PORT" "$NODE" "$PKG/server.js" >/dev/null 2>&1 & LONER=$!; sleep 1
before="$(outcome at)"; supervise ensure
check "not started, not killed, nothing recorded" '[[ ! -f $DATA/server.unit ]] && kill -0 $LONER && [[ $(outcome at) == "$before" ]]'
kill "$LONER"; LONER=""; sleep 1
supervise ensure
check "watchdog starts it once the port is free" health

echo "10. the watchdog leaves a running server alone"
before="$(unit)"; supervise ensure
check "same unit, no new start" '[[ $(unit) == "$before" ]]'

echo "11. stopped without a start (2026-12-03): the watchdog brings it back and reports it"
fake env HOLD_MIN=0 bash "$OPSI/stop.sh" >/dev/null
supervise ensure
check "running again" health
check "outcome recovered" '[[ $(outcome outcome) == recovered ]]'
check "report has the reason, machine uptime and the log" 'grep -q "stopped and never started again" "$(outcome report)" && grep -q "machine up" "$(outcome report)" && grep -q "server.log before this start" "$(outcome report)"'

echo "12. a deliberate stop holds the watchdog off, at most 120 min; start.sh clears the hold"
fake env HOLD_MIN=999 bash "$OPSI/stop.sh" >/dev/null
check "hold capped at 120 min" '(( $(cat $DATA/hold) <= $(date +%s) + 7200 ))'
supervise ensure
check "still stopped" '! health && [[ ! -f $DATA/server.unit ]]'
fake bash "$OPSI/start.sh" >/dev/null
check "hold cleared by start.sh" '[[ ! -f $DATA/hold ]]'
check "running" health

echo "13. start.sh refuses while the supervisor holds its lock"
out="$( (flock 7; fake bash "$OPSI/start.sh" 2>&1) 7>"$DATA/supervise.lock" )"
check "refused" '[[ $out == *"supervisor is starting or restarting"* ]]'

echo "14. stop.sh refuses inside the service"
saved="$(unit)"; echo "cloudcli-test-guard-$$" >"$DATA/server.unit"
out="$(systemd-run --user --wait --pipe --quiet --collect --unit="cloudcli-test-guard-$$" -E HOME="$H" -E PATH=/usr/bin:/bin \
  /bin/bash "$OPSI/stop.sh" 2>&1)"
check "stop.sh inside its unit refuses" '[[ $out == *"restarts the service from a unit of its own"* ]]'
echo "$saved" >"$DATA/server.unit"
check "service untouched" health

echo "15. a hung server (/health silent) is restarted"
touch "$PKG/hang"; sleep 1
check "hung: /health does not answer" '! health'
supervise ensure MIN_UPTIME=0 HANG_AFTER=0
check "outcome recovered, reason hung" '[[ $(outcome outcome) == recovered && $(outcome reason) == *hung* ]]'
check "serves /health again" health

echo "16. a server on an IP the machine no longer uses is moved to the current one"
fake env HOLD_MIN=0 bash "$OPSI/stop.sh" >/dev/null
fake bash "$OPSI/start.sh" local >/dev/null
check "started on 127.0.0.1" '[[ $(systemctl --user show -p Environment --value $(unit)) == *HOST=127.0.0.1* ]]'
supervise ensure IP_CHANGE_AFTER=0
check "outcome recovered, reason IP" '[[ $(outcome outcome) == recovered && $(outcome reason) == *IP* ]]'
check "now on the network IP" '[[ $(systemctl --user show -p Environment --value $(unit)) == *HOST=$HOST* ]] && health'

echo "17. a rollback swap cut off between its renames: the package is put back"
fake env HOLD_MIN=0 bash "$OPSI/stop.sh" >/dev/null
mv "$PKG" "$PKG.new"
supervise ensure
check "package restored" '[[ -d $PKG && ! -e $PKG.new && $(cat $PKG/.cloudcli-build) == *installed=good-1 ]]'
check "running" health

echo "18. a new build fails with no rollback copy: one report, repeats counted"
fake env HOLD_MIN=0 bash "$OPSI/stop.sh" >/dev/null
rm -rf "$DATA/rollback"; make_build "$PKG" exit bad-4
n="$(reports)"
supervise ensure
check "outcome failed" '[[ $(outcome outcome) == failed && $(outcome count) == 1 ]]'
supervise ensure
check "second failure counted, no new report" '[[ $(outcome count) == 2 && $(reports) == $((n + 1)) ]]'
check "report lists the repeat" 'grep -q "again at" "$(outcome report)"'

echo
if (( FAILED )); then echo "SUPERVISE TESTS FAILED"; exit 1; fi
echo "SUPERVISE TESTS PASSED"
