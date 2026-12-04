#!/usr/bin/env bash
# End-to-end test of ops/supervise.sh, start.sh and stop.sh against a fake CloudCLI: a fake home,
# a fake npm global root with a tiny server as the "build", a fake claude, and a throwaway git
# repo for the live/ tags. The real service, ~/.cloudcli and the real repo are never touched.
#   bash ops/tests/supervise.sh      (about 3 minutes)
set -uo pipefail

OPS="$(cd "$(dirname "$0")/.." && pwd)"
T="$(mktemp -d)"
H="$T/home"; PREFIX="$T/prefix"; PKG="$PREFIX/lib/node_modules/@cloudcli-ai/cloudcli"
DATA="$H/.cloudcli"; REPO="$T/repo"
HOST="$(ip -4 route get 1.1.1.1 | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}')"
PORT=$((39000 + RANDOM % 900))
NODE="$(command -v node)"
FAILED=0; RUN=0; IMPOSTOR=""

cleanup() {
  [[ -n "$IMPOSTOR" ]] && kill "$IMPOSTOR" 2>/dev/null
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

supervise() {
  RUN=$((RUN + 1))
  timeout 180 systemd-run --user --wait --pipe --quiet --collect --unit="cloudcli-test-sv-$$-$RUN" \
    -E HOME="$H" -E PATH=/usr/bin:/bin -E SERVER_PORT="$PORT" -E HEALTH_WAIT=15 -E STABLE_WAIT=10 \
    /bin/bash "$REPO/ops/supervise.sh" "$1"
}
fake() { env HOME="$H" PATH=/usr/bin:/bin SERVER_PORT="$PORT" "$@"; }

# A "build": its server.js behaves as `mode` says (ok, exit at once, or crash after 6 s).
make_build() {   # dir mode installed-label
  rm -rf "$1"; mkdir -p "$1"
  echo "$2" >"$1/mode"
  echo "commit=$COMMIT installed=$3" >"$1/.cloudcli-build"
  cat >"$1/server.js" <<'JS'
const mode = require('fs').readFileSync(__dirname + '/mode', 'utf8').trim();
if (mode === 'exit') { console.log('fake build: exits at start'); process.exit(1); }
require('http').createServer((q, r) => r.end(q.url === '/health' ? '{"status":"ok"}' : '{}'))
  .listen(Number(process.env.SERVER_PORT), process.env.HOST, () => console.log('fake build: up'));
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
echo "fake service on $HOST:$PORT"

echo "1. restart, good build"
supervise restart
check "outcome ok" '[[ $(outcome outcome) == ok ]]'
check "serves /health" health
check "known-good build recorded" '[[ $(cat $DATA/good-build) == *installed=good-1 ]]'
check "live/ tag on its commit" '[[ $(git -C $REPO tag -l "live/*" | wc -l) == 1 ]]'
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

echo "6. a known-good build cannot start (port taken): no rollback, then the watchdog recovers"
fake env HOLD_MIN=0 bash "$REPO/ops/stop.sh" >/dev/null
python3 -m http.server "$PORT" --bind "$HOST" >/dev/null 2>&1 & IMPOSTOR=$!; sleep 1
rm -rf "$DATA/rollback"; make_build "$DATA/rollback/cloudcli-before-other" ok other   # must not be used
supervise restart
check "outcome failed" '[[ $(outcome outcome) == failed ]]'
check "report says why it was not rolled back" 'grep -q "has passed these checks before" "$(outcome report)"'
check "failed unit is stopped, not left crash-looping" '[[ ! -f $DATA/server.unit ]]'
kill "$IMPOSTOR"; IMPOSTOR=""; sleep 1
supervise ensure
check "watchdog brought it back" '[[ $(outcome outcome) == ok && $(outcome trigger) == ensure ]]'
check "serves /health" health

echo "7. the watchdog leaves a running server alone"
before="$(unit)"; supervise ensure
check "same unit, no new start" '[[ $(unit) == "$before" ]]'

echo "8. stopped without a start (today's failure): the watchdog brings it back"
fake env HOLD_MIN=0 bash "$REPO/ops/stop.sh" >/dev/null
supervise ensure
check "running again" health

echo "9. a deliberate stop holds the watchdog off; start.sh clears the hold"
fake bash "$REPO/ops/stop.sh" >/dev/null
supervise ensure
check "still stopped" '! health && [[ ! -f $DATA/server.unit ]]'
fake bash "$REPO/ops/start.sh" >/dev/null
check "hold cleared by start.sh" '[[ ! -f $DATA/hold ]]'
check "running" health

echo "10. stop.sh refuses inside the service"
saved="$(unit)"; echo "cloudcli-test-guard-$$" >"$DATA/server.unit"
out="$(systemd-run --user --wait --pipe --quiet --collect --unit="cloudcli-test-guard-$$" -E HOME="$H" -E PATH=/usr/bin:/bin \
  /bin/bash "$REPO/ops/stop.sh" 2>&1)"
check "stop.sh inside its unit refuses" '[[ $out == *"restarts the service from a unit of its own"* ]]'
echo "$saved" >"$DATA/server.unit"
check "service untouched" health

echo "11. a new build fails with no rollback copy: one report, repeats counted"
fake env HOLD_MIN=0 bash "$REPO/ops/stop.sh" >/dev/null
rm -rf "$DATA/rollback"; make_build "$PKG" exit bad-4
n="$(reports)"
supervise ensure
check "outcome failed" '[[ $(outcome outcome) == failed && $(outcome count) == 1 ]]'
supervise ensure
check "second failure counted, no new report" '[[ $(outcome count) == 2 && $(reports) == $((n + 1)) ]]'
check "report lists the repeat" 'grep -q "failed again" "$(outcome report)"'

echo
if (( FAILED )); then echo "SUPERVISE TESTS FAILED"; exit 1; fi
echo "SUPERVISE TESTS PASSED"
