import { requestPlanUsage, type ClaudeQuery, type PlanUsageAnswer } from '@/modules/providers/list/claude/claude-query-control.js';
import {
  createPlanUsageService,
  type PlanUsageReading,
  type PlanUsageServiceDeps,
} from '@/modules/providers/services/plan-usage.service.js';
import type { AnyRecord, PlanUsageWindow } from '@/shared/types.js';

/**
 * [local] The claude.ai plan's 5-hour window: Claude's two sources for the
 * provider-neutral plan-usage service (run events, and the experimental usage
 * request on a live process). See docs/fork/PLAN_USAGE.md.
 */

type ClaudePlanUsageDeps = Omit<PlanUsageServiceDeps, 'provider' | 'ask'> & {
  /** A live process to ask, or null when none is running. Never starts one. */
  liveQuery: () => ClaudeQuery | null;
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

const failed = (reason: keyof typeof ANSWER_OUTCOMES, detail?: string): PlanUsageReading => {
  const { disable, message } = ANSWER_OUTCOMES[reason];
  return { kind: 'failed', reason, disable, message: detail ? `${message} (${detail})` : message };
};

/** Asks a live process for its usage and reads the answer. */
async function askLiveProcess(query: ClaudeQuery): Promise<PlanUsageReading> {
  const answer = await requestPlanUsage(query);
  if (answer.kind !== 'answer') {
    return failed(answer.kind, answer.kind === 'no-answer' ? answer.reason : undefined);
  }
  const reading = parseUsageResponse(answer.value);
  return reading.kind === 'ok' ? reading : failed(reading.kind, reading.kind === 'malformed' ? reading.detail : undefined);
}

/** The plan-usage service for Claude, plus where a run's `rate_limit_event` goes. */
export function createClaudePlanUsage({ liveQuery, ...options }: ClaudePlanUsageDeps) {
  const service = createPlanUsageService({
    ...options,
    provider: 'claude',
    ask: () => {
      const query = liveQuery();
      return query ? askLiveProcess(query) : null;
    },
  });
  return {
    ...service,
    /** Every `rate_limit_event`'s `rate_limit_info`, from any Claude run. */
    observeRateLimit(info: unknown): void {
      const fiveHour = parseRateLimitInfo(info);
      if (fiveHour) {
        service.observe(fiveHour);
      }
    },
  };
}
