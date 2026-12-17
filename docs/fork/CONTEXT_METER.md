# Context meter and the plan-usage fill

Two readouts of how much room is left. They answer different questions, so they sit in different
places:

| Readout | Question | Where |
|---|---|---|
| Context meter | How full is this session's context window? | Top right of the transcript, opposite the background-tasks strip at top left |
| Plan-usage ring | How much of the provider's 5-hour plan window is used? | The composer's status row (docs/fork/PLAN_USAGE.md) |

## Context meter

A ring, the percentage of the window used in its centre, in the transcript's top bar
(`[data-slot="transcript-top-bar"]`, docs/fork/TRANSCRIPT.md), just left of Export. A tap opens a
small panel below it with the details; a tap outside or Escape closes it.

**The data is already there.** The session's token budget (`tokenBudget` in
`useChatSessionState`) is read from the history payload when a session opens and replaced by each
live `token_budget` frame of the viewed session (server: `claude-token-budget.ts`, Codex's runtime
for Codex). It carries:

| Field | Meaning |
|---|---|
| `used` | What the window holds now: the last main-thread request's input, cache reads and cache writes; after a Claude turn, the CLI's own count |
| `total` | What the ring measures against: where Claude Code compacts (`compactsAt`), else the window |
| `window` | Claude only, when known: the window Claude Code compacts in (below) |
| `compactsAt` | Claude only, when the CLI reported it and auto-compact is on: the token count that triggers auto-compaction |
| `inputTokens`, `cacheReadTokens`, `cacheCreationTokens` | The parts of `used` (fields a provider does not report are absent) |
| `outputTokens` | The last reply's output, shown for reference; it enters the window with the next request |

### Measured against the compaction point (2026-12-17)

The meter used to divide by the model's window from `result.modelUsage[model].contextWindow`.
Claude Code does not compact at that number. It compacts against its own autocompact window,
which can be smaller than the model's limit (a configured value, or the 200K policy window on a
1M model). Within that window it keeps a reserve buffer and fires at `autoCompactThreshold`. So
the ring could read well under 100% when the session compacted. The user reported "用了一半就开始
压缩".

The CLI states its own numbers. `Query.getContextUsage({ detail: 'summary' })` answers from the
last response's usage and local estimates, so it makes no API call. One ephemeral probe
(`persistSession: false`, on this account, CLI from SDK 0.3.333) returned:

| Model | `rawMaxTokens` (window) | `maxTokens` | `autoCompactThreshold` | buffer row |
|---|---|---|---|---|
| claude-haiku-4-5 | 200,000 | 200,000 | 167,000 | none listed |
| claude-opus-5-5, claude-sonnet-5-5 | 1,000,000 | 1,000,000 | 967,000 | `autocompact_buffer` 33,000 |

The same turn's `result.modelUsage` also listed a background `claude-haiku-5-5` call with a 1M
window. The meter now works as follows:

- **After each main-thread turn** (`result`), the held process asks the CLI for its context usage
  and reads `{ totalTokens, rawMaxTokens, autoCompactThreshold, isAutoCompactEnabled }`
  (`readCliContextUsage`, which checks the reply at this boundary). It then re-sends the budget
  with:
  - `used` = the CLI's `totalTokens`;
  - `window` = `rawMaxTokens`;
  - `compactsAt` = the threshold (absent when auto-compact is off);
  - `total` = `compactsAt ?? window`.

  So 100% on the ring is where the CLI compacts, and "half" means halfway to compaction.
- **The limit is remembered per provider session** (`rememberClaudeContextLimit`, process memory).
  The next turn's live readings and the history payload on session open use the same
  `total`. A reading from the CLI is never replaced by the `modelUsage` window
  (`mergeContextLimit`). The `modelUsage` window still serves when no CLI reading exists yet:
  a session's first turn before its `result`, a server restart, or a CLI too old to answer.
- **A failed or malformed reply** leaves the previous budget in place and is logged once per
  server. Nothing else changes.

**What it shows:**

- **Ring:** the share `used / total`, whole percent, clamped to 0–100. The track is a faint
  hairline ring; the arc is the theme's name colour, and the accent from 80% (the plan pill's
  `high` level), when compaction is getting close. The number in the centre is the percent without a
  sign: at 28px a `%` only crowds it, and the panel spells it out.
- **Panel:**
  - a heading line: "Context · 42% used";
  - `84.2k / 200k` and "115.8k left" (left until compaction when `compactsAt` is known);
  - when `compactsAt` is known: "Auto-compacts at 167k · window 200k";
  - one row per part: cached (read), cache write, new input, last output.

  Token counts read like the activity tab's (`17k`, `1.2M`).
- **No reading, no meter.** A session without a budget (a new session before its first reply, or a
  provider that sends none) shows nothing rather than a 0% that is not true.

**Structure:**

| Piece | Role |
|---|---|
| `utils/contextUsage.ts` | Pure. `readContextUsage(budget)` checks the payload (it comes from the server) and returns the view: percent, level, used, total, left, parts. Counts go through `formatTokenCount` (utils/liveMetrics.ts), the activity tab's formatter. |
| `transcript/ContextMeter.tsx` | The ring button and its panel. |
| `transcript/ChatMessagesPane.tsx` | Places it in the top bar's right cluster, before Export. |

**Hooks:** `[data-slot="context-meter"]` on the button (`data-level` `normal` or `high`,
`aria-expanded`), `[data-slot="context-meter-ring"]` and `[data-slot="context-meter-arc"]` on the
SVG, `[data-slot="context-meter-panel"]` on the panel. The night family gives the button the
status pills' type (mono) and the panel the menus' surface.

## Plan-usage ring

The plan-usage pill keeps its text (`38% · 2h14m`) and shows the used share as a fill. Plain themes
fill the pill from the left; the night family draws a ring with the percent inside it.

- The pill sets one custom property, `--plan-usage-fill: <percent>%`. The theme draws the fill.
  `--plan-usage-fill` is a registered `<percentage>`, so a change slides over 0.6s instead of
  jumping. The text sits in slots a theme can place apart: `plan-usage-percent` (a box holding
  `plan-usage-number`, whose `plan-usage-unit` is the `%`), `plan-usage-separator` (` · `) and `plan-usage-countdown`; a
  compact composer toolbar renders the percent alone.
- **Night family (2026-12-17):** no capsule and no chevron, like the Surface Duo's battery: a 28px
  ring, as tall as the model and mode capsules beside it, with the bare number inside it (11px
  mono, no `%`: the ring already reads as a share, and the button's label keeps the percent; the
  number's line box is trimmed to cap height and baseline with `text-box`, so the digits
  themselves, not the font's taller ascent, sit at the centre), then ` · 4h04m` exactly as the
  capsule had it: the status pills' 12px mono, in the usage colour (the user asked that this part
  not change). The ring is a
  conic fill of the used share on a 14% track on the percent's own box, cut to a 2.5px band by a
  radial mask. Ring and number take one colour that deepens every 5%: the fill is rounded down
  to its 5% step (`--q`) and mixed along the theme's five-stop ramp `--n-usage-0…4` (at 0, 15,
  35, 60 and 90%). BP Night runs white, 藕荷 mauve, its pink, 粉红 hot pink, 大红 red; the family
  default is white, the accent, red. The ring reads the fill through `--u` on the pill, since the
  registered property does not inherit into `::before`.
- History, 2026-12-17: a capsule washed 16% in the usage colour, a 16px ring and `2% · 4h50m`
  inside it. The user dropped the capsule and asked for the number inside a bigger ring; then,
  the same day, dropped the `%` in the ring (it was 0.7em, and `100%` crowded the band).
- History, 2026-12-16: muted white up to 80% and the accent above. Dropped the same day: at 18%
  the pill showed no colour at all, and the user asked for colour from 5% on, deeper every 5%.
  The bare ring with no capsule went the same day: on the black composer the three status pills
  should each lift off it a little.
- History, 2026-12-16: a capsule like the model pill's with the used share washed 20% over 10% was
  dropped the same day it shipped: it read as a third menu, twin to the model pill, and the two
  washes were indistinguishable in the 0–60% range that is used most.
- History: a battery (7px corners, a terminal nub, a fill deepening from dusty pink to wine) was
  dropped on 2026-12-08: the wine fill clashed with the black-and-pink palette and the shape broke
  the row of capsules. Before it, a grey fill on a grey pill read as dead.
- **Narrow and tap:** below `sm` the pill reads the percent alone; a tap opens the details
  (percent, countdown, reset time) in the same kind of panel as the context meter's
  (docs/fork/PLAN_USAGE.md).
- **One shape in every state:** the radius and padding never change with the level; only the
  colour does (docs/fork/background-tasks-strip.md has the reason).
