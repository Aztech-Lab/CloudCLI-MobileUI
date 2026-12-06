import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import type { MutableRefObject } from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { useChatComposerState } from '@/modules/chat/hooks/useChatComposerState';
import type { SendFlights } from '@/modules/chat/utils/sendFlight';
import { resetChatDrafts } from '@/shared/chatDrafts';
import type { ChatMessage, PermissionMode, Project, ProjectSession } from '@/shared/types';

/**
 * [local] Where the composer launches send flights from: a plain send from
 * the textarea, keyed by the id its echo is stored under and measured while
 * the text is still there; a steered message from its card, keyed by the
 * echo the agent's reading produced.
 */

const PROJECT: Project = { projectId: 'project-1', displayName: 'Project One', fullPath: '/tmp/project-one' };
const SESSION: ProjectSession = { id: 'session-1' };

const render = (isLoading: boolean) => {
  const events: string[] = [];
  const added: ChatMessage[] = [];
  const sent: Array<Record<string, unknown>> = [];
  const launch = vi.fn((_rowId: string, _origin: unknown, _options: unknown) => { events.push('launch'); });
  const launchFromPad = vi.fn();
  const flights = { launch, launchFromPad } as unknown as SendFlights;
  const view = renderHook(() => useChatComposerState({
    selectedProject: PROJECT,
    selectedSession: SESSION,
    currentSessionId: SESSION.id ?? null,
    provider: 'claude',
    permissionMode: 'default',
    cyclePermissionMode: () => undefined,
    resolvePermissionModeForProvider: () => 'default' as PermissionMode,
    currentProviderModel: 'model-1',
    currentProviderEffort: 'medium',
    isLoading,
    readLatestHistory: async () => undefined,
    canAbortSession: true,
    tokenBudget: null,
    sendMessage: (message) => { sent.push(message as Record<string, unknown>); },
    supportsSteering: true,
    scrollToBottom: () => undefined,
    addMessage: (message) => {
      events.push(`add:${String(message.content)}`);
      added.push(message);
    },
    setIsUserScrolledUp: () => undefined,
    setPendingPermissionRequests: () => undefined,
    sendFlights: flights,
  }));
  const textarea = document.body.appendChild(document.createElement('textarea'));
  (view.result.current.textareaRef as MutableRefObject<HTMLTextAreaElement>).current = textarea;
  return { view, events, added, sent, launch, launchFromPad, textarea };
};

const submit = async (view: ReturnType<typeof render>['view'], text: string) => {
  await act(async () => { view.result.current.setInput(text); });
  await act(async () => {
    await view.result.current.handleSubmit({ preventDefault: () => undefined } as never);
  });
};

beforeEach(async () => {
  resetChatDrafts();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })));
  await i18n.changeLanguage('en');
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetChatDrafts();
  localStorage.clear();
  document.body.innerHTML = '';
});

test('a send launches its echo from the textarea, before the echo is added and the text cleared', async () => {
  const { view, events, added, launch, textarea } = render(false);
  textarea.value = 'ship it';
  const measuredText: string[] = [];
  vi.spyOn(textarea, 'getBoundingClientRect').mockImplementation(() => {
    measuredText.push(textarea.value);
    return DOMRect.fromRect({ x: 10, y: 600, width: 400, height: 40 });
  });

  await submit(view, 'ship it');

  assert.deepEqual(events, ['launch', 'add:ship it']);
  assert.equal(launch.mock.calls.length, 1);
  const [rowId, , options] = launch.mock.calls[0]!;
  assert.match(rowId, /^local_send_/);
  assert.equal(added[0]?.rowId, rowId, 'the flight is keyed by the row the echo is stored under');
  assert.deepEqual(options, { toEnd: true });
  assert.deepEqual(measuredText, ['ship it'], 'measured while the text was still in the composer');
  assert.equal(view.result.current.input, '');
});

test('a steered message the agent reads flies in from its card', async () => {
  const { view, sent, launch, launchFromPad } = render(true);
  await submit(view, 'use the other file');
  const steer = sent.find((frame) => frame.type === 'chat.steer');
  const messageId = String(steer?.messageId);
  assert.equal(launch.mock.calls.length, 0, 'steering adds no transcript row yet');

  act(() => view.result.current.handleSteerOutcome('session-1', 'someone-elses-message', 'delivered'));
  assert.equal(launchFromPad.mock.calls.length, 0);

  act(() => view.result.current.handleSteerOutcome('session-1', `${messageId}_text_0`, 'delivered'));
  assert.deepEqual(launchFromPad.mock.calls, [[messageId, `${messageId}_text_0`]]);
});
