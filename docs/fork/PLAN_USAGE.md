# Plan usage pill

A live readout of the claude.ai plan's 5-hour window in the composer's toolbar row: `38% · 2h14m`
(percent used, time until the window resets). Claude only: a Codex, Cursor or OpenCode session shows
no pill.

## Where the numbers come from

The Claude CLI knows the plan's utilization in two ways, and the server uses both.

| Source | When | Units |
|---|---|---|
| `rate_limit_event` on a run's stream (`rate_limit_info`) | after an API response, whenever a window's rounded %, reset, status or threshold moves | `utilization` a **fraction** (usually 0-1, can pass 1), `resetsAt` **epoch seconds** |
| `query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })` on a live process | asked by the server, at most once a minute, only while a client watches | `utilization` a **percentage** 0-100, `resets_at` **ISO 8601** |

`rate_limit_info` carries a top-level `status`/`utilization`/`resetsAt` for the window named by
`rateLimitType` (the one currently limiting) and, in CLI 2.1.332, an undocumented
`unifiedWindows: { five_hour?, seven_day?, ... }` with each window's own figures. The 5-hour figures
are taken from `unifiedWindows.five_hour` when present, else from the top level when
`rateLimitType` is `five_hour`. Other windows are not read: nothing shows them.

The usage request is a control request on a process that is already running. It sends no prompt,
costs no tokens and creates no session; the CLI answers from the claude.ai usage endpoint, with a
cache of its own. The server never starts a process to ask: with nothing running, the last value
stands with the time it was observed, and the client hides it once it is stale.

The method is experimental and may change or go away in any SDK release. Its answer is checked at
the boundary (`parseUsageResponse`). A missing method, an answer of the wrong shape, or an account
the plan limits do not apply to (`rate_limits_available: false`: an API key, Bedrock, Vertex) turns
the request off for the life of the server, logged once; the stream's events keep the pill going.
A refused or unanswered request is skipped and tried again a minute later.

## Server

`server/modules/providers/list/claude/claude-plan-usage.ts`, one object built by
`createPlanUsageService`:

```
state:  snapshot { fiveHour: { utilization %, resetsAt ms } | null, observedAt } | null
        subscribers, refresh timer, lastAskedAt, inFlight, disabled, logged reasons
in:     observeRateLimit(info)   <- HeldClaudeProcess.handleMessage, every rate_limit_event
        refresh()                <- on subscribe, then timed from the last request while anyone subscribes
out:    subscriber.send('{"kind":"plan_usage","usage":...}') on every observation, and on subscribe
```

- Both sources are converted into the same window, so nothing downstream knows which one spoke.
  Only what the pill shows is kept and sent: no status, no other windows.
- The refresh is throttled by `lastAskedAt` (one request a minute however many clients watch),
  never overlaps itself, and is skipped when no process is live. Its timer runs only while there
  are subscribers.
- The live query comes from the runtime's registry: `claudePlanUsage` is built in
  `claude-runtime.provider.ts` with the first registered process whose stdin is open
  (`HeldClaudeProcess.liveQuery`). The request is bounded like every other control request
  (`requestPlanUsage` in `claude-query-control.ts`).

### Socket protocol

| Direction | Frame |
|---|---|
| client -> server | `{ type: 'plan-usage.subscribe' }`, `{ type: 'plan-usage.unsubscribe' }` |
| server -> client | `{ kind: 'plan_usage', usage: { fiveHour, observedAt } \| null }` |

A subscribe is answered with the current value at once, so there is no HTTP endpoint. The client
subscribes when its socket opens and again after a reconnect; a closed socket is unsubscribed.

## Client (chat module)

| File | Role |
|---|---|
| `utils/planUsage.ts` | Pure: whether the value is current (before its reset, observed within the last 5 hours), its level (`normal`, `high` above 80%, `limit` at 100% or rejected), the countdown text (`2h14m`, `1h05m`, `42m`, rounded up), and when the text next changes. Unit-tested. |
| `hooks/usePlanUsage.ts` | Subscribes while enabled and connected, and keeps the last snapshot. |
| `composer/PlanUsagePill.tsx` | The pill (`data-slot="composer-plan-usage-pill"`, `data-level`). It re-renders when its text next changes (a timer aimed at that moment, never a poll), and renders nothing for an unknown or stale value. |

- High usage takes `text-primary`, a reached limit `text-destructive` with `full · 1h05m`
  (`已满 · 1h05m`). The countdown keeps the same compact units in every language.
- ChatComposer shows it for Claude (`showPlanUsage`), beside the token pill. The night theme styles
  the toolbar pills by their data-slot hooks; this one has its own for that.

## Tests

- `server/modules/providers/tests/claude-plan-usage.test.ts`: parsing both sources, merging, the
  throttle, overlap, the fallbacks (missing method, malformed answer, plan limits unavailable,
  refused request), subscribe and broadcast, the timer, and a `rate_limit_event` reaching the service
  through a scripted run whose live process then answers the refresh.
- `src/modules/chat/tests/planUsage.test.ts`: countdown, staleness, levels, next tick.
