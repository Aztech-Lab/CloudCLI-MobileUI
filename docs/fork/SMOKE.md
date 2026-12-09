# Smoke check

An end-to-end check of a **built** CloudCLI, run after `npm run build` and before anything is
installed. Unit tests check pieces; this checks that the assembled app still shows a transcript.
It exists because a deploy nearly shipped a client that stored a new WebSocket frame as a
transcript row, which left every Claude session empty while all unit tests passed.

```bash
npm run smoke                                 # checks this checkout's dist/ and dist-server/
node scripts/smoke/run.mjs --app <checkout>   # checks another built checkout
```

It prints one PASS/FAIL line per step and exits 0 only when every step passed (2 when the app is
not built). A passing run takes about 15 seconds; a check that waits in vain fails after 10.
Requirements: Node 22 (its built-in `WebSocket` drives Chrome), `/usr/bin/google-chrome` and a
systemd user manager. No dependencies.

## Isolation

Everything lives in one temp root (`$TMPDIR/cloudcli-smoke-*`), removed at the end, also after a
failure or Ctrl-C:

- The server runs `dist-server/server/index.js` with a fresh `HOME` and `DATABASE_PATH`,
  `CLAUDE_CONFIG_DIR`, `WORKSPACES_ROOT` and the writable `XDG_*` directories inside it, on a
  random free `127.0.0.1` port. It never sees `~/.cloudcli`, `~/.claude`, port 3001 or the
  production unit. Its `PATH` holds only Node and `/usr/bin:/bin`, so it finds no Claude CLI and
  no credentials: a sent message ends at once in an error row.
- The server counts as up only when its own process answers: the listener on the port must be
  the unit's main process (`ss`, `systemctl show -p MainPID`). The port is found free a moment
  before the server binds it, so a run going on at the same time (another session testing) can
  take it first; the server then exits on `EADDRINUSE` while the other run's server answers in
  its place, and the run would talk to a server that disappears with the other run (seen as a
  page that never came up in 30 s). A lost port is retried with a new one, three times.
- Chrome runs headless on its own profile and HOME, with `--password-store=basic` and no session
  bus, and picks its own DevTools port.
- Both run as transient `systemd-run --user` units named `cloudcli-smoke-<id>-server|chrome`, each
  with `MemoryMax=2G`, `MemorySwapMax=0` and `CPUQuota=100%`, and are stopped at the end.

## Steps

`scripts/smoke/steps.mjs` holds the steps as data (a name and a check); `run.mjs` runs them in
order and stops at the first failure.

| Step | Checks |
|---|---|
| synthetic project is written | two Claude sessions as JSONL (user and assistant turns, a thinking block, a Bash call and its result), before the server starts |
| server starts in isolation | the server answers `/api/auth/status` within 30 s; its unit is still alive |
| test user registers | a user registered and onboarded through the first-run API |
| headless chrome starts | Chrome is up; a 466×678 touch page (the folded Surface Duo) is open |
| home: login, the sidebar lists both sessions | the login form signs in; both session titles are shown in the sidebar (the drawer on a phone) |
| open a session: its transcript renders | tapping a session shows its user turn, tool call and final answer; no `[SessionStore]` error; no "Continue your conversation" empty state |
| reload: the session renders on a fresh load | the same, loading `/session/<id>` as a new document (a reload, a PWA resume): the socket's first frames arrive while the session is in view |
| send: the user row appears, earlier rows stay | a message typed and sent appears as a row, the run ends (with its error row) and the composer is idle; every row from before is still there |
| conversations: a session with a new turn moves to the top, live and after a reload | with the Conversations tab open, a turn appended to the older session's transcript moves its row to the top with age `<1m`, without a reload; after a reload it is still there (see SESSION_ACTIVITY.md) |
| spanned 890×626: the session renders | the same session, loaded in a second page at 890×626, shows its rows |

The reload step is the one that catches the bug this check was written for (2ea8e8d1: the plan
usage frame stored as a row of the viewed session): opened from the sidebar the session rendered,
because that frame had arrived before any session was in view.

Throughout, every uncaught exception, `console.error`/`console.assert` and error-level log entry
the browser reports fails the step it happened in, unless `ALLOWED_ERRORS` in `steps.mjs` names it
for that step; a comment above each entry says why it is expected. Today that is only the two
requests the app makes once on its first, logged-out load (plugin list, TaskMaster status), which
answer 401.

## Files

| File | Role |
|---|---|
| `scripts/smoke/run.mjs` | Entry point and runner: step loop, per-step timeout and error check, report, cleanup. |
| `scripts/smoke/steps.mjs` | The steps and the allow-list of expected browser errors. |
| `scripts/smoke/sandbox.mjs` | The temp root, the two systemd units, the free port. |
| `scripts/smoke/seed.mjs` | The synthetic transcripts, a turn appended to one, and the test user. |
| `scripts/smoke/cdp.mjs` | A minimal CDP client (page, tap, type, poll) and the browser error log. |
| `scripts/smoke/perf.mjs` | The launch bench (below). |

## Perf

`node scripts/smoke/perf.mjs [--bench launch|long] [--app <dir>] [--runs 5] [--cpu 4] [--profile]`
reuses the sandbox on the folded Duo with the CPU slowed `--cpu` times and the HTTP cache off, and
prints one JSON line.

- `launch` (default): a cold load of the first synthetic session, one warm-up load, then the median
  of `--runs`: when the transcript showed (`transcriptMs`), first contentful paint, the JavaScript
  fetched (raw KB and files) and Chrome's script, style, layout and task time.
- `long`: a 1,000-row synthetic session (`longSession` in seed.mjs: requests, thoughts, tool calls,
  markdown answers with code blocks and tables). It opens it, pages in older rows to 300 by
  scrolling to the top, flings through them, types 40 characters into the composer and takes five
  new turns written to the transcript. Each phase reports its long tasks, frames that missed a
  vsync (`jankFrames`), the 95th-percentile frame and where the main thread's time went (script,
  style, layout); typing also reports key-to-frame latency.
- `--profile` adds, per phase of `long`, the functions with the most CPU time; a native call (a
  forced layout behind `getBoundingClientRect`) counts toward the script that made it. Positions
  are of the built files: build with `--sourcemap` into the `--app` root to map them back.

To compare two builds, give each its own `--app` root (`dist/`, `dist-server/`, `package.json` and a
`node_modules` link) and interleave the runs.

## In the deploy

`fork/build.sh` runs it from the repository root after `npm run build` and installs nothing when it
fails. It needs no extra limits around it: the server and Chrome carry their own.
