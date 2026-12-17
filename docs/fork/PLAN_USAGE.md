# Plan usage pill

A live readout of the plan's 5-hour window in the composer's toolbar row: `38% · 2h14m` (percent
used, time until the window resets). A Claude session shows the claude.ai plan's window, a Codex
session the ChatGPT plan's; a Cursor or OpenCode session shows no pill.

## Design

One provider-neutral service per provider, fed by that provider's own sources:

```
        Claude                                   Codex
  rate_limit_event (runs)              account/rateLimits/updated (runs, app-server runtime)
  usage request on a live process      account/rateLimits/read (live child, else a one-off child)
            |                                        |
   claude-plan-usage.ts                     codex-plan-usage.ts          <- parse at the boundary
            \                                        /
             createPlanUsageService({ provider, ask })                   <- plan-usage.service.ts
               snapshot, throttle, timer, fallbacks, frames
                               |
              planUsageRegistry { claude, codex }                        <- plan-usage.registry.ts
                               |
      chat socket: plan-usage.subscribe { provider }  ->  plan_usage { provider, usage }
```

- `server/modules/providers/services/plan-usage.service.ts` owns everything that does not depend
  on the provider: the snapshot, subscribers, the throttle, the refresh timer, the disable and
  log-once rules, and the frame. A provider supplies only `ask()` (one request, already read into
  a `PlanUsageReading`, or null when there is nothing to ask through) and calls `observe(window)`
  with what its runs report.
- Each provider file reads its vendor's shapes into the one `PlanUsageWindow` (`utilization` a
  percentage, `resetsAt` epoch ms), so nothing downstream knows which source spoke. Only what the
  pill shows is kept: no other windows, no status, no credits.
- Each provider has its own snapshot, throttle and subscribers. A socket subscribes to the
  provider of the session it shows, so a Claude-only user never makes the server ask Codex, and
  the reverse.

## The throttle (both providers)

- A request is sent only while at least one socket is subscribed to that provider: once on
  subscribe, then timed from the last request.
- At most one request per 10 minutes (`PLAN_USAGE_REFRESH_MS`), counted from the fresher of the
  last request and the last reading. A reading a run reported counts, so runs that report keep
  the vendor's usage endpoint unasked. A failed request counts too: the next try is an interval
  later, never sooner.
- Requests never overlap.
- A missing method or an answer of an unknown shape turns the request off for the life of the
  server, logged once; the run events keep the pill going. Any other failure (no answer, a refusal,
  a signed-out account) is logged once per kind and tried again an interval later.

## Claude

| Source | When | Units |
|---|---|---|
| `rate_limit_event` on a run's stream (`rate_limit_info`) | after an API response, whenever a window's rounded %, reset, status or threshold moves | `utilization` a **fraction** (usually 0-1, can pass 1), `resetsAt` **epoch seconds** |
| `query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })` on a live process | by the throttle above | `utilization` a **percentage** 0-100, `resets_at` **ISO 8601** |

`rate_limit_info` carries a top-level `status`/`utilization`/`resetsAt` for the window named by
`rateLimitType` (the one currently limiting) and, in CLI 2.1.332, an undocumented
`unifiedWindows: { five_hour?, seven_day?, ... }` with each window's own figures. The 5-hour figures
are taken from `unifiedWindows.five_hour` when present, else from the top level when
`rateLimitType` is `five_hour`.

The usage request is a control request on a process that is already running. It sends no prompt,
costs no tokens and creates no session; the CLI answers from the claude.ai usage endpoint, with a
cache of its own. The server never starts a Claude process to ask: with nothing running, the last
value stands with the time it was observed, and the client hides it once it is stale.

Checked once on the real machine (2026-11-29, a query with streaming input and no message ever
sent): the answer has `session`, `subscription_type`, `rate_limits_available`, `rate_limits` and
`behaviors`; `rate_limits.five_hour` is `{ utilization: number (percent), resets_at: ISO string, ... }`
and matches `rate_limits.limits[kind=session].percent`; a second request within seconds is answered
from the CLI's cache. No stream message and no transcript came of it.

The method is experimental and may change or go away in any SDK release. Its answer is checked in
`parseUsageResponse`. A missing method, an answer of the wrong shape, or an account the plan limits
do not apply to (`rate_limits_available: false`: an API key, Bedrock, Vertex) turns the request off.

Wiring: `claudePlanUsage` is built in `claude-runtime.provider.ts` with the first registered process
whose stdin is open (`HeldClaudeProcess.liveQuery`); `HeldClaudeProcess.handleMessage` passes every
`rate_limit_event` to `observeRateLimit`. The request is bounded like every other control request
(`requestPlanUsage` in `claude-query-control.ts`).

## Codex

Verified against the Codex CloudCLI resolves, the bundled `@openai/codex` **0.169.0** (no user
install on the server's PATH), with `codex app-server generate-json-schema` / `generate-ts` and one
read-only `account/rateLimits/read` against the real account (2026-11-30; it sends no prompt and
costs nothing).

| Source | When | Units |
|---|---|---|
| `account/rateLimits/updated` notification (`AccountRateLimitsUpdatedNotification`) | during a run on the shared app-server child (`CLOUDCLI_CODEX_RUNTIME=appserver`) | `usedPercent` an integer **percentage** 0-100, `resetsAt` **epoch seconds** |
| `account/rateLimits/read` request, params `{ excludeResetCreditDetails: true }` | by the throttle above | same |

Both carry a `RateLimitSnapshot`:

```
{ limitId: string|null, limitName, normalModelSlug, planType, credits, individualLimit,
  spendControlReached, rateLimitReachedType,
  primary:   { usedPercent: int, windowDurationMins: int|null, resetsAt: int|null } | null,
  secondary: { usedPercent: int, windowDurationMins: int|null, resetsAt: int|null } | null }
```

The read's answer is `{ rateLimits: RateLimitSnapshot, rateLimitsByLimitId: { codex: RateLimitSnapshot } | null,
ordinaryUsageAllowed, rateLimitResetCredits, accountId, rateLimitUpsell }`. On the real account
(a ChatGPT plan, signed in) `primary` was the 300-minute window and `secondary` the 10080-minute
(weekly) one, both with an integer `usedPercent` in 0-100 and a 10-digit `resetsAt` that, read as
seconds, fell inside its window; `rateLimits.limitId` was `codex` and `rateLimitsByLimitId` had
only `codex`. The read sent `configWarning`, `remoteControl/status/changed` and `account/updated`
notifications and nothing else.

How it is read (`codex-plan-usage.ts`):

- The 5-hour window is the one whose `windowDurationMins` is 300, whichever slot it is in.
- The read takes `rateLimitsByLimitId.codex`, else the single-bucket `rateLimits` view.
- The notification is sparse ("a window it leaves out keeps its last value") and may be about
  another bucket (a per-model one). One about another `limitId`, or without a 5-hour window, says
  nothing and is ignored. A null `limitId` counts as the `codex` bucket.
- A 5-hour window without a `resetsAt`, or no 5-hour window at all, is unknown (`fiveHour: null`).
  A window that is present but unreadable (a non-number `usedPercent`, a non-number `resetsAt`)
  makes the read `malformed`, which turns the read off.
- `isCodexProtocolMismatchError` (an unknown method or variant) turns the read off. Every other
  failure is passing. Both transports raise the same `CodexAppServerRpcError` for a JSON-RPC
  error, so they are read alike.

Where the read goes (`codex-app-server.runtime.ts`):

- Through the shared app-server child when it is up (the app-server runtime during and shortly
  after a turn). It never starts the shared child for this: that child holds threads, and starting
  it has side effects (thread locks, the idle stop).
- Otherwise through a short-lived child (`codexAppServer.requestOnce`, the same one-off exchange
  `model/list` uses): spawn, `initialize`, one request, closed in `finally`, so no process is left
  behind. This is needed because the default runtime is `exec`, whose `codex exec --json` events
  carry no rate limits, so without it the Codex pill could never show. It costs one sub-second
  spawn at most every 10 minutes, and only while a Codex session is on screen.
- The notification is observed on the shared connection's existing listener
  (`connection.onNotification(planUsage.observeNotification)`); no connection is added for it.
- `account/rateLimits/read`, `account/rateLimits/updated` and the fields read are listed in
  `CODEX_APP_SERVER_PROTOCOL_USAGE`, so the protocol guard test fails if a Codex upgrade drops them.

## Socket protocol

| Direction | Frame |
|---|---|
| client -> server | `{ type: 'plan-usage.subscribe', provider }`, `{ type: 'plan-usage.unsubscribe', provider }` (`provider`: `claude` or `codex`) |
| server -> client | `{ kind: 'plan_usage', provider, usage: { fiveHour, observedAt } \| null }` |

A subscribe is answered with that provider's current value at once, so there is no HTTP endpoint.
A provider without plan usage (or none named) is refused with a `protocol_error`
(`UNSUPPORTED_PROVIDER`). The client subscribes when its socket opens, again after a reconnect, and
moves the subscription when the session's provider changes; a closed socket is unsubscribed from
every provider.

On the client, `plan_usage` stays one kind in the realtime allow-list (`GATEWAY_FRAME_KINDS`,
owned elsewhere: never a transcript row). The pill's hook takes only frames naming its provider.

## Client (chat module)

| File | Role |
|---|---|
| `utils/planUsage.ts` | Pure: which providers have plan usage (`planUsageProviderOf`: Claude and Codex, else null), whether the value is current (before its reset, observed within the last 5 hours), its level (`high` above 80%, else `normal`), the whole percent (at most 100), the countdown (`2h14m`, `1h05m`, `42m`; rounded up so it never reads `0m`), and when the text next changes. |
| `hooks/usePlanUsage.ts` | `usePlanUsage(provider)`: subscribes to that provider while mounted and connected; keeps the last snapshot for it and when it arrived; forgets it when the provider changes. |
| `composer/PlanUsagePill.tsx` | The pill, for the `provider` it is given. It re-renders when its text next changes (a timer aimed at that moment, never a poll) and renders nothing for an unknown or stale value. A tap opens its details panel, placed like the composer's menus (`useComposerMenuAnchor`: fixed above the pill, so the composer frame cannot clip it). |
| `composer/composerFit.ts` | Whether the composer toolbar is compact (no room for every label on one row); the mode pill then shows its short name, the model pill drops its effort and the plan pill shows its percent alone (docs/fork/COMPOSER_LAYOUT.md). |

- ChatInterface passes `planUsageProvider={planUsageProviderOf(provider)}` to ChatComposer, which
  renders the pill right after the mode pill, so the row reads model, mode, plan usage, send.
- The text is `<percent>% · <countdown>` in every state, every language and for both providers,
  at the limit too (`100% · 1h05m`): there is no separate limit state. In a compact toolbar it is the
  percent alone (`38%`): the ring shows how full the window is, and the countdown is
  what crowded the model and mode names into ellipses.
- A tap opens a small panel above the pill (`data-slot="plan-usage-panel"`,
  `data-surface="readout-panel"`): "5-hour plan window", the percent used, the countdown and the
  reset's clock time. A tap outside or Escape closes it. The night family draws every
  `readout-panel` (this one and the context meter's) as a menu surface. Above 80% it takes
  `text-primary`. The accessible label is translated (`composer.planUsage.label`) and names no
  vendor.
- Hooks: `data-slot="composer-plan-usage-pill"` (with `data-level` `normal` or `high`) on the pill,
  `data-slot="plan-usage"` on its visible text.
- BP Night shares the other pills' mono type and height but not their capsule: it is a reading,
  not a menu. Muted white, and at `data-level="high"` the mode pill's pink, the theme's accent for pills.
- The pill sets `--plan-usage-fill` to the used percent and the theme fills that share from the
  left (index.css for every theme; the night family draws it as a ring before the text instead).
  See [CONTEXT_METER.md](CONTEXT_METER.md), "Plan-usage ring".
- Room at 466px (BP Night): attach, commands, voice, model with its effort, mode, plan usage and
  send share one row with nothing truncated. Below `sm` the mode pill shows its short name
  (`codex.modesShort`) in languages that have one and the plan pill its percent alone.

## Tests

- `server/modules/providers/tests/plan-usage.service.test.ts`: the provider-neutral service: the
  frame names its provider, merging, the throttle (fresh readings hold requests off, failed
  requests count), overlap, nothing to ask through, disabling and passing failures, the timer.
- `server/modules/providers/tests/claude-plan-usage.test.ts`: Claude's parsers, its failure kinds,
  and a `rate_limit_event` reaching the service through a scripted run whose live process then
  answers the refresh.
- `server/modules/providers/tests/codex-plan-usage.test.ts`: Codex's parser (unit conversion, the
  window picked by length, missing and unknown windows, the wrong shape, buckets, sparse updates),
  the read's params, notifications holding off the read, a missing method, a malformed answer and a
  passing failure.
- `server/modules/providers/tests/codex-app-server-runtime.test.ts` (end): against the fake
  app-server, the read goes through the running shared child without a second process and a run's
  notification updates the window; `requestOnce` answers through a short-lived child that exits,
  and its missing-method error reads as a protocol mismatch.
- `server/modules/providers/tests/codex-app-server-protocol.test.ts`: the rate-limit method,
  notification and fields are in the reviewed set and in the installed Codex's schema.
- `src/modules/chat/tests/planUsage.test.ts`: countdown, staleness, levels, next tick, which
  providers have a pill.
- `src/modules/chat/tests/planUsagePill.test.tsx`: subscribe and unsubscribe with the provider, a
  Codex pill showing only Codex frames and moving its subscription to Claude, the minute tick, the
  accent, hiding at the reset and for a stale value.
- `src/modules/chat/tests/realtimeFrameRouting.test.tsx`, `planUsageFrame.test.tsx`: both
  providers' frames reach no transcript.
- `src/modules/chat/tests/composerCompactToolbar.test.tsx`: the compact toolbar's labels (short
  mode name, model without effort, percent alone) and when the toolbar turns compact.
