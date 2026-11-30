import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import {
  createPlanUsageService,
  parseRateLimitInfo,
  parseUsageResponse,
  PLAN_USAGE_REFRESH_MS,
} from '@/modules/providers/list/claude/claude-plan-usage.js';
import type { ClaudeQuery } from '@/modules/providers/list/claude/claude-query-control.js';
import { claudePlanUsage, queryClaudeSDK } from '@/modules/providers/list/claude/claude-runtime.provider.js';
import type { PlanUsageEvent, ProviderRuntimeContext } from '@/shared/types.js';
import { idleQueryControls } from '@/modules/providers/tests/fixtures/claude-query-controls.js';

/**
 * The plan-usage service keeps the claude.ai plan's 5-hour window from two
 * sources (run events, and the experimental usage request on a live
 * process) and pushes them to subscribed sockets. See docs/fork/PLAN_USAGE.md.
 */

const RESET_S = 1_900_000_000;
const RESET_ISO = new Date(RESET_S * 1000).toISOString();

const usageAnswer = (fiveHour: unknown) => ({
  session: {},
  subscription_type: 'max',
  rate_limits_available: true,
  rate_limits: { five_hour: fiveHour, seven_day: null, limits: [] },
  behaviors: null,
});

/** A live query whose usage request answers with `answer` (a function to vary it per call). */
const liveQueryAnswering = (answer: unknown | (() => Promise<unknown>)) => {
  const calls: unknown[] = [];
  const query = {
    ...idleQueryControls(),
    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: (opts?: unknown) => {
      calls.push(opts);
      return typeof answer === 'function' ? (answer as () => Promise<unknown>)() : Promise.resolve(answer);
    },
  } as unknown as ClaudeQuery;
  return { query, calls };
};

const subscriber = () => {
  const frames: PlanUsageEvent[] = [];
  return { frames, send: (frame: string) => { frames.push(JSON.parse(frame)); } };
};

const clock = (start = 1_000_000) => {
  let at = start;
  return { now: () => at, advance: (ms: number) => { at += ms; } };
};

// ---- Reading the sources ----------------------------------------------------------

test('a rate_limit_event window converts a fraction and epoch seconds', () => {
  assert.deepEqual(
    parseRateLimitInfo({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.38, resetsAt: RESET_S }),
    { utilization: 38, resetsAt: RESET_S * 1000 },
  );
});

test('unifiedWindows speak for the 5-hour window, over the top-level figures', () => {
  assert.deepEqual(
    parseRateLimitInfo({
      status: 'rejected',
      rateLimitType: 'five_hour',
      utilization: 0.99,
      resetsAt: RESET_S,
      unifiedWindows: { five_hour: { utilization: 1, resetsAt: RESET_S + 60 } },
    }),
    { utilization: 100, resetsAt: (RESET_S + 60) * 1000 },
  );
  assert.deepEqual(
    parseRateLimitInfo({
      status: 'allowed',
      rateLimitType: 'seven_day',
      utilization: 0.5,
      resetsAt: RESET_S + 86_400,
      unifiedWindows: { five_hour: { utilization: 0.2, resetsAt: RESET_S } },
    }),
    { utilization: 20, resetsAt: RESET_S * 1000 },
    'the 5-hour window is read even when another one is limiting',
  );
});

test('an event about another window, or unreadable, says nothing', () => {
  assert.equal(parseRateLimitInfo({ status: 'allowed', rateLimitType: 'seven_day', utilization: 0.2, resetsAt: RESET_S }), undefined);
  assert.equal(parseRateLimitInfo({ status: 'allowed', rateLimitType: 'five_hour', utilization: 'high' }), undefined);
  assert.equal(parseRateLimitInfo({ status: 'allowed' }), undefined);
  assert.equal(parseRateLimitInfo(null), undefined);
});

test('the usage answer reads a percentage and an ISO reset; a null window is unknown', () => {
  assert.deepEqual(parseUsageResponse(usageAnswer({ utilization: 38, resets_at: RESET_ISO })), {
    kind: 'ok',
    fiveHour: { utilization: 38, resetsAt: RESET_S * 1000 },
  });
  assert.deepEqual(parseUsageResponse(usageAnswer({ utilization: null, resets_at: null })), { kind: 'ok', fiveHour: null });
  assert.deepEqual(parseUsageResponse(usageAnswer(null)), { kind: 'ok', fiveHour: null });
});

test('a usage answer of an unknown shape is malformed; one without plan limits is unavailable', () => {
  assert.equal(parseUsageResponse({ rate_limits: {} }).kind, 'malformed');
  assert.equal(parseUsageResponse({ rate_limits_available: true, rate_limits: null }).kind, 'malformed');
  assert.equal(parseUsageResponse(usageAnswer({ utilization: '38%', resets_at: RESET_ISO })).kind, 'malformed');
  assert.equal(parseUsageResponse(usageAnswer({ utilization: 38, resets_at: 'soon' })).kind, 'malformed');
  assert.equal(parseUsageResponse(usageAnswer('38%')).kind, 'malformed');
  assert.equal(parseUsageResponse({ rate_limits_available: false, rate_limits: null }).kind, 'unavailable');
});

// ---- The service -------------------------------------------------------------------

test('subscribing sends the current value at once, and every event is broadcast', () => {
  const service = createPlanUsageService({ liveQuery: () => null, now: clock().now });
  const socket = subscriber();
  service.subscribe(socket);
  assert.deepEqual([...socket.frames], [{ kind: 'plan_usage', usage: null }]);

  service.observeRateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.5, resetsAt: RESET_S });
  assert.equal(socket.frames.length, 2);
  assert.equal(socket.frames[1].usage?.fiveHour?.utilization, 50);

  service.observeRateLimit({ status: 'allowed', rateLimitType: 'seven_day', utilization: 0.5, resetsAt: RESET_S });
  assert.equal(socket.frames.length, 2, 'an event about another window is not broadcast');

  service.unsubscribe(socket);
  service.observeRateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.6, resetsAt: RESET_S });
  assert.equal(socket.frames.length, 2, 'an unsubscribed socket hears nothing more');
  assert.equal(service.current()?.fiveHour?.utilization, 60);
});

test('events and usage answers merge into one window, the latest observation winning', async () => {
  const time = clock();
  const { query } = liveQueryAnswering(usageAnswer({ utilization: 52, resets_at: RESET_ISO }));
  let live = false;
  const service = createPlanUsageService({ liveQuery: () => (live ? query : null), now: time.now });
  const socket = subscriber();
  service.subscribe(socket);
  live = true;
  await service.refresh();
  assert.deepEqual(service.current(), { fiveHour: { utilization: 52, resetsAt: RESET_S * 1000 }, observedAt: time.now() });

  time.advance(1000);
  service.observeRateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.25, resetsAt: RESET_S });
  assert.deepEqual(service.current(), { fiveHour: { utilization: 25, resetsAt: RESET_S * 1000 }, observedAt: time.now() });

  service.observeRateLimit({ status: 'allowed', rateLimitType: 'seven_day', utilization: 0.9, resetsAt: RESET_S + 86_400 });
  assert.equal(service.current()?.fiveHour?.utilization, 25, 'another window leaves the 5-hour one as it was');
  assert.deepEqual(socket.frames.map((frame) => frame.usage?.fiveHour?.utilization ?? null), [null, 52, 25]);
  service.unsubscribe(socket);
});

test('a run that reports the window keeps the endpoint unasked: it rate-limits', async () => {
  const time = clock();
  const { query, calls } = liveQueryAnswering(usageAnswer({ utilization: 52, resets_at: RESET_ISO }));
  const service = createPlanUsageService({ liveQuery: () => query, now: time.now });

  service.observeRateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4, resetsAt: RESET_S });
  time.advance(PLAN_USAGE_REFRESH_MS - 1);
  await service.refresh();
  assert.equal(calls.length, 0, 'a reading from a run counts as fresh');

  time.advance(1);
  await service.refresh();
  assert.equal(calls.length, 1, 'once the reading is a full interval old, the process is asked');
});

test('the usage request is throttled to once per refresh interval and never overlaps', async () => {
  const time = clock();
  let resolve: (value: unknown) => void = () => {};
  const { query, calls } = liveQueryAnswering(() => new Promise((r) => { resolve = r; }));
  const service = createPlanUsageService({ liveQuery: () => query, now: time.now });

  const first = service.refresh();
  void service.refresh();
  assert.equal(calls.length, 1, 'a second refresh while one is out sends nothing');
  assert.deepEqual(calls[0], { skipBehaviors: true });
  resolve(usageAnswer({ utilization: 38, resets_at: RESET_ISO }));
  await first;
  assert.equal(service.current()?.fiveHour?.utilization, 38);

  time.advance(PLAN_USAGE_REFRESH_MS - 1);
  await service.refresh();
  assert.equal(calls.length, 1, 'within the interval nothing is asked');

  time.advance(1);
  const third = service.refresh();
  resolve(usageAnswer({ utilization: 39, resets_at: RESET_ISO }));
  await third;
  assert.equal(calls.length, 2);
  assert.equal(service.current()?.fiveHour?.utilization, 39);
});

test('with no live process nothing is asked, and the last value stands', async () => {
  const service = createPlanUsageService({ liveQuery: () => null, now: clock().now });
  service.observeRateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.2, resetsAt: RESET_S });
  await service.refresh();
  assert.equal(service.current()?.fiveHour?.utilization, 20);
});

test('an SDK without the usage request falls back to events, logged once', async () => {
  const time = clock();
  const logs: string[] = [];
  const query = idleQueryControls() as unknown as ClaudeQuery;
  let asked = 0;
  const service = createPlanUsageService({ liveQuery: () => { asked += 1; return query; }, now: time.now, log: (m) => logs.push(m) });

  await service.refresh();
  time.advance(PLAN_USAGE_REFRESH_MS);
  await service.refresh();
  assert.equal(asked, 1, 'once known to be missing, it is not looked for again');
  assert.equal(logs.length, 1);

  service.observeRateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.3, resetsAt: RESET_S });
  assert.equal(service.current()?.fiveHour?.utilization, 30);
});

test('a malformed answer turns the request off, logged once; events still count', async () => {
  const time = clock();
  const logs: string[] = [];
  const { query, calls } = liveQueryAnswering({ rate_limits: 'nope' });
  const service = createPlanUsageService({ liveQuery: () => query, now: time.now, log: (m) => logs.push(m) });

  await service.refresh();
  time.advance(PLAN_USAGE_REFRESH_MS);
  await service.refresh();
  assert.equal(calls.length, 1);
  assert.equal(logs.length, 1);
  assert.equal(service.current(), null);

  service.observeRateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.3, resetsAt: RESET_S });
  assert.equal(service.current()?.fiveHour?.utilization, 30);
});

test('an account without plan limits is not asked again', async () => {
  const time = clock();
  const { query, calls } = liveQueryAnswering({ rate_limits_available: false, rate_limits: null });
  const service = createPlanUsageService({ liveQuery: () => query, now: time.now, log: () => {} });
  await service.refresh();
  time.advance(PLAN_USAGE_REFRESH_MS);
  await service.refresh();
  assert.equal(calls.length, 1);
});

test('a refused request is skipped, logged once, and asked again a minute later', async () => {
  const time = clock();
  const logs: string[] = [];
  let fail = true;
  const { query, calls } = liveQueryAnswering(() => (fail ? Promise.reject(new Error('busy')) : Promise.resolve(usageAnswer({ utilization: 10, resets_at: RESET_ISO }))));
  const service = createPlanUsageService({ liveQuery: () => query, now: time.now, log: (m) => logs.push(m) });

  await service.refresh();
  time.advance(PLAN_USAGE_REFRESH_MS);
  await service.refresh();
  assert.equal(calls.length, 2);
  assert.equal(logs.length, 1);

  fail = false;
  time.advance(PLAN_USAGE_REFRESH_MS);
  await service.refresh();
  assert.equal(service.current()?.fiveHour?.utilization, 10);
});

test('the refresh runs while anyone subscribes, and stops with the last one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const time = clock();
  const { query, calls } = liveQueryAnswering(usageAnswer({ utilization: 38, resets_at: RESET_ISO }));
  const service = createPlanUsageService({ liveQuery: () => query, now: time.now });
  const flush = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

  const first = subscriber();
  const second = subscriber();
  service.subscribe(first);
  service.subscribe(second);
  await flush();
  assert.equal(calls.length, 1, 'the first subscribe asks at once; the second is throttled');
  assert.equal(second.frames.at(-1)?.usage?.fiveHour?.utilization, 38, 'every subscriber hears the answer');

  time.advance(PLAN_USAGE_REFRESH_MS);
  t.mock.timers.tick(PLAN_USAGE_REFRESH_MS);
  await flush();
  assert.equal(calls.length, 2, 'a minute later it asks again');

  service.unsubscribe(first);
  service.unsubscribe(second);
  time.advance(PLAN_USAGE_REFRESH_MS);
  t.mock.timers.tick(PLAN_USAGE_REFRESH_MS);
  await flush();
  assert.equal(calls.length, 2, 'with nobody watching nothing is asked');
});

// ---- Through a run -----------------------------------------------------------------

test('a run feeds its rate_limit_event to the service, and its live process answers the refresh', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-plan-usage-'));
  const queue: Array<Record<string, unknown> | null> = [];
  let wake: (() => void) | null = null;
  const emit = (message: Record<string, unknown> | null) => { queue.push(message); wake?.(); };
  const usageCalls: unknown[] = [];

  const createQuery: NonNullable<ProviderRuntimeContext['createQuery']> = ({ prompt }) => {
    void (async () => { for await (const _message of prompt) { /* stdin */ } })();
    const iterator = (async function* () {
      for (;;) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => { wake = resolve; });
          wake = null;
          continue;
        }
        const next = queue.shift();
        if (!next) return;
        yield next;
      }
    })();
    return Object.assign(iterator, idleQueryControls(), {
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async (opts: unknown) => {
        usageCalls.push(opts);
        return usageAnswer({ utilization: 41, resets_at: RESET_ISO });
      },
    });
  };
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
    createQuery,
  };
  const settle = () => new Promise((resolve) => { setTimeout(resolve, 25); });
  const waitFor = async (condition: () => boolean) => {
    for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) await settle();
  };

  try {
    const writer = { send: () => {}, userId: null };
    const done = queryClaudeSDK('hello', { sessionId: 'app-plan-usage', cwd }, writer as never, context);
    emit({ type: 'system', subtype: 'init', session_id: 'native-plan-usage' });
    await settle();
    // No reading yet: the run's live process is asked.
    await claudePlanUsage.refresh();
    assert.deepEqual(usageCalls, [{ skipBehaviors: true }]);
    assert.equal(claudePlanUsage.current()?.fiveHour?.utilization, 41);

    // The run's own rate_limit_event updates it, and leaves the endpoint alone.
    emit({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.37, resetsAt: RESET_S }, uuid: 'u1', session_id: 'native-plan-usage' });
    await waitFor(() => claudePlanUsage.current()?.fiveHour?.utilization === 37);
    assert.equal(claudePlanUsage.current()?.fiveHour?.utilization, 37);
    await claudePlanUsage.refresh();
    assert.equal(usageCalls.length, 1, 'a fresh reading from the run asks nothing');

    emit(null);
    await done;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
