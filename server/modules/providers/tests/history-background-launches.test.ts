import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';

/**
 * [local] Every history page carries each background launch's current state, so a client that
 * cached the launch row from an earlier page learns that the agent finished even when the page
 * no longer reaches the row.
 */

const PROJECT_PATH = '/tmp/history-launches-project';
const SESSION = 'history-launches';
const LAUNCH = 'toolu_launch';

async function withIsolatedDatabase(runTest: (directory: string) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'history-launches-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await initializeDatabase();
  try {
    await runTest(directory);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(directory, { recursive: true, force: true });
  }
}

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();

/** The rows of a session that launched a background agent and then talked on for a while. */
function transcript(): Record<string, unknown>[] {
  const base = { sessionId: SESSION, cwd: PROJECT_PATH };
  const rows: Record<string, unknown>[] = [
    { ...base, type: 'user', uuid: 'u0', parentUuid: null, timestamp: at(0), message: { role: 'user', content: [{ type: 'text', text: 'review it' }] } },
    { ...base, type: 'assistant', uuid: 'a0', parentUuid: 'u0', timestamp: at(1), message: { role: 'assistant', content: [{ type: 'tool_use', id: LAUNCH, name: 'Agent', input: { description: 'Review', prompt: 'review' } }] } },
    {
      ...base, type: 'user', uuid: 'r0', parentUuid: 'a0', timestamp: at(2),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: LAUNCH, content: 'Async agent launched successfully.' }] },
      toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'agent1', description: 'Review' },
    },
    // Absorbed while a later turn ran: only the queue records it.
    {
      ...base, type: 'queue-operation', operation: 'remove', timestamp: at(3),
      content: `<task-notification><task-id>agent1</task-id><tool-use-id>${LAUNCH}</tool-use-id><status>completed</status><summary>Done</summary></task-notification>`,
    },
  ];
  let parent = 'r0';
  for (let turn = 1; turn <= 6; turn += 1) {
    const role = turn % 2 ? 'user' : 'assistant';
    const uuid = `t${turn}`;
    rows.push({ ...base, type: role, uuid, parentUuid: parent, timestamp: at(10 + turn), message: { role, content: [{ type: 'text', text: `turn ${turn}` }] } });
    parent = uuid;
  }
  return rows;
}

test('a page that no longer reaches a launch row still carries the launch\'s settled state', { concurrency: false }, async () => {
  await withIsolatedDatabase(async (directory) => {
    const transcriptPath = path.join(directory, `${SESSION}.jsonl`);
    await writeFile(transcriptPath, `${transcript().map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
    sessionsDb.createSession(SESSION, 'claude', PROJECT_PATH, 'Launches', at(0), at(20), transcriptPath);

    const tail = await sessionsService.fetchHistory(SESSION, { limit: 2, offset: 0 });

    assert.equal(tail.messages.some((message) => message.toolId === LAUNCH), false, 'the launch row is on an older page');
    assert.equal(tail.backgroundLaunches?.[LAUNCH]?.subagent?.status, 'completed');
    assert.equal(tail.backgroundLaunches?.[LAUNCH]?.subagent?.id, 'agent1');
  });
});
