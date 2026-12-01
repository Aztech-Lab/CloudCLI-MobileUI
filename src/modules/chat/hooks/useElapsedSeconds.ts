import { useEffect, useState } from 'react';

type Tick = () => void;

/**
 * One interval for every running clock on the page. Each clock that counted
 * on its own timer ticked in a task of its own, so the activity tab and three
 * running agent cards were four renders, layouts and paints a second; called
 * from one timer they land in one batched render.
 */
class SecondTicker {
  private readonly ticks = new Set<Tick>();
  private timer: ReturnType<typeof setInterval> | null = null;

  subscribe(tick: Tick): () => void {
    this.ticks.add(tick);
    this.timer ??= setInterval(() => this.ticks.forEach((each) => each()), 1000);
    return () => {
      this.ticks.delete(tick);
      if (this.ticks.size === 0 && this.timer !== null) {
        clearInterval(this.timer);
        this.timer = null;
      }
    };
  }
}

const secondTicker = new SecondTicker();

/**
 * Whole seconds since `startedAt` (client clock), ticking once a second; 0
 * and still while it is null. Drives the activity tab's and a running agent
 * card's elapsed time.
 */
export function useElapsedSeconds(startedAt: number | null): number {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    if (startedAt === null) return;
    const update = () => setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    update();
    return secondTicker.subscribe(update);
  }, [startedAt]);

  return elapsedSeconds;
}
