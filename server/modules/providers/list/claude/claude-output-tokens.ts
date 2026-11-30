import type { AnyRecord } from '@/shared/types.js';

/**
 * [local] Live output-token counts read off a Claude CLI's stream: the
 * current turn's, for the activity tab ("ANALYZING… 10s · ↓ 1.4k"), and each
 * running subagent's, for its card and its row in the background-tasks strip.
 * See docs/fork/LIVE_TOKENS.md.
 *
 * What the stream offers (SDK 0.3.x, measured):
 *  - An assistant message carries the usage of its request as it stood at
 *    `message_start`: a handful of output tokens, never the final count. The
 *    CLI writes the real figure into its transcript afterwards.
 *  - With `includePartialMessages`, each main-thread request ends with a
 *    `message_delta` stream event whose `usage.output_tokens` is the exact
 *    count of that request, and its content streams in as deltas before it.
 *  - Subagents get no stream events; their assistant messages arrive one per
 *    content block, with the same start-of-request usage.
 *
 * So a main-thread request counts its streamed characters while it runs and
 * snaps to the exact figure when its `message_delta` arrives; the turn is the
 * sum of its requests (a tool loop makes several). A subagent's count is its
 * blocks' characters; the exact figure comes from its transcript once it has
 * finished (the history reader).
 */

/** What the client is told: the turn's count (null until it has one) and each running agent's, by the tool call that launched it. */
export type LiveTokensSnapshot = {
  turnOutputTokens: number | null;
  agentOutputTokens: Record<string, number>;
};

/** At most one frame per this many milliseconds. */
export const LIVE_TOKENS_INTERVAL_MS = 500;

/** The usual characters-per-token rule; the CLI's own live count uses it too. */
const CHARS_PER_TOKEN = 4;

const estimateTokens = (chars: number): number => Math.round(chars / CHARS_PER_TOKEN);

/** A token count off the SDK stream: a non-negative whole number, or 0. */
function readCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** The text a streamed content delta adds, by delta type; other deltas (signatures, citations) add none. */
const DELTA_TEXT: Record<string, (delta: AnyRecord) => unknown> = {
  text_delta: (delta) => delta.text,
  thinking_delta: (delta) => delta.thinking,
  input_json_delta: (delta) => delta.partial_json,
};

/** The text a finished content block holds, by block type. */
const BLOCK_TEXT: Record<string, (block: AnyRecord) => unknown> = {
  text: (block) => block.text,
  thinking: (block) => block.thinking,
  tool_use: (block) => JSON.stringify(block.input ?? {}),
};

const textLength = (text: unknown): number => (typeof text === 'string' ? text.length : 0);

/** One main-thread API request: estimated while it streams, exact once its `message_delta` reports. */
class RequestCount {
  private chars = 0;
  private estimatedThinking = 0;

  addChars(count: number): void {
    this.chars += count;
  }

  addThinkingTokens(count: number): void {
    this.estimatedThinking += count;
  }

  get tokens(): number {
    return estimateTokens(this.chars) + this.estimatedThinking;
  }
}

/** The current turn: the exact counts of the requests that finished, plus the one streaming now. */
class TurnCount {
  private settled = 0;
  private current = new RequestCount();

  /** A request started; whatever an unfinished one had streamed is dropped with it. */
  startRequest(): void {
    this.current = new RequestCount();
  }

  finishRequest(outputTokens: number): void {
    this.settled += outputTokens;
    this.current = new RequestCount();
  }

  get request(): RequestCount {
    return this.current;
  }

  /** Null until the turn has produced a token, so the tab shows nothing rather than "0". */
  get tokens(): number | null {
    const total = this.settled + this.current.tokens;
    return total > 0 ? total : null;
  }
}

/** The handlers for each main-thread stream event type; the rest change nothing. */
const STREAM_EVENT_EFFECTS: Record<string, (turn: TurnCount, event: AnyRecord) => void> = {
  message_start: (turn) => turn.startRequest(),
  content_block_delta: (turn, event) => {
    const readText = DELTA_TEXT[String(event.delta?.type)];
    if (readText) {
      turn.request.addChars(textLength(readText(event.delta)));
    }
  },
  message_delta: (turn, event) => turn.finishRequest(readCount(event.usage?.output_tokens)),
};

type Timers = {
  now: () => number;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

const SYSTEM_TIMERS: Timers = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Sends at most once per interval: at once when the last send is an interval
 * old, otherwise once at the end of the interval, however many requests came
 * in between. `send` says whether it sent anything; one that had nothing new
 * to say does not hold the next one back.
 */
class Throttle {
  private lastSentAt = Number.NEGATIVE_INFINITY;
  private pending: unknown = null;

  constructor(private readonly intervalMs: number, private readonly send: () => boolean, private readonly timers: Timers) {}

  request(): void {
    if (this.pending !== null) {
      return;
    }
    const wait = this.lastSentAt + this.intervalMs - this.timers.now();
    if (wait <= 0) {
      this.fire();
      return;
    }
    this.pending = this.timers.setTimeout(() => this.fire(), wait);
  }

  cancel(): void {
    if (this.pending !== null) {
      this.timers.clearTimeout(this.pending);
      this.pending = null;
    }
  }

  private fire(): void {
    this.pending = null;
    if (this.send()) {
      this.lastSentAt = this.timers.now();
    }
  }
}

const sameSnapshot = (left: LiveTokensSnapshot, right: LiveTokensSnapshot): boolean => {
  const leftAgents = Object.entries(left.agentOutputTokens);
  return left.turnOutputTokens === right.turnOutputTokens
    && leftAgents.length === Object.keys(right.agentOutputTokens).length
    && leftAgents.every(([toolUseId, tokens]) => right.agentOutputTokens[toolUseId] === tokens);
};

/**
 * Counts one CLI process's output tokens and publishes them, throttled, as
 * full snapshots: a frame that is lost or replayed out of turn is corrected
 * by the next one. The held process feeds it every stream message and tells
 * it where turns begin and end.
 */
export class OutputTokenMeter {
  private turn = new TurnCount();
  private readonly agentChars = new Map<string, number>();
  private published: LiveTokensSnapshot = { turnOutputTokens: null, agentOutputTokens: {} };
  private readonly throttle: Throttle;

  constructor(
    private readonly publish: (snapshot: LiveTokensSnapshot) => void,
    intervalMs: number = LIVE_TOKENS_INTERVAL_MS,
    timers: Timers = SYSTEM_TIMERS,
  ) {
    this.throttle = new Throttle(intervalMs, () => this.publishIfChanged(), timers);
  }

  /** A turn began or ended: its count starts again from nothing. */
  resetTurn(): void {
    this.turn = new TurnCount();
    this.throttle.request();
  }

  /** Reads one SDK stream message. */
  observe(message: AnyRecord): void {
    if (this.apply(message)) {
      this.throttle.request();
    }
  }

  /** No frame may follow: the process is gone. */
  dispose(): void {
    this.throttle.cancel();
  }

  snapshot(): LiveTokensSnapshot {
    return {
      turnOutputTokens: this.turn.tokens,
      agentOutputTokens: Object.fromEntries(
        [...this.agentChars].map(([toolUseId, chars]) => [toolUseId, estimateTokens(chars)]),
      ),
    };
  }

  /** Applies a message to the counts; true when it may have changed them. */
  private apply(message: AnyRecord): boolean {
    const agentId = typeof message.parent_tool_use_id === 'string' && message.parent_tool_use_id
      ? message.parent_tool_use_id
      : null;

    if (message.type === 'stream_event' && !agentId) {
      const effect = STREAM_EVENT_EFFECTS[String(message.event?.type)];
      effect?.(this.turn, message.event ?? {});
      return Boolean(effect);
    }
    // The CLI's estimate of thinking it does not stream as text (redacted thinking).
    if (message.type === 'system' && message.subtype === 'thinking_tokens') {
      this.turn.request.addThinkingTokens(readCount(message.estimated_tokens_delta));
      return true;
    }
    if (message.type === 'assistant' && agentId && Array.isArray(message.message?.content)) {
      const chars = (message.message.content as AnyRecord[])
        .map((block) => textLength(BLOCK_TEXT[String(block?.type)]?.(block)))
        .reduce((sum, length) => sum + length, 0);
      this.agentChars.set(agentId, (this.agentChars.get(agentId) ?? 0) + chars);
      return true;
    }
    // An agent that has ended is no longer counted here; the client keeps its
    // last count until the transcript's exact one replaces it.
    if (message.type === 'system' && message.subtype === 'task_notification' && typeof message.tool_use_id === 'string') {
      return this.agentChars.delete(message.tool_use_id);
    }
    return false;
  }

  private publishIfChanged(): boolean {
    const next = this.snapshot();
    if (sameSnapshot(this.published, next)) {
      return false;
    }
    this.published = next;
    this.publish(next);
    return true;
  }
}
