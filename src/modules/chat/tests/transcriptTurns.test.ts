import assert from 'node:assert/strict';

import { describe, it } from 'vitest';

import type { ChatMessage } from '@/shared/types';
import { transcriptRowKeys } from '@/modules/chat/utils/messageKeys';
import { projectTranscript } from '@/modules/chat/utils/transcriptTurns';
import type { ActivityItem, MessageItem, TranscriptItem, TurnEndItem } from '@/modules/chat/utils/transcriptTurns';

/*
 * The transcript's row model (docs/fork/LAYOUT.md, "Transcript grammar"): prose and other
 * messages stand alone, each run of tool calls, thinking and checklist updates between them
 * is one activity, and a finished turn closes with a turn end. Rows are built the way
 * useChatMessages builds them: tool inputs as JSON strings, a result once the call is back.
 */

let clock = 0;
const at = () => new Date(Date.UTC(2026, 11, 14, 14, 0, (clock += 1))).toISOString();

const user = (content: string): ChatMessage => ({ type: 'user', content, timestamp: at(), id: `u-${clock}` });
const prose = (content: string, model?: string): ChatMessage => ({ type: 'assistant', content, timestamp: at(), id: `a-${clock}`, model });
const thinking = (content: string): ChatMessage => ({ type: 'assistant', content, timestamp: at(), isThinking: true });
const call = (toolName: string, input: Record<string, unknown>, result: ChatMessage['toolResult'] = { content: 'ok', isError: false }): ChatMessage => ({
  type: 'assistant',
  content: '',
  timestamp: at(),
  isToolUse: true,
  toolName,
  toolId: `toolu_${clock}`,
  toolInput: JSON.stringify(input),
  toolResult: result,
});

const project = (rows: ChatMessage[], options: Partial<{ showThinking: boolean; isProcessing: boolean }> = {}) =>
  projectTranscript(rows, { showThinking: true, isProcessing: false, ...options });

const kinds = (items: TranscriptItem[]) => items.map((item) => item.kind);
const activities = (items: TranscriptItem[]) => items.filter((item): item is ActivityItem => item.kind === 'activity');
const turnEnds = (items: TranscriptItem[]) => items.filter((item): item is TurnEndItem => item.kind === 'turn-end');

describe('activities', () => {
  it('fold one run of any kinds of call, thinking and checklist updates between two prose segments', () => {
    const rows = [
      user('Make the export stream.'),
      thinking('It joins every row into one string.'),
      call('Read', { file_path: '/w/app/src/export/csv.ts' }),
      call('Grep', { pattern: 'exportCsv\\(' }),
      call('TodoWrite', { todos: [{ content: 'Read', status: 'in_progress' }] }),
      call('Bash', { command: 'npx vitest run' }),
      call('mcp__docs__lookup', { query: 'streams' }),
      prose('Done.'),
    ];
    const items = project(rows);

    assert.deepEqual(kinds(items), ['message', 'activity', 'message', 'turn-end']);
    const [activity] = activities(items);
    assert.deepEqual(activity.rows, rows.slice(1, 7));
    assert.deepEqual(activity.summary, {
      kind: 'counts',
      counts: [
        { verb: 'thought', count: 1, seconds: 1 },
        { verb: 'read', count: 1 },
        { verb: 'searched', count: 1 },
        { verb: 'ran', count: 1 },
        { verb: 'checklist', count: 1 },
        { verb: 'used', count: 1 },
      ],
    });
  });

  it('count files read once each, and leave out the files changed while anything else was done', () => {
    const items = project([
      user('Go.'),
      call('Read', { file_path: '/a.ts' }),
      call('Read', { file_path: '/a.ts' }),
      call('Read', { file_path: '/b.ts' }),
      call('Edit', { file_path: '/a.ts', old_string: 'a', new_string: 'b' }),
    ]);

    const [activity] = activities(items);
    assert.deepEqual(activity.summary, { kind: 'counts', counts: [{ verb: 'read', count: 2 }] });
    assert.deepEqual(activity.edits.map((edit) => edit.path), ['/a.ts']);
  });

  it('count the files changed when that is all the run did', () => {
    const [activity] = activities(project([
      user('Go.'),
      call('Edit', { file_path: '/a.ts', old_string: 'a', new_string: 'b' }),
      call('Write', { file_path: '/b.ts', content: 'b' }),
    ]));

    assert.deepEqual(activity.summary, { kind: 'counts', counts: [{ verb: 'edited', count: 1 }, { verb: 'wrote', count: 1 }] });
  });

  it('carry the pictures the run\'s tools returned, in order and each once', () => {
    const shot = { path: 'tool-aaa.png' };
    const [activity] = activities(project([
      user('Look at the page.'),
      call('Read', { file_path: '/w/shot.png' }, { content: '', isError: false, images: [shot] }),
      call('mcp__browser__screenshot', {}, { content: '', isError: false, images: [{ path: 'tool-bbb.png' }, shot] }),
      call('Bash', { command: 'ls' }),
    ]));

    assert.deepEqual(activity.images, [shot, { path: 'tool-bbb.png' }]);
  });

  it('describe a run of one call by that call', () => {
    const items = project([user('Test it.'), call('Bash', { command: 'npx vitest run src/export' }), prose('Green.')]);

    assert.deepEqual(activities(items)[0].summary, { kind: 'call', call: { verb: 'ran', target: 'npx vitest run src/export' } });
  });

  it('describe a lone thinking block by its seconds and first line', () => {
    const asked = user('Why?');
    const thought = { ...thinking('**Because** it buffers.\nMore.'), timestamp: new Date(new Date(asked.timestamp).getTime() + 6000).toISOString() };
    const items = project([asked, thought, prose('It buffers.')]);

    assert.deepEqual(activities(items)[0].summary, { kind: 'call', call: { verb: 'thought', target: 'Because it buffers.', seconds: 6 } });
  });

  it('name a file by its name, and a path-less read by what the tool config shows', () => {
    const [activity] = activities(project([user('Look.'), call('Read', { file_path: '/w/app/src/jobs/nightly.ts' })]));

    assert.deepEqual(activity.summary, { kind: 'call', call: { verb: 'read', target: 'nightly.ts' } });
  });

  it('are not split by thinking hidden from view, which they leave out', () => {
    const rows = [user('Go.'), call('Read', { file_path: '/a.ts' }), thinking('hmm'), call('Read', { file_path: '/b.ts' }), prose('Ok.')];

    const hidden = project(rows, { showThinking: false });
    assert.deepEqual(kinds(hidden), ['message', 'activity', 'message', 'turn-end']);
    assert.deepEqual(activities(hidden)[0].rows, [rows[1], rows[3]]);
    assert.deepEqual(activities(hidden)[0].summary, { kind: 'counts', counts: [{ verb: 'read', count: 2 }] });

    const shown = project(rows, { showThinking: true });
    assert.deepEqual(activities(shown)[0].rows, rows.slice(1, 4));
  });

  it('leave agents, workflows, plans and questions as rows of their own, between runs', () => {
    const agent = { ...call('Agent', { description: 'Review' }), isSubagentContainer: true };
    const rows = [
      user('Go.'),
      call('Read', { file_path: '/a.ts' }),
      agent,
      call('Workflow', { name: 'w' }),
      call('ExitPlanMode', { plan: 'p' }),
      call('AskUserQuestion', { questions: [] }),
      call('Read', { file_path: '/b.ts' }),
    ];

    // (No turn end: the turn has no model, prose or files to show, only its time.)
    assert.deepEqual(kinds(project(rows)), ['message', 'activity', 'message', 'message', 'message', 'message', 'activity']);
  });

  it('count the calls that came back with an error', () => {
    const [activity] = activities(project([
      user('Go.'),
      call('Bash', { command: 'false' }, { content: 'exit 1', isError: true }),
      call('Bash', { command: 'true' }),
    ]));

    assert.equal(activity.failed, 1);
  });

  it('name the call in progress while the run is the live end of the turn', () => {
    const running = call('Read', { file_path: '/w/app/src/jobs/nightly.ts' }, null);
    const rows = [user('Go.'), call('Grep', { pattern: 'x' }), running];

    const [live] = activities(project(rows, { isProcessing: true }));
    assert.equal(live.live, true);
    assert.deepEqual(live.current, { call: { verb: 'read', target: 'nightly.ts' }, row: running });

    const [settled] = activities(project(rows, { isProcessing: false }));
    assert.equal(settled.live, false);
    assert.equal(settled.current, null);
  });
});

describe('turn ends', () => {
  it('close every finished turn after its last row, and the last turn only once nothing runs', () => {
    const rows = [user('One.'), prose('First.', 'claude-opus-4-5'), user('Two.'), call('Read', { file_path: '/a.ts' }), prose('Second.')];

    const running = project(rows, { isProcessing: true });
    assert.deepEqual(kinds(running), ['message', 'message', 'turn-end', 'message', 'activity', 'message']);
    assert.equal(turnEnds(running)[0].after, rows[1]);

    const done = project(rows, { isProcessing: false });
    assert.deepEqual(kinds(done), ['message', 'message', 'turn-end', 'message', 'activity', 'message', 'turn-end']);
    assert.equal(turnEnds(done)[1].after, rows[4]);
  });

  it('carry the time, the model and the prose of the turn', () => {
    const rows = [user('Go.'), prose('Looking.', 'claude-sonnet-4-5'), call('Read', { file_path: '/a.ts' }), prose('Done.', 'claude-opus-4-5')];
    const [end] = turnEnds(project(rows));

    assert.equal(end.timestamp, rows[3].timestamp);
    assert.equal(end.model, 'claude-opus-4-5');
    assert.deepEqual(end.prose, ['Looking.', 'Done.']);
  });

  it('are left out for a turn the agent did nothing in', () => {
    assert.deepEqual(kinds(project([user('One.'), user('Two.'), prose('Hi.')])), ['message', 'message', 'message', 'turn-end']);
  });

  it('are left out where they would say only the time: an error carries its own', () => {
    const error: ChatMessage = { type: 'error', content: 'Claude Code is not installed.', timestamp: at() };
    assert.deepEqual(kinds(project([user('Go.'), error])), ['message', 'message']);
  });

  it('come before a side question asked at the end of the turn, keeping its halves together', () => {
    const aside = { sideQuestionId: 'q1', sessionId: 's1', status: 'done' as const };
    const rows = [
      user('Go.'),
      prose('Done.'),
      { ...user('By the way?'), sideQuestion: aside },
      { ...prose('Yes.'), sideQuestion: aside },
    ];

    const items = project(rows);
    assert.deepEqual(kinds(items), ['message', 'message', 'turn-end', 'message', 'message']);
    assert.deepEqual(turnEnds(items)[0].prose, ['Done.']);
  });

  it('list each file the turn changed once, its counts summed, new or edited by its first change', () => {
    const rows = [
      user('Stream it.'),
      call('Edit', { file_path: '/w/app/src/csv.ts', old_string: 'a\nb\nc', new_string: 'a\nB' }),
      call('Write', { file_path: '/w/app/src/big.test.ts', content: 'one\ntwo\nthree\n' }),
      prose('Halfway.'),
      call('MultiEdit', { file_path: '/w/app/src/csv.ts', edits: [{ old_string: 'x', new_string: 'y' }, { old_string: 'p', new_string: 'p\nq' }] }),
      call('Edit', { file_path: '/w/app/src/route.ts', old_string: 'a', new_string: 'b' }, { content: 'String not found', isError: true }),
      call('Edit', { file_path: '/w/app/src/big.test.ts', old_string: 'two', new_string: '2' }),
      prose('Done.'),
    ];
    const [end] = turnEnds(project(rows));

    assert.deepEqual(end.files.map(({ path, kind, added, removed }) => ({ path, kind, added, removed })), [
      { path: '/w/app/src/csv.ts', kind: 'edit', added: 3, removed: 3 },
      { path: '/w/app/src/big.test.ts', kind: 'new', added: 4, removed: 1 },
    ]);
    assert.deepEqual(end.totals, { added: 7, removed: 4 });
  });

  it('count the files a Bash command changed, as Claude Code diffed them, beside the Edit ones', () => {
    const bashEditDiff = {
      files: [
        { filePath: '/w/app/src/csv.ts', created: false, hunks: [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 3, lines: [' keep', '-old', '+new', '+more'] }] },
        { filePath: '/w/app/docs/NOTES.md', created: true, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: ['+one', '+two'] }] },
      ],
      moreFiles: 0,
    };
    const rows = [
      user('Stream it.'),
      call('Edit', { file_path: '/w/app/src/csv.ts', old_string: 'a', new_string: 'b' }),
      // A failing command can still have written: its diff counts whatever the exit code.
      call('Bash', { command: "sed -i 's/old/new/' src/csv.ts && make notes" }, { content: 'exit 1', isError: true, toolUseResult: { bashEditDiff } }),
      call('Bash', { command: 'git status' }),
      prose('Done.'),
    ];
    const [end] = turnEnds(project(rows));

    assert.deepEqual(end.files.map(({ path, kind, added, removed }) => ({ path, kind, added, removed })), [
      { path: '/w/app/src/csv.ts', kind: 'edit', added: 3, removed: 2 },
      { path: '/w/app/docs/NOTES.md', kind: 'new', added: 2, removed: 0 },
    ]);
    assert.deepEqual(end.files[0].diff, { old_string: 'a\n\nkeep\nold', new_string: 'b\n\nkeep\nnew\nmore' });
  });

  it('open a single change with its own strings, the way an Edit row opens it', () => {
    const [activity] = activities(project([user('Go.'), call('Edit', { file_path: '/a.ts', old_string: 'old', new_string: 'new' })]));

    assert.deepEqual(activity.edits[0].diff, { old_string: 'old', new_string: 'new' });
  });
});

describe('identity across a stream tick', () => {
  it('reuses every item but the one the tick changed', () => {
    const history = [
      user('One.'),
      call('Read', { file_path: '/a.ts' }),
      call('Read', { file_path: '/b.ts' }),
      prose('First.'),
      user('Two.'),
      call('Grep', { pattern: 'x' }),
      call('Edit', { file_path: '/a.ts', old_string: 'a', new_string: 'b' }),
    ];
    const streaming = { ...prose('Stre'), isStreaming: true };
    const before = project([...history, streaming], { isProcessing: true });
    const after = project([...history, { ...streaming, content: 'Streaming on' }], { isProcessing: true });

    assert.equal(after.length, before.length);
    const changed = after.filter((item, index) => item !== before[index]);
    assert.equal(changed.length, 1);
    assert.equal((changed[0] as MessageItem).message.content, 'Streaming on');
  });

  it('rebuilds a run whose call got its result', () => {
    const pending = call('Bash', { command: 'npm test' }, null);
    const rows = [user('Go.'), call('Read', { file_path: '/a.ts' }), pending];
    const [first] = activities(project(rows, { isProcessing: true }));
    const [second] = activities(project([...rows.slice(0, 2), { ...pending, toolResult: { content: 'ok', isError: false } }], { isProcessing: true }));

    assert.notEqual(second, first);
    assert.equal(second.current, null);
  });
});

describe('row keys', () => {
  it('key an activity by its first row and a turn end by the row it follows', () => {
    const rows = [
      { ...user('Go.'), id: 'u1' },
      { ...call('Read', { file_path: '/a.ts' }), toolId: 't1' },
      { ...call('Read', { file_path: '/b.ts' }), toolId: 't2' },
      { ...prose('Done.'), id: 'a1' },
    ];

    assert.deepEqual(transcriptRowKeys(project(rows)), [
      'message-user-u1',
      'activity-message-assistant-t1',
      'message-assistant-a1',
      'turn-end-message-assistant-a1',
    ]);
  });
});
