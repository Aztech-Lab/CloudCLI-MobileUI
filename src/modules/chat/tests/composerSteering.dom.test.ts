import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { useChatComposerState } from '@/modules/chat/hooks/useChatComposerState';
import { installFetchBackedXhr } from '@/modules/chat/tests/fixtures/fetchBackedXhr';
import { resetChatDrafts } from '@/shared/chatDrafts';
import type { PermissionMode, Project, ProjectSession } from '@/shared/types';

/**
 * Steering: while a turn runs, the send menu's Steer row sends the message
 * into that turn (`chat.steer`) instead of queueing it until the turn ends.
 * The composer sends it, shows it as a card until the agent reads it, and
 * handles the two ways it can fail to land: the turn had already ended
 * (refused → queued as the next turn) and the run stopped before the agent
 * read it (→ back into the composer).
 */

type StoredQueued = { content: string; options?: Record<string, unknown>; attachments: unknown[] };

const PROJECT: Project = { projectId: 'project-1', displayName: 'Project One', fullPath: '/tmp/project-one' };
const SESSION: ProjectSession = { id: 'session-1' };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let queued: Map<string, StoredQueued>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

// The upload and queue endpoints, as the server implements them.
const fakeServer = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const path = String(url);
  const method = init?.method ?? 'GET';
  const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};

  if (path.includes('/api/assets/files')) {
    const form = init?.body instanceof FormData ? init.body : new FormData();
    const files = form.getAll('files') as File[];
    return json({ attachments: files.map((file) => ({ name: file.name, path: `/uploads/${file.name}` })) });
  }
  if (path.endsWith('/api/user/drafts/queued-message') && method === 'POST') {
    const message = body.queuedMessage as StoredQueued;
    const queuedMessage = { content: message.content, options: message.options, attachments: message.attachments ?? [] };
    queued.set(String(body.scope), queuedMessage);
    return json({ success: true, queuedMessage, appended: false });
  }
  if (path.endsWith('/api/user/drafts') && method === 'GET') {
    return json({ success: true, drafts: [] });
  }
  return json([]);
};

type Props = { isLoading: boolean; supportsSteering: boolean; session?: ProjectSession };

const render = (initialProps: Partial<Props> = {}) => {
  const sent: Array<Record<string, unknown>> = [];
  const historyReads: string[] = [];
  const view = renderHook(
    ({ isLoading, supportsSteering, session = SESSION }: Props) => useChatComposerState({
      selectedProject: PROJECT,
      selectedSession: session,
      currentSessionId: session.id ?? null,
      provider: 'claude',
      permissionMode: 'default',
      cyclePermissionMode: () => undefined,
      resolvePermissionModeForProvider: () => 'default' as PermissionMode,
      currentProviderModel: 'model-1',
      currentProviderEffort: 'medium',
      isLoading,
      readLatestHistory: async (sessionId) => { historyReads.push(sessionId); },
      canAbortSession: true,
      tokenBudget: null,
      sendMessage: (message) => { sent.push(message as Record<string, unknown>); },
      supportsSteering,
      scrollToBottom: () => undefined,
      addMessage: () => undefined,
      setIsUserScrolledUp: () => undefined,
      setPendingPermissionRequests: () => undefined,
    }),
    { initialProps: { isLoading: true, supportsSteering: true, ...initialProps } },
  );
  return { view, sent, historyReads };
};

type View = ReturnType<typeof render>['view'];

/** Types the message and chooses Steer from the send menu. */
const steer = async (view: View, text: string, files: File[] = []) => {
  await act(async () => {
    view.result.current.setInput(text);
    view.result.current.setAttachedFiles(files);
  });
  await act(async () => {
    await view.result.current.handleSendMenuChoice('steer');
  });
};

/** Types the message and presses Enter. */
const submit = async (view: View, text: string) => {
  await act(async () => {
    view.result.current.setInput(text);
  });
  await act(async () => {
    await view.result.current.handleSubmit({ preventDefault: () => undefined } as never);
  });
};

const steerFrames = (sent: Array<Record<string, unknown>>) => sent.filter((frame) => frame.type === 'chat.steer');

beforeEach(async () => {
  queued = new Map();
  resetChatDrafts();
  localStorage.clear();
  installFetchBackedXhr();
  vi.stubGlobal('fetch', vi.fn(fakeServer));
  await i18n.changeLanguage('en');
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetChatDrafts();
  localStorage.clear();
});

test('Steer from the send menu sends the message into the running turn', async () => {
  const { view, sent } = render();

  await steer(view, 'use the other file', [new File(['x'], 'notes.txt', { type: 'text/plain' })]);

  const frames = steerFrames(sent);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].sessionId, 'session-1');
  assert.equal(frames[0].content, 'use the other file');
  assert.match(String(frames[0].messageId), UUID_PATTERN, 'the id becomes its transcript uuid');
  assert.deepEqual((frames[0].options as Record<string, unknown>).attachments, [{ name: 'notes.txt', path: '/uploads/notes.txt' }]);

  assert.equal(view.result.current.input, '', 'it leaves the composer like a sent message');
  assert.equal(view.result.current.attachedFiles.length, 0);
  assert.equal(queued.size, 0, 'nothing is queued');
  assert.equal(view.result.current.queuedDraft, null);
  assert.deepEqual(view.result.current.pendingSteers.map((steer) => [steer.content, steer.status]), [['use the other file', 'sending']]);
});

test('the card follows the message: accepted, then gone once the agent reads it', async () => {
  const { view, sent } = render();
  await steer(view, 'change course');
  const messageId = String(steerFrames(sent)[0].messageId);

  act(() => view.result.current.handleSteerOutcome('session-1', messageId, 'accepted'));
  assert.equal(view.result.current.pendingSteers[0]?.status, 'accepted');

  // Another user message (some other id) is not this one.
  act(() => view.result.current.handleSteerOutcome('session-1', 'some-other-id', 'delivered'));
  assert.equal(view.result.current.pendingSteers.length, 1);

  act(() => view.result.current.handleSteerOutcome('session-1', messageId, 'delivered'));
  assert.deepEqual(view.result.current.pendingSteers, []);
});

test('a message with images is recognised by the parts its echo is split into', async () => {
  const { view, sent } = render();
  await steer(view, 'look at this');
  const messageId = String(steerFrames(sent)[0].messageId);

  act(() => view.result.current.handleSteerOutcome('session-1', `${messageId}_text_0`, 'delivered'));
  assert.deepEqual(view.result.current.pendingSteers, []);
});

test('a steer refused because the turn had ended is queued as the next turn, leaving what was typed since', async () => {
  const { view, sent } = render();
  await steer(view, 'one more thing');
  const messageId = String(steerFrames(sent)[0].messageId);
  await act(async () => { view.result.current.setInput('half-typed'); });

  await act(async () => {
    view.result.current.handleSteerOutcome('session-1', messageId, 'refused');
  });
  await vi.waitFor(() => assert.equal(queued.get('session-1')?.content, 'one more thing'));

  assert.deepEqual(view.result.current.pendingSteers, []);
  assert.equal(view.result.current.queuedDraft?.content, 'one more thing');
  assert.equal(view.result.current.input, 'half-typed', 'the composer is not touched');
});

/** Ends the run, then settles the cards against a transcript read after the end, as the app does. */
const endRunAndRead = (view: View, rowIds: string[] = []) => {
  view.rerender({ isLoading: false, supportsSteering: true });
  act(() => view.result.current.reconcileSteersWithHistory(rowIds, Date.now()));
};

test('a run that ends with an accepted message unread puts it back in the composer', async () => {
  const { view, sent, historyReads } = render();
  await steer(view, 'stop after this file');
  const messageId = String(steerFrames(sent)[0].messageId);
  act(() => view.result.current.handleSteerOutcome('session-1', messageId, 'accepted'));
  await act(async () => { view.result.current.setInput('typed since'); });

  // The user pressed stop before the agent reached a tool call.
  view.rerender({ isLoading: false, supportsSteering: true });
  assert.deepEqual(historyReads, ['session-1'], 'the run\'s end asks for the transcript');
  assert.equal(view.result.current.input, 'typed since', 'nothing comes back before that read');

  act(() => view.result.current.reconcileSteersWithHistory([], Date.now()));
  assert.deepEqual(view.result.current.pendingSteers, []);
  assert.equal(view.result.current.input, 'stop after this file\n\ntyped since');
  assert.equal(queued.size, 0, 'not sent behind the user\'s back after a stop');
});

test('a message the agent read before the run ended is not restored', async () => {
  const { view, sent } = render();
  await steer(view, 'noted');
  const messageId = String(steerFrames(sent)[0].messageId);
  act(() => view.result.current.handleSteerOutcome('session-1', messageId, 'accepted'));
  act(() => view.result.current.handleSteerOutcome('session-1', messageId, 'delivered'));

  endRunAndRead(view);

  assert.equal(view.result.current.input, '');
});

// [local] The socket dropped while the run read the message and ended: its delivered echo never
// came, and the transcript on hand is from before the end. It must not come back (it did, and the
// user had to delete a second copy of a message already sent).
test('a message whose delivery was missed is not restored from a transcript read before the run ended', async () => {
  const { view, sent } = render();
  await steer(view, 'noted');
  const messageId = String(steerFrames(sent)[0].messageId);
  act(() => view.result.current.handleSteerOutcome('session-1', messageId, 'accepted'));
  const readBeforeTheEnd = Date.now() - 1;

  view.rerender({ isLoading: false, supportsSteering: true });
  act(() => view.result.current.reconcileSteersWithHistory([], readBeforeTheEnd));
  assert.equal(view.result.current.input, '', 'an older read settles nothing');
  assert.equal(view.result.current.pendingSteers.length, 1);

  act(() => view.result.current.reconcileSteersWithHistory([messageId], Date.now()));
  assert.equal(view.result.current.input, '');
  assert.deepEqual(view.result.current.pendingSteers, []);
});

// [local] Enter during a turn steers, as it does while the official client is
// working: the agent reads the message at its next tool call.
test('Enter during a turn sends the message into the turn instead of queueing it', async () => {
  const { view, sent } = render();
  await submit(view, 'while you work');

  const frames = steerFrames(sent);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].content, 'while you work');
  assert.equal(frames[0].urgent, undefined, 'read at the next tool call, not at once');
  assert.equal(queued.size, 0);
  assert.deepEqual(view.result.current.pendingSteers.map((steer) => steer.content), ['while you work']);
});

test('Queue from the send menu still waits for the turn to end', async () => {
  const { view, sent } = render();
  await act(async () => { view.result.current.setInput('after this'); });
  await act(async () => { await view.result.current.handleSendMenuChoice('queue'); });

  assert.equal(steerFrames(sent).length, 0);
  assert.equal(queued.get('session-1')?.content, 'after this');
});

test('Enter during a turn queues for a provider that cannot steer', async () => {
  const { view, sent } = render({ supportsSteering: false });
  await submit(view, 'after this');

  assert.equal(steerFrames(sent).length, 0);
  assert.equal(queued.get('session-1')?.content, 'after this');
});

test('a provider that cannot steer queues even when Steer is asked for', async () => {
  const { view, sent } = render({ supportsSteering: false });
  await steer(view, 'after this');

  assert.equal(steerFrames(sent).length, 0);
  assert.equal(queued.get('session-1')?.content, 'after this');
});

test('a slash command is a turn of its own, so Steer queues it', async () => {
  const { view, sent } = render();
  await steer(view, '/compact');

  assert.equal(steerFrames(sent).length, 0);
  assert.equal(queued.get('session-1')?.content, '/compact');
});

test('Steer chosen just as the turn ended sends the message as the next turn', async () => {
  const { view, sent } = render({ isLoading: false });
  await steer(view, 'hello');

  assert.equal(steerFrames(sent).length, 0);
  assert.equal(sent.filter((frame) => frame.type === 'chat.send').length, 1);
});

// [local] Send now and withdraw.

test('Send now steers the message with urgent set, and the card says it is read right away', async () => {
  const { view, sent } = render();
  await act(async () => { view.result.current.setInput('look here first'); });
  await act(async () => { await view.result.current.handleSendMenuChoice('sendNow'); });

  const frames = steerFrames(sent);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].urgent, true);
  assert.equal(view.result.current.pendingSteers[0]?.urgent, true);
});

test('an unread steered message can be withdrawn back into the composer', async () => {
  const { view, sent } = render();
  await steer(view, 'actually, never mind');
  const messageId = String(steerFrames(sent)[0].messageId);

  // Nothing to withdraw before the server has taken it.
  act(() => view.result.current.withdrawSteer(messageId));
  assert.equal(sent.filter((frame) => frame.type === 'chat.cancel-steer').length, 0);

  act(() => view.result.current.handleSteerOutcome('session-1', messageId, 'accepted'));
  await act(async () => { view.result.current.setInput('typed since'); });
  act(() => view.result.current.withdrawSteer(messageId));

  const cancels = sent.filter((frame) => frame.type === 'chat.cancel-steer');
  assert.deepEqual(cancels, [{ type: 'chat.cancel-steer', sessionId: 'session-1', messageId }]);
  assert.equal(view.result.current.pendingSteers[0]?.status, 'withdrawing');

  act(() => view.result.current.handleSteerOutcome('session-1', messageId, 'withdrawn'));
  assert.deepEqual(view.result.current.pendingSteers, []);
  assert.equal(view.result.current.input, 'actually, never mind\n\ntyped since');
  assert.equal(queued.size, 0);
});

test('a withdraw that comes too late keeps the card, which then goes when the agent reads it', async () => {
  const { view, sent } = render();
  await steer(view, 'already on its way');
  const messageId = String(steerFrames(sent)[0].messageId);
  act(() => view.result.current.handleSteerOutcome('session-1', messageId, 'accepted'));
  act(() => view.result.current.withdrawSteer(messageId));

  act(() => view.result.current.handleSteerOutcome('session-1', messageId, 'notWithdrawn'));
  assert.equal(view.result.current.pendingSteers[0]?.status, 'accepted');
  assert.equal(view.result.current.pendingSteers[0]?.withdrawFailed, true);
  assert.equal(view.result.current.input, '');

  act(() => view.result.current.handleSteerOutcome('session-1', messageId, 'delivered'));
  assert.deepEqual(view.result.current.pendingSteers, []);
});

test('a run that ends while a withdraw is on its way still puts the message back', async () => {
  const { view, sent } = render();
  await steer(view, 'stop after this file');
  const messageId = String(steerFrames(sent)[0].messageId);
  act(() => view.result.current.handleSteerOutcome('session-1', messageId, 'accepted'));
  act(() => view.result.current.withdrawSteer(messageId));

  endRunAndRead(view);

  assert.deepEqual(view.result.current.pendingSteers, []);
  assert.equal(view.result.current.input, 'stop after this file');
});

// [local] A card stays with the session it was sent into across a switch: dropping it on the way
// out lost every message the agent had not read yet. Back at the session it settles against the
// transcript (`reconcileSteersWithHistory`), which a switched-away tab may get no live echo for.
const OTHER: ProjectSession = { id: 'session-2' };

const steerThenLeave = async () => {
  const { view, sent } = render();
  await steer(view, 'and also the tests');
  const messageId = String(steerFrames(sent)[0].messageId);
  act(() => view.result.current.handleSteerOutcome('session-1', messageId, 'accepted'));
  view.rerender({ isLoading: false, supportsSteering: true, session: OTHER });
  return { view, messageId };
};

test('a steered message survives a switch to another session and back', async () => {
  const { view } = await steerThenLeave();
  assert.equal(view.result.current.pendingSteers.length, 0, 'only the open session\'s cards show');
  assert.equal(view.result.current.input, '', 'nothing lands in the other session\'s composer');

  view.rerender({ isLoading: true, supportsSteering: true, session: SESSION });
  assert.deepEqual(view.result.current.pendingSteers.map((steer) => [steer.content, steer.status]), [['and also the tests', 'accepted']]);
});

test('back at the session, a card whose message the transcript holds goes', async () => {
  const { view, messageId } = await steerThenLeave();
  view.rerender({ isLoading: true, supportsSteering: true, session: SESSION });

  act(() => view.result.current.reconcileSteersWithHistory(['some-other-row', messageId], null));
  assert.deepEqual(view.result.current.pendingSteers, []);
  assert.equal(view.result.current.input, '');
});

test('back at an idle session, an unread card returns to the composer only once its transcript was read', async () => {
  const { view } = await steerThenLeave();
  view.rerender({ isLoading: false, supportsSteering: true, session: SESSION });
  assert.equal(view.result.current.pendingSteers.length, 1, 'arriving idle restores nothing by itself');

  act(() => view.result.current.reconcileSteersWithHistory([], null));
  assert.equal(view.result.current.pendingSteers.length, 1, 'not before the transcript has been read');
  assert.equal(view.result.current.input, '');

  act(() => view.result.current.reconcileSteersWithHistory([], Date.now()));
  assert.deepEqual(view.result.current.pendingSteers, []);
  assert.equal(view.result.current.input, 'and also the tests');
  assert.equal(queued.size, 0, 'never sent behind the user\'s back');
});

test('a refusal that arrives while the session is not open still sends the message as its next turn', async () => {
  const { view, messageId } = await steerThenLeave();
  await act(async () => {
    view.result.current.handleSteerOutcome('session-1', messageId, 'refused');
  });
  await vi.waitFor(() => assert.equal(queued.get('session-1')?.content, 'and also the tests'));
});
