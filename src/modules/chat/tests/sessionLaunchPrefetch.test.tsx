import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type * as Api from '@/shared/api';
import type { Project, ProjectSession } from '@/shared/types';

/**
 * A launch straight into a session shows the page the launch already read
 * (utils/launchHistoryPage.ts) and then reads the latest page once: the launch's
 * page can predate the socket's subscription, and a turn that ended in between
 * is in neither it nor the replay.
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
const row = (id: string, content: string) => ({ id, sessionId: 'session-a', timestamp: '2026-01-01T00:00:00.000Z', provider: 'claude', kind: 'text', role: 'user', content });
const body = (messages: unknown[]) => JSON.stringify({ success: true, data: { messages, total: messages.length, hasMore: false } });

const base64url = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '');
const now = Math.floor(Date.now() / 1000);

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  localStorage.setItem('auth-token', `${base64url({ alg: 'HS256' })}.${base64url({ iat: now, exp: now + 3600 })}.c2ln`);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  localStorage.clear();
  sessionMessages.mockReset();
});

test("the launch's page is shown, then reconciled with one latest-page read", async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body([row('m1', 'from the launch')]), { status: 200 })));
  sessionMessages.mockResolvedValue({ ok: true, json: async () => JSON.parse(body([row('m1', 'from the launch'), row('m2', 'the turn that ended')])) });

  const { prefetchLaunchHistoryPage } = await import('@/modules/chat/utils/launchHistoryPage');
  prefetchLaunchHistoryPage('/session/session-a', Date.now() - 1000);
  const { useSessionStore } = await import('@/modules/chat/hooks/useSessionStore');
  const { useChatSessionState } = await import('@/modules/chat/hooks/useChatSessionState');

  const hook = renderHook(() => useChatSessionState({
    isActive: true,
    selectedProject: project,
    selectedSession: session,
    ws: {} as WebSocket,
    sendMessage: vi.fn(),
    resetStreamingState: () => undefined,
    statusCheckSentAtRef: { current: new Map() },
    lastSeqRef: { current: new Map() },
    sessionStore: useSessionStore(),
  }));

  await waitFor(() => expect(hook.result.current.chatMessages.map((m) => m.content)).toEqual(['from the launch', 'the turn that ended']));
  expect(sessionMessages).toHaveBeenCalledTimes(1);
  expect(sessionMessages.mock.calls[0][1]).toEqual({ limit: 20, offset: 0 });
});
