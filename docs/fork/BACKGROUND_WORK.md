# Background work in a Claude session

How a Claude session keeps running work (background agents, workflows, backgrounded commands, monitors, wake-ups) while the person goes on chatting, as the official Claude Code client does. The user-facing behaviour is described in the README; this note is for whoever changes the server side.

## The rule

A Claude CLI process is never killed to make room for the next message while it has work running. The next message goes **into the same process**:

- while Claude is replying, as a **steer** (read at the next tool-call boundary, or at once with "Send now");
- while the process only holds background work, as an **adopted turn** of its own;
- while the CLI runs a **relay turn** of its own (background work reporting in), as a steer into that turn.

Only an edit (which resumes the conversation partway) needs a fresh process, and the client asks before it ends running work.

## One process per session

**Invariant: CloudCLI never has two Claude CLI processes on one session key.** A process counts
from the moment it is started until the operating system has reported its exit, whatever its
stdin is doing. Concurrency lives elsewhere and is untouched: different sessions run side by side,
and inside one process the CLI runs subagents, background agents, workflows, Monitors and
wake-ups; side questions and forks run in their own read-only processes on their own keys.

### Why it broke (EHR-RSI report, 2026-12-05)

One conversation had up to 9 `claude --resume` processes at once. Each repeated actions (a result
written into the notes 9 times, a cross-session message received by every copy), their background
tasks were shown as running forever, and every message resumed a 188 MB transcript again. Causes:

1. The runtime adopted a send into the held process only when the client set `options.adoptHeld`.
   Every other send (a slash command, a retry, a queued or scheduled message without the flag, a
   held process whose stdin had already been closed) let the old process go and started another.
2. "Letting go" wrote the `stop_task`s and closed stdin at once, without waiting for the stops to
   arrive (31 × "Error interrupting superseded run ... Query closed before response received").
3. Nothing made sure a process that was let go actually exited: the supersede path, the idle
   ceiling and a full Stop only closed stdin. A CLI with background work outlives its stdin, and
   starts relay turns of its own whenever that work reports in: an orphan, invisible to CloudCLI
   and still writing to the transcript (one heartbeat task kept a 16:32 process alive until 21:35).
4. When a process died, nothing told the clients its tasks had ended; worse, an orphan folded its
   task events into the tracker entry of the process that replaced it, so they were never cleared.

### The rules

- **A send goes into the live process when it can.** For every send a person makes through the
  chat gateway (`options.adoptable`) that is not an edit, the runtime tries `adoptTurn` on the
  session's held process first; `applyLiveOptions` carries the model, effort and permission mode
  over. The client's `adoptHeld` no longer decides this. Slash content is still never adopted (the
  CLI does not echo it under our uuid).
- **Refused with background work running: nothing is stopped.** When the held process cannot take
  the send while it still has tracked tasks, the runtime throws `ADOPT_UNAVAILABLE` (as before)
  and the client puts the message back and asks. `options.adoptHeld === false` is now the client's
  explicit "stop the work and send" (the dialog's Send, or the retry after a refusal); only then
  does a refused send replace a process that has work. Runs that are not adoptable (agent API,
  commit messages) have nobody to ask and replace the process as before.
- **Replacing a process ends it for sure, and the new one starts after.** An edit, a refused send
  with consent, a send after a full Stop, or a non-adoptable run first retires every process the
  session still has (`SessionProcesses.retireAll`) and only then starts the new one. Retiring
  (`HeldClaudeProcess.retire`) is one ordered sequence:
  1. hand the stream to the new run's writer, and go quiet: no relay turn is announced and no
     transcript row is forwarded, only task status;
  2. send `stop_task` for every tracked task and **wait for the answers** (bounded, 5 s);
  3. interrupt a turn the CLI is in (bounded), since the SDK holds stdin open until a turn ends;
  4. close stdin; the exit watchdog below takes it from there;
  5. resolve once the OS reported the exit. A process that has not exited within the watchdog's
     whole window fails the new run with an error instead of starting a second process.
- **Every process that is let go is made to exit.** Closing stdin (end of a turn with nothing
  held, the idle ceiling, Stop all, a full Stop, retiring) arms an exit watchdog: if the process
  has not exited `EXIT_GRACE_MS` (10 s) later, `instance.close()` ends it (the SDK sends SIGTERM 2 s
  later and SIGKILL 5 s after that). A CLI only outlives its stdin when it has background work we
  decided to let go of, which is exactly the orphan.
- **A process's tasks end with it.** When a process exits, or a full Stop drops its tracker entry,
  every task it still had outstanding is reported on its writer as `task_status`
  `{ event: 'notification', status: 'stopped' }`, which settles the task's card the way a real
  stop does, and the tracker entry, the running-sessions list and the history cache are cleared.
- **The Shell tab only warns.** Opening the Shell tab on a Claude session the chat is running
  prints a notice under the "Resuming" line (two processes on one conversation both write to it);
  `claude --resume` still starts.

### Where it lives

| Piece | Where |
|---|---|
| Which processes a session has (from start until exit), retiring them all | `claude-session-processes.ts` (`SessionProcesses`: `track` from `addSession`, `retireAll`) |
| Adopt or refuse or replace, for one send | `claude-runtime.provider.ts`: `sendIntoLiveProcess`, called by `queryClaudeSDK` |
| The exit (from the SDK's `onProcessSpawned` / `onProcessExit` hooks), the exit watchdog | `claude-process-exit.ts` (`ProcessExit`) |
| The retire sequence | `HeldClaudeProcess.retire` |
| Reporting a dead process's tasks as stopped | `HeldClaudeProcess.reportTasksEnded` |
| The Shell tab notice | `shell-websocket.service.ts` (`isSessionLiveInChat` dependency) |

The exit comes from the child process itself: `query()` ends its message stream as soon as
`close()` is called, while the child may live up to 7 s longer, so the end of the stream is not
proof of exit. The SDK reports the child's pid and its `exit` through two options it calls but does
not type (`onProcessSpawned`, `onProcessExit`, SDK 0.3.333). `claude-process-exit.test.ts` drives
the real SDK against a fake CLI (`tests/fixtures/fake-claude-cli.mjs`) and fails if an SDK upgrade
stops calling them. A process for which no spawn was reported (the SDK failed before spawning, or a
scripted query in a test) has exited once its stream has ended.

The run registry admits one run per session (`RUN_IN_PROGRESS`), and every caller that starts a
Claude run for a session goes through it (chat, queued and scheduled messages, the agent API), so
two sends never retire and start in parallel on one key.

**A steered message's card in the composer** (`useChatComposerState`) stays with the session it was
sent into until the message is settled; switching sessions only hides it. It used to be dropped on
the way out, which lost a message the agent had not read yet: it was in neither the transcript nor
the composer when the user came back, and if the run then ended without it, nothing put it back.
Settling, by what the client knows:

- the live echo (`delivered`), the server's answers (`accepted`, `refused`, a withdraw's), as before,
  for any session, open or not: a refusal still sends the message as that session's next turn;
- back at the session, the transcript: a card whose message a user row holds (`rowId`) was
  delivered and goes (a switched-away tab may get no live echo);
- once the session's transcript has been read from the server since it was opened
  (`historyReadFor` in `useChatSessionState`, set only when the read really landed) and no turn
  runs, a card still unread is one the run ended without: it goes back into the composer. Never
  before that read, or a message the agent did read could come back and be sent twice.

## Modules (`server/modules/providers/list/claude/`)

| Module | Responsibility |
|---|---|
| `claude-runtime.provider.ts` | The registry of live processes by session, completing a run's SDK options (hooks, permission callbacks, MCP servers), and the runtime's entry points (`run`, `abort`, `steer`, `stopAllBackgroundWork`, `holdsSession`, ...). |
| `claude-held-process.ts` | `HeldClaudeProcess`: one live CLI process and everything that happens in it. |
| `claude-process-exit.ts` | `ProcessExit`: when a process has really exited (the SDK's spawn/exit hooks), and the watchdog that closes one that was let go. |
| `claude-session-processes.ts` | `SessionProcesses`: every process a session has from start until exit; `retireAll` before a new one starts. |
| `claude-hold-account.ts` | `HoldAccount`: whether stdin stays open once a turn has ended, from the evidence the turn left (a launch of lasting work, task events, relays owed after an adoption, a hold carried into an adopted turn). It decides; the held process owns the timers and the release. |
| `claude-query-control.ts` | The control requests sent to a live process (`setModel`, `cancelAsyncMessage`, `backgroundTasks`, `stopTask`, ...), each bounded, a rejection read as a refusal. |
| `claude-background-work.ts` | What a turn leaves running: `startsBackgroundWork`, the background-task tracker, the main-thread tool calls in flight. |
| `claude-prompt-stream.ts` | The held stdin stream: a turn's prompt, then parked open so the CLI keeps running and later messages can be pushed into it. |
| `claude-sdk-options.ts` | What a process is started with: environment, SDK options (`resolveRunSdkOptions`, for a new process and for an adoption alike), effort (also applied live), hold bounds. |
| `claude-token-budget.ts` | Reading the context-window budget off the stream. |
| `claude-plan-usage.ts` | Claude's sources for the plan-usage service: `rate_limit_event` and the usage control request (see PLAN_USAGE.md). |

`server/modules/providers/services/project-folder.service.ts` checks the project folder before any provider spawns (see below).

## `HeldClaudeProcess`

One object per CLI process, created for each run and registered under the session key (`activeSessions`). It owns:

- **the writer binding**: every client-facing event goes through `writer`, which an adoption hands to the adopting run's writer;
- **the turn state** (below);
- **the hold**: after a turn's `result`, stdin stays open while work is outstanding (tracked tasks, or the launch rule for tools that report no task), bounded by the idle ceiling (30 min) or, while a tracked task runs, `CLOUDCLI_BG_MAX_HOLD_MS` (12 h). Its `HoldAccount` decides (`settle`), the process arms the timers and releases;
- **steering**: steered message ids, their echoes, the follow-up turn for unread ones, withdrawal;
- **adoption**: an `AdoptAttempt` (its bounded control requests, and the undo steps of its live option changes: permission mode with the tool checks, model, effort), the hand-over of the turn to the adopting writer, the pickup watchdogs;
- **how the run ends**: `drive` (the stream), `fail`, `dispose`.

The registry reads its `status`, `inputReleased` and side-question counters, and calls its methods: `steer`, `cancelSteer`, `adoptTurn`, `interruptTurn`, `canInterruptTurnOnly`, `cancelAdoption`, `cancelPendingAdopted`, `stopAllBackground`, `requestRelease`, `releaseInput`. A process that is not adoptable (agent API, commit messages, unattended runs) refuses adoption, never stops only its turn, and has only its tracked tasks stopped by "Stop all".

### Turn state

Three pieces, each with one meaning:

- `turn`: whose turn the CLI is in, as the client knows it.
  - `{ owner: 'run' }`: the run's own turn, or the hold after it;
  - `{ owner: 'relay' }`: a turn the CLI started on its own after the last one was reported complete, announced with `turn_started`;
  - `{ owner: 'adopted', messageId, read }`: an adopted send's turn; `read` once the CLI echoes the message.
- `reported`: the client has been sent this turn's `complete`.
- `attempt`: an adoption being set up (live option changes in flight, nothing pushed yet).

The phases the rest of the code talks about are combinations of these (`adoptInFlight` and `unreadAdoptedId` are derived from them):

| Phase | `turn.owner` | `reported` | `attempt` |
|---|---|---|---|
| own turn | run | false | — |
| held idle | run | true | — |
| relay turn | relay | false | — |
| relay stopped (Stop sent, CLI still ending it) | relay | true | — |
| adopting | run or relay | any | set |
| adopted, unread | adopted (`read: false`) | false | — |
| adopted, running | adopted (`read: true`) | false | — |

Transitions:

- `result` → `settleTurnResult`: the turn is reported (`reported = true`), a relay or adopted turn returns to `run`, and the hold is decided.
- `init` while held idle (adoptable run, nothing doomed, not aborted, no interrupted turn's `result` still due) → relay turn, `turn_started` sent.
- `adoptTurn` push → adopted, unread; the CLI's echo → running; its `result` → held idle and the adopting run returns.
- `interruptTurn` (Stop of the turn only) → `reported = true` at once (`complete{aborted, backgroundContinues}`), an adoption ends; the CLI's `result` for the interrupted turn then settles nothing more.

## Stop

Every query declares `perTaskStopAffordance`, so an interrupt ends only the current turn and spares background agents and workflows.

- **Stop the turn** (`interruptTurn`, when background work would outlive the turn, or a relay turn runs): stops the tasks the turn is blocking on (foreground), withdraws unread steers and an unread adopted message (`cancel_async_message`), interrupts, and marks whatever the interrupt receipt says is still queued as doomed: if it starts anyway it is interrupted and nothing of it is shown.
- **Full Stop** (nothing would outlive the turn): stops every tracked task, interrupts, releases stdin.
- **Stop all background work**: stops every task; with no turn running, the process is let go too, which also ends untracked work (wake-ups, crons).

## Session listing

`sessionsService.listRunningSessions` lists chat runs, then sessions with background work (`listBackgroundWork`), then sessions the Claude CLI marks busy. A busy session whose process CloudCLI holds (`holdsSession`) is listed as background work, not "Running in the Claude CLI": its relay turn may find its chat run already evicted from the registry (a hold for a wake-up has no tracked task to keep it). Each session is listed once (`runningById`).

## A launch row's status after it was cached

A launch row (`Agent`, `Workflow`) is written when its task starts; its status settles later, when the task's notification lands — as its own turn, or only as a `queue-operation` record when the CLI absorbs it mid-turn. The client's history refresh re-reads only the newest page and keeps older rows as cached, so a launch row read while its agent ran kept `running`, and if the live end frame was missed too (a dropped connection, or no edge for an absorbed notification) the strip's AGENT chip never went away (EHR-RSI report, 2026-12-15: the agent ended 3 minutes after launch, the chip stayed 19 hours).

Every history page therefore carries `backgroundLaunches`: each launch's current `subagent`/`workflow` by its tool id, read from the whole transcript (`backgroundLaunchStates` in `sessions.service.ts`). The session store applies it to every cached and live row on each page it takes, including a refresh that found nothing new (`adoptBackgroundLaunchStates` in `useSessionStore.ts`, `utils/backgroundLaunchStates.ts`). The server's word wins over a live `running` (`resolveBackgroundTaskStatus`), so the chip goes at the next refresh. Tests: `server/modules/providers/tests/history-background-launches`, `src/modules/chat/tests/sessionStoreBackgroundLaunches`.

## Project folder

Every provider run passes `providerRuntimeService.run`, which checks the run's folder (`cwd`, else `projectPath`) before any provider spawns: it must exist and be a directory. Otherwise the writer gets an error row (`errorCode: project_folder_missing`, `project_folder_not_directory` or, for any other stat failure such as a permission, `project_folder_unreadable`; `errorParams: { folder }`, translated as `chat:errors.<code>`), and the caller is refused with `PROJECT_FOLDER_UNAVAILABLE` (HTTP 422 on the agent API). Without this, the Claude SDK reports a missing cwd as "Claude Code native binary not found".

## Tests

`server/modules/providers/tests/`: `claude-one-process` (one process per session: server-side adoption, refusal, the retire order, the exit watchdog, Stop, the idle ceiling, two sessions side by side), `claude-process-exit` (the real SDK against `fixtures/fake-claude-cli.mjs`: the spawn/exit hooks, and OS-level process counts for adopt and edit), `claude-adopt-held` (adoption, watchdogs, doomed messages, relay accounting, Stop), `claude-hold-account` (the hold decision on its own), `claude-background-work` (tracker), `claude-runtime-hold` (the hold), `claude-steer`, `sessions.service` (listing); `server/modules/websocket/tests/chat-adopt-held`, `shell-websocket.service` (the Shell tab notice), `chat-background-subscribe`, `chat-run-registry`; `server/modules/scheduled-messages/tests/scheduled-messages-adopt`. Scripted queries spread `fixtures/claude-query-controls.ts` (`idleQueryControls()`) under their own behaviour, so every stand-in has the SDK's whole control surface. A stand-in models the process's exit too: its stream ends when its stdin is released (or on `close()`), unless the test opts into a process that outlives stdin, since a retire waits for that exit.
