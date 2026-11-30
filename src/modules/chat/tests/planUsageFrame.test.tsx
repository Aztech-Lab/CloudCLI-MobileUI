import assert from 'node:assert/strict';

import { renderHook } from '@testing-library/react';
import { test } from 'vitest';

import { useChatRealtimeHandlers } from '@/modules/chat/hooks/useChatRealtimeHandlers';
import type { SessionStore } from '@/modules/chat/hooks/useSessionStore';
import type { BackgroundTaskSummary, NormalizedMessage, ProjectSession, ServerEvent } from '@/shared/types';

/**
 * The plan-usage frame is account-wide and names no session. Falling through
 * to the message handling stored it as a row of the viewed session, with no
 * id, and the transcript's merge then threw: every Claude session opened empty.
 */

const renderHandlers = (overrides: { onRunInProgress?: (sessionId: string, messageId: string) => boolean } = {}) => {
  let listener: ((event: ServerEvent) => void) | null = null;
  const stored: NormalizedMessage[] = [];
  const log: string[] = [];
  const processing: Array<{ sessionId: string; activity: unknown }> = [];
  const background: Array<{ sessionId: string; tasks: BackgroundTaskSummary[] }> = [];

  renderHook(() => useChatRealtimeHandlers({
    isActive: true,
    subscribe: (fn) => {
      listener = fn;
      return () => { listener = null; };
    },
    provider: 'claude',
    selectedSession: { id: 'viewed-session' } as ProjectSession,
    currentSessionId: 'viewed-session',
    setTokenBudget: () => {},
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => {},
    streamTimerRef: { current: null },
    accumulatedStreamRef: { current: '' },
    lastSeqRef: { current: new Map() },
    statusCheckSentAtRef: { current: new Map() },
    onSessionProcessing: (sessionId, activity) => {
      processing.push({ sessionId: String(sessionId), activity });
      log.push('processing');
    },
    onSessionIdle: () => { log.push('idle'); },
    onSessionBackground: (sessionId, tasks) => {
      background.push({ sessionId, tasks });
      log.push('background');
    },
    getSessionActivity: () => undefined,
    requestLatestMessages: async () => {},
    sessionStore: {
      appendRealtime: (_sessionId: string, msg: NormalizedMessage) => { stored.push(msg); },
      getMessages: () => stored,
      updateStreaming: () => {},
      finalizeStreaming: () => {},
    } as unknown as SessionStore,
    onRunInProgress: overrides.onRunInProgress,
  }));

  const dispatch = (event: Record<string, unknown>) => listener?.(event as ServerEvent);
  return { dispatch, log, processing, background, stored };
};

test('a plan-usage frame, Claude\'s or Codex\'s, is never stored as a transcript row', () => {
  const { dispatch, stored } = renderHandlers();
  const usage = { fiveHour: { utilization: 38, resetsAt: Date.parse('2026-11-29T20:00:00.000Z') }, observedAt: 1 };
  dispatch({ kind: 'plan_usage', provider: 'claude', usage });
  dispatch({ kind: 'plan_usage', provider: 'codex', usage });
  assert.equal(stored.length, 0);
});
