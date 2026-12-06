import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import { EXIT_GRACE_MS, EXIT_WINDOW_MS } from '@/modules/providers/list/claude/claude-process-exit.js';
import {
  abortClaudeSDKSession,
  hasLiveClaudeSDKProcess,
  isClaudeSDKSessionActive,
  listClaudeSDKBackgroundWork,
  queryClaudeSDK,
} from '@/modules/providers/list/claude/claude-runtime.provider.js';
import type { AnyRecord, ProviderRuntimeContext } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';
import { idleQueryControls } from '@/modules/providers/tests/fixtures/claude-query-controls.js';

/**
 * [local] One Claude CLI process per session (docs/fork/BACKGROUND_WORK.md,
 * "One process per session"). These drive `queryClaudeSDK` with scripted CLI
 * processes that report their spawn and exit through the SDK's hooks, as the
 * real SDK does, so "the process has exited" means what it means in
 * production: not the end of the stream, the exit itself.
 */

const SESSION = 'app-one-process';
const NATIVE = 'native-one-process';
const MSG_ID = '6d0c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b';

type Behaviour = {
  /** Keeps running after stdin ends (background work it waits for), until `exit` or `close`. */
  outlivesStdin?: boolean;
  /** Ignores `close` too: a process that will not die. */
  ignoresClose?: boolean;
  /** How the CLI answers a stop_task; at once by default. */
  stopTask?: (taskId: string) => Promise<void>;
};

let nextPid = 40_000;

/** One scripted CLI process behind an SDK query. */
class ScriptedCli {
  readonly stdin: AnyRecord[] = [];
  /** Control requests and stdin's end, in order: `stopTask:a1`, `interrupt`, `eof`, `close`. */
  readonly calls: string[] = [];
  started = false;
  exited = false;
  consumed = 0;
  private readonly queue: Array<AnyRecord | null> = [];
  private wake: (() => void) | null = null;
  private onExit: (() => void) | null = null;

  constructor(private readonly behaviour: Behaviour = {}) {}

  emit(message: AnyRecord): void {
    this.queue.push(message);
    this.wake?.();
  }

  /** The process exits: its stream ends and the SDK reports the exit. */
  exit(): void {
    if (this.exited) {
      return;
    }
    this.exited = true;
    this.queue.push(null);
    this.wake?.();
    this.onExit?.();
  }

  /** Reads stdin to its end; a process without work to wait for exits then. */
  private async read(prompt: AsyncIterable<unknown>): Promise<void> {
    for await (const message of prompt) {
      this.stdin.push(message as AnyRecord);
    }
    this.calls.push('eof');
    if (!this.behaviour.outlivesStdin) {
      this.exit();
    }
  }

  /** What the process writes, until it exits. */
  private async *output(): AsyncGenerator<AnyRecord> {
    for (;;) {
      if (this.queue.length === 0) {
        await new Promise<void>((resolve) => { this.wake = resolve; });
        this.wake = null;
        continue;
      }
      const next = this.queue.shift();
      if (!next) {
        return;
      }
      yield next;
      this.consumed += 1;
    }
  }

  readonly createQuery: NonNullable<ProviderRuntimeContext['createQuery']> = ({ prompt, options }) => {
    this.started = true;
    options.onProcessSpawned?.(nextPid += 1);
    this.onExit = () => options.onProcessExit?.();
    void this.read(prompt);
    const stream = this.output();
    return Object.assign(stream, idleQueryControls(), {
      interrupt: async () => { this.calls.push('interrupt'); },
      stopTask: async (taskId: string) => {
        this.calls.push(`stopTask:${taskId}`);
        await this.behaviour.stopTask?.(taskId);
      },
      close: () => {
        this.calls.push('close');
        if (!this.behaviour.ignoresClose) {
          this.exit();
        }
      },
    });
  };
}

type Writer = { sent: AnyRecord[]; userId: null; send: (message: unknown) => void; setSessionId: () => void };

function createWriter(): Writer {
  const writer: Writer = { sent: [], userId: null, send: (message) => { writer.sent.push(message as AnyRecord); }, setSessionId: () => {} };
  return writer;
}

const kinds = (writer: Writer, kind: string) => writer.sent.filter((message) => message.kind === kind);
const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });

const contextFor = (cli: ScriptedCli, nativeId = NATIVE): ProviderRuntimeContext => ({
  resolveProviderSessionId: () => nativeId,
  resolveResumeModel: async () => undefined,
  getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
  normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
  isProviderInstalled: async () => true,
  createQuery: cli.createQuery,
});

// Real setImmediate rounds, so these also work while setTimeout is mocked.
const nextRound = () => new Promise<void>((resolve) => { setImmediate(resolve); });

async function waitFor(condition: () => boolean, label: string): Promise<void> {
  for (let round = 0; round < 5000; round += 1) {
    if (condition()) {
      return;
    }
    await nextRound();
  }
  assert.fail(`${label} never happened`);
}

async function settle(): Promise<void> {
  for (let round = 0; round < 50; round += 1) {
    await nextRound();
  }
}

async function emitAndFlush(cli: ScriptedCli, message: AnyRecord): Promise<void> {
  const before = cli.consumed;
  cli.emit(message);
  await waitFor(() => cli.consumed > before, `${String(message.type)}/${String(message.subtype ?? '')} handled`);
}

const init = (nativeId = NATIVE) => ({ type: 'system', subtype: 'init', session_id: nativeId });
const result = (nativeId = NATIVE) => ({ type: 'result', subtype: 'success', session_id: nativeId, result: 'ok', duration_ms: 1, num_turns: 1 });
const echo = (uuid: string, nativeId = NATIVE) => ({ type: 'user', isReplay: true, uuid, session_id: nativeId, parent_tool_use_id: null, message: { role: 'user', content: 'Continue' } });
const launch = (taskId: string, tool: string, nativeId = NATIVE, background = true): AnyRecord[] => [
  { type: 'assistant', session_id: nativeId, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${taskId}`, name: tool, input: { description: taskId, run_in_background: background } }] } },
  { type: 'system', subtype: 'task_started', session_id: nativeId, task_id: taskId, tool_use_id: `toolu_${taskId}`, description: taskId, task_type: tool === 'Monitor' ? 'local_bash' : 'local_agent' },
];

async function withCwd(body: (cwd: string) => Promise<void>): Promise<void> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-one-process-'));
  try {
    await body(cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/** A run whose turn launched `task` (an Agent by default) and ended: its process is held for it. */
async function startHeld(cwd: string, cli: ScriptedCli, { session = SESSION, nativeId = NATIVE, task = 'a1', tool = 'Agent' } = {}) {
  const writer = createWriter();
  const done = queryClaudeSDK('start the work', { sessionId: session, cwd, adoptable: true }, writer as never, contextFor(cli, nativeId));
  await waitFor(() => cli.stdin.length === 1, 'the first process started');
  await emitAndFlush(cli, init(nativeId));
  for (const message of launch(task, tool, nativeId)) {
    await emitAndFlush(cli, message);
  }
  await emitAndFlush(cli, result(nativeId));
  await waitFor(() => kinds(writer, 'complete').length === 1, 'the first turn complete');
  return { writer, done };
}

/** A send as the chat gateway dispatches it: adoptable, with an id, and without `adoptHeld` unless given. */
function send(cwd: string, cli: ScriptedCli, content: string, options: AnyRecord = {}, { session = SESSION, nativeId = NATIVE } = {}) {
  const writer = createWriter();
  const done = queryClaudeSDK(content, { sessionId: session, cwd, adoptable: true, messageId: MSG_ID, ...options }, writer as never, contextFor(cli, nativeId));
  return { writer, done };
}

test('a plain send goes into the live process even when the client did not ask to join it', { concurrency: false }, async () => {
  await withCwd(async (cwd) => {
    const first = new ScriptedCli();
    const held = await startHeld(cwd, first);
    const second = new ScriptedCli();
    const next = send(cwd, second, 'Continue');
    await waitFor(() => first.stdin.length === 2, 'the message written into the live process');
    await emitAndFlush(first, init());
    await emitAndFlush(first, echo(MSG_ID));
    await emitAndFlush(first, result());
    await next.done;
    assert.equal(second.started, false, 'no second process');
    assert.deepEqual(first.calls, [], 'nothing stopped, stdin still open');
    assert.equal(kinds(next.writer, 'complete').length, 1);
    first.exit();
    await held.done;
  });
});

test('a slash command meeting background work is refused, and nothing is stopped or started', { concurrency: false }, async () => {
  await withCwd(async (cwd) => {
    const first = new ScriptedCli();
    const held = await startHeld(cwd, first);
    const second = new ScriptedCli();
    await assert.rejects(send(cwd, second, '/compact').done, (error: unknown) => {
      assert.ok(error instanceof AppError);
      assert.equal(error.code, 'ADOPT_UNAVAILABLE');
      assert.equal((error.details as AnyRecord).messageId, MSG_ID, 'the refusal names the message');
      return true;
    });
    assert.deepEqual(first.calls, []);
    assert.equal(second.started, false);
    assert.equal(isClaudeSDKSessionActive(SESSION), true);
    first.exit();
    await held.done;
  });
});

test('with the user\'s consent the old process is retired in order: stops answered, stdin closed, its exit, then the new process', { concurrency: false }, async () => {
  await withCwd(async (cwd) => {
    let answerStop!: () => void;
    const stopAnswered = new Promise<void>((resolve) => { answerStop = resolve; });
    const first = new ScriptedCli({ outlivesStdin: true, stopTask: () => stopAnswered });
    const held = await startHeld(cwd, first);
    const second = new ScriptedCli();
    const next = send(cwd, second, '/compact', { adoptHeld: false });

    await waitFor(() => first.calls.includes('stopTask:a1'), 'the task is stopped');
    await settle();
    assert.deepEqual(first.calls, ['stopTask:a1'], 'stdin stays open until the stop is answered');
    answerStop();
    await waitFor(() => first.calls.includes('eof'), 'stdin closed once the stop landed');
    await settle();
    assert.equal(second.started, false, 'not started next to a process that is still running');

    first.exit();
    await waitFor(() => second.started, 'the new process starts once the old one exited');
    await held.done;
    assert.equal(kinds(held.writer, 'complete').length, 1, 'the retired run sends no second complete');
    assert.deepEqual(kinds(next.writer, 'task_status').map((frame) => [frame.taskId, frame.status]), [['a1', 'stopped']], 'its task ends on screen');
    assert.equal(listClaudeSDKBackgroundWork().some((entry) => entry.sessionId === SESSION), false);

    await emitAndFlush(second, init());
    await emitAndFlush(second, result());
    await next.done;
  });
});

test('a process that outlives its stdin is closed after the grace, and only then is the next one started', { concurrency: false }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withCwd(async (cwd) => {
    const first = new ScriptedCli({ outlivesStdin: true });
    const held = await startHeld(cwd, first, { task: 'm1', tool: 'Monitor' });
    const second = new ScriptedCli();
    const next = send(cwd, second, 'edited prompt', { resumeAnchorId: '9e9e9e9e-0000-4000-8000-000000000000' });
    await waitFor(() => first.calls.includes('eof'), 'stdin closed');
    t.mock.timers.tick(EXIT_GRACE_MS - 1);
    await settle();
    assert.equal(first.calls.includes('close'), false);
    assert.equal(second.started, false);
    t.mock.timers.tick(1);
    await waitFor(() => second.started, 'the new process starts after the old one was closed');
    assert.deepEqual(first.calls, ['stopTask:m1', 'eof', 'close']);
    await held.done;
    await emitAndFlush(second, init());
    await emitAndFlush(second, result());
    await next.done;
  });
});

test('a process that will not exit fails the new run instead of getting a second process next to it', { concurrency: false }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withCwd(async (cwd) => {
    const first = new ScriptedCli({ outlivesStdin: true, ignoresClose: true });
    const held = await startHeld(cwd, first);
    const second = new ScriptedCli();
    const next = send(cwd, second, 'edited prompt', { resumeFromScratch: true });
    await waitFor(() => first.calls.includes('eof'), 'stdin closed');
    t.mock.timers.tick(EXIT_WINDOW_MS);
    await next.done;
    assert.equal(second.started, false);
    assert.match(String(kinds(next.writer, 'error')[0]?.content), /did not exit/);
    assert.equal(kinds(next.writer, 'complete')[0]?.exitCode, 1);
    first.exit();
    await held.done;
  });
});

test('a send after a full Stop waits for the stopped process to exit; the Stop ends its tasks on screen', { concurrency: false }, async () => {
  await withCwd(async (cwd) => {
    const first = new ScriptedCli({ outlivesStdin: true });
    // The turn is blocking on its agent, so nothing would outlive it: the Stop is a full one.
    const writer = createWriter();
    const done = queryClaudeSDK('watch the build', { sessionId: SESSION, cwd, adoptable: true }, writer as never, contextFor(first));
    await waitFor(() => first.stdin.length === 1, 'started');
    await emitAndFlush(first, init());
    for (const message of launch('a1', 'Agent', NATIVE, false)) {
      await emitAndFlush(first, message);
    }
    const held = { writer, done };
    held.writer.sent.length = 0;
    assert.equal(await abortClaudeSDKSession(SESSION), true);
    assert.equal(isClaudeSDKSessionActive(SESSION), false);
    assert.equal(hasLiveClaudeSDKProcess(SESSION), true, 'the stopped process still counts until it exits');
    assert.deepEqual(kinds(held.writer, 'task_status').map((frame) => [frame.taskId, frame.status]), [['a1', 'stopped']]);

    const second = new ScriptedCli();
    const next = send(cwd, second, 'after the stop');
    await settle();
    assert.equal(second.started, false, 'not started while the stopped process lives');
    first.exit();
    await waitFor(() => second.started, 'started once it exited');
    await held.done;
    await emitAndFlush(second, init());
    await emitAndFlush(second, result());
    await next.done;
  });
});

test('the idle ceiling ends a held process for sure, not only its stdin', { concurrency: false }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withCwd(async (cwd) => {
    const first = new ScriptedCli({ outlivesStdin: true });
    const writer = createWriter();
    const done = queryClaudeSDK('wake me later', { sessionId: SESSION, cwd, adoptable: true }, writer as never, contextFor(first));
    await waitFor(() => first.stdin.length === 1, 'started');
    await emitAndFlush(first, init());
    // A wake-up reports no task: the process is held by the launch rule alone.
    await emitAndFlush(first, { type: 'assistant', session_id: NATIVE, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_wake', name: 'ScheduleWakeup', input: { delaySeconds: 3600 } }] } });
    await emitAndFlush(first, result());
    t.mock.timers.tick(30 * 60 * 1000);
    await waitFor(() => first.calls.includes('eof'), 'stdin closed at the ceiling');
    t.mock.timers.tick(EXIT_GRACE_MS);
    await waitFor(() => first.exited, 'and the process closed after the grace');
    assert.deepEqual(first.calls, ['eof', 'close']);
    await done;
    assert.equal(hasLiveClaudeSDKProcess(SESSION), false);
  });
});

test('two sessions keep their own processes side by side, and a send reaches only its own', { concurrency: false }, async () => {
  await withCwd(async (cwd) => {
    const a = new ScriptedCli();
    const b = new ScriptedCli();
    const heldA = await startHeld(cwd, a, { session: 'app-one-a', nativeId: 'native-one-a' });
    const heldB = await startHeld(cwd, b, { session: 'app-one-b', nativeId: 'native-one-b' });
    assert.equal(isClaudeSDKSessionActive('app-one-a') && isClaudeSDKSessionActive('app-one-b'), true);

    const next = send(cwd, new ScriptedCli(), 'Continue', {}, { session: 'app-one-a', nativeId: 'native-one-a' });
    await waitFor(() => a.stdin.length === 2, 'joined session A');
    await emitAndFlush(a, init('native-one-a'));
    await emitAndFlush(a, echo(MSG_ID, 'native-one-a'));
    await emitAndFlush(a, result('native-one-a'));
    await next.done;
    assert.equal(b.stdin.length, 1, 'session B untouched');
    assert.deepEqual([a.calls, b.calls], [[], []]);
    assert.deepEqual(listClaudeSDKBackgroundWork().map((entry) => entry.sessionId).sort(), ['app-one-a', 'app-one-b']);

    a.exit();
    b.exit();
    await Promise.all([heldA.done, heldB.done]);
  });
});
