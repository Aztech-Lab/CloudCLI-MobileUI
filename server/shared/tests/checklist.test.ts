import assert from 'node:assert/strict';
import test from 'node:test';

import { asChecklistCall, currentChecklist } from '../../../shared/checklist.js';
import type { ChecklistMessage } from '../../../shared/checklist.js';

/**
 * The running checklist as the client rebuilds it from what it holds: history rows already
 * rewritten to TodoWrite snapshots, and the live stream's raw task-tracker calls, whose results
 * arrive as rows of their own (keyed by the call's id).
 */

const create = (toolId: string, subject: string, activeForm?: string): ChecklistMessage => ({
  kind: 'tool_use', toolName: 'TaskCreate', toolId, toolInput: { subject, description: subject, ...(activeForm ? { activeForm } : {}) },
});
const update = (taskId: string, status: string): ChecklistMessage => ({
  kind: 'tool_use', toolName: 'TaskUpdate', toolId: `upd-${taskId}-${status}`, toolInput: { taskId, status },
});
const snapshot = (todos: unknown[]): ChecklistMessage => ({ kind: 'tool_use', toolName: 'TodoWrite', toolId: 'snap', toolInput: { todos } });
const view = (list: ReturnType<typeof currentChecklist>) => list?.map((entry) => [entry.id, entry.content, entry.status, entry.activeForm ?? '']);

test('a session without a checklist has none', () => {
  assert.equal(currentChecklist([{ kind: 'tool_use', toolName: 'Bash', toolId: 'b' }, { kind: 'text' }]), null);
});

test('live creates are keyed by the id their results bring, so later updates land on them', () => {
  const results = new Map([
    ['c1', { toolUseResult: { task: { id: '1', subject: 'Read the hooks' } } }],
    ['c2', { toolUseResult: { task: { id: '2', subject: 'Write the design' } } }],
  ]);
  const list = currentChecklist([
    create('c1', 'Read the hooks', 'Reading the hooks'),
    create('c2', 'Write the design', 'Writing the design'),
    update('1', 'completed'),
    update('2', 'in_progress'),
  ], results);
  assert.deepEqual(view(list), [
    ['1', 'Read the hooks', 'completed', 'Reading the hooks'],
    ['2', 'Write the design', 'in_progress', 'Writing the design'],
  ]);
});

test('a create whose result has not arrived yet still shows, as pending', () => {
  assert.deepEqual(view(currentChecklist([create('c9', 'Roll out')])), [['c9', 'Roll out', 'pending', '']]);
});

test('a history snapshot starts the list and the live calls after it update it', () => {
  const list = currentChecklist([
    snapshot([
      { id: '1', content: 'Read the hooks', status: 'completed' },
      { id: '2', content: 'Write the design', status: 'in_progress', activeForm: 'Writing the design' },
      { id: '3', content: 'Test every failure', status: 'pending' },
    ]),
    update('2', 'completed'),
    update('3', 'in_progress'),
  ]);
  assert.deepEqual(view(list), [
    ['1', 'Read the hooks', 'completed', ''],
    ['2', 'Write the design', 'completed', 'Writing the design'],
    ['3', 'Test every failure', 'in_progress', ''],
  ]);
});

test('a whole-list snapshot (Codex\'s plan) replaces the list; entries without ids are numbered', () => {
  const list = currentChecklist([
    snapshot([{ content: 'old step', status: 'pending' }]),
    snapshot([{ content: 'Plan', status: 'completed' }, { content: 'Build', status: 'in_progress' }, { content: '', status: 'pending' }]),
  ]);
  assert.deepEqual(view(list), [['0', 'Plan', 'completed', ''], ['1', 'Build', 'in_progress', '']]);
});

test('a listing restates the tracker, keeping the wording each task was created with', () => {
  const results = new Map([
    ['c1', { toolUseResult: { task: { id: '1', subject: 'Read' } } }],
    ['list', { toolUseResult: { tasks: [{ id: '1', subject: 'Read', status: 'completed' }, { id: '2', subject: 'Write', status: 'pending' }] } }],
  ]);
  const list = currentChecklist([
    create('c1', 'Read', 'Reading'),
    { kind: 'tool_use', toolName: 'TaskList', toolId: 'list', toolInput: {} },
  ], results);
  assert.deepEqual(view(list), [['1', 'Read', 'completed', 'Reading'], ['2', 'Write', 'pending', '']]);
});

test("a message of the user's after a finished list starts a round: its steps leave", () => {
  const you: ChecklistMessage = { kind: 'text', role: 'user' };
  const finished = snapshot([
    { id: '1', content: 'Read the hooks', status: 'completed' },
    { id: '2', content: 'Write the design', status: 'completed' },
  ]);
  assert.deepEqual(view(currentChecklist([finished, you])), []);
  assert.deepEqual(view(currentChecklist([finished, you, update('1', 'completed')])), [], 'an old finished task does not come back');
});

test('a message while a step is still open adds to the same list: the finished steps stay', () => {
  // 2026-12-16: a second request sent mid-list dropped the first one's finished steps from the tray.
  const you: ChecklistMessage = { kind: 'text', role: 'user' };
  const results = new Map([['c3', { toolUseResult: { task: { id: '3', subject: 'Colour the ring' } } }]]);
  const list = currentChecklist([
    snapshot([
      { id: '1', content: 'Read the hooks', status: 'completed' },
      { id: '2', content: 'Write the design', status: 'in_progress' },
    ]),
    you,
    create('c3', 'Colour the ring'),
    update('2', 'completed'),
  ], results);
  assert.deepEqual(view(list), [
    ['1', 'Read the hooks', 'completed', ''],
    ['2', 'Write the design', 'completed', ''],
    ['3', 'Colour the ring', 'pending', ''],
  ]);
});

test('a step done in an earlier round stays out when renamed, and comes back when reopened', () => {
  const you: ChecklistMessage = { kind: 'text', role: 'user' };
  const rename = (taskId: string, subject: string): ChecklistMessage => ({
    kind: 'tool_use', toolName: 'TaskUpdate', toolId: `ren-${taskId}`, toolInput: { taskId, subject },
  });
  const done = snapshot([{ id: '26', content: 'Rework the history cards', status: 'completed' }]);

  // 2026-12-16: a finished task renamed a round later sat in the tray as "0/1, Next: …".
  assert.deepEqual(view(currentChecklist([done, you, rename('26', 'History cards: no change')])), []);
  assert.deepEqual(view(currentChecklist([done, you, rename('26', 'History cards: no change'), update('26', 'in_progress')])), [
    ['26', 'History cards: no change', 'in_progress', ''],
  ]);
});

test("the assistant's prose and tool results do not start a round", () => {
  const list = currentChecklist([
    snapshot([{ id: '1', content: 'Read the hooks', status: 'completed' }]),
    { kind: 'text', role: 'assistant' },
    { kind: 'tool_result', role: 'user' },
  ]);
  assert.deepEqual(view(list), [['1', 'Read the hooks', 'completed', '']]);
});

test("the desktop app's plan call reads as the TodoWrite snapshot it states", () => {
  const items = [{ content: 'Read the hooks', status: 'completed' }, { content: 'Write the design', status: 'in_progress' }];
  const call = asChecklistCall('mcp__ccd_turn__update_plan', { items, scope: 'continuation' });
  assert.equal(call.toolName, 'TodoWrite');
  assert.deepEqual(view(currentChecklist([{ kind: 'tool_use', toolId: 'p', ...call }])), [
    ['0', 'Read the hooks', 'completed', ''],
    ['1', 'Write the design', 'in_progress', ''],
  ]);
  assert.deepEqual(asChecklistCall('Bash', { command: 'ls' }), { toolName: 'Bash', toolInput: { command: 'ls' } });
});
