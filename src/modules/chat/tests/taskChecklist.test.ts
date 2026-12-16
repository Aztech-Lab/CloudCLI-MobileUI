import { describe, expect, it } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';
import { activeStepLabel, readTaskChecklistView } from '@/modules/chat/utils/taskChecklist';

let n = 0;
const base = () => ({ id: `r${(n += 1)}`, sessionId: 's', provider: 'claude', timestamp: '2026-12-05T00:00:00Z' });
const user = (content: string) => ({ ...base(), kind: 'text', role: 'user', content }) as NormalizedMessage;
const bash = () => ({ ...base(), kind: 'tool_use', toolName: 'Bash', toolId: `b${n}`, toolInput: { command: 'ls' } }) as NormalizedMessage;
const snapshot = (todos: unknown[], id?: string) => ({ ...base(), ...(id ? { id } : {}), kind: 'tool_use', toolName: 'TodoWrite', toolId: `t${n}`, toolInput: { todos } }) as NormalizedMessage;
const create = (toolId: string, subject: string, activeForm: string) => ({ ...base(), kind: 'tool_use', toolName: 'TaskCreate', toolId, toolInput: { subject, activeForm } }) as NormalizedMessage;
const createResult = (toolId: string, id: string, subject: string) => ({ ...base(), kind: 'tool_result', toolId, content: `Task #${id} created`, toolUseResult: { task: { id, subject } } }) as NormalizedMessage;
const update = (taskId: string, status: string) => ({ ...base(), kind: 'tool_use', toolName: 'TaskUpdate', toolId: `u${n}`, toolInput: { taskId, status } }) as NormalizedMessage;

const PLAN = [
  { id: '1', content: 'Read the hooks', status: 'completed' },
  { id: '2', content: 'Write the design', status: 'in_progress', activeForm: 'Writing the design' },
  { id: '3', content: 'Test every failure', status: 'pending' },
];

describe('the task checklist panel\'s view', () => {
  it('is nothing for a session that never made a list', () => {
    expect(readTaskChecklistView([user('hi'), bash()])).toBeNull();
  });

  it('counts the steps and names the one in progress', () => {
    const view = readTaskChecklistView([user('go'), snapshot(PLAN), bash()]);
    expect(view).toMatchObject({ done: 1, total: 3, current: { id: '2' } });
    expect(activeStepLabel(view)).toBe('Writing the design');
  });

  it('follows the live stream: creates keyed by the ids their results bring, then updates', () => {
    const view = readTaskChecklistView([
      user('go'),
      create('c1', 'Read the hooks', 'Reading the hooks'), createResult('c1', '1', 'Read the hooks'),
      create('c2', 'Write the design', 'Writing the design'), createResult('c2', '2', 'Write the design'),
      update('1', 'completed'), update('2', 'in_progress'), bash(),
    ]);
    expect(view?.entries.map((entry) => [entry.id, entry.status])).toEqual([['1', 'completed'], ['2', 'in_progress']]);
    expect(activeStepLabel(view)).toBe('Writing the design');
  });

  it('starts from the server\'s snapshot when its row is older than the loaded page, and goes on live', () => {
    const page = [bash(), bash(), update('2', 'completed'), update('3', 'in_progress')];
    const view = readTaskChecklistView(page, { rowId: 'long-ago', todos: PLAN as never });
    expect(view?.entries.map((entry) => entry.status)).toEqual(['completed', 'completed', 'in_progress']);
    expect(view?.current?.id).toBe('3');
  });

  it('a snapshot whose row is loaded is not replayed twice', () => {
    const page = [user('go'), snapshot(PLAN, 'snap-row'), update('3', 'in_progress')];
    const view = readTaskChecklistView(page, { rowId: 'snap-row', todos: PLAN as never });
    expect(view?.entries.map((entry) => entry.status)).toEqual(['completed', 'in_progress', 'in_progress']);
  });

  it('keeps a finished list until the next message, and drops it then', () => {
    const done = PLAN.map((todo) => ({ ...todo, status: 'completed' }));
    const finished = [user('go'), snapshot(done)];
    expect(readTaskChecklistView(finished)).toMatchObject({ done: 3, total: 3, current: null });
    expect(readTaskChecklistView([...finished, user('thanks')])).toBeNull();
  });

  it('keeps the whole list across a message sent while steps are still open, finished ones too', () => {
    const view = readTaskChecklistView([user('go'), snapshot(PLAN), user('also this')]);
    expect(view).toMatchObject({ done: 1, total: 3 });
    expect(view?.entries.map((entry) => entry.id)).toEqual(['1', '2', '3']);
  });

  it('counts only the current round: an earlier request\'s finished tasks are not in the tray', () => {
    const view = readTaskChecklistView([
      user('first'),
      create('c1', 'Read the hooks', 'Reading the hooks'), createResult('c1', '1', 'Read the hooks'), update('1', 'completed'),
      user('second'),
      create('c2', 'Write the design', 'Writing the design'), createResult('c2', '2', 'Write the design'),
      create('c3', 'Test it', 'Testing it'), createResult('c3', '3', 'Test it'),
      update('2', 'completed'), update('3', 'in_progress'),
    ]);
    expect(view).toMatchObject({ done: 1, total: 2, current: { id: '3' } });
  });

  it('an older snapshot of a finished list stays away once a message is loaded after it', () => {
    const done = PLAN.map((todo) => ({ ...todo, status: 'completed' }));
    expect(readTaskChecklistView([user('next'), bash()], { rowId: 'long-ago', todos: done as never })).toBeNull();
    expect(readTaskChecklistView([bash()], { rowId: 'long-ago', todos: done as never })).toMatchObject({ done: 3 });
  });
});
