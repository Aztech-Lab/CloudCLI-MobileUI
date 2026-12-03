import assert from 'node:assert/strict';

import { createRef } from 'react';
import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import ChatComposer from '@/modules/chat/composer/ChatComposer';
import { STOCK_COMPOSER_LAYOUT } from '@/themes/default';
import { NIGHT_COMPOSER_LAYOUT } from '@/themes/families/night';
import { AttachmentUploads } from '@/modules/chat/attachments/attachmentUploads';
import type { UploadOutcome } from '@/modules/chat/attachments/attachmentUploads';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesProvider';
import type { SessionActivity } from '@/shared/types';
import * as useVoiceInputModule from '@/modules/chat/hooks/useVoiceInput';

/**
 * Where the composer draws the send menu: in place of the send button while a
 * turn is written or only background work runs, never while idle. Stop in the
 * menu is the existing abort.
 *
 * Every prop below is a stub of the composer's current interface; only
 * `isLoading`, `activity`, `input`/`hasInput` and `onAbortSession` matter here.
 */

type Props = ComponentProps<typeof ChatComposer>;

const BACKGROUND: SessionActivity = { statusText: null, canInterrupt: false, startedAt: 1, background: true, tasks: [] };

const props = (overrides: Partial<Props>): Props => ({
  layout: STOCK_COMPOSER_LAYOUT,
  pendingPermissionRequests: [],
  handlePermissionDecision: () => undefined,
  handleGrantToolPermission: () => ({ success: true }),
  activity: null,
  isLoading: false,
  onAbortSession: () => undefined,
  permissionMode: 'default',
  availablePermissionModes: ['default'],
  onSelectPermissionMode: () => undefined,
  providerLabel: 'Claude',
  effort: 'medium',
  availableEffortOptions: [],
  onSelectEffort: () => undefined,
  model: 'test-model',
  availableModelOptions: [],
  onSelectModel: () => undefined,
  modelsLoading: false,
  slashCommandsCount: 0,
  onToggleCommandMenu: () => undefined,
  hasInput: true,
  onClearInput: () => undefined,
  onSubmit: () => undefined,
  isDragActive: false,
  queuedDraft: null,
  backgroundSendPrompt: null,
  onResolveBackgroundSendPrompt: () => undefined,
  isEditingSentMessage: false,
  onCancelEditMessage: () => undefined,
  scheduledMessages: [],
  onScheduleMessage: () => undefined,
  onCancelScheduledMessage: () => undefined,
  onEditQueuedDraft: () => undefined,
  onDeleteQueuedDraft: () => undefined,
  attachedFiles: [],
  // No attachments, so nothing is ever sent through the transport.
  attachmentUploads: new AttachmentUploads(vi.fn(), async (file) => file),
  uploadWait: null,
  onRemoveAttachment: () => undefined,
  attachmentRejections: [],
  onDismissAttachmentRejections: () => {},
  showFileDropdown: false,
  filteredFiles: [],
  selectedFileIndex: -1,
  onSelectFile: () => undefined,
  filteredCommands: [],
  selectedCommandIndex: -1,
  onCommandSelect: () => undefined,
  onCloseCommandMenu: () => undefined,
  isCommandMenuOpen: false,
  frequentCommands: [],
  getRootProps: () => ({}),
  getInputProps: () => ({}),
  openAttachmentPicker: () => undefined,
  inputHighlightRef: createRef<HTMLDivElement>() as Props['inputHighlightRef'],
  renderInputWithMentions: (text) => text,
  textareaRef: createRef<HTMLTextAreaElement>() as Props['textareaRef'],
  input: 'hello',
  onInputChange: () => undefined,
  onTextareaClick: () => undefined,
  onTextareaKeyDown: () => undefined,
  onTextareaPaste: () => undefined,
  onTextareaScrollSync: () => undefined,
  onTextareaInput: () => undefined,
  placeholder: 'Message',
  isTextareaExpanded: false,
  ...overrides,
});

const hasMenuTrigger = () => screen.queryByRole('button', { name: 'Send options' }) !== null;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('idle: the plain send button, and no send menu', () => {
  render(<UiPreferencesProvider><ChatComposer {...props({})} /></UiPreferencesProvider>);

  assert.ok(screen.queryByRole('button', { name: 'Send' }) !== null, 'the send button is there');
  assert.ok(!hasMenuTrigger(), 'no menu while nothing runs');
});

test('turn running, composer empty: the green submit button is Stop, one tap aborts, and no menu opens', () => {
  const onAbortSession = vi.fn();
  render(<UiPreferencesProvider><ChatComposer {...props({ isLoading: true, onAbortSession, input: '', hasInput: false, attachedFiles: [] })} /></UiPreferencesProvider>);

  assert.ok(!hasMenuTrigger(), 'an empty composer keeps the plain button, not the menu');
  const stop = screen.getByRole('button', { name: 'Stop' });
  assert.equal(onAbortSession.mock.calls.length, 0);

  fireEvent.click(stop);

  assert.equal(onAbortSession.mock.calls.length, 1, 'one tap aborts the turn');
});

// CodeRabbit: the menu's Stop row was disabled by `canAbortSession` in the
// previous commit, but the one-tap Stop button shown with an empty composer
// predates it and never got the same check, so it stayed enabled and called
// `onAbortSession` while that turn could not actually be interrupted — a tap
// that reaches the handler and does nothing.
test('turn running, composer empty, cannot be interrupted: the one-tap Stop button is disabled', () => {
  const onAbortSession = vi.fn();
  render(<UiPreferencesProvider><ChatComposer {...props({ isLoading: true, onAbortSession, input: '', hasInput: false, attachedFiles: [], canAbortSession: false })} /></UiPreferencesProvider>);

  assert.ok(!hasMenuTrigger(), 'an empty composer keeps the plain button, not the menu');
  const stop = screen.getByRole('button', { name: 'Stop' });
  assert.ok((stop as HTMLButtonElement).disabled, 'disabled like the menu row would be');

  fireEvent.click(stop);

  assert.equal(onAbortSession.mock.calls.length, 0, 'a disabled Stop button does nothing');
});

test('background work, composer empty: the submit button is disabled', () => {
  render(<UiPreferencesProvider><ChatComposer {...props({ activity: BACKGROUND, input: '', hasInput: false, attachedFiles: [] })} /></UiPreferencesProvider>);

  assert.ok(!hasMenuTrigger(), 'an empty composer keeps the plain button, not the menu');
  const submit = screen.getByRole('button', { name: 'Send' });
  assert.ok((submit as HTMLButtonElement).disabled, 'disabled with nothing to send');
});

test('turn running, transcribing: the plain submit button is disabled, so a tap cannot abort the turn', () => {
  // Transcribing draws the same spinner as a running turn, but it is not a
  // turn: a tap on the spinner must not reach `onAbortSession`, which the
  // `isLoading` branch below would otherwise wire up.
  const onAbortSession = vi.fn();
  const spy = vi.spyOn(useVoiceInputModule, 'useVoiceInput').mockReturnValue({
    state: 'transcribing',
    toggle: () => undefined,
    stop: () => undefined,
  });

  render(<UiPreferencesProvider><ChatComposer {...props({ isLoading: true, onAbortSession })} /></UiPreferencesProvider>);

  assert.ok(!hasMenuTrigger(), 'transcribing keeps the plain button, not the menu');
  const submit = screen.getByRole('button', { name: 'Send' });
  assert.ok((submit as HTMLButtonElement).disabled, 'disabled while transcribing, even though a turn is running');

  fireEvent.click(submit);
  assert.equal(onAbortSession.mock.calls.length, 0, 'a tap on the disabled spinner cannot end the turn');

  spy.mockRestore();
});

test('while a turn is written the send button is the menu, and its Stop is the existing abort', () => {
  const onAbortSession = vi.fn();
  render(<UiPreferencesProvider><ChatComposer {...props({ isLoading: true, onAbortSession })} /></UiPreferencesProvider>);

  const trigger = screen.queryByRole('button', { name: 'Send options' });
  assert.ok(trigger !== null, 'the menu replaces the send button');
  assert.equal(onAbortSession.mock.calls.length, 0);

  fireEvent.contextMenu(trigger);
  const stop = Array.from(screen.getByRole('menu').querySelectorAll<HTMLElement>('[role^="menuitem"]'))
    .find((row) => (row.textContent ?? '').startsWith('Stop'));
  assert.ok(stop, 'the menu has a Stop row');
  fireEvent.click(stop);

  assert.equal(onAbortSession.mock.calls.length, 1, 'Stop calls the existing abort once');
});

// CodeRabbit comment 4478109479: the menu's Stop row stayed enabled even
// when the session could not be interrupted, because `ChatComposer` never
// received `canAbortSession` to forward to the menu. Clicking it looked
// actionable but did nothing, since `handleAbortSession` already no-ops in
// that case.
test('turn running, cannot be interrupted: the menu Stop row is disabled', () => {
  const onAbortSession = vi.fn();
  render(<UiPreferencesProvider><ChatComposer {...props({ isLoading: true, onAbortSession, canAbortSession: false })} /></UiPreferencesProvider>);

  const trigger = screen.getByRole('button', { name: 'Send options' });
  fireEvent.contextMenu(trigger);
  const stop = Array.from(screen.getByRole('menu').querySelectorAll<HTMLElement>('[role^="menuitem"]'))
    .find((row) => (row.textContent ?? '').startsWith('Stop'));
  assert.ok(stop, 'the menu has a Stop row');
  assert.ok((stop as HTMLButtonElement).disabled || stop?.getAttribute('aria-disabled') === 'true', 'Stop is disabled');

  fireEvent.click(stop as HTMLElement);
  assert.equal(onAbortSession.mock.calls.length, 0, 'a disabled Stop row does nothing');
});

test('while only background work runs the send button is the menu, ending in Send anyway', () => {
  render(<UiPreferencesProvider><ChatComposer {...props({ activity: BACKGROUND })} /></UiPreferencesProvider>);

  const trigger = screen.queryByRole('button', { name: 'Send options' });
  assert.ok(trigger !== null, 'the menu replaces the send button');
  fireEvent.contextMenu(trigger);

  const labels = Array.from(screen.getByRole('menu').querySelectorAll<HTMLElement>('[role^="menuitem"]'))
    .map((row) => row.textContent ?? '');
  assert.ok(labels.at(-1)?.startsWith('Send anyway'), `Send anyway is last, got: ${labels.join(' | ')}`);
});

test('turn running, input present: the menu offers Queue, Side question, Stop in that order', () => {
  render(<UiPreferencesProvider><ChatComposer {...props({ isLoading: true, supportsSideQuestions: true })} /></UiPreferencesProvider>);

  const trigger = screen.getByRole('button', { name: 'Send options' });
  fireEvent.contextMenu(trigger);

  const labels = Array.from(screen.getByRole('menu').querySelectorAll<HTMLElement>('[role^="menuitem"]'))
    .map((row) => row.textContent ?? '');
  assert.equal(labels.length, 3, `Queue, Side question, Stop, got: ${labels.join(' | ')}`);
  assert.ok(labels[0]?.startsWith('Queue'), `first row is Queue, got: ${labels.join(' | ')}`);
  assert.ok(labels[1]?.startsWith('Side question'), `second row is Side question, got: ${labels.join(' | ')}`);
  assert.ok(labels[2]?.startsWith('Stop'), `third row is Stop, got: ${labels.join(' | ')}`);
});

test('the side-question shortcut hint shows for a fine pointer with hover, not by screen width', () => {
  // A landscape phone is wide enough for `sm:`, but has neither hover nor a
  // fine pointer, so the hint must gate on `(hover: hover) and (pointer: fine)`
  // rather than a breakpoint.
  render(<UiPreferencesProvider><ChatComposer {...props({ isLoading: true, supportsSideQuestions: true })} /></UiPreferencesProvider>);
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Send options' }));

  const hint = screen.getByText(/⌥↵|Alt\+↵/);
  assert.ok(
    hint.className.includes('[@media(hover:hover)_and_(pointer:fine)]:inline-block'),
    `expected the hover/fine-pointer gate, got: ${hint.className}`,
  );
  assert.ok(!hint.className.includes('sm:inline-block'), `expected no width-based gate, got: ${hint.className}`);
});

test('background work, input present: the menu offers Queue, Side question, Send anyway in that order', () => {
  render(<UiPreferencesProvider><ChatComposer {...props({ activity: BACKGROUND, supportsSideQuestions: true })} /></UiPreferencesProvider>);

  const trigger = screen.getByRole('button', { name: 'Send options' });
  fireEvent.contextMenu(trigger);

  const labels = Array.from(screen.getByRole('menu').querySelectorAll<HTMLElement>('[role^="menuitem"]'))
    .map((row) => row.textContent ?? '');
  assert.equal(labels.length, 3, `Queue, Side question, Send anyway, got: ${labels.join(' | ')}`);
  assert.ok(labels[0]?.startsWith('Queue'), `first row is Queue, got: ${labels.join(' | ')}`);
  assert.ok(labels[1]?.startsWith('Side question'), `second row is Side question, got: ${labels.join(' | ')}`);
  assert.ok(labels[2]?.startsWith('Send anyway'), `third row is Send anyway, got: ${labels.join(' | ')}`);
});

// The capability gate has to travel: every component defaults
// `supportsSideQuestions` to false, so a composer that never hands the flag on
// would silently drop side questions for every provider. These pin that
// `ChatComposer` passes it to its send menu and its background-send dialog.
const PROMPT = { work: ['Agent Survey the repo'] };

const menuLabels = () => Array.from(screen.getByRole('menu').querySelectorAll<HTMLElement>('[role^="menuitem"]'))
  .map((row) => row.textContent ?? '');

for (const [state, overrides] of [
  ['while a turn is written', { isLoading: true }],
  ['while only background work runs', { activity: BACKGROUND }],
] as const) {
  test(`${state}, supportsSideQuestions true reaches the menu as a side-question row`, () => {
    render(<UiPreferencesProvider><ChatComposer {...props({ ...overrides, supportsSideQuestions: true })} /></UiPreferencesProvider>);
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Send options' }));

    assert.ok(menuLabels().some((label) => label.startsWith('Side question')), `got: ${menuLabels().join(' | ')}`);
  });

  test(`${state}, supportsSideQuestions false leaves the side-question row out of the menu`, () => {
    render(<UiPreferencesProvider><ChatComposer {...props({ ...overrides, supportsSideQuestions: false })} /></UiPreferencesProvider>);
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Send options' }));

    assert.equal(menuLabels().length, 2, `only the two session choices, got: ${menuLabels().join(' | ')}`);
    assert.ok(!menuLabels().some((label) => label.startsWith('Side question')));
  });
}

test('supportsSideQuestions true reaches the background-send dialog as a side-question button', () => {
  render(<UiPreferencesProvider><ChatComposer {...props({ activity: BACKGROUND, backgroundSendPrompt: PROMPT, supportsSideQuestions: true })} /></UiPreferencesProvider>);

  assert.ok(screen.queryByRole('button', { name: 'Side question' }) !== null, 'the dialog offers the side question');
});

test('supportsSideQuestions false leaves the side-question button out of the background-send dialog', () => {
  render(<UiPreferencesProvider><ChatComposer {...props({ activity: BACKGROUND, backgroundSendPrompt: PROMPT, supportsSideQuestions: false })} /></UiPreferencesProvider>);

  const names = Array.from(screen.getByRole('dialog').querySelectorAll('button'))
    .map((button) => button.textContent?.trim() ?? '')
    .filter((name) => name !== '');
  assert.deepEqual(names, ['Cancel', 'Queue', 'Send anyway']);
});

// [local] The upload states the composer draws (docs/fork/ATTACHMENT_UPLOADS.md).

/** A store whose one upload the test settles by hand. */
const storeWithUpload = () => {
  let settle!: (outcome: UploadOutcome) => void;
  const transport = vi.fn(() => new Promise<UploadOutcome>((resolve) => { settle = resolve; }));
  const uploads = new AttachmentUploads(transport, async (file) => file);
  // A file chip: jsdom has no object URLs for an image thumbnail.
  const file = new File(['notes'], 'notes.txt', { type: 'text/plain' });
  uploads.sync([file]);
  return { uploads, file, transport, settle: (outcome: UploadOutcome) => act(async () => { settle(outcome); }) };
};

test('while a send waits on its uploads, the send key is busy and draws their progress', async () => {
  const { uploads, file } = storeWithUpload();
  render(<UiPreferencesProvider><ChatComposer {...props({ attachedFiles: [file], attachmentUploads: uploads, uploadWait: [file], input: 'look', hasInput: true })} /></UiPreferencesProvider>);

  const key = screen.getByRole('button', { name: 'Uploading attachments…' });
  assert.equal(key.getAttribute('aria-busy'), 'true');
  assert.ok(key.querySelector('[data-slot="upload-ring"]'), 'the ring replaces the arrow');
  assert.ok(!key.hasAttribute('disabled'), 'it looks like the send key it is, not a dead one');
});

test('a failed attachment offers tap-to-retry and says why in one line', async () => {
  const { uploads, file, transport, settle } = storeWithUpload();
  render(<UiPreferencesProvider><ChatComposer {...props({ attachedFiles: [file], attachmentUploads: uploads, input: 'look', hasInput: true })} /></UiPreferencesProvider>);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  await settle({ kind: 'rejected', reason: 'server', retryable: false, detail: 'Each file must be 10 MB or smaller.' });

  assert.equal(screen.getByRole('alert').textContent, 'Each file must be 10 MB or smaller — tap the file to retry.');
  fireEvent.click(screen.getByRole('button', { name: 'Retry uploading notes.txt' }));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.equal(transport.mock.calls.length, 2, 'the tap starts a fresh upload');
  assert.equal(screen.queryByRole('alert'), null);
});

// [local] The theme's composer layout (docs/fork/COMPOSER_LAYOUT.md): the toolbar draws what the
// layout places, where it places it, and the send key's hold menu carries the `sendMenu` rows.

const NIGHT = { layout: NIGHT_COMPOSER_LAYOUT, onClearContext: () => undefined };
const toolbar = () => document.querySelector('[data-slot="prompt-input-footer"]')!;
const holdMenuLabels = () => Array.from(screen.getByRole('menu').querySelectorAll('[role^="menuitem"]'))
  .map((item) => item.querySelector('.truncate')?.textContent ?? '');

test('the stock layout keeps Schedule and Clear context in the row, the hint below, and a plain send key', () => {
  render(<UiPreferencesProvider><ChatComposer {...props({ onClearContext: () => undefined })} /></UiPreferencesProvider>);

  assert.ok(toolbar().querySelector('[data-slot="composer-schedule"]'), 'Schedule is in the row');
  assert.ok(toolbar().querySelector('[data-slot="composer-clear"]'), 'Clear context is in the row');
  assert.ok(toolbar().textContent?.includes('Enter'), 'the send hint is there');
  assert.ok(!screen.getByRole('button', { name: 'Send' }).hasAttribute('aria-haspopup'), 'no hold menu');
});

test('the night layout draws its row in its own order, without Schedule, Clear context or the hint', () => {
  render(<UiPreferencesProvider><ChatComposer {...props(NIGHT)} /></UiPreferencesProvider>);

  const start = toolbar().querySelector('[data-slot="prompt-input-tools"]')!;
  assert.equal(start.firstElementChild?.querySelector('[data-slot="composer-attach"]') !== null, true, 'attach first');
  assert.ok(start.children[1]?.querySelector('svg.lucide-message-square'), 'commands second');
  const end = toolbar().querySelector('[data-slot="prompt-input-actions"]')!;
  assert.equal(end.lastElementChild?.getAttribute('data-slot'), 'composer-send', 'the send key ends the row');
  assert.equal(toolbar().querySelector('[data-slot="composer-schedule"]'), null);
  assert.equal(toolbar().querySelector('[data-slot="composer-clear"]'), null);
  assert.ok(!toolbar().textContent?.includes('Enter'), 'no send hint');
});

test('night, idle with text: a tap on the send key still sends, a hold opens Send later and Clear context', () => {
  const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
  const onClearContext = vi.fn();
  render(<UiPreferencesProvider><ChatComposer {...props({ ...NIGHT, onSubmit, onClearContext })} /></UiPreferencesProvider>);
  const key = screen.getByRole('button', { name: 'Send' });
  assert.equal(key.getAttribute('data-state'), 'send', 'the same send key');
  assert.equal(key.getAttribute('aria-haspopup'), 'menu');

  fireEvent.click(key);
  assert.equal(onSubmit.mock.calls.length, 1, 'a tap submits the form');
  assert.equal(screen.queryByRole('menu'), null);

  fireEvent.contextMenu(key);
  assert.deepEqual(holdMenuLabels(), ['Send later…', 'Clear context']);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Clear context' }));
  assert.equal(onClearContext.mock.calls.length, 1);
  assert.equal(screen.queryByRole('menu'), null, 'an action closes the menu');
});

test('night: Send later opens its times in the menu and schedules the message', () => {
  const onScheduleMessage = vi.fn();
  render(<UiPreferencesProvider><ChatComposer {...props({ ...NIGHT, onScheduleMessage })} /></UiPreferencesProvider>);
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Send' }));

  fireEvent.click(screen.getByRole('menuitem', { name: 'Send later…' }));
  const before = Date.now();
  fireEvent.click(screen.getByRole('menuitemradio', { name: /In 15 minutes/ }));

  assert.equal(onScheduleMessage.mock.calls.length, 1);
  const at = (onScheduleMessage.mock.calls[0][0] as Date).getTime();
  assert.ok(at >= before + 15 * 60_000 && at <= Date.now() + 15 * 60_000, 'fifteen minutes from the tap');
  assert.equal(screen.queryByRole('menu'), null, 'scheduling closes the menu');
});

test('night: with nothing to send the key is the plain disabled key, with no hold menu', () => {
  render(<UiPreferencesProvider><ChatComposer {...props({ ...NIGHT, input: '', hasInput: false })} /></UiPreferencesProvider>);

  const key = screen.getByRole('button', { name: 'Send' });
  assert.ok((key as HTMLButtonElement).disabled);
  assert.ok(!key.hasAttribute('aria-haspopup'));
});

test('night, turn running with text: the theme rows sit above Stop, Clear context off while the turn writes', () => {
  render(<UiPreferencesProvider><ChatComposer {...props({ ...NIGHT, isLoading: true })} /></UiPreferencesProvider>);
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Send options' }));

  const labels = holdMenuLabels();
  assert.deepEqual(labels.slice(-3), ['Send later…', 'Clear context', 'Stop']);
  assert.ok((screen.getByRole('menuitem', { name: 'Clear context' }) as HTMLButtonElement).disabled);
});
