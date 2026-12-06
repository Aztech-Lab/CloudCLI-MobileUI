import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Api from '@/shared/api';
import type { Project, ProjectSession } from '@/shared/types';

/**
 * The render window in a live session (docs/fork/TRANSCRIPT.md, "The render window" and
 * "Switching sessions"): "Load all" keeps it where it was and later rows come from memory a chunk
 * at a time; a session opened earlier in the page shows from the store at once.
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
const sessionA = { id: 'session-a', summary: 'A' } as ProjectSession;
const sessionB = { id: 'session-b', summary: 'B' } as ProjectSession;

const TOTAL = 60;
const row = (sessionId: string, n: number) => ({
  id: `${sessionId}-m${n}`, sessionId, provider: 'claude', kind: 'text', role: n % 2 ? 'assistant' : 'user',
  content: `${sessionId} row ${n}`, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
});
/** Serves a 60-row session newest first, as the server pages it; `limit: null` is the whole of it. */
const serve = (sessionId: string, { limit, offset = 0 }: { limit?: number | null; offset?: number }) => {
  const end = TOTAL - offset;
  const start = limit == null ? 0 : Math.max(0, end - limit);
  const messages = Array.from({ length: end - start }, (_, i) => row(sessionId, start + i));
  return Promise.resolve({ ok: true, json: async () => ({ data: { messages, total: TOTAL, hasMore: start > 0 } }) });
};

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  sessionMessages.mockImplementation(serve);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  sessionMessages.mockReset();
});

const renderSession = async () => {
  const { useSessionStore } = await import('@/modules/chat/hooks/useSessionStore');
  const { useChatSessionState } = await import('@/modules/chat/hooks/useChatSessionState');
  const hook = renderHook(({ selectedSession }: { selectedSession: ProjectSession }) => useChatSessionState({
    isActive: true,
    selectedProject: project,
    selectedSession,
    ws: {} as WebSocket,
    sendMessage: vi.fn(),
    resetStreamingState: () => undefined,
    statusCheckSentAtRef: { current: new Map() },
    lastSeqRef: { current: new Map() },
    sessionStore: useSessionStore(),
  }), { initialProps: { selectedSession: sessionA } });
  const pane = document.createElement('div');
  (hook.result.current.scrollContainerRef as { current: HTMLDivElement }).current = pane;
  return { hook, pane };
};

const shown = (messages: { content?: unknown }[]) => messages.map((m) => m.content);

describe('the render window', () => {
  it('keeps "Load all" out of view, then reveals it from memory a chunk at a time', async () => {
    const { hook, pane } = await renderSession();
    await waitFor(() => expect(hook.result.current.visibleMessages).toHaveLength(20));

    await act(async () => { await hook.result.current.loadAllMessages(); });
    expect(hook.result.current.chatMessages).toHaveLength(TOTAL);
    expect(hook.result.current.visibleMessages).toHaveLength(20);
    expect(hook.result.current.hiddenOlderCount).toBe(40);

    // At the top: the next chunk comes from the store, with no request.
    const requests = sessionMessages.mock.calls.length;
    pane.scrollTop = 0;
    await act(async () => { await hook.result.current.handleScroll(); });
    expect(hook.result.current.hiddenOlderCount).toBe(20);
    expect(shown(hook.result.current.visibleMessages)[0]).toBe('session-a row 20');
    expect(sessionMessages.mock.calls.length).toBe(requests);
  });

  it('shows a session opened earlier in this page from the store at once, newest chunk first', async () => {
    const { hook } = await renderSession();
    await waitFor(() => expect(hook.result.current.visibleMessages).toHaveLength(20));
    await act(async () => { await hook.result.current.loadAllMessages(); });

    hook.rerender({ selectedSession: sessionB });
    await waitFor(() => expect(shown(hook.result.current.visibleMessages)[0]).toBe('session-b row 40'));

    // Back to A: its refresh never answers, and A is on screen anyway, from its newest chunk.
    sessionMessages.mockImplementation(() => new Promise(() => undefined));
    hook.rerender({ selectedSession: sessionA });
    await waitFor(() => expect(shown(hook.result.current.visibleMessages).at(-1)).toBe('session-a row 59'));
    expect(hook.result.current.visibleMessages).toHaveLength(20);
    expect(hook.result.current.hiddenOlderCount).toBe(40);
    expect(hook.result.current.isLoadingSessionMessages).toBe(false);
  });

  it('marks a session read once its transcript really came from the server, and not after a failed refresh', async () => {
    const { hook } = await renderSession();
    await waitFor(() => expect(hook.result.current.historyRead?.sessionId).toBe('session-a'));

    hook.rerender({ selectedSession: sessionB });
    await waitFor(() => expect(hook.result.current.historyRead?.sessionId).toBe('session-b'));

    // Back to A from the store: its refresh fails, so A is not marked read.
    sessionMessages.mockImplementation(() => Promise.resolve({ ok: false, status: 503, json: async () => ({}) }));
    hook.rerender({ selectedSession: sessionA });
    await waitFor(() => expect(shown(hook.result.current.visibleMessages).at(-1)).toBe('session-a row 59'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(hook.result.current.historyRead).toBeNull();
  });
});
