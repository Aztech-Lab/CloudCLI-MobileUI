import type { AnyRecord } from '@/shared/types.js';

/**
 * Reading the session's context-window budget off the SDK stream: what the
 * window holds (each main-thread assistant message's usage), the window the
 * SDK measured for the model, and the turn's bill as a last resort.
 */

/**
 * A context-window reading. `used` is what the window holds; `total` is what
 * the meter measures it against: where Claude Code compacts when the CLI said
 * so, else the window (docs/fork/CONTEXT_METER.md). `window` and `compactsAt`
 * are present only when the CLI stated them.
 */
export type TokenBudget = {
  used: number;
  total: number;
  window?: number;
  compactsAt?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  cacheTokens?: number;
  breakdown: { input: number; output: number };
};

// Every reading a budget carries; `breakdown` restates two of them.
const BUDGET_READINGS = [
  'used', 'total', 'window', 'compactsAt', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'cacheTokens',
] as const;

/**
 * [local] Where a Claude session's context fills up. `window` is the window
 * Claude Code compacts in, `compactsAt` the count that triggers auto-compaction
 * (null when it is off or unknown). `measuredBy` says who stated it: the CLI's
 * own context usage, or a model's window from a turn's `result.modelUsage`,
 * which is the model's limit and not where the CLI compacts.
 */
export type ContextLimit = {
  window: number;
  compactsAt: number | null;
  measuredBy: 'cli' | 'model';
};

/** A model's window as a limit, for when the CLI has not stated its own. */
export const contextLimitOfModelWindow = (window: number): ContextLimit => ({ window, compactsAt: null, measuredBy: 'model' });

/** The newer limit, except that a model's window never replaces what the CLI stated. */
export function mergeContextLimit(previous: ContextLimit | null | undefined, next: ContextLimit): ContextLimit {
  return previous?.measuredBy === 'cli' && next.measuredBy === 'model' ? previous : next;
}

/** What the CLI said about the session's context after a turn. */
export type CliContextUsage = { used: number; limit: ContextLimit };

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * Checks the CLI's answer to `getContextUsage` (external input) and keeps
 * what the meter needs. Null for an answer that is not one: no positive
 * window, no count, or a threshold outside the window.
 */
export function readCliContextUsage(reply: unknown): CliContextUsage | null {
  if (!reply || typeof reply !== 'object') {
    return null;
  }
  const { totalTokens, rawMaxTokens, autoCompactThreshold, isAutoCompactEnabled } = reply as AnyRecord;
  if (!isCount(totalTokens) || !isCount(rawMaxTokens) || rawMaxTokens === 0 || typeof isAutoCompactEnabled !== 'boolean') {
    return null;
  }
  const hasThreshold = isAutoCompactEnabled && isCount(autoCompactThreshold) && autoCompactThreshold > 0;
  if (hasThreshold && autoCompactThreshold > rawMaxTokens) {
    return null;
  }
  return {
    used: totalTokens,
    limit: { window: rawMaxTokens, compactsAt: hasThreshold ? autoCompactThreshold : null, measuredBy: 'cli' },
  };
}

/** The fields a budget takes from a limit: what the ring measures against, and what the CLI stated. */
export function limitReadings(limit: ContextLimit | null | undefined): Pick<TokenBudget, 'total' | 'window' | 'compactsAt'> {
  if (!limit) {
    return { total: fallbackContextWindow() };
  }
  if (limit.measuredBy === 'model') {
    return { total: limit.window };
  }
  return limit.compactsAt === null
    ? { total: limit.window, window: limit.window }
    : { total: limit.compactsAt, window: limit.window, compactsAt: limit.compactsAt };
}

/**
 * Whether two budgets say the same. The CLI sends one assistant message per
 * content block, each with its request's usage, so most readings repeat the
 * one before.
 */
export function isSameTokenBudget(previous: TokenBudget | null, next: TokenBudget): boolean {
  return previous !== null && BUDGET_READINGS.every((reading) => previous[reading] === next[reading]);
}

function readNumber(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The window a session nobody has measured yet is read against: the server-wide CONTEXT_WINDOW setting. */
function fallbackContextWindow(): number {
  return parseInt(process.env.CONTEXT_WINDOW ?? '', 10) || 160000;
}

/**
 * Reads the context window the SDK measured for the model that served a turn.
 *
 * `result.modelUsage` has one entry per model the turn billed, subagents'
 * included, so the entry has to be the main thread's model. Its key is the id
 * the CLI requested, which for a 1M variant carries a `[1m]` suffix that the
 * assistant rows' `message.model` lacks (`claude-sonnet-5-5[1m]` vs
 * `claude-sonnet-5-5`); newer CLIs also state the bare id as `canonicalModel`.
 * @param {Object} sdkMessage - SDK stream message
 * @param {string|null} mainModel - `message.model` of the turn's main-thread assistant rows
 * @returns {number|null} The reported window, or null when there is none
 */
export function readReportedContextWindow(sdkMessage: AnyRecord, mainModel: string | null): number | null {
  const modelUsage = sdkMessage?.type === 'result' ? sdkMessage.modelUsage : null;
  if (!modelUsage || typeof modelUsage !== 'object') {
    return null;
  }

  const reported = Object.entries(modelUsage as Record<string, AnyRecord>).filter(
    ([, modelData]) => modelData && typeof modelData === 'object' && readNumber(modelData.contextWindow) > 0
  );
  const exactMatch = reported.find(([modelKey]) => modelKey === mainModel);
  const variantMatch = reported.find(([modelKey, modelData]) => (
    Boolean(mainModel)
    && (modelData.canonicalModel === mainModel || modelKey.replace(/\[[^\]]*\]$/, '') === mainModel)
  ));
  // A turn that billed a single model was served by it, whatever it is called.
  const entry = exactMatch ?? variantMatch ?? (reported.length === 1 ? reported[0] : null);
  return entry ? readNumber(entry[1].contextWindow) : null;
}

/**
 * Builds a context-window budget from an Anthropic-shaped usage payload.
 *
 * `input_tokens + cache_read + cache_creation` is one request's whole prompt,
 * which is exactly what the context window holds at that moment.
 * @param {Object} messageUsage - Anthropic usage payload
 * @param {ContextLimit|null} [limit] - Where the session's context fills up, when known
 * @returns {TokenBudget} Token budget object
 */
function buildTokenBudget(messageUsage: AnyRecord, limit?: ContextLimit | null): TokenBudget {
  const directInputTokens = readNumber(messageUsage.input_tokens ?? messageUsage.inputTokens);
  const cacheCreationTokens = readNumber(messageUsage.cache_creation_input_tokens ?? messageUsage.cacheCreationInputTokens ?? messageUsage.cacheCreationTokens);
  const cacheReadTokens = readNumber(messageUsage.cache_read_input_tokens ?? messageUsage.cacheReadInputTokens ?? messageUsage.cacheReadTokens);
  const cacheTokens = cacheCreationTokens + cacheReadTokens;
  const inputTokens = directInputTokens + cacheTokens;
  const outputTokens = readNumber(messageUsage.output_tokens ?? messageUsage.outputTokens);

  return {
    used: inputTokens + outputTokens,
    ...limitReadings(limit),
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    cacheTokens,
    breakdown: {
      input: inputTokens,
      output: outputTokens,
    },
  };
}

/**
 * Extracts the session's context-window usage from an SDK stream message.
 *
 * Only assistant messages describe the context window: each one reports the
 * prompt its own request carried. The turn-ending `result` is deliberately not
 * a source here — see `extractCumulativeTokenBudget`.
 * @param {Object} sdkMessage - SDK stream message
 * @param {ContextLimit|null} [limit] - Where the session's context fills up, when known
 * @returns {TokenBudget|null} Token budget object or null
 */
export function extractTokenBudget(sdkMessage: unknown, limit?: ContextLimit | null): TokenBudget | null {
  if (!sdkMessage || typeof sdkMessage !== 'object') {
    return null;
  }

  // Subagent traffic (parent_tool_use_id set) reports the subagent's own
  // context window, not this session's — surfacing it makes the counter drop
  // to the subagent's number and bounce back on the next main-thread event.
  const message = sdkMessage as AnyRecord;
  if (message.parent_tool_use_id) {
    return null;
  }

  // Only assistant messages carry Anthropic-shaped usage. System
  // task_progress/task_notification events have a top-level `usage` too, but
  // shaped {total_tokens, tool_uses, duration_ms} — reading Anthropic keys
  // off it yields an all-zero budget that flashes "0" in the composer.
  if (message.type !== 'assistant') {
    return null;
  }

  const messageUsage = message.message?.usage;
  if (!messageUsage || typeof messageUsage !== 'object') {
    return null;
  }

  return buildTokenBudget(messageUsage, limit);
}

/**
 * Last-resort budget read from a turn's `result` message.
 *
 * `result.usage` and `result.modelUsage` are the turn's *bill*: every request
 * the turn made, summed, including each subagent's. A turn that made four
 * requests therefore reports roughly four times the context the conversation
 * actually holds, so publishing it made the counter leap at the end of a turn
 * and fall back on the next assistant message — worst with subagents running,
 * whose requests inflate the sum without ever entering this session's context.
 *
 * It is still the only usage an SDK build that reports none per assistant
 * message ever emits, so it stays available for the caller to use when a turn
 * produced no assistant budget at all.
 * @param {Object} sdkMessage - SDK stream message
 * @param {ContextLimit|null} [limit] - Where the session's context fills up, when known
 * @returns {TokenBudget|null} Token budget object or null
 */
export function extractCumulativeTokenBudget(rawMessage: unknown, limit?: ContextLimit | null): TokenBudget | null {
  const sdkMessage = rawMessage as AnyRecord | null;
  if (!sdkMessage || typeof sdkMessage !== 'object' || sdkMessage.type !== 'result') {
    return null;
  }

  if (sdkMessage.usage && typeof sdkMessage.usage === 'object') {
    return buildTokenBudget(sdkMessage.usage, limit);
  }

  if (!sdkMessage.modelUsage || typeof sdkMessage.modelUsage !== 'object') {
    return null;
  }

  // Fallback for older SDK messages with only modelUsage
  const modelKey = Object.keys(sdkMessage.modelUsage)[0];
  const modelData = sdkMessage.modelUsage[modelKey];

  if (!modelData || typeof modelData !== 'object') {
    return null;
  }

  const inputTokens = readNumber(modelData.cumulativeInputTokens ?? modelData.inputTokens);
  const outputTokens = readNumber(modelData.cumulativeOutputTokens ?? modelData.outputTokens);
  const totalUsed = inputTokens + outputTokens;

  return {
    used: totalUsed,
    ...limitReadings(limit),
    inputTokens,
    outputTokens,
    breakdown: {
      input: inputTokens,
      output: outputTokens,
    },
  };
}

