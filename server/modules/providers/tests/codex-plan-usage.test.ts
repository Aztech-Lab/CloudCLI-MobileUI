import assert from 'node:assert/strict';
import test from 'node:test';

import { CodexAppServerRpcError, CodexAppServerUnavailableError } from '@/modules/providers/list/codex/codex-app-server.connection.js';
import {
  createCodexPlanUsage,
  parseRateLimitsRead,
  parseRateLimitsUpdated,
  readRateLimitSnapshot,
} from '@/modules/providers/list/codex/codex-plan-usage.js';
import { PLAN_USAGE_REFRESH_MS } from '@/modules/providers/services/plan-usage.service.js';
import type { PlanUsageEvent } from '@/shared/types.js';

/**
 * Codex's two sources for the plan-usage service: the ChatGPT plan's 5-hour
 * window from the app-server's `account/rateLimits/updated` notifications and
 * from `account/rateLimits/read`. Shapes as Codex 0.169 generates them
 * (`v2/GetAccountRateLimitsResponse`, `v2/AccountRateLimitsUpdatedNotification`)
 * and as the real account answered once (docs/fork/PLAN_USAGE.md).
 */

const RESET_S = 1_900_000_000;

const window = (usedPercent: number, windowDurationMins: number | null, resetsAt: number | null = RESET_S) => ({
  usedPercent,
  windowDurationMins,
  resetsAt,
});

const snapshot = (overrides: Record<string, unknown> = {}) => ({
  limitId: 'codex',
  limitName: null,
  normalModelSlug: null,
  primary: window(38, 300),
  secondary: window(9, 10080, RESET_S + 86_400),
  credits: { hasCredits: false, unlimited: false, balance: null },
  individualLimit: null,
  spendControlReached: false,
  planType: 'plus',
  rateLimitReachedType: null,
  ...overrides,
});

const readAnswer = (rateLimits: unknown, byLimitId: unknown = { codex: rateLimits }) => ({
  rateLimits,
  rateLimitsByLimitId: byLimitId,
  ordinaryUsageAllowed: true,
  rateLimitResetCredits: { availableCount: 0, credits: null },
  accountId: 'account',
  rateLimitUpsell: null,
});

const clock = (start = 1_000_000) => {
  let at = start;
  return { now: () => at, advance: (ms: number) => { at += ms; } };
};

/** An app-server `request` that records each call and answers with `answer` (a function to vary it per call). */
const requesting = (answer: unknown | (() => Promise<unknown>)) => {
  const calls: Array<{ method: string; params: unknown }> = [];
  const request = (method: string, params: unknown) => {
    calls.push({ method, params });
    return typeof answer === 'function' ? (answer as () => Promise<unknown>)() : Promise.resolve(answer);
  };
  return { request, calls };
};

// ---- Reading the app-server ------------------------------------------------------

test('the 5-hour window converts epoch seconds to ms and keeps the percentage', () => {
  assert.deepEqual(readRateLimitSnapshot(snapshot()), {
    kind: 'ok',
    fiveHour: { utilization: 38, resetsAt: RESET_S * 1000 },
  });
});

test('the 5-hour window is picked by its length, not its slot', () => {
  assert.deepEqual(
    readRateLimitSnapshot(snapshot({ primary: window(9, 10080, RESET_S + 86_400), secondary: window(71, 300) })),
    { kind: 'ok', fiveHour: { utilization: 71, resetsAt: RESET_S * 1000 } },
  );
});

test('no 5-hour window, or one without a reset time, is unknown', () => {
  assert.deepEqual(readRateLimitSnapshot(snapshot({ primary: window(9, 10080), secondary: null })), { kind: 'ok', fiveHour: null });
  assert.deepEqual(readRateLimitSnapshot(snapshot({ primary: window(9, null), secondary: null })), { kind: 'ok', fiveHour: null });
  assert.deepEqual(readRateLimitSnapshot(snapshot({ primary: null, secondary: null })), { kind: 'ok', fiveHour: null });
  assert.deepEqual(readRateLimitSnapshot(snapshot({ primary: window(38, 300, null) })), { kind: 'ok', fiveHour: null });
});

test('a snapshot of the wrong shape is malformed', () => {
  assert.equal(readRateLimitSnapshot(null).kind, 'malformed');
  assert.equal(readRateLimitSnapshot('38%').kind, 'malformed');
  assert.equal(readRateLimitSnapshot(snapshot({ primary: { usedPercent: '38', windowDurationMins: 300, resetsAt: RESET_S } })).kind, 'malformed');
  assert.equal(readRateLimitSnapshot(snapshot({ primary: window(38, 300, '2026-11-30T12:00:00Z' as never) })).kind, 'malformed');
  assert.equal(readRateLimitSnapshot(snapshot({ secondary: 'weekly' })).kind, 'malformed');
  assert.equal(readRateLimitSnapshot(snapshot({ primary: window(-1, 300) })).kind, 'malformed');
});

test('a read answer is read from the codex bucket, else the single-bucket view', () => {
  assert.deepEqual(parseRateLimitsRead(readAnswer(snapshot({ primary: window(5, 300) }), { codex: snapshot({ primary: window(44, 300) }) })), {
    kind: 'ok',
    fiveHour: { utilization: 44, resetsAt: RESET_S * 1000 },
  });
  assert.deepEqual(parseRateLimitsRead(readAnswer(snapshot(), null)), {
    kind: 'ok',
    fiveHour: { utilization: 38, resetsAt: RESET_S * 1000 },
  });
  assert.equal(parseRateLimitsRead(null).kind, 'malformed');
  assert.equal(parseRateLimitsRead({ rateLimits: null }).kind, 'malformed');
});

test('a rate-limit update says something only about the codex bucket\'s 5-hour window', () => {
  assert.deepEqual(parseRateLimitsUpdated({ rateLimits: snapshot() }), { utilization: 38, resetsAt: RESET_S * 1000 });
  assert.deepEqual(parseRateLimitsUpdated({ rateLimits: snapshot({ limitId: null }) }), { utilization: 38, resetsAt: RESET_S * 1000 });
  assert.equal(parseRateLimitsUpdated({ rateLimits: snapshot({ limitId: 'codex_other_model' }) }), undefined, 'another bucket');
  assert.equal(parseRateLimitsUpdated({ rateLimits: snapshot({ primary: null, secondary: window(9, 10080) }) }), undefined, 'sparse: no 5-hour window');
  assert.equal(parseRateLimitsUpdated({ rateLimits: snapshot({ primary: 'x' }) }), undefined, 'unreadable');
  assert.equal(parseRateLimitsUpdated(null), undefined);
});

// ---- The source ------------------------------------------------------------------

test('a read asks account/rateLimits/read as a background poll, and its answer is broadcast for codex', async () => {
  const { request, calls } = requesting(readAnswer(snapshot()));
  const usage = createCodexPlanUsage({ request, now: clock().now });
  const frames: PlanUsageEvent[] = [];
  const socket = { send: (frame: string) => { frames.push(JSON.parse(frame)); } };
  usage.subscribe(socket);
  // The subscribe asks at once; its answer lands a tick later.
  await new Promise((resolve) => { setImmediate(resolve); });

  assert.deepEqual(calls, [{ method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } }]);
  assert.deepEqual(frames.map((frame) => [frame.provider, frame.usage?.fiveHour?.utilization ?? null]), [['codex', null], ['codex', 38]]);
  usage.unsubscribe(socket);
});

test('a run\'s rate-limit notification updates the window and holds off the read', async () => {
  const time = clock();
  const { request, calls } = requesting(readAnswer(snapshot({ primary: window(60, 300) })));
  const usage = createCodexPlanUsage({ request, now: time.now });

  usage.observeNotification('account/rateLimits/updated', { rateLimits: snapshot({ primary: window(12, 300) }) });
  assert.equal(usage.current()?.fiveHour?.utilization, 12);
  usage.observeNotification('thread/tokenUsage/updated', { rateLimits: snapshot({ primary: window(99, 300) }) });
  assert.equal(usage.current()?.fiveHour?.utilization, 12, 'other notifications are not read');

  time.advance(PLAN_USAGE_REFRESH_MS - 1);
  await usage.refresh();
  assert.equal(calls.length, 0, 'a fresh notification counts as a reading');
  time.advance(1);
  await usage.refresh();
  assert.equal(usage.current()?.fiveHour?.utilization, 60);
});

test('an app-server without the method turns the read off, logged once; notifications still count', async () => {
  const time = clock();
  const logs: string[] = [];
  const { request, calls } = requesting(() => Promise.reject(new CodexAppServerRpcError(
    'account/rateLimits/read',
    'Invalid request: unknown variant `account/rateLimits/read`, expected one of `initialize`',
    -32600,
  )));
  const usage = createCodexPlanUsage({ request, now: time.now, log: (m) => logs.push(m) });

  await usage.refresh();
  time.advance(PLAN_USAGE_REFRESH_MS);
  await usage.refresh();
  assert.equal(calls.length, 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /no account\/rateLimits\/read/);

  usage.observeNotification('account/rateLimits/updated', { rateLimits: snapshot() });
  assert.equal(usage.current()?.fiveHour?.utilization, 38);
});

test('an answer of the wrong shape turns the read off, logged once', async () => {
  const time = clock();
  const logs: string[] = [];
  const { request, calls } = requesting({ rateLimits: { primary: { usedPercent: 'lots' } } });
  const usage = createCodexPlanUsage({ request, now: time.now, log: (m) => logs.push(m) });

  await usage.refresh();
  time.advance(PLAN_USAGE_REFRESH_MS);
  await usage.refresh();
  assert.equal(calls.length, 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /unknown shape/);
  assert.equal(usage.current(), null);
});

test('a read that fails for another reason (signed out, not running) is retried an interval later', async () => {
  const time = clock();
  const logs: string[] = [];
  let failure: Error | null = new CodexAppServerRpcError('account/rateLimits/read', 'codex account authentication required to read rate limits', -32600);
  const { request, calls } = requesting(() => (failure ? Promise.reject(failure) : Promise.resolve(readAnswer(snapshot()))));
  const usage = createCodexPlanUsage({ request, now: time.now, log: (m) => logs.push(m) });

  await usage.refresh();
  time.advance(PLAN_USAGE_REFRESH_MS);
  failure = new CodexAppServerUnavailableError('Codex app-server is not running.');
  await usage.refresh();
  assert.equal(calls.length, 2);
  assert.equal(logs.length, 1, 'logged once');

  failure = null;
  time.advance(PLAN_USAGE_REFRESH_MS);
  await usage.refresh();
  assert.equal(usage.current()?.fiveHour?.utilization, 38);
});
