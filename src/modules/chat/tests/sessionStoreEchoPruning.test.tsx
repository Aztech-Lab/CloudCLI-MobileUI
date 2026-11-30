import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';

/**
 * A refresh drops a live assistant row only once the history holds the same text
 * in the same turn. Turns often end with identical text ("Done."), so a match in
 * an earlier turn must not take the live row of the current one.
 */

const sessionMessages = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      sessionMessages: (...args: unknown[]) => sessionMessages(...args),
    },
  },
}));

const row = (id: string, second: number, role: 'user' | 'assistant', content: string): NormalizedMessage => ({
  id,
  kind: 'text',
  role,
  provider: 'claude',
  sessionId: 'session-1',
  content,
  timestamp: `2026-01-01T00:00:${String(second).padStart(2, '0')}.000Z`,
} as NormalizedMessage);

const TURN_ONE = [row('s1', 1, 'user', 'go'), row('s2', 2, 'assistant', 'Done.')];
const TURN_TWO_PROMPT = row('s3', 3, 'user', 'again');
const LIVE_ANSWER = row('live-1', 4, 'assistant', 'Done.');

const serve = (messages: NormalizedMessage[]) => sessionMessages.mockResolvedValue({
  ok: true,
  json: async () => ({ data: { messages, total: messages.length, hasMore: false } }),
});

beforeEach(() => {
  sessionMessages.mockReset();
});

afterEach(() => {
  vi.resetModules();
});

async function storeWithLiveAnswer() {
  const { useSessionStore } = await import('@/modules/chat/hooks/useSessionStore');
  const view = renderHook(() => useSessionStore());
  serve([...TURN_ONE, TURN_TWO_PROMPT]);
  await act(async () => {
    await view.result.current.fetchFromServer('session-1', { limit: 20, offset: 0 });
  });
  act(() => {
    view.result.current.appendRealtime('session-1', LIVE_ANSWER);
  });
  return view;
}

describe('refresh pruning of live assistant rows', () => {
  it('keeps a live answer whose text the history holds only in an earlier turn', async () => {
    const { result } = await storeWithLiveAnswer();

    serve([...TURN_ONE, TURN_TWO_PROMPT]);
    await act(async () => {
      await result.current.refreshLatestFromServer('session-1');
    });

    assert.deepEqual(result.current.getSessionSlot('session-1')?.realtimeMessages.map((m) => m.id), ['live-1']);
    assert.deepEqual(result.current.getMessages('session-1').map((m) => m.id), ['s1', 's2', 's3', 'live-1']);
  });

  it('drops the live answer once the history holds it in the same turn', async () => {
    const { result } = await storeWithLiveAnswer();

    serve([...TURN_ONE, TURN_TWO_PROMPT, row('s4', 4, 'assistant', 'Done.')]);
    await act(async () => {
      await result.current.refreshLatestFromServer('session-1');
    });

    assert.deepEqual(result.current.getSessionSlot('session-1')?.realtimeMessages, []);
    assert.deepEqual(result.current.getMessages('session-1').map((m) => m.id), ['s1', 's2', 's3', 's4']);
  });
});
