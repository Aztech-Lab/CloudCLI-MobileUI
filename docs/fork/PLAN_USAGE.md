# Plan usage pill

A live readout of the claude.ai plan's 5-hour window in the composer's toolbar row: `38% · 2h14m`
(percent used, time until the window resets). Claude only: a Codex, Cursor or OpenCode session shows
no pill.

## Where the numbers come from

The Claude CLI knows the plan's utilization in two ways, and the server uses both.

| Source | When | Units |
|---|---|---|
| `rate_limit_event` on a run's stream (`rate_limit_info`) | after an API response, whenever a window's rounded %, reset, status or threshold moves | `utilization` a **fraction** (usually 0-1, can pass 1), `resetsAt` **epoch seconds** |
| `query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })` on a live process | asked by the server only while a client watches and the reading is over 10 minutes old (runs keep it fresh through their events) | `utilization` a **percentage** 0-100, `resets_at` **ISO 8601** |

`rate_limit_info` carries a top-level `status`/`utilization`/`resetsAt` for the window named by
`rateLimitType` (the one currently limiting) and, in CLI 2.1.332, an undocumented
`unifiedWindows: { five_hour?, seven_day?, ... }` with each window's own figures. The 5-hour figures
are taken from `unifiedWindows.five_hour` when present, else from the top level when
`rateLimitType` is `five_hour`. Other windows are not read: nothing shows them.

The usage request is a control request on a process that is already running. It sends no prompt,
costs no tokens and creates no session; the CLI answers from the claude.ai usage endpoint, with a
cache of its own. The server never starts a process to ask: with nothing running, the last value
stands with the time it was observed, and the client hides it once it is stale.

Checked once on the real machine (2026-11-29, a query with streaming input and no message ever
sent): the answer has `session`, `subscription_type`, `rate_limits_available`, `rate_limits` and
`behaviors`; `rate_limits.five_hour` is `{ utilization: number (percent), resets_at: ISO string, ... }`
and matches `rate_limits.limits[kind=session].percent`; a second request within seconds is answered
from the CLI's cache. No stream message and no transcript came of it.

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
- The refresh is throttled by the fresher of `lastAskedAt` and the last reading (at most one request per 10 minutes however many clients watch, none while runs report),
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
| `utils/planUsage.ts` | Pure: whether the value is current (before its reset, observed within the last 5 hours), its level (`high` above 80%, else `normal`), the whole percent (at most 100), the countdown (`2h14m`, `1h05m`, `42m`; rounded up so it never reads `0m`), and when the text next changes. |
| `hooks/usePlanUsage.ts` | Subscribes while mounted and connected; keeps the last snapshot and when it arrived. |
| `composer/PlanUsagePill.tsx` | The pill. It re-renders when its text next changes (a timer aimed at that moment, never a poll) and renders nothing for an unknown or stale value. A readout: no tap action, no popover. |
| `hooks/useNarrowComposer.ts` | True below `sm`; the mode pill then shows its short name. |

- The text is `<percent>% · <countdown>` in every state and every language, at the limit too
  (`100% · 1h05m`): there is no separate limit state. Above 80% it takes `text-primary`. The
  accessible label is translated (`composer.planUsage.label`).
- Hooks: `data-slot="composer-plan-usage-pill"` (with `data-level` `normal` or `high`) on the pill,
  `data-slot="plan-usage"` on its visible text.
- ChatComposer shows it for Claude (`showPlanUsage`) right after the mode pill, so the row reads
  model, mode, plan usage, send. It replaced the context-token pill, which is gone with its
  `/cost` shortcut; `/cost` itself still shows the token breakdown.
- BP Night gives it the other pills' look by naming its slot in their rules: white like the model
  pill, and at `data-level="high"` the mode pill's pink, the theme's accent for pills (the theme
  colours every pill through `--pill`, so `text-primary` alone would not reach it).
- Room at 466px (BP Night): attach, commands, model (`Opus 5.5 · High`), mode, plan usage and send
  must share one row. The plan usage is about 50px wider than the token pill was, so the mode pill
  gives that back: below `sm` it shows its short name (`codex.modesShort`: `Ask` for `Default Mode`,
  `Bypass` for `Bypass Permissions`) in languages that have one, else its full name, never another
  language's. Measured in headless Chrome: every state fits on one row with nothing truncated, the
  widest Claude case (`Bypass`, `100% · 4h59m`) with 3px to spare.

## Tests

- `server/modules/providers/tests/claude-plan-usage.test.ts`: parsing both sources, merging them, the
  throttle, overlap, the fallbacks (missing method, malformed answer, plan limits unavailable,
  refused request), subscribe and broadcast, the timer, and a `rate_limit_event` reaching the service
  through a scripted run whose live process then answers the refresh.
- `src/modules/chat/tests/planUsage.test.ts`: countdown, staleness, levels, next tick.
- `src/modules/chat/tests/composerNarrowLabels.test.tsx`: the short mode name on a phone, and the pill's one form.
- `src/modules/chat/tests/planUsagePill.test.tsx`: subscribe and unsubscribe, the frame shown, the
  minute tick, the accent, hiding at the reset and for a stale value.
