import assert from 'node:assert/strict';

import { renderHook } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import { useChatRealtimeHandlers } from '@/modules/chat/hooks/useChatRealtimeHandlers';
import { liveTokensStore } from '@/modules/chat/hooks/useLiveTokens';
import { sideQuestionStore } from '@/modules/chat/hooks/useSideQuestions';
import { GATEWAY_FRAME_KINDS, TRANSCRIPT_ROW_KINDS } from '@/modules/chat/utils/realtimeFrameKinds';
import type { ControlFrameKind } from '@/modules/chat/utils/realtimeFrameKinds';
import type { SessionStore } from '@/modules/chat/hooks/useSessionStore';
import type { NormalizedMessage, ProjectSession, ServerEvent } from '@/shared/types';

vi.mock('@/shared/utils', () => ({
  playChatCompletionSound: async () => {},
  playNotificationSound: async () => {},
}));

/**
 * Only the kinds listed as transcript rows are stored; every other frame goes
 * to its owner through the control table, and a kind the client does not know
 * is dropped. Storing unknown frames by default once put the account-wide
 * `plan_usage` frame (no session id, no row id) into the viewed transcript,
 * and the merge of live and persisted rows threw.
 */

const VIEWED = 'viewed-session';

const renderHandlers = () => {
  let listener: ((event: ServerEvent) => void) | null = null;
  const stored: Array<[string, NormalizedMessage]> = [];
  // Every owner the hook can hand a frame to, as "owner:detail" entries.
  const calls: string[] = [];
  const accumulatedStreamRef = { current: '' };
  const streamTimerRef = { current: null as number | null };

  renderHook(() => useChatRealtimeHandlers({
    isActive: true,
    subscribe: (fn) => {
      listener = fn;
      return () => { listener = null; };
    },
    provider: 'claude',
    selectedSession: { id: VIEWED } as ProjectSession,
    currentSessionId: VIEWED,
    setTokenBudget: () => { calls.push('tokenBudget'); },
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => { calls.push('pendingPermissions'); },
    streamTimerRef,
    accumulatedStreamRef,
    lastSeqRef: { current: new Map() },
    statusCheckSentAtRef: { current: new Map() },
    onSessionProcessing: () => { calls.push('processing'); },
    onSessionIdle: () => { calls.push('idle'); },
    onSessionBackground: () => { calls.push('background'); },
    getSessionActivity: () => undefined,
    onWebSocketReconnect: () => { calls.push('reconnect'); },
    requestLatestMessages: async () => { calls.push('refresh'); },
    onSteerOutcome: (_sessionId, _messageId, outcome) => { calls.push(`steer:${outcome}`); },
    sessionStore: {
      appendRealtime: (sessionId: string, message: NormalizedMessage) => { stored.push([sessionId, message]); },
      getMessages: () => [],
      truncateAt: () => { calls.push('truncate'); },
      updateStreaming: () => { calls.push('updateStreaming'); },
      finalizeStreaming: () => { calls.push('finalizeStreaming'); },
    } as unknown as SessionStore,
  }));

  const dispatch = (event: Record<string, unknown>) => listener?.(event as ServerEvent);
  const cleanup = () => { if (streamTimerRef.current) clearTimeout(streamTimerRef.current); };
  return { dispatch, stored, calls, accumulatedStreamRef, cleanup };
};

let cleanups: Array<() => void> = [];
afterEach(() => {
  cleanups.forEach((fn) => fn());
  cleanups = [];
  vi.restoreAllMocks();
});
const render = () => {
  const handlers = renderHandlers();
  cleanups.push(handlers.cleanup);
  return handlers;
};

/**
 * One frame per control kind and what its owner records. A `Record` over the
 * control kinds, so a kind added to the protocol does not compile until it is
 * given an expectation here. An empty list means the frame belongs to another
 * listener and this hook does nothing with it.
 */
const CONTROL_FRAMES: Record<ControlFrameKind, { frame: Record<string, unknown>; owner: string[] }> = {
  websocket_reconnected: { frame: {}, owner: ['reconnect'] },
  history_truncated: { frame: { anchorId: 'anchor-1' }, owner: ['truncate'] },
  chat_subscribed: { frame: { isProcessing: true }, owner: ['processing'] },
  turn_started: { frame: {}, owner: ['processing'] },
  chat_steer_accepted: { frame: { messageId: 'm1' }, owner: ['steer:accepted'] },
  chat_steer_cancelled: { frame: { messageId: 'm1', cancelled: true }, owner: ['steer:withdrawn'] },
  protocol_error: { frame: { code: 'STEER_UNAVAILABLE', messageId: 'm1' }, owner: ['steer:refused'] },
  side_question: { frame: { sideQuestionId: 'q1', status: 'running' }, owner: ['sideQuestionStore'] },
  stream_delta: { frame: { content: 'Hel' }, owner: ['buffer:Hel'] },
  stream_end: { frame: {}, owner: ['finalizeStreaming'] },
  complete: { frame: { aborted: true }, owner: ['idle', 'pendingPermissions'] },
  permission_request: { frame: { requestId: 'r1', toolName: 'ExitPlanMode' }, owner: ['pendingPermissions', 'processing'] },
  permission_resolved: { frame: { requestId: 'r1' }, owner: ['pendingPermissions'] },
  permission_cancelled: { frame: { requestId: 'r1' }, owner: ['pendingPermissions'] },
  status: { frame: { text: 'token_budget', tokenBudget: { used: 1, total: 2 } }, owner: ['tokenBudget'] },
  session_upserted: { frame: {}, owner: [] },
  loading_progress: { frame: {}, owner: [] },
  scheduled_messages_changed: { frame: {}, owner: [] },
  plan_usage: { frame: { provider: 'claude', usage: { fiveHour: null, observedAt: 1 } }, owner: [] },
  connection_pong: { frame: {}, owner: [] },
  session_created: { frame: {}, owner: [] },
  live_tokens: { frame: { turnOutputTokens: 1_400, agentOutputTokens: {} }, owner: ['liveTokensStore'] },
};

test('every control kind reaches its owner and is never stored', () => {
  for (const [kind, { frame, owner }] of Object.entries(CONTROL_FRAMES)) {
    const { dispatch, stored, calls, accumulatedStreamRef } = render();
    vi.spyOn(sideQuestionStore, 'applyEvent').mockImplementation(() => { calls.push('sideQuestionStore'); });
    vi.spyOn(liveTokensStore, 'apply').mockImplementation(() => { calls.push('liveTokensStore'); });

    dispatch({ kind, sessionId: VIEWED, ...frame });
    if (accumulatedStreamRef.current) calls.push(`buffer:${accumulatedStreamRef.current}`);

    assert.deepEqual(stored, [], `${kind} was stored`);
    assert.deepEqual(calls, owner, `${kind} went to the wrong owner`);
  }
});

test.each([
  { kind: 'plan_usage', provider: 'claude', usage: { fiveHour: { utilization: 38, resetsAt: 2 }, observedAt: 1 } },
  { kind: 'plan_usage', provider: 'codex', usage: { fiveHour: { utilization: 23, resetsAt: 2 }, observedAt: 1 } },
  { kind: 'connection_pong' },
])('the $kind frame, which names no session, is never stored', (frame) => {
  const { dispatch, stored, calls } = render();

  dispatch(frame);

  assert.deepEqual(stored, []);
  assert.deepEqual(calls, []);
});

test('a frame of an unknown kind is dropped, with a warning naming it', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { dispatch, stored, calls } = render();
  const unknownKinds = ['something_new', 'constructor', 'toString', '__proto__', `random_${Math.random().toString(36).slice(2)}`];

  unknownKinds.forEach((kind) => dispatch({ kind, id: 'x', sessionId: VIEWED, content: 'not a row' }));

  assert.deepEqual(stored, []);
  assert.deepEqual(calls, []);
  assert.deepEqual(warn.mock.calls.map(([line]) => line), unknownKinds.map((kind) => `[Chat] Dropped a live frame of unknown kind "${kind}"`));
});

test('every transcript row kind is stored under the session it names', () => {
  const { dispatch, stored } = render();

  TRANSCRIPT_ROW_KINDS.forEach((kind, index) => dispatch({ kind, id: `row-${index}`, sessionId: 'other-session' }));

  assert.deepEqual(
    stored.map(([sessionId, message]) => [sessionId, message.kind]),
    TRANSCRIPT_ROW_KINDS.map((kind) => ['other-session', kind]),
  );
});

test('a live user text row reports its steered message delivered', () => {
  const { dispatch, stored, calls } = render();

  dispatch({ kind: 'text', role: 'user', id: 'steer-1', sessionId: VIEWED, content: 'also this' });

  assert.equal(stored.length, 1);
  assert.deepEqual(calls, ['steer:delivered']);
});

test('no kind is both a row and a gateway frame', () => {
  const rows = new Set<string>(TRANSCRIPT_ROW_KINDS);
  assert.deepEqual(GATEWAY_FRAME_KINDS.filter((kind) => rows.has(kind)), []);
});

test('a turn\'s complete takes its live token count away', () => {
  const { dispatch, stored } = render();

  dispatch({ kind: 'live_tokens', sessionId: VIEWED, turnOutputTokens: 2_100, agentOutputTokens: { toolu_agent: 300 } });
  assert.equal(liveTokensStore.turnTokens(VIEWED), 2_100);

  dispatch({ kind: 'complete', sessionId: VIEWED, exitCode: 0 });
  assert.equal(liveTokensStore.turnTokens(VIEWED), null);
  // An agent may outlive the turn: its last count stays for its card.
  assert.equal(liveTokensStore.agentTokens(VIEWED, 'toolu_agent'), 300);
  assert.deepEqual(stored, []);
});
