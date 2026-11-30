import type { TFunction } from 'i18next';

/**
 * [local] How the activity tab, the agent cards and the background-tasks strip
 * write a running thing's time and output tokens, so all three read alike
 * ("1m 12s · ↓ 2.3k"). See docs/fork/LIVE_TOKENS.md.
 */

/** Above this a count is written in the next unit: 999.5k would round to "1000k". */
const UNITS = [
  { from: 999_500, size: 1_000_000, suffix: 'M' },
  { from: 1_000, size: 1_000, suffix: 'k' },
] as const;

/**
 * A token count as the CLI writes it: 0–999 as is, then one decimal up to
 * 9.9k, whole thousands from 10k, and the same again in millions.
 */
export function formatTokenCount(tokens: number): string {
  const unit = UNITS.find(({ from }) => tokens >= from);
  if (!unit) {
    return String(Math.round(tokens));
  }
  const value = tokens / unit.size;
  return value < 9.95 ? `${value.toFixed(1)}${unit.suffix}` : `${Math.round(value)}${unit.suffix}`;
}

/** "↓ 1.4k": output tokens, with the arrow the CLI uses for them. */
export const formatOutputTokens = (tokens: number): string => `↓ ${formatTokenCount(tokens)}`;

/** "42s" under a minute, "1m 12s" from there, in the activity tab's words. */
export function formatElapsed(totalSeconds: number, t: TFunction): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes < 1
    ? t('claudeStatus.elapsed.seconds', { count: seconds, defaultValue: '{{count}}s' })
    : t('claudeStatus.elapsed.minutesSeconds', { minutes, seconds, defaultValue: '{{minutes}}m {{seconds}}s' });
}
