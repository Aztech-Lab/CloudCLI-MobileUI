import { requestPlanUsage, type ClaudeQuery, type PlanUsageAnswer } from '@/modules/providers/list/claude/claude-query-control.js';
import type { AnyRecord, PlanUsageEvent, PlanUsageSnapshot, PlanUsageWindow } from '@/shared/types.js';

/**
 * [local] The claude.ai plan's 5-hour window, as the last Claude run or usage
 * request reported it, pushed to the chat sockets that watch it.
 * See docs/fork/PLAN_USAGE.md.
 */

/**
 * How old the reading may get before a live process is asked again, while anyone
 * watches. The answer comes from the claude.ai usage endpoint, which rate-limits
 * (HTTP 429) and which Claude Code itself polls too; runs keep the reading fresh
 * through their rate_limit events at no cost, so asking is only for quiet stretches.
 */
export const PLAN_USAGE_REFRESH_MS = 10 * 60 * 1000;

/** Who receives `plan_usage` frames; a chat socket in production. */
export type PlanUsageSubscriber = { send(frame: string): void };

type PlanUsageDeps = {
  /** A live process to ask, or null when none is running. Never starts one. */
  liveQuery: () => ClaudeQuery | null;
  now?: () => number;
  refreshMs?: number;
  log?: (message: string) => void;
};

// ---- Reading the SDK's output (a trust boundary) --------------------------------

const isRecord = (value: unknown): value is AnyRecord => typeof value === 'object' && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A stream window: `utilization` a fraction, `resetsAt` epoch seconds. */
function streamWindow(utilization: unknown, resetsAt: unknown): PlanUsageWindow | undefined {
  return isFiniteNumber(utilization) && isFiniteNumber(resetsAt) && utilization >= 0
    ? { utilization: utilization * 100, resetsAt: resetsAt * 1000 }
    : undefined;
}

/**
 * What a `rate_limit_event`'s `rate_limit_info` says about the 5-hour window,
 * or undefined when it says nothing readable about it. `unifiedWindows`
 * (CLI 2.1.332) carries each window's own figures; the top-level ones are the
 * window `rateLimitType` names, and stand in when `unifiedWindows` has none.
 */
export function parseRateLimitInfo(info: unknown): PlanUsageWindow | undefined {
  if (!isRecord(info)) {
    return undefined;
  }
  const unified = isRecord(info.unifiedWindows) && isRecord(info.unifiedWindows.five_hour) ? info.unifiedWindows.five_hour : null;
  if (unified) {
    return streamWindow(unified.utilization, unified.resetsAt);
  }
  return info.rateLimitType === 'five_hour' ? streamWindow(info.utilization, info.resetsAt) : undefined;
}

/** What the usage answer came to once read; `fiveHour` null means nothing is known about the window. */
export type UsageReading =
  | { kind: 'ok'; fiveHour: PlanUsageWindow | null }
  | { kind: 'unavailable' }
  | { kind: 'malformed'; detail: string };

/**
 * Reads the experimental usage answer: `utilization` a percentage, `resets_at`
 * ISO 8601, null fields unknown. A shape this code does not know is `malformed`.
 */
export function parseUsageResponse(answer: unknown): UsageReading {
  if (!isRecord(answer) || typeof answer.rate_limits_available !== 'boolean') {
    return { kind: 'malformed', detail: 'no rate_limits_available flag' };
  }
  if (!answer.rate_limits_available) {
    return { kind: 'unavailable' };
  }
  if (!isRecord(answer.rate_limits)) {
    return { kind: 'malformed', detail: 'rate_limits is not an object' };
  }
  const raw = answer.rate_limits.five_hour;
  if (raw === null || raw === undefined || (isRecord(raw) && (raw.utilization === null || raw.resets_at === null))) {
    return { kind: 'ok', fiveHour: null };
  }
  const resetsAt = isRecord(raw) && typeof raw.resets_at === 'string' ? Date.parse(raw.resets_at) : Number.NaN;
  return isRecord(raw) && isFiniteNumber(raw.utilization) && Number.isFinite(resetsAt)
    ? { kind: 'ok', fiveHour: { utilization: raw.utilization, resetsAt } }
    : { kind: 'malformed', detail: 'unreadable five_hour window' };
}

/** What a failed usage request means for the requests after it. */
const ANSWER_OUTCOMES: Record<Exclude<PlanUsageAnswer['kind'], 'answer'> | Exclude<UsageReading['kind'], 'ok'>, { disable: boolean; message: string }> = {
  unsupported: { disable: true, message: 'this SDK has no usage request; plan usage comes from run events only' },
  unavailable: { disable: true, message: 'plan rate limits do not apply to this account; not asking again' },
  malformed: { disable: true, message: 'the usage answer has an unknown shape; plan usage comes from run events only' },
  'no-answer': { disable: false, message: 'a usage request went unanswered' },
};

export function createPlanUsageService({
  liveQuery,
  now = Date.now,
  refreshMs = PLAN_USAGE_REFRESH_MS,
  log = (message) => console.warn(`[Claude SDK] Plan usage: ${message}`),
}: PlanUsageDeps) {
  const state = {
    snapshot: null as PlanUsageSnapshot | null,
    subscribers: new Set<PlanUsageSubscriber>(),
    timer: null as ReturnType<typeof setTimeout> | null,
    lastAskedAt: Number.NEGATIVE_INFINITY,
    inFlight: false,
    disabled: false,
    logged: new Set<string>(),
  };

  const frame = (): string => JSON.stringify({ kind: 'plan_usage', usage: state.snapshot } satisfies PlanUsageEvent);

  const broadcast = (): void => {
    const payload = frame();
    state.subscribers.forEach((subscriber) => subscriber.send(payload));
  };

  const apply = (fiveHour: PlanUsageWindow | null): void => {
    state.snapshot = { fiveHour, observedAt: now() };
    broadcast();
  };

  const settleFailure = (kind: keyof typeof ANSWER_OUTCOMES, detail?: string): void => {
    const outcome = ANSWER_OUTCOMES[kind];
    state.disabled ||= outcome.disable;
    if (!state.logged.has(kind)) {
      state.logged.add(kind);
      log(detail ? `${outcome.message} (${detail})` : outcome.message);
    }
  };

  const settleAnswer = (answer: PlanUsageAnswer): void => {
    if (answer.kind !== 'answer') {
      settleFailure(answer.kind, answer.kind === 'no-answer' ? answer.reason : undefined);
      return;
    }
    const reading = parseUsageResponse(answer.value);
    if (reading.kind === 'ok') {
      apply(reading.fiveHour);
    } else {
      settleFailure(reading.kind, reading.kind === 'malformed' ? reading.detail : undefined);
    }
  };

  /** The latest of the last request and the last reading, whichever source it came from. */
  const freshAt = (): number => Math.max(state.lastAskedAt, state.snapshot?.observedAt ?? Number.NEGATIVE_INFINITY);

  /** Asks a live process, unless the reading is fresher than `refreshMs`, a request is out, or none is running. */
  async function refresh(): Promise<void> {
    if (state.disabled || state.inFlight || now() - freshAt() < refreshMs) {
      return;
    }
    const query = liveQuery();
    if (!query) {
      return;
    }
    state.inFlight = true;
    state.lastAskedAt = now();
    const answer = await requestPlanUsage(query);
    state.inFlight = false;
    settleAnswer(answer);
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
    /** Every `rate_limit_event`'s `rate_limit_info`, from any Claude run. */
    observeRateLimit(info: unknown): void {
      const fiveHour = parseRateLimitInfo(info);
      if (fiveHour) {
        apply(fiveHour);
      }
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
