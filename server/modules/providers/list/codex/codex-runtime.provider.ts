/**
 * OpenAI Codex SDK Integration
 * =============================
 *
 * This module provides integration with the OpenAI Codex SDK for non-interactive
 * chat sessions. It mirrors the Claude runtime adapter for consistency.
 *
 * ## Usage
 *
 * - codexRuntime.run(command, options, writer, context) - Execute a streamed prompt
 * - codexRuntime.abort(sessionId) - Cancel an active session
 */

import { Codex } from '@openai/codex-sdk';
import type { ModelReasoningEffort, Thread, ThreadOptions } from '@openai/codex-sdk';

import {
  appendFilesInputTag,
  buildCodexInputItems,
  normalizeImageDescriptors,
  createCompleteMessage,
  createNormalizedMessage,
} from '@/shared/index.js';
import { notifyRunFailed, notifyRunStopped } from '@/modules/notifications/index.js';
import type { AnyRecord, ProviderRuntimeContext, ProviderRuntimeWriter } from '@/shared/index.js';
// Not re-exported through the `@/shared/index.js` barrel yet (same seam the
// Claude side-question provider already uses), so imported directly.
import type { SideQuestionOutcome, SideQuestionRequest, SideQuestionSink } from '@/shared/types.js';

import { codexAppServer } from './codex-app-server.client.js';
import {
  CodexAppServerFallbackError,
  codexAppServerRuntime,
  resolveCodexRuntimeMode,
} from './codex-app-server.runtime.js';
import { createCodexProcessEnv, resolveCodexCli } from './codex-cli.js';
import {
  CODEX_IMAGE_ONLY_PROMPT,
  createCodexActiveWriterErrorMessage,
  extractCodexTokenBudget,
  isCodexThreadActiveWriterError,
  mapPermissionModeToCodexOptions,
  sendMessage,
} from './codex-runtime.shared.js';
import { resolveRunnableWorkspaceRoots } from './codex-workspace-roots.js';

export {
  CODEX_THREAD_ACTIVE_WRITER_ERROR_CODE,
  CODEX_THREAD_ACTIVE_WRITER_MESSAGE,
  isCodexThreadActiveWriterError,
  mapPermissionModeToCodexOptions,
} from './codex-runtime.shared.js';

type ActiveCodexSession = {
  thread: Thread;
  codex: Codex;
  status: 'running' | 'aborted' | 'completed';
  abortController: AbortController;
  startedAt: string;
};

const activeCodexSessions = new Map<string, ActiveCodexSession>();


/**
 * Item types whose in-flight updates are worth showing. These are the ones a
 * user waits on — a shell command's output, an MCP call, and the running plan.
 */
const PROGRESSIVE_CODEX_ITEM_TYPES = new Set(['command_execution', 'mcp_tool_call', 'todo_list']);


/** The fields each SDK item type carries into its WebSocket event; any other item is passed through whole. */
const CODEX_ITEM_FIELDS = new Map<string, (item: AnyRecord) => AnyRecord>([
  ['agent_message', (item) => ({ message: { role: 'assistant', content: item.text } })],
  ['reasoning', (item) => ({ message: { role: 'assistant', content: item.text, isReasoning: true } })],
  ['command_execution', (item) => ({
    command: item.command,
    output: item.aggregated_output,
    exitCode: item.exit_code,
    status: item.status,
  })],
  ['file_change', (item) => ({ changes: item.changes, status: item.status })],
  ['mcp_tool_call', (item) => ({
    server: item.server,
    tool: item.tool,
    arguments: item.arguments,
    result: item.result,
    error: item.error,
    status: item.status,
  })],
  ['web_search', (item) => ({ query: item.query })],
  ['todo_list', (item) => ({ items: item.items })],
  ['error', (item) => ({ message: { role: 'error', content: item.message } })],
]);

function transformCodexItemEvent(event: AnyRecord): AnyRecord {
  const item = event.item;
  if (!item) {
    return { type: event.type, item: null };
  }
  // `itemId` is the SDK's stable per-item id. Carrying it through means an
  // in-progress row and its later completion normalize to the same message
  // id, so the client updates one transcript entry instead of appending a
  // new one for every progress tick.
  const fields = CODEX_ITEM_FIELDS.get(item.type)?.(item) ?? { item };
  return { type: 'item', itemType: item.type, itemId: item.id, ...fields };
}

/** SDK events by type, in the WebSocket message format; any other event is wrapped as `data`. */
const CODEX_EVENT_TRANSFORMS = new Map<string, (event: AnyRecord) => AnyRecord>([
  ['item.started', transformCodexItemEvent],
  ['item.updated', transformCodexItemEvent],
  ['item.completed', transformCodexItemEvent],
  ['turn.started', () => ({ type: 'turn_started' })],
  ['turn.completed', (event) => ({ type: 'turn_complete', usage: event.usage })],
  ['turn.failed', (event) => ({ type: 'turn_failed', error: event.error })],
  ['thread.started', (event) => ({ type: 'thread_started', threadId: event.thread_id || event.id })],
  ['error', (event) => ({ type: 'error', message: event.message })],
]);

function transformCodexEvent(event: AnyRecord): AnyRecord {
  return CODEX_EVENT_TRANSFORMS.get(event.type)?.(event) ?? { type: event.type, data: event };
}



/**
 * Execute a Codex query with streaming
 * @param {string} command - The prompt to send
 * @param {object} options - Options including cwd, sessionId, model, permissionMode
 * @param {WebSocket|object} ws - WebSocket connection or response writer
 */
async function queryCodex(
  command: string,
  options: AnyRecord = {},
  ws: ProviderRuntimeWriter,
  context: ProviderRuntimeContext,
) {
  const {
    sessionId,
    sessionSummary,
    cwd,
    projectPath,
    model,
    effort,
    images,
    files,
    permissionMode = 'default'
  } = options;

  // Callers pass the stable app session id; the SDK resumes threads with the
  // provider-native id recorded on the session row.
  const providerSessionId = context.resolveProviderSessionId(sessionId);

  const resolvedModel = await context.resolveResumeModel(sessionId, model);

  const workingDirectory = cwd || projectPath || process.cwd();
  // [local] A conversation from a multi-root Codex project keeps write access
  // to its other roots (`--add-dir`), as it has in the user's own Codex app.
  const additionalDirectories = await resolveRunnableWorkspaceRoots(
    context.getSessionWorkspaceRoots?.(sessionId) ?? [],
    workingDirectory,
  );
  const { sandboxMode, approvalPolicy, config: codexConfig } = mapPermissionModeToCodexOptions(permissionMode);
  const resolvedEffort = await resolveCodexEffort(context, resolvedModel, effort);

  const run = new CodexExecRun(ws, context, sessionId, sessionSummary, providerSessionId);
  try {
    // The SDK finds the bundled CLI by itself; the user's own Codex is handed
    // over with the PATH helpers the SDK would otherwise add for the bundle.
    // The permission mode's `--config` overrides apply to either install.
    const cli = resolveCodexCli();
    const codex = new Codex({
      ...(codexConfig ? { config: codexConfig } : {}),
      ...(cli?.source === 'user' ? { codexPathOverride: cli.executablePath, env: createCodexProcessEnv(cli) } : {}),
    });

    const threadOptions: ThreadOptions = {
      workingDirectory,
      skipGitRepoCheck: true,
      sandboxMode,
      approvalPolicy,
      model: resolvedModel,
      modelReasoningEffort: resolvedEffort,
      ...(additionalDirectories.length > 0 ? { additionalDirectories } : {}),
    };
    const thread = providerSessionId
      ? codex.resumeThread(providerSessionId, threadOptions)
      : codex.startThread(threadOptions);
    run.start(codex, thread);

    const streamedTurn = await thread.runStreamed(buildExecTurnInput(command, files, images, workingDirectory), {
      signal: run.abortController.signal
    });
    for await (const event of streamedTurn.events) {
      run.captureThread(event);
      if (run.isAborted()) {
        break;
      }
      run.forward(event);
    }
    run.finish();
  } catch (error) {
    await run.fail(error);
  } finally {
    run.settle();
  }
}

/**
 * Execute with streaming. Turns with image attachments send structured input
 * items so Codex reads the images from their local asset paths.
 */
function buildExecTurnInput(command: string, files: unknown, images: unknown, workingDirectory: string) {
  const promptWithFiles = appendFilesInputTag(command, files);
  const normalizedImages = normalizeImageDescriptors(images);
  if (normalizedImages.length === 0) {
    return promptWithFiles;
  }
  return buildCodexInputItems(promptWithFiles.trim() ? promptWithFiles : CODEX_IMAGE_ONLY_PROMPT, normalizedImages, workingDirectory);
}

/** The effort the selected model offers, or undefined for its default. */
async function resolveCodexEffort(
  context: ProviderRuntimeContext,
  resolvedModel: string | undefined,
  effort: unknown,
): Promise<ModelReasoningEffort | undefined> {
  const catalog = await context.getProviderModels();
  const selectedModel = catalog.OPTIONS.find((option) => option.value === resolvedModel) || null;
  const allowedEfforts = selectedModel?.effort?.values?.map((value) => value.value) || [];
  return typeof effort === 'string' && effort !== 'default' && allowedEfforts.includes(effort)
    ? effort as ModelReasoningEffort
    : undefined;
}

/** One `codex exec` run of queryCodex, from its thread's start to its terminal `complete`. */
class CodexExecRun {
  readonly abortController = new AbortController();
  // Provider-native thread id (starts as the resume id, or is captured from
  // the stream for brand-new sessions).
  private capturedSessionId: string | null;
  private codex!: Codex;
  private thread!: Thread;
  private terminalFailure: { message: string } | null = null;
  // Codex surfaces API failures as streamed error items/turn.failed events, and
  // then the SDK also throws "Codex Exec exited with code N: <stderr>" once the
  // process dies. Showing both means the rendered error is followed by a raw
  // stderr dump of unrelated CLI log lines, so the thrown wrapper is dropped
  // when the stream already reported the failure.
  private errorSurfaced = false;

  constructor(
    private readonly ws: ProviderRuntimeWriter,
    private readonly context: ProviderRuntimeContext,
    // As the run's options carry them (untyped).
    private readonly sessionId: AnyRecord[string],
    private readonly sessionSummary: AnyRecord[string],
    private readonly providerSessionId: string | null,
  ) {
    this.capturedSessionId = providerSessionId;
  }

  // Session-map key: the app session id when the caller supplied one, else
  // the provider-native thread id once captured (legacy/direct API callers).
  // Notifications are app-facing, so they carry this id too.
  private get sessionKey(): string | null {
    return this.sessionId || this.capturedSessionId || null;
  }

  private get rowSessionId(): string | null {
    return this.capturedSessionId || this.sessionId || null;
  }

  // The notification service is untyped JS; its fields are passed as the run's options carry them.
  private get notification(): { userId: string | number | null; provider: string; sessionId: AnyRecord[string]; sessionName: AnyRecord[string] } {
    return {
      userId: this.ws?.userId || null,
      provider: 'codex',
      sessionId: this.sessionKey,
      sessionName: this.sessionSummary,
    };
  }

  start(codex: Codex, thread: Thread): void {
    this.codex = codex;
    this.thread = thread;
    this.register();
  }

  private register(): void {
    const key = this.sessionKey;
    if (!key) {
      return;
    }
    activeCodexSessions.set(key, {
      thread: this.thread,
      codex: this.codex,
      status: 'running',
      abortController: this.abortController,
      startedAt: new Date().toISOString()
    });
  }

  /**
   * Captures the thread id lazily from the stream (Codex emits it
   * asynchronously). Only a brand-new session gets that far, since a resumed
   * one starts with its id, so the session is announced as created.
   */
  captureThread(event: AnyRecord): void {
    const discoveredSessionId = event.type === 'thread.started' ? event.thread_id || null : null;
    if (!discoveredSessionId || this.capturedSessionId) {
      return;
    }
    this.capturedSessionId = discoveredSessionId;
    this.register();
    this.ws.setSessionId?.(discoveredSessionId);
    sendMessage(this.ws, createNormalizedMessage({ kind: 'session_created', newSessionId: discoveredSessionId, sessionId: discoveredSessionId, provider: 'codex' }));
  }

  /** A user abort ends the run on one of two paths (the loop breaks, or the SDK throws its AbortError). */
  isAborted(): boolean {
    return this.abortController.signal.aborted || this.sessionStatus() === 'aborted';
  }

  private sessionStatus(): ActiveCodexSession['status'] | undefined {
    return activeCodexSessions.get(this.sessionKey || '')?.status;
  }

  forward(event: AnyRecord): void {
    // Progress events used to be dropped, so a long shell command or a
    // growing plan showed nothing until it finished. They are forwarded now;
    // every item carries a stable id, so the client replaces the row it
    // already has rather than stacking a new one per tick. Text items are
    // still skipped mid-flight because assistant prose arrives through the
    // separate streaming path.
    if (
      (event.type === 'item.started' || event.type === 'item.updated')
      && !PROGRESSIVE_CODEX_ITEM_TYPES.has(event.item?.type)
    ) {
      return;
    }
    const transformed = transformCodexEvent(event);
    if (this.surfaceStreamError(transformed)) {
      return;
    }
    for (const msg of this.context.normalizeMessage(transformed, this.rowSessionId)) {
      sendMessage(this.ws, msg);
    }
    this.noteTurnEnd(event);
  }

  /** Notes a streamed error; true when it was shown as the one writer-conflict row instead. */
  private surfaceStreamError(transformed: AnyRecord): boolean {
    if (transformed.type !== 'error' && transformed.itemType !== 'error') {
      return false;
    }
    this.errorSurfaced = true;
    // [local] A thread held open elsewhere gets one clear row instead of
    // the raw protocol error.
    const errorText = transformed.type === 'error' ? transformed.message : transformed.message?.content;
    if (!isCodexThreadActiveWriterError(errorText)) {
      return false;
    }
    sendMessage(this.ws, createCodexActiveWriterErrorMessage(this.rowSessionId));
    return true;
  }

  private noteTurnEnd(event: AnyRecord): void {
    if (event.type === 'turn.failed' && !this.terminalFailure) {
      this.terminalFailure = event.error || new Error('Turn failed');
      this.errorSurfaced = true;
      notifyRunFailed({ ...this.notification, error: this.terminalFailure });
    }
    // Token usage, normalized to match the Claude format.
    const tokenBudget = event.type === 'turn.completed' ? extractCodexTokenBudget(event) : null;
    if (tokenBudget) {
      sendMessage(this.ws, createNormalizedMessage({ kind: 'status', text: 'token_budget', tokenBudget, sessionId: this.rowSessionId, provider: 'codex' }));
    }
  }

  /**
   * Sends the terminal completion event — skipped for aborted runs, whose
   * terminal `complete` (aborted: true) was already sent by abort-session.
   */
  finish(): void {
    if (this.isAborted()) {
      this.notifyAbortedUnlessFailed();
      return;
    }
    sendMessage(this.ws, createCompleteMessage({
      provider: 'codex',
      sessionId: this.rowSessionId,
      actualSessionId: this.capturedSessionId || this.thread.id || this.sessionId || null,
      exitCode: this.terminalFailure ? 1 : 0,
    }));
    if (!this.terminalFailure) {
      notifyRunStopped({ ...this.notification, stopReason: 'completed' });
    }
  }

  /** Either way a user abort ends the run, it is reported as a cancellation. */
  private notifyAbortedUnlessFailed(): void {
    if (!this.terminalFailure) {
      notifyRunStopped({ ...this.notification, stopReason: 'aborted' });
    }
  }

  async fail(error: unknown): Promise<void> {
    const runError = error instanceof Error ? error : new Error(String(error));
    const wasAborted = this.sessionStatus() === 'aborted'
      || runError.name === 'AbortError'
      || runError.message.toLowerCase().includes('aborted');
    if (wasAborted) {
      // The SDK rethrows the spawn AbortError once the CLI is killed. Only a
      // real user abort counts; an error that merely mentions "aborted" stays
      // silent as before.
      if (this.isAborted()) {
        this.notifyAbortedUnlessFailed();
      }
      return;
    }

    console.error('[Codex] Error:', error);
    if (!this.errorSurfaced) {
      await this.showRunError(runError);
    }
    sendMessage(this.ws, createCompleteMessage({
      provider: 'codex',
      sessionId: this.rowSessionId,
      exitCode: 1,
    }));
    if (!this.terminalFailure) {
      notifyRunFailed({ ...this.notification, error });
    }
  }

  private async showRunError(runError: Error): Promise<void> {
    if (isCodexThreadActiveWriterError(runError.message)) {
      // [local] Not retried and the other writer is left alone: the user
      // decides where the conversation continues.
      sendMessage(this.ws, createCodexActiveWriterErrorMessage(this.rowSessionId));
      return;
    }
    // A CLI that is not set up gets a clearer message than its own error.
    const installed = await this.context.isProviderInstalled();
    const errorContent = !installed
      ? 'Codex CLI is not configured. Please set up authentication first.'
      : runError.message;
    sendMessage(this.ws, createNormalizedMessage({ kind: 'error', content: errorContent, sessionId: this.rowSessionId, provider: 'codex' }));
  }

  /** The run's session entry ends as completed, unless it was aborted. */
  settle(): void {
    const session = activeCodexSessions.get(this.sessionKey || '');
    if (session && session.status !== 'aborted') {
      session.status = 'completed';
    }
  }
}

/**
 * Abort an active Codex session
 * @param {string} sessionId - Session ID to abort
 * @returns {boolean} - Whether abort was successful
 */
function abortCodexSession(sessionId: string) {
  const session = activeCodexSessions.get(sessionId);

  if (!session) {
    return false;
  }

  session.status = 'aborted';
  try {
    session.abortController?.abort();
  } catch (error) {
    console.warn(`[Codex] Failed to abort session ${sessionId}:`, error);
  }

  return true;
}

/**
 * Answers one side question on `request.providerSessionId` through
 * `codexAppServer.askSideQuestion` (an ephemeral, read-only fork — see its
 * doc comment), without touching the parent thread or `activeCodexSessions`.
 *
 * Never throws: a missing provider session (no prior turn to fork from, or a
 * resume id not yet captured) and any rejection from the app-server both
 * resolve as an error outcome, as `SideQuestionRuntime` requires.
 */
async function askCodexSideQuestion(
  request: SideQuestionRequest,
  sink: SideQuestionSink,
  context: ProviderRuntimeContext,
): Promise<SideQuestionOutcome> {
  if (!request.providerSessionId) {
    return { status: 'error', error: 'This Codex session has no provider thread to ask a side question on yet.', answer: '' };
  }

  let answer = '';
  try {
    const cwd = request.projectPath || '';
    // [local] Same roots the conversation runs with (see queryCodex).
    const workspaceRoots = cwd
      ? await resolveRunnableWorkspaceRoots(context.getSessionWorkspaceRoots?.(request.appSessionId) ?? [], cwd)
      : [];
    const text = await codexAppServer.askSideQuestion({
      threadId: request.providerSessionId,
      cwd,
      workspaceRoots,
      model: request.model || '',
      question: request.question,
      signal: request.signal,
    }, (delta) => {
      answer += delta;
      sink.delta(delta);
    });
    return { status: 'done', answer: text };
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error), answer };
  }
}

/**
 * [local] Runs one message on the runtime `CLOUDCLI_CODEX_RUNTIME` selects:
 * `codex exec` through the SDK (default), or the shared app-server
 * (`appserver`). When the app-server cannot take the message before anything
 * was shown, the message runs through exec instead and the reason is logged.
 */
async function runCodex(
  command: string,
  options: AnyRecord,
  ws: ProviderRuntimeWriter,
  context: ProviderRuntimeContext,
) {
  if (resolveCodexRuntimeMode() === 'appserver') {
    try {
      return await codexAppServerRuntime.run(command, options, ws, context);
    } catch (error) {
      if (!(error instanceof CodexAppServerFallbackError)) {
        throw error;
      }
      console.warn(`[Codex] app-server runtime unavailable, running this message with codex exec: ${error.message}`);
    }
  }
  return queryCodex(command, options, ws, context);
}

/** Used by the providers module's CodexProvider to run and abort turns. */
export const codexRuntime = {
  run: runCodex,
  // A turn lives in exactly one of the two runtimes.
  abort: (sessionId: string) => codexAppServerRuntime.abort(sessionId) || abortCodexSession(sessionId),
  // [local] Only a turn on the app-server can take a message while it runs;
  // under exec (or after a fallback to it) this is false and the client
  // sends the message as the next turn.
  steer: (sessionId: string, command: string, options: AnyRecord) => codexAppServerRuntime.steer(sessionId, command, options),
  // [local] Archived or deleted: let go of the thread so the Codex app can take it.
  releaseSession: (sessionId: string) => codexAppServerRuntime.releaseSession(sessionId),
  // [local] Approvals and questions reach the chat only on the app-server
  // runtime (stage 3); exec never opens a prompt, so it has none to list.
  permissions: codexAppServerRuntime.permissions,
  // [local] Stage 4: background terminals and subagents live only on the
  // app-server runtime; under exec there is never any (the list is empty).
  listBackgroundWork: () => codexAppServerRuntime.listBackgroundWork(),
  stopBackgroundTask: (sessionId: string, taskId: string) => codexAppServerRuntime.stopBackgroundTask(sessionId, taskId),
  stopAllBackgroundWork: (sessionId: string) => codexAppServerRuntime.stopAllBackgroundWork(sessionId),
  askSideQuestion: askCodexSideQuestion,
};



// Clean up old completed sessions periodically
const completedSessionCleanupTimer = setInterval(() => {
  const now = Date.now();
  const maxAge = 30 * 60 * 1000; // 30 minutes

  for (const [id, session] of activeCodexSessions.entries()) {
    if (session.status !== 'running') {
      const startedAt = new Date(session.startedAt).getTime();
      if (now - startedAt > maxAge) {
        activeCodexSessions.delete(id);
      }
    }
  }
}, 5 * 60 * 1000); // Every 5 minutes

// Runtime cleanup should not keep focused tests or one-off scripts alive after
// their provider work has completed.
completedSessionCleanupTimer.unref?.();
