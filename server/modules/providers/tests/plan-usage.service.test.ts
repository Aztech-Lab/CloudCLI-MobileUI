import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createPlanUsageService,
  PLAN_USAGE_REFRESH_MS,
  type PlanUsageReading,
} from '@/modules/providers/services/plan-usage.service.js';
import type { PlanUsageEvent, PlanUsageWindow } from '@/shared/types.js';

/**
 * The provider-neutral plan-usage service: one snapshot per provider, fed by
 * what runs report (`observe`) and by a throttled request (`ask`), pushed to
 * the sockets subscribed to that provider. The providers' own sources are
 * tested in claude-plan-usage.test.ts and codex-plan-usage.test.ts.
 * See docs/fork/PLAN_USAGE.md.
 */

const RESET_MS = 1_900_000_000_000;
const windowOf = (utilization: number): PlanUsageWindow => ({ utilization, resetsAt: RESET_MS });
const ok = (utilization: number): PlanUsageReading => ({ kind: 'ok', fiveHour: windowOf(utilization) });

/** An `ask` that records each call and answers with `answer` (a function to vary it per call). */
const asking = (answer: PlanUsageReading | (() => Promise<PlanUsageReading>) | null) => {
  const calls: number[] = [];
  const ask = () => {
    if (answer === null) {
      return null;
    }
    calls.push(calls.length);
    return typeof answer === 'function' ? answer() : Promise.resolve(answer);
  };
  return { ask, calls };
};

const subscriber = () => {
  const frames: PlanUsageEvent[] = [];
  return { frames, send: (frame: string) => { frames.push(JSON.parse(frame)); } };
};

const clock = (start = 1_000_000) => {
  let at = start;
  return { now: () => at, advance: (ms: number) => { at += ms; } };
};

test('subscribing sends the current value at once, naming the provider, and every observation is broadcast', () => {
  const service = createPlanUsageService({ provider: 'codex', ask: asking(null).ask, now: clock().now });
  const socket = subscriber();
  service.subscribe(socket);
  assert.deepEqual([...socket.frames], [{ kind: 'plan_usage', provider: 'codex', usage: null }]);

  service.observe(windowOf(50));
  assert.equal(socket.frames.length, 2);
  assert.equal(socket.frames[1].provider, 'codex');
  assert.equal(socket.frames[1].usage?.fiveHour?.utilization, 50);

  service.unsubscribe(socket);
  service.observe(windowOf(60));
  assert.equal(socket.frames.length, 2, 'an unsubscribed socket hears nothing more');
  assert.equal(service.current()?.fiveHour?.utilization, 60);
});

test('observations and answers merge into one window, the latest winning', async () => {
  const time = clock();
  const { ask } = asking(ok(52));
  const service = createPlanUsageService({ provider: 'claude', ask, now: time.now });
  await service.refresh();
  assert.deepEqual(service.current(), { fiveHour: windowOf(52), observedAt: time.now() });

  time.advance(1000);
  service.observe(windowOf(25));
  assert.deepEqual(service.current(), { fiveHour: windowOf(25), observedAt: time.now() });
});

test('an answer that knows nothing of the window clears it', async () => {
  const time = clock();
  const service = createPlanUsageService({ provider: 'codex', ask: asking({ kind: 'ok', fiveHour: null }).ask, now: time.now });
  service.observe(windowOf(25));
  time.advance(PLAN_USAGE_REFRESH_MS);
  await service.refresh();
  assert.deepEqual(service.current(), { fiveHour: null, observedAt: time.now() });
});

test('a fresh observation holds off the request: the vendors rate-limit their usage endpoints', async () => {
  const time = clock();
  const { ask, calls } = asking(ok(52));
  const service = createPlanUsageService({ provider: 'codex', ask, now: time.now });

  service.observe(windowOf(40));
  time.advance(PLAN_USAGE_REFRESH_MS - 1);
  await service.refresh();
  assert.equal(calls.length, 0, 'a reading from a run counts as fresh');

  time.advance(1);
  await service.refresh();
  assert.equal(calls.length, 1, 'once the reading is a full interval old, the provider is asked');
  assert.equal(service.current()?.fiveHour?.utilization, 52);
});

test('the request is throttled to once per interval and never overlaps', async () => {
  const time = clock();
  let resolve: (reading: PlanUsageReading) => void = () => {};
  const { ask, calls } = asking(() => new Promise((r) => { resolve = r; }));
  const service = createPlanUsageService({ provider: 'claude', ask, now: time.now });

  const first = service.refresh();
  void service.refresh();
  assert.equal(calls.length, 1, 'a second refresh while one is out asks nothing');
  resolve(ok(38));
  await first;
  assert.equal(service.current()?.fiveHour?.utilization, 38);

  time.advance(PLAN_USAGE_REFRESH_MS - 1);
  await service.refresh();
  assert.equal(calls.length, 1, 'within the interval nothing is asked');

  time.advance(1);
  const third = service.refresh();
  resolve(ok(39));
  await third;
  assert.equal(calls.length, 2);
  assert.equal(service.current()?.fiveHour?.utilization, 39);
});

test('with nothing to ask through, nothing is asked and the last value stands', async () => {
  const service = createPlanUsageService({ provider: 'claude', ask: asking(null).ask, now: clock().now });
  service.observe(windowOf(20));
  await service.refresh();
  assert.equal(service.current()?.fiveHour?.utilization, 20);
});

test('a disabling failure turns the request off for good, logged once; observations still count', async () => {
  const time = clock();
  const logs: string[] = [];
  const { ask, calls } = asking({ kind: 'failed', reason: 'unsupported', disable: true, message: 'no such method' });
  const service = createPlanUsageService({ provider: 'codex', ask, now: time.now, log: (m) => logs.push(m) });

  await service.refresh();
  time.advance(PLAN_USAGE_REFRESH_MS);
  await service.refresh();
  assert.equal(calls.length, 1);
  assert.deepEqual(logs, ['no such method']);
  assert.equal(service.current(), null);

  service.observe(windowOf(30));
  assert.equal(service.current()?.fiveHour?.utilization, 30);
});

test('a passing failure is logged once and asked again an interval later, never sooner', async () => {
  const time = clock();
  const logs: string[] = [];
  let fail = true;
  const { ask, calls } = asking(async () => (fail ? { kind: 'failed', reason: 'no-answer', disable: false, message: 'busy' } : ok(10)));
  const service = createPlanUsageService({ provider: 'codex', ask, now: time.now, log: (m) => logs.push(m) });

  await service.refresh();
  time.advance(PLAN_USAGE_REFRESH_MS - 1);
  await service.refresh();
  assert.equal(calls.length, 1, 'a failed request still counts against the interval');
  time.advance(1);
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
  const { ask, calls } = asking(ok(38));
  const service = createPlanUsageService({ provider: 'codex', ask, now: time.now });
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
  assert.equal(calls.length, 2, 'an interval later it asks again');

  service.unsubscribe(first);
  service.unsubscribe(second);
  time.advance(PLAN_USAGE_REFRESH_MS);
  t.mock.timers.tick(PLAN_USAGE_REFRESH_MS);
  await flush();
  assert.equal(calls.length, 2, 'with nobody watching nothing is asked');
});
