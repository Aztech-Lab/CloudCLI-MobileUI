import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as Api from '@/shared/api';

/**
 * The next older page is read ahead while the reader scrolls toward the top (`prefetchOlder`);
 * the `fetchMore` at the top uses that read instead of asking again, and checks it like any page.
 */

const sessionMessages = vi.fn();

vi.mock('@/shared/api', async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  api: { providers: { sessionMessages: (...args: unknown[]) => sessionMessages(...args) } },
}));

const row = (n: number) => ({
  id: `m${n}`,
  sessionId: 's1',
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
  provider: 'claude',
  kind: 'text',
  role: 'user',
  content: `row ${n}`,
});

/** A 60-row session served newest first in pages, as the server does. */
const serve = (_sessionId: string, { limit, offset }: { limit: number; offset: number }) => {
  const total = 60;
  const end = total - offset;
  const start = Math.max(0, end - limit);
  const messages = Array.from({ length: end - start }, (_, i) => row(start + i));
  return Promise.resolve({ ok: true, json: async () => ({ data: { messages, total, hasMore: start > 0 } }) });
};

afterEach(() => {
  sessionMessages.mockReset();
  vi.resetModules();
});

const openStore = async () => {
  sessionMessages.mockImplementation(serve);
  const { useSessionStore } = await import('@/modules/chat/hooks/useSessionStore');
  const hook = renderHook(() => useSessionStore());
  await act(async () => { await hook.result.current.fetchFromServer('s1', { limit: 20, offset: 0 }); });
  return hook;
};

describe('reading the next older page ahead', () => {
  it('is what fetchMore prepends, without a second request', async () => {
    const hook = await openStore();
    await act(async () => {
      hook.result.current.prefetchOlder('s1', { limit: 20 });
      hook.result.current.prefetchOlder('s1', { limit: 20 });
    });
    expect(sessionMessages).toHaveBeenCalledTimes(2);
    expect(sessionMessages.mock.calls[1][1]).toEqual({ limit: 20, offset: 20 });

    let prepended = 0;
    await act(async () => { ({ prependedCount: prepended } = await hook.result.current.fetchMore('s1', { limit: 20 })); });
    expect(prepended).toBe(20);
    expect(sessionMessages).toHaveBeenCalledTimes(2);
    expect(hook.result.current.getMessages('s1').map((m) => m.id)[0]).toBe('m20');

    // Used once: the next page is read when asked for.
    await act(async () => { await hook.result.current.fetchMore('s1', { limit: 20 }); });
    expect(sessionMessages).toHaveBeenCalledTimes(3);
    expect(sessionMessages.mock.calls[2][1]).toEqual({ limit: 20, offset: 40 });
  });

  it('survives a latest refresh that finds nothing new, which re-renders nothing either', async () => {
    const hook = await openStore();
    await act(async () => { await hook.result.current.prefetchOlder('s1', { limit: 20 }); });
    const before = hook.result.current.getMessages('s1');
    let changed = true;
    await act(async () => { ({ changed } = await hook.result.current.refreshLatestFromServer('s1')); });
    expect(changed).toBe(false);
    expect(hook.result.current.getMessages('s1')).toBe(before);
    // The page read ahead is still the one fetchMore takes: first page, read-ahead, refresh.
    await act(async () => { await hook.result.current.fetchMore('s1', { limit: 20 }); });
    expect(sessionMessages).toHaveBeenCalledTimes(3);
  });

  it('is read again by fetchMore when it failed', async () => {
    const hook = await openStore();
    sessionMessages.mockImplementationOnce(() => Promise.reject(new TypeError('offline')));
    act(() => { hook.result.current.prefetchOlder('s1', { limit: 20 }); });
    let prepended = 0;
    await act(async () => { ({ prependedCount: prepended } = await hook.result.current.fetchMore('s1', { limit: 20 })); });
    expect(prepended).toBe(20);
    expect(sessionMessages).toHaveBeenCalledTimes(3);
  });

  it('asks for nothing before the first page, or when there is nothing older', async () => {
    sessionMessages.mockImplementation(serve);
    const { useSessionStore } = await import('@/modules/chat/hooks/useSessionStore');
    const hook = renderHook(() => useSessionStore());
    act(() => { hook.result.current.prefetchOlder('s1', { limit: 20 }); });
    expect(sessionMessages).not.toHaveBeenCalled();

    await act(async () => { await hook.result.current.fetchFromServer('s1', { limit: 100, offset: 0 }); });
    act(() => { hook.result.current.prefetchOlder('s1', { limit: 20 }); });
    expect(sessionMessages).toHaveBeenCalledTimes(1);
  });
});
