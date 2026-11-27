import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { ToolCardActionsContext } from '@/modules/chat/context/ToolCardActionsContext';
import { TranscriptSessionContext } from '@/modules/chat/context/TranscriptSessionContext';
import { SubagentPanel } from '@/modules/chat/tools/SubagentPanel';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { createCachedDiffCalculator } from '@/modules/chat/utils/messageTransforms';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type { ChatMessage, LiveTaskStatus } from '@/shared/types';

/**
 * A running agent's card carries a stop button, as in the desktop app: it
 * stops that agent alone (`chat.stop-task`) and the turn carries on. A
 * finished agent, or a transcript outside a live session, has nothing to stop.
 *
 * A foreground agent the reply waits on can also be moved to the background.
 * The two controls do different things and sit apart: stop is the small
 * circle at the end of the card's header row, which the description gives way
 * to on a narrow phone; "Move to background" is its own row under the card.
 */

const sendMessage = vi.fn();
vi.mock('@/shared/context/WebSocketContext', () => ({ useWebSocket: () => ({ sendMessage }) }));

afterEach(() => { cleanup(); sendMessage.mockClear(); });

const card = (sessionId: string | null, taskStatus?: LiveTaskStatus, done = false) =>
  render(
    React.createElement(TranscriptSessionContext.Provider, { value: { sessionId } },
      React.createElement(SubagentPanel, {
        toolInput: JSON.stringify({ subagent_type: 'general-purpose', description: 'Count lines' }),
        toolResult: done ? { content: 'Three files.', isError: false, toolUseResult: { agentId: 'a1' } } : null,
        taskStatus,
        createDiff: createCachedDiffCalculator(),
      })),
  );

const running = { taskId: 'task-1', status: 'running' } as LiveTaskStatus;

it('stops a running agent on its own', () => {
  card('session-1', running);
  const stop = screen.getByRole('button', { name: 'Stop agent' });
  fireEvent.click(stop);
  expect(sendMessage).toHaveBeenCalledWith({ type: 'chat.stop-task', sessionId: 'session-1', taskId: 'task-1' });
  expect((stop as HTMLButtonElement).disabled).toBe(true);
});

it('offers no stop for a finished agent', () => {
  card('session-1', undefined, true);
  expect(screen.queryByRole('button', { name: 'Stop agent' })).toBeNull();
});

it('offers no stop outside a live session', () => {
  card(null, running);
  expect(screen.queryByRole('button', { name: 'Stop agent' })).toBeNull();
});

it('a running foreground agent offers stop in its header and Move to background under the card', () => {
  const message = {
    type: 'assistant',
    timestamp: '2026-11-27T10:00:00.000Z',
    isToolUse: true,
    isSubagentContainer: true,
    toolName: 'Agent',
    toolId: 'toolu_1',
    toolInput: JSON.stringify({ subagent_type: 'general-purpose', description: 'Count lines', prompt: 'count' }),
    taskStatus: running,
  } as ChatMessage;
  render(
    React.createElement(UiPreferencesProvider, null,
      React.createElement(TranscriptSessionContext.Provider, { value: { sessionId: 'session-1' } },
        React.createElement(ToolCardActionsContext.Provider, { value: { moveToBackground: () => {}, refusedAt: new Map() } },
          React.createElement(MessageComponent, { message, prevMessage: null, createDiff: () => [], provider: 'claude' })))),
  );

  const stop = screen.getByRole('button', { name: 'Stop agent' });
  const toggle = screen.getByRole('button', { expanded: false });
  const move = screen.getByRole('button', { name: 'Move to background' });
  expect(stop.parentElement).toBe(toggle.parentElement);
  expect(move.closest('[class*="border-l-purple"]')).toBeNull();
});
