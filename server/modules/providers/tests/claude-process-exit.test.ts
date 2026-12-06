import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import { sdkCreateQuery } from '@/modules/providers/list/claude/claude-query-control.js';
import { hasLiveClaudeSDKProcess, queryClaudeSDK } from '@/modules/providers/list/claude/claude-runtime.provider.js';
import type { AnyRecord, ProviderRuntimeContext } from '@/shared/types.js';

/**
 * [local] "One process per session" against the real Agent SDK and a real
 * child process: the fake CLI (fixtures/fake-claude-cli.mjs) speaks the SDK's
 * stream-json protocol and logs every start, stdin close and exit, so the
 * process counts here are the operating system's, not the runtime's opinion.
 *
 * The first test pins the two untyped SDK options the runtime relies on to
 * know a process has exited (`onProcessSpawned`, `onProcessExit`); if an SDK
 * upgrade drops them, it fails here rather than as orphans in production.
 */

const FAKE_CLI = fileURLToPath(new URL('./fixtures/fake-claude-cli.mjs', import.meta.url));
const MESSAGE_ID = '3b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d';

type Event = { at: number; pid: string; event: string; rest: string };

/** A sandbox for the spawned CLIs: its own HOME, config dir, workspace and event log. */
class CliSandbox {
  private readonly saved: AnyRecord = {};

  private constructor(readonly root: string, readonly cwd: string, readonly log: string) {}

  static async open(): Promise<CliSandbox> {
    const root = await mkdtemp(path.join(os.tmpdir(), 'claude-process-exit-'));
    const sandbox = new CliSandbox(root, path.join(root, 'workspace'), path.join(root, 'fake-claude.log'));
    await mkdir(sandbox.cwd);
    sandbox.setEnv({
      HOME: root,
      CLAUDE_CONFIG_DIR: path.join(root, '.claude'),
      CLAUDE_CLI_PATH: FAKE_CLI,
      FAKE_CLAUDE_LOG: sandbox.log,
      FAKE_HEARTBEAT_MS: '200',
    });
    return sandbox;
  }

  private setEnv(values: Record<string, string>): void {
    for (const [name, value] of Object.entries(values)) {
      this.saved[name] = process.env[name];
      process.env[name] = value;
    }
  }

  async close(): Promise<void> {
    for (const [name, value] of Object.entries(this.saved)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    await rm(this.root, { recursive: true, force: true });
  }

  events(): Event[] {
    return existsSync(this.log)
      ? readFileSync(this.log, 'utf8').trim().split('\n').map((line) => {
        const [at, pid, event, ...rest] = line.split(' ');
        return { at: Date.parse(at), pid: pid.slice('pid='.length), event, rest: rest.join(' ') };
      })
      : [];
  }

  /** Each process with when it started and exited. */
  processes(): Array<{ pid: string; start: number; exit: number | null }> {
    const events = this.events();
    const at = (pid: string, event: string) => events.find((entry) => entry.pid === pid && entry.event === event)?.at ?? null;
    return events
      .filter((entry) => entry.event === 'start')
      .map(({ pid, at: start }) => ({ pid, start, exit: at(pid, 'exit') }));
  }

  /** The most processes alive at one moment. */
  maxAlive(): number {
    const edges = this.processes()
      .flatMap(({ start, exit }) => [[start, 1], [exit ?? Infinity, -1]])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return edges.reduce(({ now, max }, [, step]) => ({ now: now + step, max: Math.max(max, now + step) }), { now: 0, max: 0 }).max;
  }
}

async function withSandbox(body: (sandbox: CliSandbox) => Promise<void>): Promise<void> {
  const sandbox = await CliSandbox.open();
  try {
    await body(sandbox);
  } finally {
    await sandbox.close();
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

async function waitFor(condition: () => boolean, label: string, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `${label} never happened`);
    await sleep(25);
  }
}

type Writer = { sent: AnyRecord[]; userId: null; send: (message: unknown) => void; setSessionId: () => void };

function createWriter(): Writer {
  const writer: Writer = { sent: [], userId: null, send: (message) => { writer.sent.push(message as AnyRecord); }, setSessionId: () => {} };
  return writer;
}

const kinds = (writer: Writer, kind: string) => writer.sent.filter((message) => message.kind === kind);
const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });

/** The runtime with the SDK's own query: no `createQuery` seam. */
const realSdk = (nativeId: () => string | null): ProviderRuntimeContext => ({
  resolveProviderSessionId: nativeId,
  resolveResumeModel: async () => undefined,
  getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
  normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
  isProviderInstalled: async () => true,
});

test('the SDK reports the spawn and the real exit of the CLI process through the hooks the runtime relies on', { concurrency: false }, async () => {
  await withSandbox(async (sandbox) => {
    let pid: number | null = null;
    let exitedAt: number | null = null;
    let endPrompt!: () => void;
    const promptOpen = new Promise<void>((resolve) => { endPrompt = resolve; });
    const prompt = (async function* () {
      yield { type: 'user', message: { role: 'user', content: 'hello' }, parent_tool_use_id: null, session_id: '' };
      await promptOpen;
    })();
    const query = sdkCreateQuery({
      prompt: prompt as never,
      options: {
        cwd: sandbox.cwd,
        pathToClaudeCodeExecutable: FAKE_CLI,
        env: { ...process.env },
        onProcessSpawned: (spawned: number) => { pid = spawned; },
        onProcessExit: () => { exitedAt = Date.now(); },
      },
    });
    for await (const message of query) {
      if ((message as AnyRecord).type === 'result') {
        break;
      }
    }
    assert.equal(typeof pid, 'number', 'onProcessSpawned got the pid');
    assert.equal(String(pid), sandbox.processes()[0]?.pid, 'the pid is the child the fake CLI logged');
    endPrompt();
    await waitFor(() => exitedAt !== null, 'onProcessExit');
    const logged = sandbox.processes()[0]?.exit;
    assert.ok(logged !== null && logged !== undefined && logged <= (exitedAt as unknown as number), 'reported after the child had exited');
  });
});

test('one session keeps one CLI process: a follow-up joins it, an edit retires it and starts the next only after its exit', { concurrency: false, timeout: 60_000 }, async () => {
  await withSandbox(async (sandbox) => {
    let nativeId: string | null = null;
    const context = realSdk(() => nativeId);
    const appId = 'app-real-one-process';

    // A turn that leaves a Monitor running: it ignores stop_task and keeps its CLI alive past stdin.
    const first = createWriter();
    const firstRun = queryClaudeSDK('start a monitor', { sessionId: appId, cwd: sandbox.cwd, adoptable: true }, first as never, context);
    await waitFor(() => kinds(first, 'complete').length === 1, 'the first turn');
    nativeId = sandbox.events().find((entry) => entry.event === 'start')?.rest.replace('session=', '') ?? null;

    // A plain follow-up, without `adoptHeld`: written into the live process.
    const followUp = createWriter();
    await queryClaudeSDK('a follow-up', { sessionId: appId, cwd: sandbox.cwd, adoptable: true, messageId: MESSAGE_ID }, followUp as never, context);
    assert.equal(kinds(followUp, 'complete').length, 1);
    assert.equal(sandbox.processes().length, 1, 'the follow-up started no process');

    // An edit needs a new process: the old one is stopped, its stdin closed, closed by the watchdog.
    const edit = createWriter();
    await queryClaudeSDK('the edited prompt', { sessionId: appId, cwd: sandbox.cwd, adoptable: true, resumeFromScratch: true }, edit as never, context);
    await firstRun;
    const [old, replacement] = sandbox.processes();
    assert.ok(old.exit !== null && replacement, 'the old process exited and a new one ran');
    assert.ok(old.exit <= replacement.start, 'the new process started after the old one had exited');
    assert.equal(sandbox.maxAlive(), 1, 'never two processes at once');
    assert.ok(sandbox.events().some((entry) => entry.pid === old.pid && entry.event === 'sigterm'), 'the Monitor that ignored its stop was closed');
    assert.deepEqual(kinds(edit, 'task_status').filter((frame) => frame.status === 'stopped').length, 1, 'its Monitor ends on screen');

    await waitFor(() => !hasLiveClaudeSDKProcess(appId), 'the edited run let its process go');
    assert.equal(sandbox.processes().every((entry) => entry.exit !== null), true, 'no process is left behind');
  });
});
