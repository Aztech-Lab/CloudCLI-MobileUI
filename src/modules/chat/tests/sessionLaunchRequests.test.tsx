import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type * as Api from '@/shared/api';
import type { Project, ProjectSession } from '@/shared/types';

/**
 * Opening a session reads its first page once and subscribes to it once. At
 * launch the selected project is handed back as a new object while that page
 * is still on its way (its TaskMaster details land then); that is the same
 * session, so it must neither start a second read, which used to hold the
 * transcript back until it had answered too, nor a second subscription.
 */

const sessionMessages = vi.fn();

vi.mock('@/shared/api', async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  api: {
    providers: {
      sessionMessages: (...args: unknown[]) => sessionMessages(...args),
      sessionTokenUsage: () => Promise.resolve({ ok: false, json: async () => ({}) }),
    },
  },
}));

const project: Project = { projectId: 'project-1', path: '/repo', fullPath: '/repo', displayName: 'Repo' };
const session = { id: 'session-a', summary: 'A' } as ProjectSession;

const page = {
  success: true,
  data: {
    messages: [{ id: 'm1', sessionId: 'session-a', timestamp: '2026-01-01T00:00:00.000Z', provider: 'claude', kind: 'text', role: 'user', content: 'hello' }],
    total: 1,
    hasMore: false,
  },
};

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

test('a refreshed copy of the project during the first read starts no second read and no second subscription', async () => {
  let answer: () => void = () => undefined;
  sessionMessages.mockReturnValue(new Promise((resolve) => {
    answer = () => resolve({ ok: true, json: async () => page });
  }));
  const { useSessionStore } = await import('@/modules/chat/hooks/useSessionStore');
  const { useChatSessionState } = await import('@/modules/chat/hooks/useChatSessionState');
  const sendMessage = vi.fn();
  const ws = {} as WebSocket;
  const statusCheckSentAtRef = { current: new Map<string, number>() };
  const lastSeqRef = { current: new Map<string, number>() };
  const resetStreamingState = () => undefined;

  const hook = renderHook(
    ({ selectedProject }: { selectedProject: Project }) => {
      const sessionStore = useSessionStore();
      return useChatSessionState({
        isActive: true,
        selectedProject,
        selectedSession: session,
        ws,
        sendMessage,
        resetStreamingState,
        statusCheckSentAtRef,
        lastSeqRef,
        sessionStore,
      });
    },
    { initialProps: { selectedProject: project } },
  );

  await waitFor(() => assert.equal(sessionMessages.mock.calls.length, 1));
  hook.rerender({ selectedProject: { ...project, taskmaster: { hasTaskmaster: false } } });

  await act(async () => { answer(); });
  await waitFor(() => assert.equal(hook.result.current.chatMessages.length, 1));
  assert.equal(hook.result.current.isLoadingSessionMessages, false);
  assert.equal(sessionMessages.mock.calls.length, 1);
  assert.equal(sendMessage.mock.calls.filter(([message]) => message.type === 'chat.subscribe').length, 1);
});
