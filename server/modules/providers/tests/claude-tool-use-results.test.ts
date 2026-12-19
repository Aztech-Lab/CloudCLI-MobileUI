import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { createProviderRuntimeService } from '@/modules/providers/services/provider-runtime.service.js';
import type { IProvider } from '@/shared/interfaces.js';
import type { NormalizedMessage, ProviderRuntimeContext } from '@/shared/types.js';

import { TASK_TOOLS } from '../../../../shared/checklist.js';

/**
 * A tool's structured result reaches the client with only the fields it reads, on both paths a
 * Claude row takes: the live stream (normalized and projected in the runtime context) and the
 * history read (fetchHistory's transcript pass). The fixtures are shared with the unit tests
 * and the client's parity test: server/shared/tests/fixtures/tool-use-results.json.
 */

type ToolUseResultFixture = {
  name: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  content: string;
  toolUseResult: Record<string, unknown>;
  expected: Record<string, unknown> | null;
};

const FIXTURES: ToolUseResultFixture[] = JSON.parse(
  readFileSync(new URL('../../../shared/tests/fixtures/tool-use-results.json', import.meta.url), 'utf8'),
);
const SESSION_ID = '5a0c0000-0000-4000-8000-00000000c1a5';
const toolIdOf = (index: number) => `toolu_payload_${index}`;

/** The runtime context the service hands a Claude run, captured from a stub runtime. */
async function captureClaudeRuntimeContext(): Promise<ProviderRuntimeContext> {
  let captured: ProviderRuntimeContext | null = null;
  const provider = {
    id: 'claude',
    sessions: new ClaudeSessionsProvider({ getLiveRunStartTime: () => null }),
    runtime: {
      async run(_command: string, _options: unknown, _writer: unknown, context: ProviderRuntimeContext) {
        captured = context;
      },
      abort: () => false,
    },
    auth: { getStatus: async () => ({ installed: true }) },
  } as unknown as IProvider;
  const service = createProviderRuntimeService({
    listProviders: () => [provider],
    resolveProvider: () => provider,
  });
  await service.run('claude', 'hi', { projectPath: os.tmpdir() }, { send() {} } as never);
  assert.ok(captured, 'the stub runtime ran');
  return captured;
}

const liveFrames = (fixture: ToolUseResultFixture, index: number) => [
  {
    type: 'assistant',
    session_id: SESSION_ID,
    parent_tool_use_id: null,
    uuid: `live-call-${index}`,
    message: { id: `msg_${index}`, role: 'assistant', model: 'claude-opus-4-5', content: [{ type: 'tool_use', id: toolIdOf(index), name: fixture.toolName, input: fixture.toolInput }] },
  },
  {
    type: 'user',
    session_id: SESSION_ID,
    parent_tool_use_id: null,
    uuid: `live-result-${index}`,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolIdOf(index), content: fixture.content }] },
    tool_use_result: fixture.toolUseResult,
  },
];

test('live: every tool result reaches the client with exactly the fields it reads', async () => {
  const context = await captureClaudeRuntimeContext();
  FIXTURES.forEach((fixture, index) => {
    const rows = liveFrames(fixture, index).flatMap((frame) => context.normalizeMessage(frame, SESSION_ID));
    const result = rows.find((message) => message.kind === 'tool_result');
    assert.ok(result, `${fixture.name}: a result row`);
    assert.deepEqual(result.toolUseResult, fixture.expected ?? undefined, fixture.name);
    assert.equal(result.content, fixture.content, `${fixture.name}: the text the card shows is untouched`);
  });
});

test('live: an Edit result is sent without the file it edited', async () => {
  const context = await captureClaudeRuntimeContext();
  const edit = FIXTURES.find((fixture) => fixture.toolName === 'Edit')!;
  const bytes = liveFrames(edit, 0)
    .flatMap((frame) => context.normalizeMessage(frame, SESSION_ID))
    .map((message) => JSON.stringify(message))
    .join('');
  assert.equal(bytes.includes('originalFile'), false);
  assert.equal(bytes.includes('structuredPatch'), false);
});

test('history: every tool call carries its result with exactly the fields the client reads', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-tool-use-results-'));
  try {
    const transcriptPath = path.join(tempRoot, `${SESSION_ID}.jsonl`);
    const base = { isSidechain: false, userType: 'external', cwd: tempRoot, sessionId: SESSION_ID, version: '2.1.40' };
    const lines = [
      { type: 'user', message: { role: 'user', content: 'Make the exporter stream.' } },
      ...FIXTURES.flatMap((fixture, index) => [
        { type: 'assistant', message: { id: `msg_${index}`, role: 'assistant', model: 'claude-opus-4-5', content: [{ type: 'tool_use', id: toolIdOf(index), name: fixture.toolName, input: fixture.toolInput }] } },
        { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolIdOf(index), content: fixture.content }] }, toolUseResult: fixture.toolUseResult },
      ]),
    ].map((line, index) => ({
      ...base,
      ...line,
      parentUuid: index === 0 ? null : `uuid-${index - 1}`,
      uuid: `uuid-${index}`,
      timestamp: new Date(Date.UTC(2026, 10, 29, 10, 0, index)).toISOString(),
    }));
    await writeFile(transcriptPath, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');

    const history = await new ClaudeSessionsProvider({ getLiveRunStartTime: () => null })
      .fetchHistory(SESSION_ID, { transcriptPath, providerSessionId: SESSION_ID });
    const callsById = new Map<string, NormalizedMessage>(
      history.messages.filter((message) => message.kind === 'tool_use').map((message) => [message.toolId!, message]),
    );

    FIXTURES.forEach((fixture, index) => {
      // The task tracker's calls become checklist snapshots in history (message-unification tests).
      if (TASK_TOOLS.has(fixture.toolName)) return;
      const call = callsById.get(toolIdOf(index));
      assert.ok(call?.toolResult, `${fixture.name}: the call carries its result`);
      // (The text is the history reader's to rewrite: it swaps a background
      // launch's acknowledgement for the work's answer when there is one.)
      assert.deepEqual(call.toolResult.toolUseResult, fixture.expected ?? undefined, fixture.name);
    });
    assert.equal(history.messages.some((message) => message.toolUseResult !== undefined), false, 'no row carries a structured result of its own');
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('history: a result without content and a null content block still load the session', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-tool-use-results-'));
  try {
    const transcriptPath = path.join(tempRoot, `${SESSION_ID}.jsonl`);
    const base = { isSidechain: false, userType: 'external', cwd: tempRoot, sessionId: SESSION_ID, version: '2.1.40' };
    const lines = [
      { type: 'user', message: { role: 'user', content: 'Touch the file.' } },
      { type: 'assistant', message: { id: 'msg_0', role: 'assistant', model: 'claude-opus-4-5', content: [null, { type: 'tool_use', id: toolIdOf(0), name: 'Bash', input: { command: 'touch a' } }] } },
      // The API allows a tool_result with no content; a stray null block must not sink the read either.
      { type: 'user', message: { role: 'user', content: [null, { type: 'tool_result', tool_use_id: toolIdOf(0) }] } },
    ].map((line, index) => ({
      ...base,
      ...line,
      parentUuid: index === 0 ? null : `uuid-${index - 1}`,
      uuid: `uuid-${index}`,
      timestamp: new Date(Date.UTC(2026, 10, 29, 10, 0, index)).toISOString(),
    }));
    await writeFile(transcriptPath, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');

    const history = await new ClaudeSessionsProvider({ getLiveRunStartTime: () => null })
      .fetchHistory(SESSION_ID, { transcriptPath, providerSessionId: SESSION_ID });
    const call = history.messages.find((message) => message.kind === 'tool_use');
    assert.equal(call?.toolResult?.content, '');
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
