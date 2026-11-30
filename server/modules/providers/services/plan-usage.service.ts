import type { PlanUsageEvent, PlanUsageProvider, PlanUsageSnapshot, PlanUsageWindow } from '@/shared/types.js';

/**
 * [local] One provider's plan usage: the 5-hour window as the provider's runs
 * and its usage request last reported it, pushed to the chat sockets that
 * watch that provider. Provider-neutral: each provider supplies only how to
 * ask (`ask`) and feeds what its runs report into `observe`; the throttle,
 * the fallbacks and the frames are the same for all. See docs/fork/PLAN_USAGE.md.
 */

/**
 * How old the reading may get before the provider is asked again, while anyone
 * watches. The answers come from the vendors' usage endpoints, which rate-limit
 * and which their own CLIs poll too; runs keep the reading fresh through their
 * own events at no cost, so asking is only for quiet stretches.
 */
export const PLAN_USAGE_REFRESH_MS = 10 * 60 * 1000;

/** Who receives `plan_usage` frames; a chat socket in production. */
export type PlanUsageSubscriber = { send(frame: string): void };

/**
 * What one request for the plan's usage came to, already read at the trust
 * boundary by the provider's own code. A failure names a `reason` (logged once
 * per reason) and whether it turns the request off for the life of the server.
 */
export type PlanUsageReading =
  | { kind: 'ok'; fiveHour: PlanUsageWindow | null }
  | { kind: 'failed'; reason: string; disable: boolean; message: string };

/** Each provider's lines carry the prefix the rest of its server log uses. */
const LOG_PREFIX: Record<PlanUsageProvider, string> = { claude: '[Claude SDK]', codex: '[Codex]' };

export type PlanUsageServiceDeps = {
  provider: PlanUsageProvider;
  /** One request, or null when there is nothing to ask through right now. */
  ask: () => Promise<PlanUsageReading> | null;
  now?: () => number;
  refreshMs?: number;
  log?: (message: string) => void;
};

export function createPlanUsageService({
  provider,
  ask,
  now = Date.now,
  refreshMs = PLAN_USAGE_REFRESH_MS,
  log = (message) => console.warn(`${LOG_PREFIX[provider]} Plan usage: ${message}`),
}: PlanUsageServiceDeps) {
  const state = {
    snapshot: null as PlanUsageSnapshot | null,
    subscribers: new Set<PlanUsageSubscriber>(),
    timer: null as ReturnType<typeof setTimeout> | null,
    lastAskedAt: Number.NEGATIVE_INFINITY,
    inFlight: false,
    disabled: false,
    logged: new Set<string>(),
  };

  const frame = (): string => JSON.stringify({ kind: 'plan_usage', provider, usage: state.snapshot } satisfies PlanUsageEvent);

  const broadcast = (): void => {
    const payload = frame();
    state.subscribers.forEach((subscriber) => subscriber.send(payload));
  };

  const apply = (fiveHour: PlanUsageWindow | null): void => {
    state.snapshot = { fiveHour, observedAt: now() };
    broadcast();
  };

  const settle = (reading: PlanUsageReading): void => {
    if (reading.kind === 'ok') {
      apply(reading.fiveHour);
      return;
    }
    state.disabled ||= reading.disable;
    if (!state.logged.has(reading.reason)) {
      state.logged.add(reading.reason);
      log(reading.message);
    }
  };

  /** The latest of the last request and the last reading, whichever source it came from. */
  const freshAt = (): number => Math.max(state.lastAskedAt, state.snapshot?.observedAt ?? Number.NEGATIVE_INFINITY);

  /** Asks once, unless the reading is fresher than `refreshMs`, a request is out, or there is nothing to ask through. */
  async function refresh(): Promise<void> {
    if (state.disabled || state.inFlight || now() - freshAt() < refreshMs) {
      return;
    }
    const pending = ask();
    if (!pending) {
      return;
    }
    state.inFlight = true;
    state.lastAskedAt = now();
    const reading = await pending;
    state.inFlight = false;
    settle(reading);
  }

  // The next refresh is timed from the last request, not on a fixed beat, so a
  // request a subscribe made between beats never makes the next one wait twice.
  function scheduleRefresh(): void {
    if (state.timer || state.disabled || state.subscribers.size === 0) {
      return;
    }
    const wait = Math.max(freshAt() + refreshMs - now(), 0) || refreshMs;
    state.timer = setTimeout(() => {
      state.timer = null;
      void refresh().then(scheduleRefresh);
    }, wait);
    state.timer.unref();
  }

  return {
    provider,

    /** A window a run reported on its own; it counts as fresh, so it holds off the next request. */
    observe(fiveHour: PlanUsageWindow): void {
      apply(fiveHour);
    },

    refresh,

    /** Sends the current value at once, and keeps the refresh going while anyone subscribes. */
    subscribe(subscriber: PlanUsageSubscriber): void {
      state.subscribers.add(subscriber);
      subscriber.send(frame());
      void refresh().then(scheduleRefresh);
    },

    unsubscribe(subscriber: PlanUsageSubscriber): void {
      state.subscribers.delete(subscriber);
      if (state.subscribers.size === 0 && state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
      }
    },

    current(): PlanUsageSnapshot | null {
      return state.snapshot;
    },
  };
}

export type PlanUsageService = ReturnType<typeof createPlanUsageService>;
