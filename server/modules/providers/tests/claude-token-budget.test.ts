import assert from 'node:assert/strict';
import test from 'node:test';

import {
  contextLimitOfModelWindow,
  extractCumulativeTokenBudget,
  extractTokenBudget,
  limitReadings,
  mergeContextLimit,
  readCliContextUsage,
} from '@/modules/providers/list/claude/claude-token-budget.js';

// The CLI's answer to getContextUsage({ detail: 'summary' }) for claude-haiku-4-5,
// trimmed to what the reader looks at (an ephemeral probe, 2026-12-17).
const haikuContextUsage = {
  totalTokens: 2_466,
  maxTokens: 200_000,
  rawMaxTokens: 200_000,
  percentage: 1,
  autoCompactThreshold: 167_000,
  isAutoCompactEnabled: true,
  categories: [],
};

test('the CLI\'s context usage gives the meter where the session compacts', () => {
  assert.deepEqual(readCliContextUsage(haikuContextUsage), {
    used: 2_466,
    limit: { window: 200_000, compactsAt: 167_000, measuredBy: 'cli' },
  });
  // Auto-compact off: the window is all there is.
  assert.deepEqual(readCliContextUsage({ ...haikuContextUsage, isAutoCompactEnabled: false })?.limit, {
    window: 200_000, compactsAt: null, measuredBy: 'cli',
  });
});

test('an answer that is not a context reading is none', () => {
  for (const reply of [
    null,
    'ok',
    { ...haikuContextUsage, rawMaxTokens: 0 },
    { ...haikuContextUsage, totalTokens: -1 },
    { ...haikuContextUsage, isAutoCompactEnabled: undefined },
    { ...haikuContextUsage, autoCompactThreshold: 250_000 },
  ]) {
    assert.equal(readCliContextUsage(reply), null, JSON.stringify(reply));
  }
});

test('the meter measures against the compaction point, and names the window only when the CLI stated it', () => {
  assert.deepEqual(limitReadings({ window: 200_000, compactsAt: 167_000, measuredBy: 'cli' }), {
    total: 167_000, window: 200_000, compactsAt: 167_000,
  });
  assert.deepEqual(limitReadings({ window: 200_000, compactsAt: null, measuredBy: 'cli' }), { total: 200_000, window: 200_000 });
  assert.deepEqual(limitReadings(contextLimitOfModelWindow(1_000_000)), { total: 1_000_000 });
});

test('a model\'s window never replaces what the CLI stated', () => {
  const cli = { window: 200_000, compactsAt: 167_000, measuredBy: 'cli' } as const;
  assert.equal(mergeContextLimit(cli, contextLimitOfModelWindow(1_000_000)), cli);
  assert.deepEqual(mergeContextLimit(contextLimitOfModelWindow(1_000_000), cli), cli);
  assert.deepEqual(mergeContextLimit(null, contextLimitOfModelWindow(200_000)), contextLimitOfModelWindow(200_000));
});

test('an assistant reading is measured against the CLI\'s compaction point', () => {
  const budget = extractTokenBudget(
    { type: 'assistant', message: { usage: { input_tokens: 12, cache_read_input_tokens: 40_000, output_tokens: 500 } } },
    { window: 200_000, compactsAt: 167_000, measuredBy: 'cli' },
  );
  assert.equal(budget?.total, 167_000);
  assert.equal(budget?.window, 200_000);
  assert.equal(budget?.compactsAt, 167_000);
});

test('assistant usage produces a cumulative budget', () => {
  const budget = extractTokenBudget({
    type: 'assistant',
    message: {
      usage: {
        input_tokens: 12,
        cache_read_input_tokens: 40_000,
        cache_creation_input_tokens: 2_000,
        output_tokens: 500,
      },
    },
  });

  assert.ok(budget);
  assert.equal(budget.inputTokens, 42_012);
  assert.equal(budget.outputTokens, 500);
  assert.equal(budget.used, 42_512);
});

test('system task events with tool-usage shaped usage emit no budget', () => {
  // task_progress/task_notification carry usage {total_tokens, tool_uses,
  // duration_ms}; reading Anthropic keys off it produced a used: 0 budget
  // that flashed "0" in the composer mid-generation.
  const budget = extractTokenBudget({
    type: 'system',
    subtype: 'task_progress',
    task_id: 't-1',
    usage: { total_tokens: 5_000, tool_uses: 3, duration_ms: 1_200 },
  });

  assert.equal(budget, null);
});

test('subagent messages emit no budget for the parent session', () => {
  // A subagent's usage is its own context window; surfacing it made the
  // session counter drop to the subagent's number and bounce back.
  const budget = extractTokenBudget({
    type: 'assistant',
    parent_tool_use_id: 'toolu_123',
    message: { usage: { input_tokens: 900, output_tokens: 10 } },
  });

  assert.equal(budget, null);
});

test('a turn-ending result emits no budget', () => {
  // `result.usage` is the turn's bill: every request it made, summed, each
  // subagent's included. A four-request turn therefore reports roughly four
  // times the context the conversation holds, so publishing it made the
  // counter leap when the turn ended and fall back on the next turn's first
  // assistant message.
  const budget = extractTokenBudget({
    type: 'result',
    usage: {
      input_tokens: 18,
      cache_creation_input_tokens: 8_138,
      cache_read_input_tokens: 40_460,
      output_tokens: 166,
    },
    modelUsage: {
      'claude-sonnet-5': { inputTokens: 929, outputTokens: 177 },
    },
  });

  assert.equal(budget, null);
});

test('the cumulative reader stays available for SDK builds with no assistant usage', () => {
  const fromUsage = extractCumulativeTokenBudget({
    type: 'result',
    usage: { input_tokens: 18, cache_read_input_tokens: 40_460, output_tokens: 166 },
  });

  assert.ok(fromUsage);
  assert.equal(fromUsage.used, 40_644);

  const fromModelUsage = extractCumulativeTokenBudget({
    type: 'result',
    modelUsage: {
      'claude-sonnet-5': { cumulativeInputTokens: 1_000, cumulativeOutputTokens: 200 },
    },
  });

  assert.ok(fromModelUsage);
  assert.equal(fromModelUsage.used, 1_200);
});

test('the cumulative reader ignores anything that is not a result', () => {
  assert.equal(
    extractCumulativeTokenBudget({
      type: 'assistant',
      message: { usage: { input_tokens: 10, output_tokens: 2 } },
    }),
    null,
  );
});
