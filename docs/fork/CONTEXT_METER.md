# Context meter and the plan-usage battery

Two readouts of how much room is left. They answer different questions, so they sit in different
places:

| Readout | Question | Where |
|---|---|---|
| Context meter | How full is this session's context window? | Top right of the transcript, opposite the background-tasks strip at top left |
| Plan-usage battery | How much of the provider's 5-hour plan window is used? | The composer's status row (docs/fork/PLAN_USAGE.md) |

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
| `used` | What the window holds now: the last main-thread request's input, cache reads and cache writes |
| `total` | The window's size: the one the SDK reported for the model, else the server's `CONTEXT_WINDOW` |
| `inputTokens`, `cacheReadTokens`, `cacheCreationTokens` | The parts of `used` (fields a provider does not report are absent) |
| `outputTokens` | The last reply's output, shown for reference; it enters the window with the next request |

**What it shows:**

- **Ring:** the share `used / total`, whole percent, clamped to 0–100. The track is a faint
  hairline ring; the arc is the theme's name colour, and the accent from 80% (the plan pill's
  threshold), when compaction is getting close. The number in the centre is the percent without a
  sign: at 28px a `%` only crowds it, and the panel spells it out.
- **Panel:**
  - a heading line: "Context · 42% used";
  - `84.2k / 200k` and "115.8k left";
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

## Plan-usage battery

The plan-usage pill becomes a battery: the same text (`38% · 2h14m`), over a fill that covers the
used share of the pill from the left, plus a small terminal nub on the right end.

- The pill sets two custom properties: `--plan-usage-fill: <percent>%` and `--plan-usage-shade`,
  0 to 1 in five steps (one per 20% used, `usageShade` in utils/planUsage.ts; also
  `data-shade="0…4"`). The theme draws the fill; the markup gains no element for it.
- **Night family:** the fill deepens through five shades as the window fills, light to deep,
  each step in the accent's hue: mixed in oklab from `--n-usage-light` to `--n-usage-deep`, both
  opaque (BP Night `#8c586c` dusty pink to `#6e1a40` deep wine rose; Volt `#647226` to `#3e4d08`),
  over the pill's neutral 10% wash. White text stays at least 5.3:1 over every shade (BP Night 5.6
  to 11.1, Volt 5.3 to 9.3). Above 80% (`data-level="high"`) an accent ring closes the pill. The nub
  is a 2×8px tab in the accent. A grey fill read as dead and was replaced; a pale-to-deep mix at
  partial strength read grey at its light end; one accent strength did not tell 10% from 70%.
  `--plan-usage-fill` is a registered `<percentage>`, so a change slides over 0.6s instead of
  jumping.
- **Narrow and tap:** below `sm` the pill reads the percent alone; a tap opens the details
  (percent, countdown, reset time) in the same kind of panel as the context meter's
  (docs/fork/PLAN_USAGE.md).
- **One shape in every state:** the radius and padding never change with the level; only the
  colour does (docs/fork/background-tasks-strip.md has the reason).
