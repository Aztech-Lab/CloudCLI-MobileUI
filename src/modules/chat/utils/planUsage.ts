import type { LLMProvider, PlanUsageSnapshot, PlanUsageWindow } from '@/shared/types';

/**
 * The composer's plan-usage pill, as pure functions of the server's last
 * snapshot and the time: which providers have one, whether there is anything
 * worth showing, whether it takes the accent, and what it reads.
 * See docs/fork/PLAN_USAGE.md.
 */

/** The providers whose plan usage the server reports: the claude.ai plan and the ChatGPT plan Codex runs on. */
export const PLAN_USAGE_PROVIDERS = ['claude', 'codex'] as const satisfies readonly LLMProvider[];

export type PlanUsageProvider = (typeof PLAN_USAGE_PROVIDERS)[number];

const PLAN_USAGE_PROVIDER_SET: ReadonlySet<string> = new Set(PLAN_USAGE_PROVIDERS);

/** The provider whose plan usage a session of `provider` shows, or null (Cursor, OpenCode) for none. */
export const planUsageProviderOf = (provider: LLMProvider): PlanUsageProvider | null => (
  PLAN_USAGE_PROVIDER_SET.has(provider) ? provider as PlanUsageProvider : null
);

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
/** The window's length: a value observed longer ago than this says nothing about the current window. */
export const FIVE_HOUR_MS = 5 * HOUR_MS;
/** Above this percentage the pill takes the accent. */
export const HIGH_USAGE_PERCENT = 80;

export type PlanUsageLevel = 'normal' | 'high';

/** The battery's fill deepens through this many shades as the window fills, light to deep. */
export const USAGE_SHADES = 5;

/** Which shade the fill takes: 0 (lightest) to USAGE_SHADES - 1 (deepest), one per 20% used. */
export const usageShade = (percent: number): number => (
  Math.min(USAGE_SHADES - 1, Math.floor(percent / (100 / USAGE_SHADES)))
);

export type PlanUsagePillView = {
  level: PlanUsageLevel;
  /** Whole percent used. */
  percent: number;
  /** The fill's shade, 0 to USAGE_SHADES - 1 (usageShade). */
  shade: number;
  /** Time until the window resets: `2h14m`, `1h05m`, `42m`. */
  countdown: string;
  /** What the pill reads where there is room. */
  text: string;
  /** When the window resets (epoch ms), for the panel's clock time. */
  resetsAt: number;
};

/** The window, while it still describes the current 5 hours: before its reset, and observed within a window's length. */
export function currentWindow(usage: PlanUsageSnapshot | null, now: number): PlanUsageWindow | null {
  if (!usage?.fiveHour) {
    return null;
  }
  const { fiveHour, observedAt } = usage;
  return now < fiveHour.resetsAt && now - observedAt < FIVE_HOUR_MS ? fiveHour : null;
}

export function usageLevel(window: PlanUsageWindow): PlanUsageLevel {
  return window.utilization > HIGH_USAGE_PERCENT ? 'high' : 'normal';
}

/**
 * Time left, rounded up to the minute so it never reads `0m` before the reset:
 * `2h14m`, `1h05m`, `42m`.
 */
export function formatCountdown(msLeft: number): string {
  const minutes = Math.max(1, Math.ceil(msLeft / MINUTE_MS));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours === 0 ? `${rest}m` : `${hours}h${String(rest).padStart(2, '0')}m`;
}

/**
 * The whole percent used, at most 100: the stream's fraction can pass 1 once the
 * window is spent, and the pill then simply reads `100%`.
 */
export const wholePercent = (utilization: number): number => Math.min(100, Math.round(utilization));

/** `38% · 2h14m`; at the limit `100% · 1h05m`. */
export function planUsagePill(usage: PlanUsageSnapshot | null, now: number): PlanUsagePillView | null {
  const window = currentWindow(usage, now);
  if (!window) {
    return null;
  }
  const percent = wholePercent(window.utilization);
  const countdown = formatCountdown(window.resetsAt - now);
  return {
    level: usageLevel(window),
    percent,
    shade: usageShade(percent),
    countdown,
    text: `${percent}% · ${countdown}`,
    resetsAt: window.resetsAt,
  };
}

/**
 * How long until the pill reads differently on its own: the countdown's next
 * minute, or the moment the value goes stale. Null when there is nothing to
 * count down.
 */
export function msUntilPillChanges(usage: PlanUsageSnapshot | null, now: number): number | null {
  const window = currentWindow(usage, now);
  if (!usage || !window) {
    return null;
  }
  const nextMinute = (window.resetsAt - now) % MINUTE_MS || MINUTE_MS;
  return Math.min(nextMinute, usage.observedAt + FIVE_HOUR_MS - now);
}
