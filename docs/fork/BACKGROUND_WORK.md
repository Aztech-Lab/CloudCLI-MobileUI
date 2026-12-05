# Background work in a Claude session

How a Claude session keeps running work (background agents, workflows, backgrounded commands, monitors, wake-ups) while the person goes on chatting, as the official Claude Code client does. The user-facing behaviour is described in the README; this note is for whoever changes the server side.

## The rule

A Claude CLI process is never killed to make room for the next message while it has work running. The next message goes **into the same process**:

- while Claude is replying, as a **steer** (read at the next tool-call boundary, or at once with "Send now");
- while the process only holds background work, as an **adopted turn** of its own;
- while the CLI runs a **relay turn** of its own (background work reporting in), as a steer into that turn.

Only an edit (which resumes the conversation partway) needs a fresh process, and the client asks before it ends running work.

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

## Project folder

Every provider run passes `providerRuntimeService.run`, which checks the run's folder (`cwd`, else `projectPath`) before any provider spawns: it must exist and be a directory. Otherwise the writer gets an error row (`errorCode: project_folder_missing`, `project_folder_not_directory` or, for any other stat failure such as a permission, `project_folder_unreadable`; `errorParams: { folder }`, translated as `chat:errors.<code>`), and the caller is refused with `PROJECT_FOLDER_UNAVAILABLE` (HTTP 422 on the agent API). Without this, the Claude SDK reports a missing cwd as "Claude Code native binary not found".

## Tests

`server/modules/providers/tests/`: `claude-adopt-held` (adoption, watchdogs, doomed messages, relay accounting, Stop), `claude-hold-account` (the hold decision on its own), `claude-background-work` (tracker), `claude-runtime-hold` (the hold), `claude-steer`, `sessions.service` (listing); `server/modules/websocket/tests/chat-adopt-held`, `chat-background-subscribe`, `chat-run-registry`; `server/modules/scheduled-messages/tests/scheduled-messages-adopt`. Scripted queries spread `fixtures/claude-query-controls.ts` (`idleQueryControls()`) under their own behaviour, so every stand-in has the SDK's whole control surface.
