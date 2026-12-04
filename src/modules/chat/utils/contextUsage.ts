/**
 * [local] The context meter's view of a session's token budget (docs/fork/CONTEXT_METER.md).
 * The budget comes from the server (the history payload, then live `token_budget` frames), so it
 * is checked here: anything without a positive window and a non-negative `used` is no reading.
 */

/** From this share of the window the meter takes the accent, as the plan pill does. */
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
  /** Whole percent of the window used, 0–100. */
  percent: number;
  level: ContextLevel;
  used: number;
  total: number;
  left: number;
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
  return {
    percent,
    level: percent >= HIGH_CONTEXT_PERCENT ? 'high' : 'normal',
    used,
    total,
    left: Math.max(0, total - used),
    parts: CONTEXT_PARTS.flatMap(({ key, field }) => {
      const tokens = count(reading[field]);
      return tokens === null ? [] : [{ key, tokens }];
    }),
  };
}
