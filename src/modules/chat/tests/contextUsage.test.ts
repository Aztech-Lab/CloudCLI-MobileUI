import { describe, expect, it } from 'vitest';

import { readContextUsage } from '@/modules/chat/utils/contextUsage';

describe('the context meter reading', () => {
  it('turns a budget into the share of the window, what is left and the reported parts', () => {
    expect(readContextUsage({
      used: 84_200, total: 200_000, inputTokens: 2_300, outputTokens: 1_200,
      cacheReadTokens: 80_100, cacheCreationTokens: 1_800, breakdown: { input: 84_200, output: 1_200 },
    })).toEqual({
      percent: 42,
      level: 'normal',
      used: 84_200,
      total: 200_000,
      left: 115_800,
      compaction: null,
      parts: [
        { key: 'cacheRead', tokens: 80_100 },
        { key: 'cacheWrite', tokens: 1_800 },
        { key: 'input', tokens: 2_300 },
        { key: 'output', tokens: 1_200 },
      ],
    });
  });

  it('takes the accent from 80% and never reads past a full window', () => {
    expect(readContextUsage({ used: 158_000, total: 200_000 })?.level).toBe('normal');
    // 79.5% shows as 80, and takes the accent with the number it shows.
    expect(readContextUsage({ used: 159_000, total: 200_000 })?.level).toBe('high');
    expect(readContextUsage({ used: 160_000, total: 200_000 })?.level).toBe('high');
    expect(readContextUsage({ used: 230_000, total: 200_000 })).toMatchObject({ percent: 100, left: 0 });
  });

  it('reads 100% where the CLI compacts, not at the end of the model\'s window', () => {
    // haiku-4-5: a 200K window the CLI compacts at 167K. Half of 167K is 50%, not 42%.
    const view = readContextUsage({ used: 83_500, total: 167_000, window: 200_000, compactsAt: 167_000 });
    expect(view).toMatchObject({ percent: 50, left: 83_500, compaction: { at: 167_000, window: 200_000 } });
    // A threshold outside its window, or only one of the two, names no compaction point.
    expect(readContextUsage({ used: 1, total: 167_000, window: 100_000, compactsAt: 167_000 })?.compaction).toBeNull();
    expect(readContextUsage({ used: 1, total: 200_000, window: 200_000 })?.compaction).toBeNull();
  });

  it('lists only the parts the provider reported', () => {
    expect(readContextUsage({ used: 10, total: 100, inputTokens: 10 })?.parts).toEqual([{ key: 'input', tokens: 10 }]);
  });

  it('is no reading without a window or a usable count', () => {
    for (const budget of [null, undefined, 'x', {}, { used: 5 }, { used: 5, total: 0 }, { used: -1, total: 100 }, { used: '5', total: 100 }]) {
      expect(readContextUsage(budget)).toBeNull();
    }
  });
});
