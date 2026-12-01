# Live output tokens

The Claude Code CLI shows how much the current turn has written while it works:
`✻ Thinking… (32s · ↓ 1.4k tokens · esc to interrupt)`. CloudCLI shows the same
count in three places:

| Where | Shows | Slot |
|---|---|---|
| Activity tab above the composer | `ANALYZING… 10s · ↓ 1.4k`, the current turn | `activity-tokens` |
| Agent card header, collapsed or open | `● running · 1m 12s · ↓ 2.3k`, or `✓ 3 tools · 1m 12s · ↓ 2.3k` once finished | `agent-metrics` |
| Agent row in the background-tasks strip | `Agent Survey the repo · 12 tools · ↓ 2.3k` | `bg-task-tokens` |

The count stays hidden until the first token arrives, and the activity tab starts
each turn hidden again. When space runs out (466px), the label or the
description truncates first. The numbers never truncate. Claude only for now.

## Where the numbers come from

Measured on SDK 0.3.311 (CLI 2.1.332):

- **An assistant message's `usage.output_tokens` is not usable.** It is the
  request's usage at `message_start`, a handful of tokens. The CLI writes the
  final figure into its transcript later, which is why the JSONL looks right.
- **`message_delta` stream events carry the exact count** of each main-thread
  request. They only come with `includePartialMessages`, which
  `mapCliOptionsToSDK` now turns on. The content deltas stream in before them.
- **`system/thinking_tokens`** estimates thinking that does not stream as text
  (redacted thinking).
- **Subagents get no stream events.** Their assistant messages arrive one per
  content block, with the same start-of-request usage. `task_progress` and
  `task_notification` report `total_tokens`, which is the agent's context size
  (input + cache + output of its last request), not its output. That is the
  number the CLI shows as "45.2k tokens" on an agent line.
- **Subagent transcripts** (`<session>/subagents/agent-<id>.jsonl`) hold the
  final usage of every request. One row is written per content block, and all
  rows of a request share its message id.

That gives these sources:

| Count | While running | Once finished |
|---|---|---|
| Turn | Finished requests: their exact `message_delta` counts. Request in flight: streamed characters ÷ 4, plus the thinking estimate. | (hidden) |
| Agent | Its blocks' characters ÷ 4: an estimate, streamed by the server | Its transcript's exact sum: one count per message id (history, `subagent.outputTokens`) |
| Agent time | Counted up from its launch row's timestamp | The transcript's first-to-last row span (history, `subagent.durationMs`), else the task notification's `usage.duration_ms` (live) |

Characters ÷ 4 is the same rule the CLI uses for its own live count. When a
request's `message_delta` arrives, the estimate is replaced by the exact count.
After an agent's notification, the client refreshes history, and the exact count
replaces the estimate on its card.

### What partial messages cost

The CLI writes one more JSON line per content delta to the server. That is a few
dozen lines a second while it streams. The server parses them anyway (the SDK
does) and drops them at the top of `HeldClaudeProcess.handleMessage`, once the
meter has read them. They never reach the normaliser, the hold, the background
tracker or a client. The client's frame volume is the `live_tokens` frames
alone: at most two a second.

## Design

```
CLI stream ──► HeldClaudeProcess.handleMessage
                 ├─ init / result ──► OutputTokenMeter.resetTurn()
                 ├─ every message ──► OutputTokenMeter.observe()   (not in a stopped turn)
                 └─ stream_event  ──► dropped here
OutputTokenMeter ──(≤ 1 per 500 ms, only on change)──► writer.send({ kind: 'live_tokens', … })
chat-run-registry: live_tokens is a snapshot kind, so the latest is kept beside the replay log
client useChatRealtimeHandlers (control table) ──► liveTokensStore
  live_tokens ──► apply()   complete ──► endTurn()
ActivityIndicator / SubagentPanel / BackgroundTaskRow subscribe to one number each
```

- **`server/.../claude/claude-output-tokens.ts`**: `OutputTokenMeter`. It
  composes `TurnCount` (finished requests plus the `RequestCount` in flight),
  per-agent character counts, and a leading-and-trailing `Throttle`. Stream
  event types and delta types are dispatch tables. Each frame is a full
  snapshot: `{ turnOutputTokens: number | null, agentOutputTokens: { [toolUseId]: n } }`.
  A lost or replayed frame is corrected by the next one. An agent leaves the
  snapshot at its `task_notification`.
- **`chat-run-registry.service.ts`**: `SNAPSHOT_FRAME_KINDS`. A snapshot frame
  replaces the run's previous one instead of being appended to the event log.
  At two a second, appending would push a long run's rows out of the 5,000-event
  replay buffer. Replay merges the snapshot back in by `seq`.
- **`live_tokens` is a control frame.** It is in `MessageKind`, so the client's
  `ControlFrameKind` table does not compile without an owner for it. It is never
  stored as a transcript row.
- **`hooks/useLiveTokens.ts`**: `liveTokensStore`, module-level and keyed by
  session, with listeners per session. A frame replaces the turn's count and
  merges the agents' counts, so an agent that has left the server's snapshot
  keeps its last count. `complete` clears the turn. `useTurnOutputTokens` and
  `useAgentOutputTokens` subscribe to one number each, so a frame re-renders
  only the tab, card or chip that shows it.
- **`hooks/useAgentMetrics.ts`**: picks the agent's time and tokens from the
  table above. The pickers are pure functions, and `useElapsedSeconds` provides
  the ticking clock. A card draws them in its own small `AgentMetrics`
  component, so a tick or a frame re-renders that text, not the card.
- **`hooks/useElapsedSeconds.ts`**: every running clock (the tab and each
  running agent card) counts on one shared one-second timer. Separate timers
  fired in separate tasks: the tab and three agents were four renders, layouts
  and paints a second, where one shared tick is one.
- **`utils/liveMetrics.ts`**: `formatTokenCount`: 0–999 as is, 1.0k–9.9k with
  one decimal, then whole thousands, then the same in M. `formatElapsed` gives
  the activity tab's `42s` or `1m 12s`.
- **History** (`claude-sessions.provider.ts`): `readClaudeSubagentTranscript`
  sums `output_tokens` once per message id and records the last row's time. A
  launch row's `subagent` carries `outputTokens`, and `durationMs` once the
  agent has ended.

## Not done

- **Codex.** Its app-server reports token usage per turn. Wiring that into the
  same frame is future work.
- **A live exact count for agents.** It would mean tailing each running agent's
  transcript on the server. The estimate is replaced by the exact count as soon
  as the agent finishes.
