import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { chatRunRegistry } from '@/modules/websocket/services/chat-run-registry.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';

/**
 * Minimal stand-in for a websocket connection: collects every JSON frame the
 * gateway writer forwards so assertions can inspect the outbound protocol.
 */
class FakeConnection {
  readyState = 1; // WS_OPEN_STATE
  frames: Array<Record<string, unknown>> = [];

  send(data: string): void {
    this.frames.push(JSON.parse(data) as Record<string, unknown>);
  }
}

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'chat-run-registry-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    connectedClients.clear();
    chatRunRegistry.clearAll();
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test('live events are remapped to the app session id and sequenced', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-1', 'claude', '/workspace/demo');
    const connection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-1',
      provider: 'claude',
      providerSessionId: null,
      connection,
      userId: 'user-1',
    });
    assert.ok(run);

    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'provider-id-9', content: 'hello' });
    run.writer.send({ kind: 'text', provider: 'claude', sessionId: 'provider-id-9', content: 'hello world' });

    assert.equal(connection.frames.length, 2);
    assert.equal(connection.frames[0]?.sessionId, 'app-run-1');
    assert.equal(connection.frames[0]?.seq, 1);
    assert.equal(connection.frames[1]?.sessionId, 'app-run-1');
    assert.equal(connection.frames[1]?.seq, 2);
  });
});

test('a long run keeps a bounded replay buffer of its newest events', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-long', 'claude', '/workspace/demo');
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-long',
      provider: 'claude',
      providerSessionId: null,
      connection: null,
      userId: null,
    });
    assert.ok(run);

    for (let index = 1; index <= 12_000; index += 1) {
      run.writer.send({ kind: 'text', provider: 'claude', sessionId: 'p', content: `event ${index}` });
      assert.ok(run.events.length <= 5500, `the buffer grew to ${run.events.length}`);
    }

    // The newest events are the ones kept, in order, and a client that saw
    // the last 100 of them replays exactly the rest.
    assert.ok(run.events.length >= 5000);
    assert.equal(run.events.at(-1)?.seq, 12_000);
    assert.deepEqual(
      chatRunRegistry.replayEvents('app-run-long', 11_900).map((event) => event.seq),
      Array.from({ length: 100 }, (_, index) => 11_901 + index),
    );
  });
});

test('session_created is swallowed and persisted as the provider-id mapping', async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('app-run-2', 'cursor', '/workspace/demo');
    const connection = new FakeConnection();
    connectedClients.add(connection as never);
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-2',
      provider: 'cursor',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(run);

    run.writer.send({
      kind: 'session_created',
      provider: 'cursor',
      sessionId: 'cursor-native-7',
      newSessionId: 'cursor-native-7',
    });

    // The upsert is broadcast without blocking the run: resolving the owning
    // project's display name is async, so let that settle before asserting.
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    // The provider-native event itself is never forwarded...
    const sessionUpserts = connection.frames.filter((frame) => frame.kind === 'session_upserted');
    assert.equal(sessionUpserts.length, 1);
    assert.equal(sessionUpserts[0]?.sessionId, 'app-run-2');
    assert.equal(sessionUpserts[0]?.providerSessionId, 'cursor-native-7');
    // ...but the canonical mapping is recorded and persisted in the database.
    assert.equal(run.providerSessionId, 'cursor-native-7');
    assert.equal(sessionsDb.getSessionById('app-run-2')?.provider_session_id, 'cursor-native-7');
  });
});

test('complete marks the run finished and duplicate completes are dropped', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-3', 'codex', '/workspace/demo');
    const connection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-3',
      provider: 'codex',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(run);

    run.writer.send({ kind: 'complete', provider: 'codex', sessionId: 'native-3', exitCode: 0 });
    // Late duplicate from a killed runtime's exit handler.
    run.writer.send({ kind: 'complete', provider: 'codex', sessionId: 'native-3', exitCode: 1 });

    const completes = connection.frames.filter((frame) => frame.kind === 'complete');
    assert.equal(completes.length, 1);
    assert.equal(completes[0]?.actualSessionId, 'app-run-3');
    assert.equal(chatRunRegistry.isProcessing('app-run-3'), false);

    // completeRun is also a no-op once the run already completed.
    chatRunRegistry.completeRun('app-run-3', { exitCode: 1 });
    assert.equal(connection.frames.filter((frame) => frame.kind === 'complete').length, 1);
  });
});

test('a finished run\'s safety net cannot complete the session\'s next run', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-9', 'codex', '/workspace/demo');
    const connection = new FakeConnection();

    const firstRun = chatRunRegistry.startRun({
      appSessionId: 'app-run-9',
      provider: 'codex',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(firstRun);
    firstRun.writer.send({ kind: 'complete', provider: 'codex', sessionId: 'native-9', exitCode: 0 });

    // A queued message starts the next run before the first run's runtime
    // promise settles (the chat handler's `finally` hasn't executed yet).
    const secondRun = chatRunRegistry.startRun({
      appSessionId: 'app-run-9',
      provider: 'codex',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(secondRun);

    // First run's safety net fires late: it must not touch the new run.
    chatRunRegistry.completeRunIfCurrent(firstRun, { exitCode: 1 });
    assert.equal(chatRunRegistry.isProcessing('app-run-9'), true);
    assert.equal(connection.frames.filter((frame) => frame.kind === 'complete').length, 1);

    // The second run's own safety net still works while it is current.
    chatRunRegistry.completeRunIfCurrent(secondRun, { exitCode: 1 });
    assert.equal(chatRunRegistry.isProcessing('app-run-9'), false);
    assert.equal(connection.frames.filter((frame) => frame.kind === 'complete').length, 2);
  });
});

test('listRunningRuns returns only currently running app sessions', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-7', 'claude', '/workspace/demo');
    sessionsDb.createAppSession('app-run-8', 'codex', '/workspace/demo');
    const connection = new FakeConnection();

    const completedRun = chatRunRegistry.startRun({
      appSessionId: 'app-run-7',
      provider: 'claude',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(completedRun);

    const runningRun = chatRunRegistry.startRun({
      appSessionId: 'app-run-8',
      provider: 'codex',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(runningRun);

    chatRunRegistry.completeRun('app-run-7', { exitCode: 0 });

    const runningSessions = chatRunRegistry.listRunningRuns();
    assert.deepEqual(runningSessions.map((session) => session.sessionId), ['app-run-8']);
    assert.equal(runningSessions[0]?.provider, 'codex');
  });
});

test('replayEvents returns only events after the requested seq', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-4', 'claude', '/workspace/demo');
    const connection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-4',
      provider: 'claude',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(run);

    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'x', content: 'a' });
    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'x', content: 'b' });
    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'x', content: 'c' });

    const replayed = chatRunRegistry.replayEvents('app-run-4', 1);
    assert.deepEqual(replayed.map((event) => event.content), ['b', 'c']);
    assert.deepEqual(replayed.map((event) => event.seq), [2, 3]);
  });
});

test('attachConnection adds a socket without cutting off the ones already watching', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-5', 'opencode', '/workspace/demo');
    const firstConnection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-5',
      provider: 'opencode',
      providerSessionId: null,
      connection: firstConnection,
      userId: null,
    });
    assert.ok(run);

    run.writer.send({ kind: 'stream_delta', provider: 'opencode', sessionId: 'o', content: 'before' });

    // A second tab on the same session subscribes mid-run.
    const secondConnection = new FakeConnection();
    assert.equal(chatRunRegistry.attachConnection('app-run-5', secondConnection), true);
    run.writer.send({ kind: 'stream_delta', provider: 'opencode', sessionId: 'o', content: 'after' });

    assert.deepEqual(firstConnection.frames.map((frame) => frame.content), ['before', 'after']);
    assert.deepEqual(secondConnection.frames.map((frame) => frame.content), ['after']);
  });
});

test('a refreshed tab stops receiving once its old socket is closed', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-5b', 'opencode', '/workspace/demo');
    const staleConnection = new FakeConnection();
    const run = chatRunRegistry.startRun({
      appSessionId: 'app-run-5b',
      provider: 'opencode',
      providerSessionId: null,
      connection: staleConnection,
      userId: null,
    });
    assert.ok(run);

    // The page reloads: the original socket closes and the fresh one subscribes.
    staleConnection.readyState = 3;
    const reloadedConnection = new FakeConnection();
    assert.equal(chatRunRegistry.attachConnection('app-run-5b', reloadedConnection), true);

    run.writer.send({ kind: 'stream_delta', provider: 'opencode', sessionId: 'o', content: 'after' });
    run.writer.send({ kind: 'stream_delta', provider: 'opencode', sessionId: 'o', content: 'later' });

    assert.deepEqual(staleConnection.frames, []);
    assert.deepEqual(reloadedConnection.frames.map((frame) => frame.content), ['after', 'later']);
  });
});

test('startRun rejects a second concurrent run for the same session', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-run-6', 'opencode', '/workspace/demo');
    const connection = new FakeConnection();
    const first = chatRunRegistry.startRun({
      appSessionId: 'app-run-6',
      provider: 'opencode',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(first);

    const second = chatRunRegistry.startRun({
      appSessionId: 'app-run-6',
      provider: 'opencode',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.equal(second, null);

    // After the run finishes a new one is allowed again.
    chatRunRegistry.completeRun('app-run-6', { exitCode: 0 });
    const third = chatRunRegistry.startRun({
      appSessionId: 'app-run-6',
      provider: 'opencode',
      providerSessionId: null,
      connection,
      userId: null,
    });
    assert.ok(third);
  });
});

// [local] Stage 5: seqs per session, relay turns, catch-up after a reconnect.

function startRunFor(appSessionId: string, connection = new FakeConnection()) {
  const run = chatRunRegistry.startRun({
    appSessionId,
    provider: 'claude',
    providerSessionId: null,
    connection,
    userId: null,
  });
  assert.ok(run);
  return run;
}

test('seqs run on across a session\'s runs, so a reconnect after a new run still catches up', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-seq-1', 'claude', '/workspace/demo');
    const first = startRunFor('app-seq-1');
    for (const content of ['a', 'b', 'c']) {
      first.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'x', content });
    }
    first.writer.send({ kind: 'complete', provider: 'claude', sessionId: 'x', exitCode: 0 });
    assert.equal(first.lastSeq, 4);

    const second = startRunFor('app-seq-1');
    second.writer.send({ kind: 'text', provider: 'claude', sessionId: 'x', content: 'next turn' });
    assert.equal(second.lastSeq, 5, 'the new run continues from the old one');

    // A client that saw the whole first run (lastSeq 4) gets the new run's event.
    assert.deepEqual(chatRunRegistry.catchUpEvents('app-seq-1', 4).map((event) => event.content), ['next turn']);
  });
});

test('turn_started reopens the session\'s completed run until that turn\'s complete', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-relay-1', 'claude', '/workspace/demo');
    const run = startRunFor('app-relay-1');
    run.writer.send({ kind: 'complete', provider: 'claude', sessionId: 'x', exitCode: 0 });
    assert.equal(chatRunRegistry.isProcessing('app-relay-1'), false);

    run.writer.send({ kind: 'turn_started', provider: 'claude', sessionId: 'x', origin: 'background' } as never);
    assert.equal(chatRunRegistry.isProcessing('app-relay-1'), true, 'the relay turn is a running turn');
    assert.deepEqual(chatRunRegistry.listRunningRuns().map((entry) => entry.sessionId), ['app-relay-1']);
    assert.equal(chatRunRegistry.getRun('app-relay-1')?.origin, 'background');
    // Nothing else may start on the session meanwhile.
    assert.equal(chatRunRegistry.startRun({ appSessionId: 'app-relay-1', provider: 'claude', providerSessionId: null, connection: null, userId: null }), null);

    run.writer.send({ kind: 'text', provider: 'claude', sessionId: 'x', content: 'agent done' });
    run.writer.send({ kind: 'complete', provider: 'claude', sessionId: 'x', exitCode: 0 });
    assert.equal(chatRunRegistry.isProcessing('app-relay-1'), false);
  });
});

test('turn_started does not reopen a run the session has moved on from', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-relay-2', 'claude', '/workspace/demo');
    const old = startRunFor('app-relay-2');
    old.writer.send({ kind: 'complete', provider: 'claude', sessionId: 'x', exitCode: 0 });
    const current = startRunFor('app-relay-2');
    current.writer.send({ kind: 'complete', provider: 'claude', sessionId: 'x', exitCode: 0 });

    old.writer.send({ kind: 'turn_started', provider: 'claude', sessionId: 'x', origin: 'background' } as never);
    assert.equal(old.status, 'completed');
    assert.equal(chatRunRegistry.isProcessing('app-relay-2'), false);
  });
});

test('catchUpEvents: a reloaded client gets only what came after the last complete', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-catch-1', 'claude', '/workspace/demo');
    const run = startRunFor('app-catch-1');
    run.writer.send({ kind: 'text', provider: 'claude', sessionId: 'x', content: 'turn text' });
    run.writer.send({ kind: 'complete', provider: 'claude', sessionId: 'x', exitCode: 0 });
    run.writer.send({ kind: 'task_status', provider: 'claude', sessionId: 'x', event: 'progress', content: 'agent progress' } as never);

    // lastSeq 0 (a reload): the turn is in the transcript; the progress is not.
    assert.deepEqual(chatRunRegistry.catchUpEvents('app-catch-1', 0).map((event) => event.content), ['agent progress']);
    // A client that dropped mid-turn gets the rest of the turn, its complete included.
    assert.deepEqual(chatRunRegistry.catchUpEvents('app-catch-1', 1).map((event) => event.kind), ['complete', 'task_status']);
    // A lastSeq beyond this run (from before a server restart) is treated as a reload.
    assert.deepEqual(chatRunRegistry.catchUpEvents('app-catch-1', 99).map((event) => event.content), ['agent progress']);

    // A relay turn: a reload catches up from its start.
    run.writer.send({ kind: 'turn_started', provider: 'claude', sessionId: 'x', origin: 'background' } as never);
    run.writer.send({ kind: 'text', provider: 'claude', sessionId: 'x', content: 'relay text' });
    assert.deepEqual(
      chatRunRegistry.catchUpEvents('app-catch-1', 0).map((event) => event.kind),
      ['task_status', 'turn_started', 'text'],
    );
  });
});
