import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as Api from '@/shared/api';
import { readBackgroundTaskStatus } from '@/modules/chat/utils/backgroundTasks';
import { normalizedToChatMessages } from '@/modules/chat/hooks/useChatMessages';

/**
 * A background agent's launch row is read while the agent runs, and its notification lands
 * later. Refreshes re-read only the newest page, so a launch row cached from an older page has
 * to be brought up to date from the page's `backgroundLaunches`, or the agent shows as running
 * for good (the "AGENT" chip that never went away).
 */

const sessionMessages = vi.fn();

vi.mock('@/shared/api', async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  api: { providers: { sessionMessages: (...args: unknown[]) => sessionMessages(...args) } },
}));

const LAUNCH = 'toolu_launch';
const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();

const row = (n: number) => (n === 30
  ? {
    id: 'launch', sessionId: 's1', timestamp: at(n), provider: 'claude', kind: 'tool_use',
    toolName: 'Agent', toolId: LAUNCH, toolInput: { description: 'Review' },
    toolResult: { content: 'Async agent launched', isError: false, toolUseResult: { agentId: 'a1', isAsync: true } },
    subagent: { id: 'a1', description: 'Review', status: 'running' },
  }
  : { id: `m${n}`, sessionId: 's1', timestamp: at(n), provider: 'claude', kind: 'text', role: 'user', content: `row ${n}` });

/** A session of `total` rows served newest first in pages, with the launch's current state on every page. */
const serving = (total: number, status: 'running' | 'completed') =>
  (_sessionId: string, { limit, offset }: { limit: number; offset: number }) => {
    const end = total - offset;
    const start = Math.max(0, end - limit);
    const messages = Array.from({ length: end - start }, (_, i) => row(start + i));
    const backgroundLaunches = { [LAUNCH]: { subagent: { id: 'a1', description: 'Review', status } } };
    return Promise.resolve({ ok: true, json: async () => ({ data: { messages, total, hasMore: start > 0, backgroundLaunches } }) });
  };

afterEach(() => {
  sessionMessages.mockReset();
  vi.resetModules();
});

const openStore = async () => {
  sessionMessages.mockImplementation(serving(60, 'running'));
  const { useSessionStore } = await import('@/modules/chat/hooks/useSessionStore');
  const hook = renderHook(() => useSessionStore());
  await act(async () => { await hook.result.current.fetchFromServer('s1', { limit: 40, offset: 0 }); });
  return hook;
};

type Hook = Awaited<ReturnType<typeof openStore>>;
const launchStatus = (hook: Hook) => {
  const launch = normalizedToChatMessages(hook.result.current.getMessages('s1')).find((m) => m.toolId === LAUNCH);
  return launch && readBackgroundTaskStatus(launch);
};

describe('a launch row cached from an older page', () => {
  it('settles when a refresh whose page no longer reaches it says the agent finished', async () => {
    const hook = await openStore();
    expect(launchStatus(hook)).toBe('running');

    // Five rows later the newest page (20 rows) starts well after the launch row.
    sessionMessages.mockImplementation(serving(65, 'completed'));
    await act(async () => { await hook.result.current.refreshLatestFromServer('s1'); });

    expect(launchStatus(hook)).toBe('completed');
  });

  it('settles when nothing new was written but the notification folded onto the launch', async () => {
    const hook = await openStore();
    sessionMessages.mockImplementation(serving(60, 'completed'));
    let changed = false;
    await act(async () => { ({ changed } = await hook.result.current.refreshLatestFromServer('s1')); });

    expect(changed).toBe(true);
    expect(launchStatus(hook)).toBe('completed');
  });

  it('re-renders nothing when the launch states match what is cached', async () => {
    const hook = await openStore();
    const before = hook.result.current.getMessages('s1');
    let changed = true;
    await act(async () => { ({ changed } = await hook.result.current.refreshLatestFromServer('s1')); });

    expect(changed).toBe(false);
    expect(hook.result.current.getMessages('s1')).toBe(before);
  });
});
