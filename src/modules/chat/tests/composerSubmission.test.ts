import assert from 'node:assert/strict';

import { describe, test } from 'vitest';

import {
  canJoinRunningProcess,
  createdSessionOf,
  matchSlashCommand,
  PENDING_ADOPT_TTL_MS,
  readSubmission,
  rememberAdoptedSend,
  sendFrameOf,
  sideQuestionOf,
  steersIntoTurn,
  userEchoOf,
} from '@/modules/chat/utils/composerSubmission';
import type { ComposerSnapshot, PendingAdoptedSend, Submission, SubmitOptions } from '@/modules/chat/utils/composerSubmission';
import type { Project, QueuedDraft, SlashCommand } from '@/shared/types';

const project = { projectId: 'p1', path: '/work/p1', fullPath: '/work/p1' } as Project;
const file = new File(['x'], 'a.txt');

const composer = (overrides: Partial<ComposerSnapshot> = {}): ComposerSnapshot => ({
  text: 'hello',
  files: [],
  scope: 'session-1',
  newSessionTrigger: 3,
  project,
  ...overrides,
});

const submissionOf = (content: string, options: SubmitOptions = {}, queued?: QueuedDraft): Submission => {
  const submission = readSubmission(composer({ text: content }), queued, options);
  assert.ok(submission);
  return submission;
};

describe('readSubmission', () => {
  test('reads the composer text, files, scope and trigger', () => {
    const submission = readSubmission(composer({ files: [file] }), undefined);
    assert.deepEqual(submission, {
      content: 'hello',
      attachments: [file],
      uploadedAttachments: [],
      queued: undefined,
      options: {},
      adoptRetry: undefined,
      scope: 'session-1',
      newSessionTrigger: 3,
      project,
    });
  });

  test('a queued draft replaces the composer message', () => {
    const queued: QueuedDraft = { content: 'later', attachments: [file], uploadedAttachments: [{ id: 'u1' }] };
    const submission = readSubmission(composer({ files: [new File(['y'], 'b.txt')] }), queued);
    assert.equal(submission?.content, 'later');
    assert.deepEqual(submission?.attachments, [file]);
    assert.deepEqual(submission?.uploadedAttachments, [{ id: 'u1' }]);
    assert.equal(submission?.queued, queued);
  });

  test('a refused message being retried brings its own files', () => {
    const retry = { attachments: [file], uploadedAttachments: [{ id: 'u2' }], tasks: [] };
    const submission = readSubmission(composer({ files: [] }), undefined, { retryWithoutAdopting: retry });
    assert.deepEqual(submission?.attachments, [file]);
    assert.deepEqual(submission?.uploadedAttachments, [{ id: 'u2' }]);
    assert.equal(submission?.adoptRetry, retry);
  });

  test('nothing to send, or no project, is no submission', () => {
    assert.equal(readSubmission(composer({ text: '  \n' }), undefined), null);
    assert.equal(readSubmission(composer({ project: null }), undefined), null);
  });

  test('files alone are a submission', () => {
    assert.ok(readSubmission(composer({ text: '', files: [file] }), undefined));
    assert.ok(readSubmission(composer({ text: '' }), { content: '', attachments: [], uploadedAttachments: [{}] }));
  });
});

describe('sideQuestionOf', () => {
  test('returns the question of /btw, case-insensitive, across lines', () => {
    assert.equal(sideQuestionOf(submissionOf('/btw what is x?')), 'what is x?');
    assert.equal(sideQuestionOf(submissionOf('  /BTW line one\nline two  ')), 'line one\nline two');
    assert.equal(sideQuestionOf(submissionOf('/btw')), '');
  });

  test('is null for any other text', () => {
    assert.equal(sideQuestionOf(submissionOf('/btwx hi')), null);
    assert.equal(sideQuestionOf(submissionOf('say /btw hi')), null);
  });

  test('is null for a queued re-dispatch and for an expanded command body', () => {
    assert.equal(sideQuestionOf(submissionOf('/btw hi', {}, { content: '/btw hi', attachments: [] })), null);
    assert.equal(sideQuestionOf(submissionOf('/btw hi', { skipCommandInterception: true })), null);
  });
});

describe('steersIntoTurn', () => {
  const able = { supportsSteering: true, sessionKey: 's1', editing: false };

  test('a plain send steers, the send menu Queue does not', () => {
    assert.equal(steersIntoTurn(submissionOf('more'), able), true);
    assert.equal(steersIntoTurn(submissionOf('more', { presetBackgroundChoice: 'queue' }), able), false);
    assert.equal(steersIntoTurn(submissionOf('more', { presetBackgroundChoice: 'send' }), able), true);
  });

  test('an explicit steer choice wins over the preset', () => {
    assert.equal(steersIntoTurn(submissionOf('more', { steerIntoTurn: true, presetBackgroundChoice: 'queue' }), able), true);
    assert.equal(steersIntoTurn(submissionOf('more', { steerIntoTurn: false }), able), false);
  });

  test('never without provider support, a session, for an edit or a slash command', () => {
    assert.equal(steersIntoTurn(submissionOf('more'), { ...able, supportsSteering: false }), false);
    assert.equal(steersIntoTurn(submissionOf('more'), { ...able, sessionKey: null }), false);
    assert.equal(steersIntoTurn(submissionOf('more'), { ...able, editing: true }), false);
    assert.equal(steersIntoTurn(submissionOf('  /compact'), able), false);
  });
});

describe('matchSlashCommand', () => {
  const commands: SlashCommand[] = [
    { name: '/echo', type: 'custom' },
    { name: '/review', type: 'skill' },
  ];

  test('matches the name up to the first whitespace and keeps the arguments', () => {
    assert.deepEqual(matchSlashCommand(submissionOf('/echo a b  '), commands), { command: commands[0], input: '/echo a b' });
    assert.deepEqual(matchSlashCommand(submissionOf('/echo\nnext line'), commands), { command: commands[0], input: '/echo\nnext line' });
  });

  test('"help" and /help run the builtin help when no command of that name exists', () => {
    const alias = matchSlashCommand(submissionOf(' Help '), commands);
    assert.equal(alias?.command.name, '/help');
    assert.equal(alias?.command.namespace, 'builtin');
    assert.equal(alias?.input, '/help');
    assert.equal(matchSlashCommand(submissionOf('/help models'), commands)?.input, '/help models');
  });

  test('a listed /help wins over the builtin', () => {
    const own: SlashCommand = { name: '/help', type: 'custom' };
    assert.equal(matchSlashCommand(submissionOf('help'), [own])?.command, own);
  });

  test('is null for unknown commands, skills, text that does not start with "/", and an expanded body', () => {
    assert.equal(matchSlashCommand(submissionOf('/nope'), commands), null);
    assert.equal(matchSlashCommand(submissionOf('/review this'), commands), null);
    assert.equal(matchSlashCommand(submissionOf(' /echo'), commands), null);
    assert.equal(matchSlashCommand(submissionOf('/echo hi', { skipCommandInterception: true }), commands), null);
  });
});

describe('canJoinRunningProcess', () => {
  test('only a plain message, when the provider can', () => {
    assert.equal(canJoinRunningProcess(true, false, 'hi'), true);
    assert.equal(canJoinRunningProcess(false, false, 'hi'), false);
    assert.equal(canJoinRunningProcess(true, true, 'hi'), false);
    assert.equal(canJoinRunningProcess(true, false, '  /compact'), false);
  });
});

describe('createdSessionOf', () => {
  test('takes the id and the trimmed server name', () => {
    assert.deepEqual(
      createdSessionOf({ data: { sessionId: 'abc', sessionName: '  Named  ' } }, 'local'),
      { sessionId: 'abc', sessionName: 'Named' },
    );
  });

  test('keeps the local summary for a blank or missing name, and null for a missing id', () => {
    assert.deepEqual(createdSessionOf({ data: { sessionId: 'abc', sessionName: '  ' } }, 'local'), { sessionId: 'abc', sessionName: 'local' });
    assert.deepEqual(createdSessionOf({ data: { sessionId: '' } }, null), { sessionId: null, sessionName: null });
    assert.deepEqual(createdSessionOf(null, 'local'), { sessionId: null, sessionName: 'local' });
  });
});

describe('userEchoOf', () => {
  test('splits images from other files and tags an edit', () => {
    const image = { name: 'a.png', path: '/u/a.png' };
    const doc = { name: 'b.pdf', path: '/u/b.pdf', mimeType: 'application/pdf' };
    const typed = { name: 'c', mimeType: 'image/webp' };
    const echo = userEchoOf('hi', [image, doc, typed], 'anchor-1', 'row-1');
    assert.equal(echo.type, 'user');
    assert.equal(echo.content, 'hi');
    assert.deepEqual(echo.images, [image, typed]);
    assert.deepEqual(echo.files, [doc]);
    assert.equal(echo.replacesAnchorId, 'anchor-1');
    assert.equal(echo.rowId, 'row-1');
    assert.ok(echo.timestamp instanceof Date);
    assert.equal('replacesAnchorId' in userEchoOf('hi', [], null, 'row-2'), false);
  });
});

describe('sendFrameOf', () => {
  const sendOptions = { model: 'm', effort: 'e', permissionMode: 'default' as const, toolsSettings: {}, skipPermissions: false, sessionSummary: null };
  const base = {
    sessionId: 's1',
    content: 'hi',
    editingAnchorId: null,
    sendOptions,
    uploadedAttachments: [{ id: 'u1' }],
    process: { messageId: null, joins: false, stopsWork: false },
  };

  test('a plain send without adoption carries no process fields', () => {
    assert.deepEqual(sendFrameOf(base), {
      type: 'chat.send',
      sessionId: 's1',
      content: 'hi',
      options: { ...sendOptions, attachments: [{ id: 'u1' }] },
    });
  });

  test('an edit is its own frame with the anchor', () => {
    const frame = sendFrameOf({ ...base, editingAnchorId: 'anchor-1' });
    assert.equal(frame.type, 'chat.edit-send');
    assert.equal(frame.anchorId, 'anchor-1');
  });

  test('a refusable send names its id and whether it joins or stops the work', () => {
    assert.deepEqual(
      sendFrameOf({ ...base, process: { messageId: 'm1', joins: true, stopsWork: false } }).options,
      { ...sendOptions, attachments: [{ id: 'u1' }], adoptHeld: true, messageId: 'm1' },
    );
    assert.deepEqual(
      sendFrameOf({ ...base, process: { messageId: 'm1', joins: false, stopsWork: true } }).options,
      { ...sendOptions, attachments: [{ id: 'u1' }], adoptHeld: false, messageId: 'm1' },
    );
    assert.deepEqual(
      sendFrameOf({ ...base, process: { messageId: 'm1', joins: false, stopsWork: false } }).options,
      { ...sendOptions, attachments: [{ id: 'u1' }], messageId: 'm1' },
    );
  });
});

describe('rememberAdoptedSend', () => {
  const record = (sentAt: number): PendingAdoptedSend => ({
    sessionKey: 's1', content: 'hi', attachments: [], uploadedAttachments: [], rowId: 'r', tasks: [], sentAt,
  });

  test('adds the send and drops records too old to be refused', () => {
    const now = 1_000_000_000;
    const pending = new Map([
      ['old', record(now - PENDING_ADOPT_TTL_MS - 1)],
      ['recent', record(now - PENDING_ADOPT_TTL_MS)],
    ]);
    rememberAdoptedSend(pending, 'new', record(now));
    assert.deepEqual([...pending.keys()], ['recent', 'new']);
  });
});
