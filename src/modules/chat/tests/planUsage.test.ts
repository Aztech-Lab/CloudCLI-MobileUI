import { describe, expect, test } from 'vitest';

import {
  currentWindow,
  FIVE_HOUR_MS,
  formatCountdown,
  msUntilPillChanges,
  planUsagePill,
  planUsageProviderOf,
  usageLevel,
  usageShade,
  USAGE_SHADES,
} from '@/modules/chat/utils/planUsage';
import type { PlanUsageSnapshot } from '@/shared/types';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const NOW = 1_900_000_000_000;

const snapshot = (utilization: number, resetsIn: number, observedAgo = 0): PlanUsageSnapshot => ({
  fiveHour: { utilization, resetsAt: NOW + resetsIn },
  observedAt: NOW - observedAgo,
});

describe('formatCountdown', () => {
  test('hours and zero-padded minutes, rounded up', () => {
    expect(formatCountdown(2 * HOUR + 14 * MIN)).toBe('2h14m');
    expect(formatCountdown(HOUR + 4 * MIN + 1)).toBe('1h05m');
    expect(formatCountdown(HOUR)).toBe('1h00m');
  });

  test('minutes only under an hour, never 0m', () => {
    expect(formatCountdown(42 * MIN)).toBe('42m');
    expect(formatCountdown(59 * MIN + 30_000)).toBe('1h00m');
    expect(formatCountdown(10_000)).toBe('1m');
    expect(formatCountdown(0)).toBe('1m');
  });
});

describe('staleness', () => {
  test('a fresh value before its reset is current', () => {
    expect(currentWindow(snapshot(38, HOUR), NOW)).not.toBeNull();
  });

  test('unknown, past its reset, or observed more than a window ago shows nothing', () => {
    expect(currentWindow(null, NOW)).toBeNull();
    expect(currentWindow({ fiveHour: null, observedAt: NOW }, NOW)).toBeNull();
    expect(currentWindow(snapshot(38, 0), NOW)).toBeNull();
    expect(currentWindow(snapshot(38, -MIN), NOW)).toBeNull();
    expect(currentWindow(snapshot(38, HOUR, FIVE_HOUR_MS), NOW)).toBeNull();
    expect(currentWindow(snapshot(38, HOUR, FIVE_HOUR_MS - 1), NOW)).not.toBeNull();
  });
});

describe('levels', () => {
  test('normal up to 80%, high above it, the limit included', () => {
    expect(usageLevel({ utilization: 80, resetsAt: 0 })).toBe('normal');
    expect(usageLevel({ utilization: 80.5, resetsAt: 0 })).toBe('high');
    expect(usageLevel({ utilization: 100, resetsAt: 0 })).toBe('high');
    expect(usageLevel({ utilization: 112, resetsAt: 0 })).toBe('high');
  });
});

describe('shades', () => {
  test('five shades, one per 20% used, the full window in the deepest', () => {
    expect(USAGE_SHADES).toBe(5);
    expect([0, 19, 20, 39, 40, 59, 60, 79, 80, 99, 100].map(usageShade)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4]);
  });

  test('the pill carries its shade', () => {
    expect(planUsagePill(snapshot(38, HOUR), NOW)?.shade).toBe(1);
    expect(planUsagePill(snapshot(91, HOUR), NOW)?.shade).toBe(4);
  });
});

describe('planUsagePill', () => {
  test('reads the whole percent, the level and the countdown', () => {
    expect(planUsagePill(snapshot(38.4, 2 * HOUR + 14 * MIN), NOW)).toEqual({ level: 'normal', percent: 38, shade: 1, countdown: '2h14m', text: '38% · 2h14m', resetsAt: expect.any(Number) });
    expect(planUsagePill(snapshot(85, 42 * MIN), NOW)).toEqual({ level: 'high', percent: 85, shade: 4, countdown: '42m', text: '85% · 42m', resetsAt: expect.any(Number) });
    expect(planUsagePill(snapshot(100, HOUR + 5 * MIN), NOW)).toEqual({ level: 'high', percent: 100, shade: 4, countdown: '1h05m', text: '100% · 1h05m', resetsAt: expect.any(Number) });
  });

  test('at or past the limit it reads 100%, with no other wording', () => {
    expect(planUsagePill(snapshot(99.6, 42 * MIN), NOW)?.text).toBe('100% · 42m');
    expect(planUsagePill(snapshot(112, HOUR + 5 * MIN), NOW)).toEqual({ level: 'high', percent: 100, shade: 4, countdown: '1h05m', text: '100% · 1h05m', resetsAt: expect.any(Number) });
  });

  test('a stream fraction scaled to percent reads whole', () => {
    expect(planUsagePill(snapshot(0.29 * 100, 42 * MIN), NOW)?.text).toBe('29% · 42m');
  });

  test('nothing for a stale value', () => {
    expect(planUsagePill(snapshot(38, -1), NOW)).toBeNull();
  });
});

describe('msUntilPillChanges', () => {
  test('aims at the countdown\'s next minute', () => {
    expect(msUntilPillChanges(snapshot(38, 2 * HOUR + 30_000), NOW)).toBe(30_000);
    expect(msUntilPillChanges(snapshot(38, 2 * HOUR), NOW)).toBe(MIN);
  });

  test('or at the moment the value goes stale, if sooner', () => {
    expect(msUntilPillChanges(snapshot(38, 2 * HOUR + 30_000, FIVE_HOUR_MS - 10_000), NOW)).toBe(10_000);
  });

  test('the last minute runs to the reset, after which nothing is counted', () => {
    expect(msUntilPillChanges(snapshot(38, 45_000), NOW)).toBe(45_000);
    expect(msUntilPillChanges(snapshot(38, 0), NOW)).toBeNull();
    expect(msUntilPillChanges(null, NOW)).toBeNull();
  });
});

describe('planUsageProviderOf', () => {
  test('Claude and Codex sessions show their own plan; Cursor and OpenCode none', () => {
    expect(planUsageProviderOf('claude')).toBe('claude');
    expect(planUsageProviderOf('codex')).toBe('codex');
    expect(planUsageProviderOf('cursor')).toBeNull();
    expect(planUsageProviderOf('opencode')).toBeNull();
  });
});
