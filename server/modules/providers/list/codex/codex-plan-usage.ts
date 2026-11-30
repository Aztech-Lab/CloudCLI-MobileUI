import { isCodexProtocolMismatchError } from '@/modules/providers/list/codex/codex-app-server.connection.js';
import {
  createPlanUsageService,
  type PlanUsageReading,
  type PlanUsageServiceDeps,
} from '@/modules/providers/services/plan-usage.service.js';
import type { AnyRecord, PlanUsageWindow } from '@/shared/types.js';
import { errorMessage } from '@/shared/utils.js';

/**
 * [local] The ChatGPT plan's 5-hour window: Codex's two sources for the
 * provider-neutral plan-usage service. The app-server reports the account's
 * rate limits on its own during runs (`account/rateLimits/updated`) and
 * answers `account/rateLimits/read`. See docs/fork/PLAN_USAGE.md.
 */

/**
 * The app-server protocol this file relies on. The runtime lists it in its
 * protocol guard (CODEX_APP_SERVER_PROTOCOL_USAGE), so a Codex upgrade that
 * drops it fails CI.
 */
export const CODEX_PLAN_USAGE_PROTOCOL = {
  /** A background poll: the reset-credit detail lookup is skipped, as the protocol asks of polls. */
  read: { method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } },
  updated: 'account/rateLimits/updated',
  readFields: {
    GetAccountRateLimitsResponse: ['rateLimits', 'rateLimitsByLimitId', 'primary', 'secondary', 'usedPercent', 'windowDurationMins', 'resetsAt'],
    AccountRateLimitsUpdatedNotification: ['rateLimits', 'limitId', 'primary', 'secondary', 'usedPercent', 'windowDurationMins', 'resetsAt'],
  },
} as const;

/** The bucket the plan's ordinary Codex usage is metered under; other buckets (per model) are not shown. */
const CODEX_LIMIT_ID = 'codex';
/** The 5-hour window is picked by its length, not by its slot (`primary` or `secondary`). */
const FIVE_HOUR_WINDOW_MINS = 300;

// ---- Reading the app-server's output (a trust boundary) -------------------------

const isRecord = (value: unknown): value is AnyRecord => typeof value === 'object' && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isPresent = (value: unknown): boolean => value !== null && value !== undefined;

/** What a rate-limit snapshot says about the 5-hour window; `fiveHour` null means nothing is known about it. */
export type SnapshotReading =
  | { kind: 'ok'; fiveHour: PlanUsageWindow | null }
  | { kind: 'malformed'; detail: string };

const malformed = (detail: string): SnapshotReading => ({ kind: 'malformed', detail });

/**
 * Reads a `RateLimitSnapshot` (Codex 0.169): `primary` and `secondary` are
 * windows `{ usedPercent, windowDurationMins, resetsAt }` or null, with
 * `usedPercent` an integer percentage and `resetsAt` epoch seconds or null.
 * A window that is there but unreadable makes the snapshot `malformed`; no
 * 5-hour window, or one without a reset time, is simply unknown.
 */
export function readRateLimitSnapshot(snapshot: unknown): SnapshotReading {
  if (!isRecord(snapshot)) {
    return malformed('rateLimits is not an object');
  }
  const windows = [snapshot.primary, snapshot.secondary].filter(isPresent);
  if (!windows.every((window) => isRecord(window) && isFiniteNumber(window.usedPercent) && window.usedPercent >= 0)) {
    return malformed('a window without a readable usedPercent');
  }
  const fiveHour = (windows as AnyRecord[]).find((window) => window.windowDurationMins === FIVE_HOUR_WINDOW_MINS);
  if (!fiveHour || !isPresent(fiveHour.resetsAt)) {
    return { kind: 'ok', fiveHour: null };
  }
  return isFiniteNumber(fiveHour.resetsAt)
    ? { kind: 'ok', fiveHour: { utilization: fiveHour.usedPercent, resetsAt: fiveHour.resetsAt * 1000 } }
    : malformed('an unreadable resetsAt on the 5-hour window');
}

/** Reads an `account/rateLimits/read` answer: the `codex` bucket, else the single-bucket `rateLimits` view. */
export function parseRateLimitsRead(result: unknown): SnapshotReading {
  if (!isRecord(result)) {
    return malformed('the answer is not an object');
  }
  const byLimitId = isRecord(result.rateLimitsByLimitId) ? result.rateLimitsByLimitId : {};
  return readRateLimitSnapshot(byLimitId[CODEX_LIMIT_ID] ?? result.rateLimits);
}

/**
 * What an `account/rateLimits/updated` notification says about the 5-hour
 * window, or undefined when it says nothing readable about it. The update is
 * sparse (a window it leaves out keeps its last value), and may be about
 * another bucket, which says nothing about this one.
 */
export function parseRateLimitsUpdated(params: unknown): PlanUsageWindow | undefined {
  const snapshot = isRecord(params) ? params.rateLimits : undefined;
  if (!isRecord(snapshot) || (isPresent(snapshot.limitId) && snapshot.limitId !== CODEX_LIMIT_ID)) {
    return undefined;
  }
  const reading = readRateLimitSnapshot(snapshot);
  return reading.kind === 'ok' ? reading.fiveHour ?? undefined : undefined;
}

// ---- The source --------------------------------------------------------------------

/** What a failed read means for the reads after it. */
const READ_OUTCOMES = {
  unsupported: { disable: true, message: 'this Codex has no account/rateLimits/read; plan usage comes from run notifications only' },
  malformed: { disable: true, message: 'the rate-limit answer has an unknown shape; plan usage comes from run notifications only' },
  'no-answer': { disable: false, message: 'a rate-limit read failed' },
} as const satisfies Record<string, { disable: boolean; message: string }>;

const failed = (reason: keyof typeof READ_OUTCOMES, detail: string): PlanUsageReading => {
  const { disable, message } = READ_OUTCOMES[reason];
  return { kind: 'failed', reason, disable, message: `${message} (${detail})` };
};

type CodexPlanUsageDeps = Omit<PlanUsageServiceDeps, 'provider' | 'ask'> & {
  /** Sends one app-server request and resolves its result; rejects with the connection's errors. */
  request: (method: string, params: unknown) => Promise<unknown>;
};

/** The plan-usage service for Codex, plus where the app-server's notifications go. */
export function createCodexPlanUsage({ request, ...options }: CodexPlanUsageDeps) {
  const { method, params } = CODEX_PLAN_USAGE_PROTOCOL.read;
  const service = createPlanUsageService({
    ...options,
    provider: 'codex',
    ask: () => request(method, params).then(
      (result): PlanUsageReading => {
        const reading = parseRateLimitsRead(result);
        return reading.kind === 'ok' ? reading : failed('malformed', reading.detail);
      },
      (error: unknown) => failed(isCodexProtocolMismatchError(error) ? 'unsupported' : 'no-answer', errorMessage(error)),
    ),
  });
  return {
    ...service,
    /** Every notification of the app-server; only the rate-limit update is read. */
    observeNotification(notification: string, payload: unknown): void {
      const fiveHour = notification === CODEX_PLAN_USAGE_PROTOCOL.updated ? parseRateLimitsUpdated(payload) : undefined;
      if (fiveHour) {
        service.observe(fiveHour);
      }
    },
  };
}
