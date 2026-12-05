import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

/**
 * The running-sessions list (read over HTTP, or pushed as `running_sessions`) is
 * what a refreshed page or a second tab learns a session's background work from. Its task entries must reach the activity
 * map whole — including the `nested` flag that tells a task the session's own
 * turn launched from one its agents launched for themselves — or the pill
 * counts an agent's backgrounded command as a second task of the session's.
 */

const runningSessions = vi.fn();

// [local] The provider listens on the chat socket for pushed lists; a stand-in socket the tests drive.
const socket = vi.hoisted(() => ({ listeners: new Set<(event: Record<string, unknown>) => void>() }));
vi.mock('@/shared/context/WebSocketContext', () => ({
  useWebSocket: () => ({
    subscribe: (listener: (event: Record<string, unknown>) => void) => {
      socket.listeners.add(listener);
      return () => socket.listeners.delete(listener);
    },
  }),
}));

vi.mock('@/shared/api', () => ({
  api: { runningSessions: () => runningSessions() },
}));

beforeEach(() => {
  vi.resetModules();
  runningSessions.mockReset();
});

test('the poll carries each task through whole, nested flag included', async () => {
  runningSessions.mockResolvedValue({
    ok: true,
    json: async () => ({
      data: {
        sessions: [{
          sessionId: 'held-session',
          provider: 'claude',
          startedAt: 1_700_000_000_000,
          lastSeq: 0,
          background: true,
          canInterrupt: false,
          tasks: [
            { taskId: 'w1', toolUseId: 'toolu_wf', taskType: 'local_workflow', description: 'one agent that waits', workflowName: 'probe', startedAt: 1_700_000_000_000 },
            { taskId: 'b1', toolUseId: 'toolu_inner', taskType: 'local_bash', description: 'Sleep for 60 seconds', startedAt: 1_700_000_001_000, nested: true },
          ],
        }],
      },
    }),
  });

  const { SessionProtectionProvider } = await import('@/shared/context/SessionProtectionProvider');
  const { useProcessingSessions } = await import('@/shared/context/SessionProtectionContext');
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(SessionProtectionProvider, null, children);
  const { result } = renderHook(() => useProcessingSessions(), { wrapper });

  await waitFor(() => assert.ok(result.current.get('held-session')));
  const activity = result.current.get('held-session');
  assert.equal(activity?.background, true);
  assert.deepEqual(activity?.tasks?.map((task) => [task.taskId, task.nested ?? false]), [['w1', false], ['b1', true]]);
});

test('one task entry in a shape the client does not read hides only itself', async () => {
  // A newer server may list a task kind this client never learned; the
  // session's other work must still show.
  runningSessions.mockResolvedValue({
    ok: true,
    json: async () => ({
      data: {
        sessions: [{
          sessionId: 'held-session',
          provider: 'claude',
          startedAt: 1_700_000_000_000,
          lastSeq: 0,
          background: true,
          canInterrupt: false,
          tasks: [
            { taskId: 'w1', toolUseId: 'toolu_wf', taskType: 'local_workflow', description: 'one agent that waits', startedAt: 1_700_000_000_000 },
            { taskId: 'x1', toolUseId: 'toolu_x', taskType: 'remote_agent', description: 'Unreadable', startedAt: 'yesterday' },
          ],
        }],
      },
    }),
  });

  const { SessionProtectionProvider } = await import('@/shared/context/SessionProtectionProvider');
  const { useProcessingSessions } = await import('@/shared/context/SessionProtectionContext');
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(SessionProtectionProvider, null, children);
  const { result } = renderHook(() => useProcessingSessions(), { wrapper });

  await waitFor(() => assert.ok(result.current.get('held-session')));
  assert.deepEqual(result.current.get('held-session')?.tasks?.map((task) => task.taskId), ['w1']);
});

test('nothing polls: the list is read on start, when shown again and on a reconnect, and taken from pushes', async () => {
  vi.useFakeTimers();
  let hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  runningSessions.mockResolvedValue({ ok: true, json: async () => ({ data: { sessions: [] } }) });
  try {
    const { SessionProtectionProvider } = await import('@/shared/context/SessionProtectionProvider');
    const { useProcessingSessions } = await import('@/shared/context/SessionProtectionContext');
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(SessionProtectionProvider, null, children);
    const { result } = renderHook(() => useProcessingSessions(), { wrapper });
    const afterMount = runningSessions.mock.calls.length;
    assert.equal(afterMount, 1);

    await vi.advanceTimersByTimeAsync(60_000);
    assert.equal(runningSessions.mock.calls.length, afterMount, 'no request on a timer');

    act(() => {
      socket.listeners.forEach((listener) => listener({
        kind: 'running_sessions',
        sessions: [{ sessionId: 'pushed', provider: 'claude', startedAt: 1_700_000_000_000, lastSeq: 3 }],
      }));
    });
    assert.ok(result.current.get('pushed'), 'a pushed list is applied');
    assert.equal(runningSessions.mock.calls.length, afterMount);

    act(() => { socket.listeners.forEach((listener) => listener({ kind: 'websocket_reconnected' })); });
    assert.equal(runningSessions.mock.calls.length, afterMount + 1, 'read again after a reconnect');

    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(runningSessions.mock.calls.length, afterMount + 1, 'nothing asked while hidden');
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(runningSessions.mock.calls.length, afterMount + 2, 'read as soon as it is shown');
  } finally {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'hidden');
  }
});
