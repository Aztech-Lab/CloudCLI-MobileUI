import assert from 'node:assert/strict';
import test from 'node:test';

import { createRunningSessionsBroadcaster } from '@/modules/providers/services/running-sessions-broadcast.service.js';
import type { RunningSessionEntry } from '@/modules/providers/services/sessions.service.js';

/**
 * The running-sessions list goes to the clients only when what runs changes: not on every beat,
 * not when only a run's event counter moved, and not while nobody is connected.
 */

const entry = (sessionId: string, lastSeq = 1): RunningSessionEntry => ({ sessionId, provider: 'claude', startedAt: 1000, lastSeq });

const setup = (initial: RunningSessionEntry[]) => {
  let sessions = initial;
  let clients = 1;
  const sent: Array<{ kind: string; sessions: RunningSessionEntry[] }> = [];
  const broadcaster = createRunningSessionsBroadcaster({
    list: async () => sessions,
    broadcast: (payload) => sent.push(JSON.parse(payload)),
    hasClients: () => clients > 0,
  });
  return {
    broadcaster,
    sent,
    set: (next: RunningSessionEntry[]) => { sessions = next; },
    setClients: (count: number) => { clients = count; },
  };
};

test('sends the list once, then only when what runs changes', async () => {
  const { broadcaster, sent, set } = setup([entry('a')]);
  await broadcaster.check();
  await broadcaster.check();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'running_sessions');
  assert.deepEqual(sent[0].sessions.map((s) => s.sessionId), ['a']);

  // A run's events move its lastSeq; nothing else changed.
  set([entry('a', 57)]);
  await broadcaster.check();
  assert.equal(sent.length, 1);

  // The same sessions in another order are the same list.
  set([entry('b'), entry('a', 60)]);
  await broadcaster.check();
  set([entry('a', 61), entry('b')]);
  await broadcaster.check();
  assert.equal(sent.length, 2);

  set([]);
  await broadcaster.check();
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[2].sessions, []);
});

test('reads nothing while no client is connected, and sends the current list to the next', async () => {
  const { broadcaster, sent, setClients } = setup([entry('a')]);
  await broadcaster.check();
  setClients(0);
  await broadcaster.check();
  assert.equal(sent.length, 1);

  setClients(1);
  await broadcaster.check();
  assert.equal(sent.length, 2, 'what went out before nobody was listening is sent again');
});
