import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { OutputTokenMeter, type LiveTokensSnapshot } from '@/modules/providers/list/claude/claude-output-tokens.js';
import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import { queryClaudeSDK } from '@/modules/providers/list/claude/claude-runtime.provider.js';
import type { AnyRecord, NormalizedMessage, ProviderRuntimeContext } from '@/shared/types.js';
import { idleQueryControls } from '@/modules/providers/tests/fixtures/claude-query-controls.js';

/**
 * The live output-token meter (docs/fork/LIVE_TOKENS.md): a turn's count is
 * the sum of its requests, exact once each request's `message_delta` says so
 * and estimated from the streamed characters before; it starts again with
 * every turn; a subagent's is estimated from its blocks; and frames go out at
 * most once per interval.
 */

/** A clock and timer queue the test moves by hand. */
function createTimers() {
  let now = 0;
  let queue: Array<{ at: number; run: () => void; handle: number }> = [];
  let nextHandle = 1;
  return {
    timers: {
      now: () => now,
      setTimeout: (run: () => void, ms: number) => {
        const handle = nextHandle++;
        queue.push({ at: now + ms, run, handle });
        return handle;
      },
      clearTimeout: (handle: unknown) => { queue = queue.filter((entry) => entry.handle !== handle); },
    },
    advance(ms: number) {
      now += ms;
      const due = queue.filter((entry) => entry.at <= now);
      queue = queue.filter((entry) => entry.at > now);
      due.forEach((entry) => entry.run());
    },
    pending: () => queue.length,
  };
}

function createMeter(intervalMs = 500) {
  const clock = createTimers();
  const frames: LiveTokensSnapshot[] = [];
  const meter = new OutputTokenMeter((snapshot) => frames.push(snapshot), intervalMs, clock.timers);
  return { meter, frames, clock };
}

const stream = (event: Record<string, unknown>, parent: string | null = null) => ({
  type: 'stream_event', parent_tool_use_id: parent, event,
});
const messageStart = () => stream({ type: 'message_start', message: { usage: { output_tokens: 3 } } });
const textDelta = (text: string) => stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
const jsonDelta = (json: string) => stream({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: json } });
const messageDelta = (outputTokens: number) => stream({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: outputTokens } });
const agentBlock = (parent: string, block: Record<string, unknown>) => ({
  type: 'assistant', parent_tool_use_id: parent,
  message: { id: 'msg_agent', role: 'assistant', content: [block], usage: { output_tokens: 2 } },
});

test('a request is estimated while it streams and exact once its message_delta arrives', () => {
  const { meter } = createMeter();

  meter.resetTurn();
  meter.observe(messageStart());
  // The start-of-request usage on message_start is not the request's count.
  assert.equal(meter.snapshot().turnOutputTokens, null);

  meter.observe(textDelta('x'.repeat(400)));
  assert.equal(meter.snapshot().turnOutputTokens, 100);

  meter.observe(messageDelta(130));
  assert.equal(meter.snapshot().turnOutputTokens, 130);
});

test('a tool loop sums the output of every request in the turn', () => {
  const { meter } = createMeter();

  meter.resetTurn();
  meter.observe(messageStart());
  meter.observe(jsonDelta('{"command":"ls"}'));
  meter.observe(messageDelta(130));
  // The tool result goes back; the model answers in a second request.
  meter.observe(messageStart());
  meter.observe(textDelta('x'.repeat(80)));
  assert.equal(meter.snapshot().turnOutputTokens, 150);
  meter.observe(messageDelta(41));
  meter.observe(messageStart());
  meter.observe(messageDelta(9));

  assert.equal(meter.snapshot().turnOutputTokens, 180);
});

test('redacted thinking counts by the CLI\'s estimate until the request reports', () => {
  const { meter } = createMeter();

  meter.resetTurn();
  meter.observe(messageStart());
  meter.observe({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 300, estimated_tokens_delta: 300 });
  meter.observe({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 450, estimated_tokens_delta: 150 });
  assert.equal(meter.snapshot().turnOutputTokens, 450);

  meter.observe(messageDelta(512));
  assert.equal(meter.snapshot().turnOutputTokens, 512);
});

test('every turn starts again from nothing', () => {
  const { meter } = createMeter();

  meter.resetTurn();
  meter.observe(messageStart());
  meter.observe(messageDelta(900));
  assert.equal(meter.snapshot().turnOutputTokens, 900);

  // The turn's `result`, then the next turn's `init`.
  meter.resetTurn();
  assert.equal(meter.snapshot().turnOutputTokens, null);
  meter.resetTurn();
  meter.observe(messageStart());
  meter.observe(messageDelta(25));

  assert.equal(meter.snapshot().turnOutputTokens, 25);
});

test('a subagent is counted apart from the turn, by the call that launched it, until it ends', () => {
  const { meter } = createMeter();

  meter.resetTurn();
  meter.observe(messageStart());
  meter.observe(messageDelta(130));
  meter.observe(agentBlock('toolu_agent', { type: 'thinking', thinking: 'y'.repeat(200) }));
  meter.observe(agentBlock('toolu_agent', { type: 'tool_use', id: 'toolu_bash', name: 'Bash', input: { command: 'echo hi' } }));
  // A subagent's stream events, should a CLI send them, are not the turn's.
  meter.observe(stream({ type: 'message_delta', usage: { output_tokens: 999 } }, 'toolu_agent'));

  const running = meter.snapshot();
  assert.equal(running.turnOutputTokens, 130);
  assert.equal(running.agentOutputTokens.toolu_agent, Math.round((200 + JSON.stringify({ command: 'echo hi' }).length) / 4));

  meter.observe({ type: 'system', subtype: 'task_notification', task_id: 't1', tool_use_id: 'toolu_agent', status: 'completed' });
  assert.deepEqual(meter.snapshot().agentOutputTokens, {});
});

test('frames go out at once, then at most once per interval, carrying the latest counts', () => {
  const { meter, frames, clock } = createMeter(500);

  meter.resetTurn();
  meter.observe(messageStart());
  meter.observe(textDelta('x'.repeat(40)));
  assert.deepEqual(frames, [{ turnOutputTokens: 10, agentOutputTokens: {} }]);

  meter.observe(textDelta('x'.repeat(40)));
  meter.observe(textDelta('x'.repeat(40)));
  clock.advance(499);
  assert.equal(frames.length, 1);

  clock.advance(1);
  assert.deepEqual(frames.at(-1), { turnOutputTokens: 30, agentOutputTokens: {} });
  assert.equal(frames.length, 2);
});

test('nothing is sent when the counts did not change, and nothing after dispose', () => {
  const { meter, frames, clock } = createMeter(500);

  meter.resetTurn();
  // A turn with no token yet has nothing to say.
  assert.deepEqual(frames, []);

  meter.observe(messageStart());
  meter.observe(messageDelta(50));
  clock.advance(500);
  meter.observe(messageStart());
  clock.advance(500);
  assert.deepEqual(frames, [{ turnOutputTokens: 50, agentOutputTokens: {} }]);

  meter.observe(textDelta('x'.repeat(400)));
  meter.observe(textDelta('x'.repeat(400)));
  meter.dispose();
  assert.equal(clock.pending(), 0);
  clock.advance(1000);
  assert.equal(frames.length, 2);
});

test('the end of a turn is published, so no client keeps its count', () => {
  const { meter, frames, clock } = createMeter(500);

  meter.resetTurn();
  meter.observe(messageStart());
  meter.observe(messageDelta(70));
  meter.resetTurn();
  clock.advance(500);

  assert.deepEqual(frames.map((frame) => frame.turnOutputTokens), [70, null]);
});

/** Drives `queryClaudeSDK` through one scripted SDK stream; returns what it sent and the options the query was started with. */
async function runScripted(stream: AnyRecord[]): Promise<{ sent: NormalizedMessage[]; options: AnyRecord }> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-output-tokens-'));
  const sent: NormalizedMessage[] = [];
  let options: AnyRecord = {};
  const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
  const sessions = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null });
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
    createQuery: (input) => {
      options = input.options;
      void (async () => { for await (const _message of input.prompt) { /* read */ } })();
      const iterator = (async function* () { yield* stream; })();
      return Object.assign(iterator, idleQueryControls(), { interrupt: async () => {} }) as never;
    },
  };
  try {
    await queryClaudeSDK('hello', { sessionId: 'app-output-tokens', cwd }, writer as never, context);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
  return { sent, options };
}

test('a run streams its turn\'s count as live_tokens frames and forwards no stream event', async () => {
  const native = 'native-output-tokens';
  const { sent, options } = await runScripted([
    { type: 'system', subtype: 'init', session_id: native },
    { ...messageStart(), session_id: native },
    { ...textDelta('x'.repeat(400)), session_id: native },
    { ...messageDelta(130), session_id: native },
    {
      type: 'assistant', session_id: native, parent_tool_use_id: null,
      message: { id: 'msg_1', role: 'assistant', model: 'claude-test', content: [{ type: 'text', text: 'done' }], usage: { input_tokens: 5, output_tokens: 3 } },
    },
    { type: 'result', subtype: 'success', session_id: native, result: 'done', duration_ms: 1, num_turns: 1, usage: { output_tokens: 130 } },
  ]);

  assert.equal(options.includePartialMessages, true);
  const frames = sent.filter((message) => message.kind === 'live_tokens');
  assert.deepEqual(frames.map((frame) => frame.turnOutputTokens), [100]);
  assert.ok(frames.every((frame) => frame.provider === 'claude' && frame.agentOutputTokens));
  // The stream events became nothing but the count: the reply is the one text row.
  assert.deepEqual(sent.filter((message) => message.kind === 'text').map((message) => message.content), ['done']);
  assert.ok(sent.findIndex((message) => message.kind === 'live_tokens') < sent.findIndex((message) => message.kind === 'complete'));
});
