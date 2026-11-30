import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { it, vi } from 'vitest';

import { useChatRealtimeHandlers } from '@/modules/chat/hooks/useChatRealtimeHandlers';
import { liveTokensStore } from '@/modules/chat/hooks/useLiveTokens';
import type { SessionStore } from '@/modules/chat/hooks/useSessionStore';
import type { NormalizedMessage, ProjectSession, ServerEvent } from '@/shared/types';

vi.mock('@/shared/utils', () => ({
  playChatCompletionSound: async () => {},
  playNotificationSound: async () => {},
}));

/**
 * [local] A `live_tokens` frame is a snapshot for the activity tab and the
 * agent cards, never a transcript row: the realtime handler stores any kind
 * it does not catch, so the frame must reach the live-tokens store and stop
 * there. The turn's `complete` clears the turn's count.
 */

const SESSION = 'live-tokens-realtime-session';

const renderHandlers = () => {
  let listener: ((event: ServerEvent) => void) | null = null;
  const appended: NormalizedMessage[] = [];

  renderHook(() => useChatRealtimeHandlers({
    isActive: true,
    subscribe: (fn) => {
      listener = fn;
      return () => { listener = null; };
    },
    provider: 'claude',
    selectedSession: { id: SESSION } as ProjectSession,
    currentSessionId: SESSION,
    setTokenBudget: () => {},
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => {},
    streamTimerRef: { current: null },
    accumulatedStreamRef: { current: '' },
    lastSeqRef: { current: new Map() },
    statusCheckSentAtRef: { current: new Map() },
    onSessionIdle: () => {},
    onSessionBackground: () => {},
    getSessionActivity: () => undefined,
    requestLatestMessages: async () => {},
    sessionStore: {
      appendRealtime: (_sessionId: string, msg: NormalizedMessage) => { appended.push(msg); },
      getMessages: () => [],
      updateStreaming: () => {},
      finalizeStreaming: () => {},
    } as unknown as SessionStore,
  }));

  const dispatch = (event: Record<string, unknown>) => {
    act(() => { listener?.(event as ServerEvent); });
  };
  return { dispatch, appended };
};

it('a live_tokens frame reaches the live-tokens store and is never stored as a row', () => {
  const { dispatch, appended } = renderHandlers();

  dispatch({ kind: 'live_tokens', sessionId: SESSION, provider: 'claude', turnOutputTokens: 1_400, agentOutputTokens: { 'toolu-1': 230 } });

  assert.equal(liveTokensStore.turnTokens(SESSION), 1_400);
  assert.equal(liveTokensStore.agentTokens(SESSION, 'toolu-1'), 230);
  assert.deepEqual(appended, []);

  dispatch({ kind: 'complete', sessionId: SESSION, provider: 'claude', exitCode: 0, aborted: true });

  assert.equal(liveTokensStore.turnTokens(SESSION), null);
});
