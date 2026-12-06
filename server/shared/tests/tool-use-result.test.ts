import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  createLiveToolUseResultProjector,
  prepareTranscriptMessages,
  projectToolUseResult,
} from '@/shared/message-unification.js';
import type { NormalizedMessage } from '@/shared/types.js';

import { pickToolUseResult, TOOL_USE_RESULT_FIELDS } from '../../../shared/toolUseResult.js';
import { TASK_TOOLS } from '../../../shared/checklist.js';

/**
 * One call per tool type, with the structured result Claude Code records for it (the shapes of
 * the Agent SDK's sdk-tools.d.ts; the Bash edit diff is a real transcript's). `expected` is what
 * the client must receive: the server tests below check every path produces it, and the
 * client's toolUseResultParity test checks the cards draw the same from it as from the whole.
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
  readFileSync(new URL('./fixtures/tool-use-results.json', import.meta.url), 'utf8'),
);

let nextId = 0;
const row = (fields: Partial<NormalizedMessage>): NormalizedMessage => ({
  id: `m-${(nextId += 1)}`,
  sessionId: 'session',
  timestamp: '2026-11-29T00:00:00.000Z',
  provider: 'claude',
  kind: 'text',
  ...fields,
} as NormalizedMessage);

const callOf = (fixture: ToolUseResultFixture, toolId: string) =>
  row({ kind: 'tool_use', toolName: fixture.toolName, toolId, toolInput: fixture.toolInput });
const resultOf = (fixture: ToolUseResultFixture, toolId: string) =>
  row({ kind: 'tool_result', toolId, content: fixture.content, toolUseResult: structuredClone(fixture.toolUseResult) });

test('the fixtures cover every tool the allow-list names, and tools it does not', () => {
  const covered = new Set(FIXTURES.map((fixture) => fixture.toolName));
  assert.deepEqual(Object.keys(TOOL_USE_RESULT_FIELDS).filter((tool) => !covered.has(tool)), []);
  assert.ok(FIXTURES.some((fixture) => fixture.expected === null), 'tools that keep nothing are covered too');
});

for (const fixture of FIXTURES) {
  test(`${fixture.name}: keeps exactly what the client reads`, () => {
    assert.deepEqual(pickToolUseResult(fixture.toolName, fixture.toolUseResult), fixture.expected ?? undefined);
  });
}

test('a tool that is not listed, or a call whose tool is not known, keeps nothing', () => {
  const launch = { backgroundTaskId: 'b1', taskId: 't1', agentId: 'a1' };
  assert.equal(pickToolUseResult('Read', launch), undefined);
  assert.equal(pickToolUseResult(undefined, launch), undefined);
  // Tool names come from the provider: one named like an Object member finds no list.
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(pickToolUseResult(name, launch), undefined, name);
  }
});

test('a field is kept only with its declared type', () => {
  assert.equal(pickToolUseResult('Bash', { backgroundTaskId: 42, bashEditDiff: ['not', 'a', 'record'] }), undefined);
  assert.equal(pickToolUseResult('Glob', { numFiles: Number.NaN, filenames: ['/a.ts', 7] }), undefined);
  assert.deepEqual(pickToolUseResult('Agent', { agentId: 'a1', isAsync: 'true', taskId: null }), { agentId: 'a1' });
  // An empty id is passed on as it is: the client decides what an empty id means.
  assert.deepEqual(pickToolUseResult('Workflow', { taskId: '', runId: 'r1' }), { taskId: '', runId: 'r1' });
});

test('a structured result that is not an object keeps nothing', () => {
  for (const value of ['Command running in background', ['b1'], null, undefined, 7]) {
    assert.equal(pickToolUseResult('Bash', value), undefined, String(value));
  }
});

test('picking leaves the provider\'s value as it was', () => {
  const fixture = FIXTURES.find((entry) => entry.name === 'Agent (background)')!;
  const value = structuredClone(fixture.toolUseResult);
  pickToolUseResult(fixture.toolName, value);
  assert.deepEqual(value, fixture.toolUseResult);
});

test('a kept string is capped like any tool output', () => {
  const minified = 'x'.repeat(50_000);
  const projected = projectToolUseResult('Bash', {
    stdout: '',
    bashEditDiff: { files: [{ filePath: '/repo/app.min.js', hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [`-${minified}`, `+${minified}`] }] }] },
  }) as { bashEditDiff: { files: Array<{ hunks: Array<{ lines: string[] }> }> } };
  const [removed] = projected.bashEditDiff.files[0].hunks[0].lines;
  assert.match(removed, /… 10001 more characters$/);
});

test('the live projector trims each result by the tool of the call before it', () => {
  const project = createLiveToolUseResultProjector();
  FIXTURES.forEach((fixture, index) => {
    const toolId = `toolu_${index}`;
    // The call and its result arrive in separate frames, as they do on the stream.
    project([callOf(fixture, toolId)]);
    const [result] = project([resultOf(fixture, toolId)]);
    assert.deepEqual(result.toolUseResult, fixture.expected ?? undefined, fixture.name);
    assert.equal(result.content, fixture.content, `${fixture.name}: the text the card shows is untouched`);
  });
});

test('the live projector keeps nothing of a result whose call it never saw', () => {
  const fixture = FIXTURES.find((entry) => entry.name === 'Bash (background)')!;
  const [result] = createLiveToolUseResultProjector()([resultOf(fixture, 'toolu_unseen')]);
  assert.equal(result.toolUseResult, undefined);
});

test('the live projector forgets a call once its result is in', () => {
  const fixture = FIXTURES.find((entry) => entry.name === 'Bash (background)')!;
  const project = createLiveToolUseResultProjector();
  project([callOf(fixture, 'toolu_once')]);
  assert.deepEqual(project([resultOf(fixture, 'toolu_once')])[0].toolUseResult, fixture.expected);
  // A second result under the same id has no call left to name its tool.
  assert.equal(project([resultOf(fixture, 'toolu_once')])[0].toolUseResult, undefined);
});

test('the live projector leaves a result without a structured part as it was', () => {
  const [result] = createLiveToolUseResultProjector()([row({ kind: 'tool_result', toolId: 'toolu_codex', content: 'ok' })]);
  assert.equal('toolUseResult' in result, false);
});

test('the transcript pass sends each call\'s result trimmed, with its text intact', () => {
  // The task tracker's calls become checklist snapshots there (the next test), not trimmed rows.
  const plain = FIXTURES.filter((fixture) => !TASK_TOOLS.has(fixture.toolName));
  const calls = plain.map((fixture, index) => row({
    kind: 'tool_use',
    toolName: fixture.toolName,
    toolId: `toolu_${index}`,
    toolInput: fixture.toolInput,
    toolResult: { content: fixture.content, isError: false, toolUseResult: structuredClone(fixture.toolUseResult) },
  }));
  const transcript = prepareTranscriptMessages(calls);
  plain.forEach((fixture, index) => {
    assert.deepEqual(transcript[index].toolResult?.toolUseResult, fixture.expected ?? undefined, fixture.name);
    assert.equal(transcript[index].toolResult?.content, fixture.content, fixture.name);
  });
});

test('the transcript pass still reads answers and task lists from the whole result', () => {
  const [question, checklist] = prepareTranscriptMessages([
    row({
      kind: 'tool_use',
      toolName: 'AskUserQuestion',
      toolId: 'q1',
      toolInput: { questions: [{ question: 'Which format?', options: [{ label: 'CSV' }, { label: 'JSON' }] }] },
      toolResult: { content: 'ok', toolUseResult: { answers: { 'Which format?': 'CSV' } } },
    }),
    row({
      kind: 'tool_use',
      toolName: 'TaskCreate',
      toolId: 't1',
      toolInput: { subject: 'Stream the exporter', activeForm: 'Streaming the exporter' },
      toolResult: { content: 'ok', toolUseResult: { task: { id: '1', subject: 'Stream the exporter', status: 'pending' } } },
    }),
  ]);
  assert.deepEqual((question.toolInput as { answers: unknown }).answers, { 'Which format?': 'CSV' });
  assert.deepEqual((checklist.toolInput as { todos: Array<{ id: string }> }).todos.map((todo) => todo.id), ['1']);
  assert.equal(question.toolResult?.toolUseResult, undefined);
  assert.equal(checklist.toolResult?.toolUseResult, undefined);
});
