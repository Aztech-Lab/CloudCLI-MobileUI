/**
 * [local] The context meter's view of a session's token budget (docs/fork/CONTEXT_METER.md).
 * The budget comes from the server (the history payload, then live `token_budget` frames), so it
 * is checked here: anything without a positive total and a non-negative `used` is no reading.
 * `total` is where Claude Code compacts when the CLI stated it (`compactsAt`, inside `window`),
 * else the window, so 100% on the ring is where the session compacts.
 */

/** From this share of the total the meter takes the accent, as the plan pill does. */
export const HIGH_CONTEXT_PERCENT = 80;

export type ContextLevel = 'normal' | 'high';

/** The parts of the reading, in the order the panel lists them. */
export const CONTEXT_PARTS = [
  { key: 'cacheRead', field: 'cacheReadTokens' },
  { key: 'cacheWrite', field: 'cacheCreationTokens' },
  { key: 'input', field: 'inputTokens' },
  { key: 'output', field: 'outputTokens' },
] as const;

export type ContextPartKey = (typeof CONTEXT_PARTS)[number]['key'];

export type ContextUsageView = {
  /** Whole percent of the total used, 0–100. */
  percent: number;
  level: ContextLevel;
  used: number;
  total: number;
  left: number;
  /** Where the session auto-compacts and the window it compacts in; null unless the CLI stated both. */
  compaction: { at: number; window: number } | null;
  /** The parts the provider reported, in CONTEXT_PARTS order. */
  parts: { key: ContextPartKey; tokens: number }[];
};

const count = (value: unknown): number | null => (
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
);

export function readContextUsage(budget: unknown): ContextUsageView | null {
  if (!budget || typeof budget !== 'object') {
    return null;
  }
  const reading = budget as Record<string, unknown>;
  const used = count(reading.used);
  const total = count(reading.total);
  if (used === null || !total) {
    return null;
  }
  const percent = Math.min(100, Math.round((used / total) * 100));
  const compactsAt = count(reading.compactsAt);
  const window = count(reading.window);
  return {
    percent,
    level: percent >= HIGH_CONTEXT_PERCENT ? 'high' : 'normal',
    used,
    total,
    left: Math.max(0, total - used),
    compaction: compactsAt && window && compactsAt <= window ? { at: compactsAt, window } : null,
    parts: CONTEXT_PARTS.flatMap(({ key, field }) => {
      const tokens = count(reading[field]);
      return tokens === null ? [] : [{ key, tokens }];
    }),
  };
}
