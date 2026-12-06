import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import { useChatComposerState } from '@/modules/chat/hooks/useChatComposerState';
import { installFetchBackedXhr } from '@/modules/chat/tests/fixtures/fetchBackedXhr';
import { resetChatDrafts } from '@/shared/chatDrafts';
import type { ChatMessage, PermissionMode, Project, ProjectSession } from '@/shared/types';

/**
 * [local] Attachments upload when attached, and a send waits on whatever is
 * still running, visibly (`uploadWait`). A failed upload ends the send and
 * releases the submit lock: the bug this replaces was a send key that looked
 * enabled and ignored every tap while an upload hung for five minutes.
 */

const PROJECT: Project = { projectId: 'project-1', displayName: 'Project One', fullPath: '/tmp/project-one' };
const SESSION: ProjectSession = { id: 'session-a' };
const DESCRIPTOR = { name: 'notes.txt', path: '/synthetic/notes.txt', mimeType: 'text/plain' };

type Pending = { resolve: (response: Response) => void; reject: (error: Error) => void };

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let pendingUploads: Pending[] = [];

const settleUploads = async (settle: (pending: Pending) => void) => {
  await act(async () => {
    pendingUploads.splice(0).forEach(settle);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const renderComposer = () => {
  const sent: Array<{ type: string; options?: { attachments?: unknown[] } }> = [];
  const added: ChatMessage[] = [];
  const view = renderHook(() =>
    useChatComposerState({
      selectedProject: PROJECT,
      selectedSession: SESSION,
      currentSessionId: SESSION.id,
      provider: 'claude',
      permissionMode: 'default',
      cyclePermissionMode: () => undefined,
      resolvePermissionModeForProvider: () => 'default' as PermissionMode,
      currentProviderModel: 'test-model',
      currentProviderEffort: 'medium',
      isLoading: false,
      readLatestHistory: async () => undefined,
      canAbortSession: false,
      tokenBudget: null,
      sendMessage: (message) => { sent.push(message as { type: string }); },
      scrollToBottom: () => undefined,
      addMessage: (message) => { added.push(message); },
      setIsUserScrolledUp: () => undefined,
      setPendingPermissionRequests: () => undefined,
    }));
  return { view, chatSends: () => sent.filter((message) => message.type === 'chat.send'), added };
};

const submit = (view: ReturnType<typeof renderComposer>['view']) =>
  view.result.current.handleSubmit({ preventDefault: () => undefined } as never);

const attach = async (view: ReturnType<typeof renderComposer>['view'], file: File) => {
  await act(async () => {
    view.result.current.setInput('with a file');
    view.result.current.setAttachedFiles([file]);
  });
};

beforeEach(() => {
  pendingUploads = [];
  installFetchBackedXhr();
  vi.stubGlobal('fetch', vi.fn((url: RequestInfo | URL, init?: RequestInit) => (
    String(url) === '/api/assets/files' && init?.method === 'POST'
      ? new Promise<Response>((resolve, reject) => { pendingUploads.push({ resolve, reject }); })
      : Promise.resolve(jsonResponse([]))
  )));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  resetChatDrafts();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetChatDrafts();
});

test('the upload starts when the file is attached, before any send', async () => {
  const { view, chatSends } = renderComposer();
  await attach(view, new File(['notes'], 'notes.txt', { type: 'text/plain' }));
  assert.equal(pendingUploads.length, 1);
  assert.equal(chatSends().length, 0);
  assert.equal(view.result.current.uploadWait, null, 'no send is waiting');
});

test('a send waits visibly on a running upload, ignores taps meanwhile, then sends its descriptor', async () => {
  const { view, chatSends } = renderComposer();
  const file = new File(['notes'], 'notes.txt', { type: 'text/plain' });
  await attach(view, file);

  let first!: Promise<void>;
  await act(async () => { first = submit(view); });
  assert.deepEqual(view.result.current.uploadWait, [file], 'the send key shows the wait');
  await act(async () => { await submit(view); });
  assert.equal(pendingUploads.length, 1, 'a tap during the wait starts nothing new');
  assert.equal(chatSends().length, 0);

  await settleUploads((pending) => pending.resolve(jsonResponse({ attachments: [DESCRIPTOR] })));
  await act(async () => { await first; });
  assert.equal(view.result.current.uploadWait, null);
  assert.equal(chatSends().length, 1);
  assert.deepEqual(chatSends()[0].options?.attachments, [DESCRIPTOR]);
  assert.deepEqual(view.result.current.attachedFiles, []);
});

test('a send finds an upload that already finished and goes at once', async () => {
  const { view, chatSends } = renderComposer();
  await attach(view, new File(['notes'], 'notes.txt', { type: 'text/plain' }));
  await settleUploads((pending) => pending.resolve(jsonResponse({ attachments: [DESCRIPTOR] })));
  await act(async () => { await submit(view); });
  assert.equal(chatSends().length, 1);
  assert.equal(pendingUploads.length, 0, 'nothing uploaded at send time');
});

test('a failed upload ends the send, keeps the message, and releases the lock', async () => {
  const { view, chatSends, added } = renderComposer();
  const file = new File(['notes'], 'notes.txt', { type: 'text/plain' });
  await attach(view, file);

  let first!: Promise<void>;
  await act(async () => { first = submit(view); });
  // A dropped connection, then the automatic retry drops too.
  await settleUploads((pending) => pending.reject(new TypeError('synthetic network failure')));
  assert.equal(pendingUploads.length, 1, 'retried once on a fresh request');
  await settleUploads((pending) => pending.reject(new TypeError('synthetic network failure')));
  await act(async () => { await first; });

  assert.equal(chatSends().length, 0);
  assert.equal(view.result.current.uploadWait, null, 'the send key is free again');
  assert.equal(view.result.current.input, 'with a file');
  assert.deepEqual(view.result.current.attachedFiles, [file]);
  assert.deepEqual(view.result.current.attachmentUploads.stateOf(file), { status: 'failed', reason: 'network', detail: null });
  assert.equal(added.filter((message) => message.type === 'error').length, 0, 'the composer shows the failure, not the transcript');

  // The lock is gone: the next tap restarts the upload and sends.
  let second!: Promise<void>;
  await act(async () => { second = submit(view); });
  assert.equal(pendingUploads.length, 1);
  await settleUploads((pending) => pending.resolve(jsonResponse({ attachments: [DESCRIPTOR] })));
  await act(async () => { await second; });
  assert.equal(chatSends().length, 1);
});

test('removing the file during the wait ends the send without sending', async () => {
  const { view, chatSends } = renderComposer();
  await attach(view, new File(['notes'], 'notes.txt', { type: 'text/plain' }));

  let first!: Promise<void>;
  await act(async () => { first = submit(view); });
  await act(async () => { view.result.current.removeAttachment(0); });
  await act(async () => { await first; });
  assert.equal(chatSends().length, 0);
  assert.equal(view.result.current.uploadWait, null);
  assert.equal(view.result.current.input, 'with a file');
});
