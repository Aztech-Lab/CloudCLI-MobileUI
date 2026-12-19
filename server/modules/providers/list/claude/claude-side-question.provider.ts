import { sdkCreateQuery, type CreateClaudeQuery } from '@/modules/providers/list/claude/claude-query-control.js';
import { resolveClaudeCodeExecutablePath } from '@/shared/claude-cli-path.js';
import { errorMessage, SIDE_QUESTION_ANSWER_SEPARATOR } from '@/shared/utils.js';
import type {
  AnyRecord,
  BackgroundTaskSummary,
  ProviderRuntimeContext,
  SideQuestionOutcome,
  SideQuestionRequest,
  SideQuestionSink,
} from '@/shared/types.js';

/**
 * Asks a question on the side of a Claude session, on a read-only fork of
 * its native process.
 *
 * The streaming machinery below runs that forked query with a read-only tool
 * set, works around the three traps documented inline, and turns the SDK's
 * stream into one `SideQuestionOutcome`.
 */

// The CLI/SDK tools a side question is allowed to use: look, never touch.
const SIDE_QUESTION_TOOLS = ['Read', 'Grep', 'Glob'];

// A short instruction appended to the `claude_code` preset so the fork knows
// it is answering a side question, not continuing the conversation.
const SIDE_QUESTION_SYSTEM_PROMPT_APPEND =
  'This is a side question asked apart from the ongoing conversation, on a read-only '
  + 'copy of it. Do not use any tool that changes anything. Answer briefly, in the '
  + 'language the question was asked in.';

/**
 * The live-tasks note placed above the question in the fork's prompt.
 *
 * Trap 3: the live task list has to be told to the fork in the prompt itself
 * — the system prompt's own note about them got lost to the fork's own
 * notices in 2 of 3 answers measured on 2026-10-26 — and it has to say
 * plainly that any notice of these tasks stopping is an artifact of the fork
 * reporting them as such on resume (trap 1), not a real event.
 */
function buildLiveTasksNote(liveTasks: BackgroundTaskSummary[], now: () => number): string {
  if (liveTasks.length === 0) {
    return 'No background tasks are running; any shown as running has ended.';
  }
  const nowMs = now();
  const lines = liveTasks.map((task) => {
    const label = task.description.trim() || task.taskType;
    const seconds = Math.max(0, Math.round((nowMs - task.startedAt) / 1000));
    return `- ${label} (still running, ${seconds}s)`;
  });
  return [
    'The session has these background tasks still running on its own turn:',
    ...lines,
    'Any notice that one of these has stopped is an artifact of this read-only fork, not real.',
  ].join('\n');
}

function buildForkPromptText(question: string, liveTasks: BackgroundTaskSummary[], now: () => number): string {
  return `${buildLiveTasksNote(liveTasks, now)}\n\n${question}`;
}

type ForkExtraOptions = {
  resume?: string;
  forkSession?: true;
  model?: string;
};

/**
 * Folds the fork's stream into the answer, message by message, and says when
 * a message settles the side question.
 */
class SideAnswerReader {
  answer = '';
  private hasText = false;
  // Trap 1: a resumed fork reports the session's background tasks as
  // stopped and closes that with an empty `result` before any real turn
  // runs. Nothing before the first top-level `assistant` message counts.
  private sawTopLevelAssistant = false;

  private readonly readers = new Map<unknown, (message: AnyRecord) => SideQuestionOutcome | undefined>([
    ['stream_event', (message) => this.readDelta(message)],
    ['assistant', (message) => this.readAssistant(message)],
    ['result', (message) => this.readResult(message)],
  ]);

  /** How each result subtype settles; any other subtype ends with an error. */
  private readonly settlers = new Map<unknown, (resultText: string) => SideQuestionOutcome>([
    ['success', (resultText) => {
      if (this.hasText) {
        return { status: 'done', answer: this.answer };
      }
      if (resultText.length > 0) {
        this.sink.delta(resultText);
        return { status: 'done', answer: resultText };
      }
      return { status: 'error', error: 'Claude returned no answer.', answer: '' };
    }],
    // The turn cap cut it short; what it said so far is the answer.
    ['error_max_turns', () => (this.hasText
      ? { status: 'done', answer: this.answer }
      : { status: 'error', error: 'Claude reached its turn limit before answering.', answer: '' })],
  ]);

  constructor(private readonly sink: SideQuestionSink) {}

  /** The outcome this message settles, or undefined while the answer is still coming. */
  read(message: AnyRecord): SideQuestionOutcome | undefined {
    return this.readers.get(message.type)?.(message);
  }

  private append(text: string): void {
    this.sink.delta(text);
    this.answer += text;
  }

  private readDelta(message: AnyRecord): undefined {
    const delta = message.parent_tool_use_id ? undefined : message.event;
    const text = delta?.type === 'content_block_delta' && delta.delta?.type === 'text_delta'
      ? String(delta.delta.text ?? '')
      : '';
    if (text.length > 0) {
      this.append(text);
      this.hasText = true;
    }
    return undefined;
  }

  private readAssistant(message: AnyRecord): undefined {
    if (message.parent_tool_use_id) {
      return undefined;
    }
    this.sawTopLevelAssistant = true;
    const content = message.message?.content;
    const hasToolUse = Array.isArray(content)
      && content.some((block: AnyRecord) => block?.type === 'tool_use');
    // The seam is not text: it only separates text already delivered,
    // never opens the answer.
    if (hasToolUse && this.hasText) {
      this.append(SIDE_QUESTION_ANSWER_SEPARATOR);
    }
    return undefined;
  }

  private readResult(message: AnyRecord): SideQuestionOutcome | undefined {
    if (!this.sawTopLevelAssistant) {
      return undefined;
    }
    const subtype = message.subtype;
    const resultText = typeof message.result === 'string' ? message.result : '';
    return this.settlers.get(subtype)?.(resultText)
      ?? { status: 'error', error: `Claude ended the side question (${subtype}).`, answer: this.answer };
  }
}

/**
 * Runs one read-only, forked Claude query to completion and turns its
 * stream into a `SideQuestionOutcome`. Never rejects: every failure, thrown
 * or reported, comes back as an `error` outcome.
 */
async function runSideQuestionQuery(
  request: SideQuestionRequest,
  sink: SideQuestionSink,
  promptText: string,
  extraOptions: ForkExtraOptions,
  createQueryFn: CreateClaudeQuery,
): Promise<SideQuestionOutcome> {
  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  if (request.signal.aborted) {
    abortController.abort();
  } else {
    request.signal.addEventListener('abort', onAbort);
  }

  // Trap 2: a string prompt lets the SDK close stdin the moment the early
  // (or real) result arrives. An async iterable that stays open until we
  // release it keeps the process alive for the real answer.
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const promptStream = (async function* () {
    yield { type: 'user', message: { role: 'user', content: promptText }, parent_tool_use_id: null };
    await held;
  })();

  const options: AnyRecord = {
    ...extraOptions,
    persistSession: false,
    tools: SIDE_QUESTION_TOOLS,
    allowedTools: SIDE_QUESTION_TOOLS,
    permissionMode: 'dontAsk',
    // settingSources: [] only disables settings files. strictMcpConfig is the
    // option that actually ignores project .mcp.json, user settings and
    // plugin MCP config, so the fork cannot start the user's MCP servers
    // (SDK 0.3.165, checked in node_modules/@anthropic-ai/claude-agent-sdk).
    settingSources: [],
    strictMcpConfig: true,
    maxTurns: 4,
    includePartialMessages: true,
    cwd: request.projectPath ?? undefined,
    abortController,
    pathToClaudeCodeExecutable: resolveClaudeCodeExecutablePath(process.env.CLAUDE_CLI_PATH),
    systemPrompt: { type: 'preset', preset: 'claude_code', append: SIDE_QUESTION_SYSTEM_PROMPT_APPEND },
  };

  const finish = (outcome: SideQuestionOutcome): SideQuestionOutcome => {
    request.signal.removeEventListener('abort', onAbort);
    release();
    return outcome;
  };

  const reader = new SideAnswerReader(sink);

  let queryInstance: AsyncIterable<AnyRecord>;
  try {
    queryInstance = createQueryFn({ prompt: promptStream, options }) as AsyncIterable<AnyRecord>;
  } catch (error) {
    return finish({ status: 'error', error: errorMessage(error), answer: reader.answer });
  }

  try {
    for await (const message of queryInstance) {
      const outcome = reader.read(message);
      if (outcome) {
        return finish(outcome);
      }
    }
    return finish({ status: 'error', error: 'The side question ended with no answer.', answer: reader.answer });
  } catch (error) {
    return finish({ status: 'error', error: errorMessage(error), answer: reader.answer });
  }
}

/**
 * Answers a side question on a read-only fork of the session's native
 * Claude process (`resume` + `forkSession: true`). See the module doc for
 * the shared streaming rules and the three traps this works around.
 */
export async function askClaudeSideQuestion(
  request: SideQuestionRequest,
  sink: SideQuestionSink,
  deps: {
    createQuery?: ProviderRuntimeContext['createQuery'];
    liveTasks: BackgroundTaskSummary[];
    now?: () => number;
  },
): Promise<SideQuestionOutcome> {
  const createQueryFn = deps.createQuery ?? sdkCreateQuery;
  const now = deps.now ?? Date.now;
  const promptText = buildForkPromptText(request.question, deps.liveTasks, now);

  return runSideQuestionQuery(request, sink, promptText, {
    resume: request.providerSessionId ?? undefined,
    forkSession: true,
    // Keeps the fork on the session's prompt cache; left unset lets the SDK
    // pick its own default instead of sending another provider's model id.
    model: request.model || undefined,
  }, createQueryFn);
}
