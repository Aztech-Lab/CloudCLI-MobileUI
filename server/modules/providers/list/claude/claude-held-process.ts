import crypto from 'crypto';

import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

import {
  trackForegroundToolCalls,
  type BackgroundWorkTracker,
} from '@/modules/providers/list/claude/claude-background-work.js';
import { HoldAccount } from '@/modules/providers/list/claude/claude-hold-account.js';
import { OutputTokenMeter } from '@/modules/providers/list/claude/claude-output-tokens.js';
import { EXIT_WINDOW_MS, ProcessExit } from '@/modules/providers/list/claude/claude-process-exit.js';
import { buildPromptMessages, createHeldPromptStream } from '@/modules/providers/list/claude/claude-prompt-stream.js';
import {
  cancelQueuedMessage,
  CONTROL_REQUEST_TIMEOUT_MS,
  readStillQueued,
  requestBackgroundTasks,
  sendControlRequest,
  sendTaskStops,
  stopTasks,
  type ClaudeQuery,
  type CreateClaudeQuery,
} from '@/modules/providers/list/claude/claude-query-control.js';
import {
  BG_WAIT_CEILING_MS,
  resolveBackgroundMaxHoldMs,
  resolveClaudeEffort,
  resolveRunSdkOptions,
  toEffortFlagSettings,
  type ClaudeSdkOptions,
} from '@/modules/providers/list/claude/claude-sdk-options.js';
import {
  contextLimitOfModelWindow,
  extractCumulativeTokenBudget,
  extractTokenBudget,
  isSameTokenBudget,
  limitReadings,
  mergeContextLimit,
  readCliContextUsage,
  readReportedContextWindow,
  type ContextLimit,
  type TokenBudget,
} from '@/modules/providers/list/claude/claude-token-budget.js';
import * as notifications from '@/modules/notifications/index.js';
import { sessionHistoryCache } from '@/modules/providers/services/session-history-cache.service.js';
import {
  getReportedClaudeContextLimit,
  rememberClaudeContextLimit,
} from '@/modules/providers/services/provider-token-usage.service.js';
import {
  createCompleteMessage,
  createNormalizedMessage,
  errorMessage,
  UUID_PATTERN,
} from '@/shared/utils.js';
import type {
  AnyRecord,
  BackgroundTaskSummary,
  NormalizedMessage,
  ProviderModelsDefinition,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
} from '@/shared/types.js';

// The notifications module is still JavaScript, and its defaults (`userId =
// null`) infer as the only accepted types; this states the shape callers pass.
type Notify = (event: AnyRecord) => void;
const notifyBackgroundWorkCompleted = notifications.notifyBackgroundWorkCompleted as Notify;
const notifyRunFailed = notifications.notifyRunFailed as Notify;
const notifyRunStopped = notifications.notifyRunStopped as Notify;
const notifyUserIfEnabled = notifications.notifyUserIfEnabled as Notify;

/**
 * The run's writer. [local] The chat gateway's writer can take over the
 * sockets of the writer a held process was streaming to when a new send
 * adopts that process.
 */
export type ClaudeRuntimeWriter = ProviderRuntimeWriter & {
  adoptConnectionsFrom?(previous: ClaudeRuntimeWriter): void;
};

/** [local] What a send that adopts a held process hands that process. */
export type AdoptRequest = {
  command: string;
  images?: unknown;
  files?: unknown;
  /** The id the client asked for; the held process checks it and makes it unique. */
  messageId: string;
  writer: ClaudeRuntimeWriter;
  /** The adopting send's options (model, effort, permission mode, tools). */
  options: AnyRecord;
  /** The provider-native id the adopting send resolved from the session row. */
  providerSessionId: string | null;
  context: ProviderRuntimeContext;
};

/**
 * [local] `adopted: false` means the held process could not take the send (the
 * caller falls back, or refuses with ADOPT_UNAVAILABLE); `done` settles once
 * the adopted turn has been reported complete on the request's writer.
 */
export type AdoptOutcome = { adopted: false } | { adopted: true; done: Promise<void> };

/** What a steered message carries: its text, attachments, and the id it is tracked by. */
type SteerRequest = {
  command: string;
  images?: unknown;
  files?: unknown;
  messageId: string;
  /**
   * [local] "Send now": the message is read at once instead of at the next
   * tool-call boundary (see `steer`).
   */
  urgent?: boolean;
};

/**
 * [local] One attempt to adopt a held process: the live option changes it
 * makes, and how to put them back should it end without a push.
 *
 * `cancelled` is set by a Stop that lands before anything was pushed;
 * `abandoned` settles at that moment so a control request still in flight is
 * not waited on. `decided` settles once the attempt has pushed its message or
 * given up, which is what a steer sent meanwhile waits for.
 */
class AdoptAttempt {
  cancelled = false;
  pushed = false;
  readonly decided: Promise<void>;
  readonly markDecided: () => void;
  private readonly abandoned: Promise<void>;
  private readonly abandon: () => void;
  private readonly undoSteps: Array<() => void> = [];

  constructor(readonly writer: ClaudeRuntimeWriter, private readonly isLive: () => boolean) {
    let markDecided!: () => void;
    let abandon!: () => void;
    this.decided = new Promise<void>((resolve) => { markDecided = resolve; });
    this.abandoned = new Promise<void>((resolve) => { abandon = resolve; });
    this.markDecided = markDecided;
    this.abandon = abandon;
  }

  /** A Stop before the push: nothing will be pushed, and nothing in flight is waited on. */
  cancel(): void {
    if (!this.pushed && !this.cancelled) {
      this.cancelled = true;
      this.abandon();
    }
  }

  /**
   * Sends one control request, bounded by the attempt. Sent only while the
   * process still takes input: the SDK drops a request written after its
   * stdin ended, which then counts as refused.
   */
  control(send: () => Promise<unknown>): Promise<boolean> {
    return this.isLive() ? sendControlRequest(send, this.abandoned) : Promise.resolve(false);
  }

  /** Records how to put one change back. Steps run in the order they were recorded. */
  onUndo(step: () => void): void {
    this.undoSteps.push(step);
  }

  /**
   * A reverting control request, for an undo step. Not tied to the attempt
   * (it has been abandoned by then), and fire and forget: a revert that fails
   * only leaves what the failed adoption set.
   */
  revert(send: () => Promise<unknown>): void {
    if (this.isLive()) {
      void sendControlRequest(send);
    }
  }

  undo(): void {
    for (const step of this.undoSteps) {
      step();
    }
  }
}

const ADOPTION_REFUSED: AdoptOutcome = { adopted: false };
// A Stop during setup: the adopting run is done, with nothing pushed.
const ADOPTION_CANCELLED: AdoptOutcome = { adopted: true, done: Promise.resolve() };

/**
 * [local] Whose turn the CLI is in, as the client knows it: the run's own
 * turn (or the hold after it), a relay turn the CLI started on its own and
 * announced with `turn_started`, or an adopted send's turn, `read` once the
 * CLI has echoed the message. See docs/fork/BACKGROUND_WORK.md.
 */
type TurnState =
  | { owner: 'run' }
  | { owner: 'relay' }
  | { owner: 'adopted'; messageId: string; read: boolean };

/** Where the live processes are kept, keyed by session; the runtime owns it. */
type HeldProcessRegistry = {
  get(sessionKey: string): HeldClaudeProcess | undefined;
  register(sessionKey: string, process: HeldClaudeProcess): void;
  /** Drops the session's entry; returns the background tasks that ended with it. */
  remove(sessionKey: string): BackgroundTaskSummary[];
};

export type HeldProcessDeps = {
  sessions: HeldProcessRegistry;
  backgroundWork: BackgroundWorkTracker;
  /** The permission prompts still open for a session, for a `complete` to carry. */
  listPendingApprovals(sessionId: string): AnyRecord[];
  /** [local] Where the plan's rate-limit figures a run reports go (see docs/fork/PLAN_USAGE.md). */
  planUsage: { observeRateLimit(info: unknown): void };
};

/** What `start` needs once the SDK options are built. */
export type HeldProcessStart = {
  createQuery: CreateClaudeQuery;
  sdkOptions: ClaudeSdkOptions;
  promptMessages: unknown[];
  effortModels: ProviderModelsDefinition;
};

// [local] Main-thread tools whose running call the CLI can move to the
// background (`backgroundTasks`, Ctrl+B in the terminal): shell commands and
// subagents. `Task` is the older name of `Agent`.
const BACKGROUNDABLE_TOOL_NAMES = new Set(['Bash', 'PowerShell', 'Agent', 'Task']);

// How long a turn that ended with steered messages still unread waits for the
// follow-up turn the CLI runs them in, before giving up and ending the run.
// That turn normally starts within milliseconds of the `result`; this only
// bounds a CLI that dropped them, so the session is not left processing.
const STEER_FOLLOW_UP_GRACE_MS = 30 * 1000;

// [local] How long a message written into a held process (an adopted send) may
// go unread while the process says nothing at all. The CLI normally starts its
// turn within milliseconds; this only bounds a CLI that never does, so the
// adopting run cannot stay "processing" forever. Reset by any stream message.
const ADOPT_PICKUP_WATCHDOG_MS = 60 * 1000;

// [local] Absolute bound on how long an adopted message may stay unread after
// its push, whatever the stream says meanwhile. The silence watchdog above is
// suspended while the CLI runs a turn of its own (a relay with a long silent
// tool call is legitimately quiet); this only catches a wedged CLI.
const ADOPT_PICKUP_BACKSTOP_MS = 10 * 60 * 1000;

// [local] Shown when an adopted message was never read by the CLI.
const ADOPTED_MESSAGE_NOT_PICKED_UP = 'The message was not picked up by the running Claude process. Please send it again.';

// [local] Permission modes from most to least permissive. Switching a held
// process to a stricter mode must succeed, or the adoption is refused: the
// turn would otherwise run with more permission than the user chose. An
// unknown mode ranks as strictest.
const PERMISSION_MODE_STRICTNESS: Record<string, number> = {
  bypassPermissions: 0,
  auto: 1,
  acceptEdits: 2,
  default: 3,
  plan: 4,
};

function isStricterPermissionMode(target: string, current: string): boolean {
  const rank = (mode: string) => PERMISSION_MODE_STRICTNESS[mode] ?? Number.MAX_SAFE_INTEGER;
  return rank(target) > rank(current);
}

/**
 * Transforms SDK messages to WebSocket format expected by frontend
 * @param {Object} sdkMessage - SDK message object
 * @returns {Object} Transformed message ready for WebSocket
 */
function transformMessage(sdkMessage: AnyRecord): AnyRecord {
  // Extract parent_tool_use_id for subagent tool grouping
  if (sdkMessage.parent_tool_use_id) {
    return {
      ...sdkMessage,
      parentToolUseId: sdkMessage.parent_tool_use_id
    };
  }
  return sdkMessage;
}

/**
 * True for the user bubble the SDK echoes for a subagent's own prompt.
 *
 * Subagent traffic carries `parent_tool_use_id`, so this echo lands in the main
 * thread and stacks a second copy of the prompt right below the Agent tool card
 * that already displays it. It also disappears on reload, because the transcript
 * keeps that turn in the subagent's sidechain rather than the session file.
 * @param {Object} message - Normalized message about to be sent to the client
 * @returns {boolean}
 */
export function isSubagentPromptEcho(message: AnyRecord | null | undefined) {
  return Boolean(message?.parentToolUseId) && message?.role === 'user' && message?.kind === 'text';
}

/**
 * [local] The `task_status` a stop of the task would have produced, for a task
 * whose process is gone: it settles the task's card like a real stop. A task
 * no tool call of the transcript launched has no card, so it gets none.
 */
function taskEndedFrames(tasks: BackgroundTaskSummary[], sessionId: string | null): NormalizedMessage[] {
  return tasks
    .filter((task) => task.toolUseId)
    .map((task) => createNormalizedMessage({
      kind: 'task_status',
      event: 'notification',
      status: 'stopped',
      taskId: task.taskId,
      toolUseId: task.toolUseId,
      sessionId,
      provider: 'claude',
    }));
}

/** [local] While a process is retiring, only its task status still reaches the client. */
const isTaskStatus = (message: NormalizedMessage) => message.kind === 'task_status';

// [local] A CLI that cannot state its context usage says so on every turn; the
// server logs it once, and the meter keeps measuring against the model's window.
let contextUsageWarned = false;
function warnContextUsageOnce(reason: string): void {
  if (contextUsageWarned) {
    return;
  }
  contextUsageWarned = true;
  console.warn(`[Claude SDK] Context usage unavailable, the meter measures against the model's window: ${reason}`);
}

/**
 * One live Claude CLI process and everything that happens in it: the run's
 * own turn, the hold for background work after it, steered messages, relay
 * turns the CLI starts when that work reports in, and ([local]) later sends
 * adopted into it as turns of their own. See docs/fork/BACKGROUND_WORK.md.
 */
export class HeldClaudeProcess {
  // ---- What the session registry reads ------------------------------------

  /** The SDK query; set by `start`, before the process is ever registered. */
  instance!: ClaudeQuery;
  startTime = Date.now();
  status: 'active' | 'aborted' = 'active';
  // Set the moment `releaseInput` actually runs (idle ceiling, or the turn
  // ending with no background work left). A native side question writes
  // into that same stdin, and the SDK drops a write after it has been
  // released rather than erroring, so this flag is the only signal
  // `askSideQuestion` has to fall back to the read-only fork instead.
  inputReleased = false;
  // Count of `askSideQuestion` native calls currently in flight against
  // this process.
  pendingNativeSideQuestions = 0;
  // Set when a release was requested (turn end, idle ceiling) while the
  // count above was still positive, so the last question to settle knows
  // to pick the deferred release back up.
  releaseDeferred = false;
  // Cancelled via abort-session. The abort handler already sent the terminal
  // `complete` (aborted: true) to the client, so the run loop must not emit a
  // second one when its generator winds down.
  aborted = false;
  // [local] When the CLI process has really exited, and the watchdog that
  // closes it once it has been let go (see ProcessExit).
  readonly exit = new ProcessExit();
  // [local] Set once a run that replaces this process began retiring it
  // (`retire`). From then on the process stays silent: no turn of it, and no
  // terminal complete, reaches the client; only its tasks' status does.
  private retirement: Promise<void> | null = null;

  // ---- The run --------------------------------------------------------------

  // [local] Every client-facing write goes through this binding: a later
  // send that adopts this process hands the stream to its own writer.
  writer: ClaudeRuntimeWriter;
  private readonly options: AnyRecord;
  private readonly context: ProviderRuntimeContext;
  private readonly deps: HeldProcessDeps;
  private readonly sessionId: string | undefined;
  private readonly sessionSummary: unknown;
  // Callers pass the stable app session id; the SDK only understands the
  // provider-native id recorded on the session row.
  private readonly providerSessionId: string | null;
  // Provider-native id as the SDK reports it (starts as the resume id, or is
  // captured from the stream for brand-new sessions).
  private capturedSessionId: string | null;
  private sessionCreatedSent = false;
  // [local] Only a run the chat gateway dispatched (`adoptable`) with a person
  // watching takes adopted sends, announces relay turns and stops just its
  // turn. For every other run the adoption state stays at its initial value.
  readonly adoptable: boolean;

  // Closes the held stdin stream so the CLI can wind down; a no-op until it exists.
  private releasePromptStream: () => void = () => {};
  // Writes one more message to the held stdin stream; refuses until it exists and after the release.
  private pushPromptMessage: (message: unknown, onTaken?: () => void) => boolean = () => false;

  // ---- Steering -------------------------------------------------------------

  // Every message steered into this run, by the uuid it was sent with. The CLI
  // echoes a message written to its stdin when it reads it, and only these
  // echoes are shown — the turn's own prompt is already on screen.
  private readonly steeredMessageIds = new Set<string>();
  // The steered messages the CLI has not read yet. While any remain, the
  // turn's `result` does not end the run: the CLI reads them in a follow-up
  // turn of its own.
  private readonly pendingSteerIds = new Set<string>();
  private steerFollowUpTimer: ReturnType<typeof setTimeout> | null = null;
  // [local] Main-thread tool calls that have started and not returned yet, by
  // tool_use id, with the tool's name. Read by an urgent steer to tell whether
  // there is running work to move to the background.
  private readonly foregroundToolCalls = new Map<string, string>();

  // ---- Turn and hold --------------------------------------------------------

  private idleReleaseTimer: ReturnType<typeof setTimeout> | null = null;
  // [local] Whose turn this is (see TurnState).
  private turn: TurnState = { owner: 'run' };
  // Whether the client has been sent this turn's `complete`. It is told as
  // soon as `result` lands (or a Stop of the turn), even though the process
  // lingers, so the UI never waits out the idle hold.
  private reported = false;
  // Whether stdin stays open once a turn has ended, and why. `hold.held`
  // lets a later `result` be recognised as that work reporting back.
  private readonly hold = new HoldAccount();

  // ---- Token budget ---------------------------------------------------------

  // Set once a turn publishes a budget read from an assistant message, so the
  // turn-ending `result` is only mined for usage when nothing better arrived.
  private assistantBudgetSent = false;
  // Where this session's context fills up (a resumed session starts from what
  // its last run reported), the model the main thread's assistant rows name,
  // and the budget last published — re-sent with the right total when the
  // turn's `result`, then the CLI, state where the context fills up.
  private contextLimit: ContextLimit | null;
  private mainThreadModel: string | null = null;
  private lastSentTokenBudget: TokenBudget | null = null;
  // [local] The turn's and each running agent's output tokens, published as
  // `live_tokens` frames (docs/fork/LIVE_TOKENS.md).
  private readonly outputTokens = new OutputTokenMeter((snapshot) => {
    this.writer.send(createNormalizedMessage({ kind: 'live_tokens', ...snapshot, sessionId: this.eventSessionId(), provider: 'claude' }));
  });

  // ---- [local] Adoption and relay turns -------------------------------------

  // An adoption being set up (its live option changes in flight); null once
  // its message is pushed (the turn is then `adopted`) or it gave up.
  private attempt: AdoptAttempt | null = null;
  private adoptWatchdog: ReturnType<typeof setTimeout> | null = null;
  // The absolute pickup bound (ADOPT_PICKUP_BACKSTOP_MS), armed at the push.
  private adoptBackstop: ReturnType<typeof setTimeout> | null = null;
  // Whether the pickup watchdog is watching (an adopted message is unread).
  // Its silence timer only runs while the CLI is idle between turns.
  private adoptWatchdogActive = false;
  // Whether the CLI is inside a turn of its own: set by `init`, cleared by
  // `result`. A turn may go silent for minutes on one tool call.
  private cliTurnActive = false;
  // Set once the run loop has ended: nothing may arm a timer after that.
  private loopEnded = false;
  // Resolves the adopting run's promise once its turn is reported complete.
  private resolveAdoptDone: (() => void) | null = null;
  // A release asked for while an adoption was in flight, picked up after it.
  private releaseRequestedWhileAdopting = false;
  // Every uuid this process has had an adopted message written under.
  private readonly adoptedMessageIds = new Set<string>();
  // Armed while only a relay the CLI owes holds the process.
  private relayGraceTimer: ReturnType<typeof setTimeout> | null = null;
  // Messages a Stop could not cancel. If the CLI starts one anyway, it is
  // interrupted at once and nothing it says reaches the client.
  private readonly doomedIds = new Set<string>();
  // The turn of such a message is running: nothing of it is forwarded.
  private doomedTurnActive = false;
  // The next `result` ends a turn a Stop interrupted, not a relay.
  private interruptedResultPending = false;
  // Tools a person allowed with "remember": kept when an adoption swaps in
  // the adopting send's tool settings.
  private readonly rememberedEntries = new Set<string>();

  // ---- What the process runs with -------------------------------------------

  private sdkOptions!: ClaudeSdkOptions;
  private effortModels: ProviderModelsDefinition | null = null;
  // [local] For the live changes an adoption makes.
  private appliedModel: string | undefined;
  private appliedEffort: string | undefined;

  constructor(options: AnyRecord, writer: ClaudeRuntimeWriter, context: ProviderRuntimeContext, deps: HeldProcessDeps) {
    this.options = options;
    this.writer = writer;
    this.context = context;
    this.deps = deps;
    this.sessionId = options.sessionId;
    this.sessionSummary = options.sessionSummary;
    this.providerSessionId = context.resolveProviderSessionId(options.sessionId);
    this.capturedSessionId = this.providerSessionId;
    this.contextLimit = getReportedClaudeContextLimit(this.providerSessionId) ?? null;
    this.adoptable = options.adoptable === true && !options.unattended;
  }

  // ---- [local] Turn state ---------------------------------------------------

  // From the moment an adoption attempt starts until its turn is reported
  // complete (or the attempt gives up). Holds back every release.
  private get adoptInFlight(): boolean {
    return this.attempt !== null || this.turn.owner === 'adopted';
  }

  // The adopted message's uuid until the CLI echoes it (reads it).
  private get unreadAdoptedId(): string | null {
    return this.turn.owner === 'adopted' && !this.turn.read ? this.turn.messageId : null;
  }

  private markAdoptedRead(): void {
    if (this.turn.owner === 'adopted') {
      this.turn = { ...this.turn, read: true };
    }
  }

  // ---- Identity ---------------------------------------------------------------

  /** The provider-native id this run resumes, or null for a new conversation. */
  get resumeSessionId(): string | null {
    return this.providerSessionId;
  }

  /**
   * Process-map key: the app session id when the caller supplied one, else
   * the provider-native id once captured (legacy/direct API callers).
   */
  sessionKey(): string | null {
    return this.sessionId || this.capturedSessionId || null;
  }

  /** The session id client-facing events carry. */
  eventSessionId(): string | null {
    return this.capturedSessionId || this.sessionId || null;
  }

  /** The app-facing session id notifications and approvals are keyed by. */
  appSessionId(): string | null {
    return this.sessionId || this.capturedSessionId || null;
  }

  emitNotification(event: unknown): void {
    notifyUserIfEnabled({
      userId: this.writer?.userId || null,
      event
    });
  }

  /** [local] A tool a person allowed with "remember": allowed for the rest of the process, across adoptions. */
  rememberAllowedTool(entry: string): void {
    this.rememberedEntries.add(entry);
    if (!this.sdkOptions.allowedTools.includes(entry)) {
      this.sdkOptions.allowedTools.push(entry);
    }
    this.sdkOptions.disallowedTools = this.sdkOptions.disallowedTools.filter((allowed) => allowed !== entry);
  }

  // ---- Stdin and the hold ---------------------------------------------------

  /** Closes the held stdin; the CLI winds down, and is closed if it has not exited within the grace. */
  releaseInput(): void {
    this.inputReleased = true;
    this.releasePromptStream();
    this.exit.closeAfterGrace(() => this.instance.close());
  }

  /** Whether the registry's entry for this session is this process, live with stdin open. */
  private isLive(): boolean {
    const key = this.sessionKey();
    return Boolean(key) && this.deps.sessions.get(key!) === this && this.status === 'active' && !this.inputReleased;
  }

  /** [local] This process's query, while it is the session's live process with stdin open; control requests can reach it. */
  liveQuery(): ClaudeQuery | null {
    return this.isLive() ? this.instance : null;
  }

  private isRegistered(): boolean {
    const key = this.sessionKey();
    return Boolean(key) && this.deps.sessions.get(key!) === this;
  }

  // Closes the held stdin, going through the registry entry so
  // `inputReleased` is set accurately for `askSideQuestion`'s own check —
  // unless a native side question is still waiting on this same query. The
  // SDK drops a write made after release instead of erroring, so releasing
  // under a pending question would have the CLI cancel it instead of
  // answering it. `askSideQuestion`'s `finally` asks again once the count
  // drops back to zero, picking the deferred release back up.
  //
  // A process whose registry entry is gone (a full Stop dropped it) closes
  // its stdin all the same.
  //
  // `isIdleCeiling` is true only when this call is the idle timer itself
  // firing. A normal call (turn end, background work settling) still defers
  // under a pending native side question and arms the ceiling as a backstop;
  // the ceiling's own call must not defer again on top of itself — a side
  // question the CLI never answers would otherwise hold the process (and its
  // MCP servers) forever, so the ceiling forces the release through instead.
  private maybeReleasePromptStream(isIdleCeiling = false): void {
    // [local] While an adoption is in flight nothing closes stdin, the idle
    // ceiling included: the adopted turn's own settle (or the attempt giving
    // up) decides again, and picks this request back up.
    if (this.adoptInFlight) {
      this.releaseRequestedWhileAdopting = true;
      return;
    }
    if (!this.isRegistered()) {
      this.releaseInput();
      return;
    }
    if (this.pendingNativeSideQuestions > 0 && !isIdleCeiling) {
      this.releaseDeferred = true;
      // Re-arm (rather than drop) the same idle ceiling that governs every
      // other hold, so an unanswered question is rechecked instead of being
      // left to wait on `askSideQuestion`'s own resolution alone.
      this.scheduleRelease();
      return;
    }
    this.releaseDeferred = false;
    this.releaseInput();
  }

  /** Asks for the release `maybeReleasePromptStream` would do, honouring an adoption in flight. */
  requestRelease(): void {
    this.maybeReleasePromptStream();
  }

  // Arms (or re-arms) the idle countdown that eventually closes stdin.
  // [local] Short (BG_WAIT_CEILING_MS) while no tracked task is running, long
  // (CLOUDCLI_BG_MAX_HOLD_MS) while one is. Every stream message re-arms it,
  // so a task ending switches back to the short one.
  private scheduleRelease(): void {
    if (this.idleReleaseTimer) {
      clearTimeout(this.idleReleaseTimer);
      this.idleReleaseTimer = null;
    }
    const holdKey = this.sessionKey();
    const tasksRunning = Boolean(holdKey) && this.deps.backgroundWork.hasOutstanding(holdKey!);
    this.idleReleaseTimer = setTimeout(() => {
      this.idleReleaseTimer = null;
      void this.releaseAtHoldBound();
    }, tasksRunning ? resolveBackgroundMaxHoldMs() : BG_WAIT_CEILING_MS);
    // Never let the hold keep the server process alive on its own.
    this.idleReleaseTimer.unref();
  }

  // [local] Tasks still running at the long bound are stopped first, and the
  // stops are waited on while stdin is open: the CLI would otherwise wait for
  // its agents as long again after the release.
  private async releaseAtHoldBound(): Promise<void> {
    const key = this.sessionKey();
    if (key && this.isRegistered() && this.deps.backgroundWork.hasOutstanding(key)) {
      console.warn(`[Claude SDK] Background work of session ${key} said nothing for the hold bound; stopping it.`);
      await stopTasks(this.instance, this.deps.backgroundWork.outstanding(key));
    }
    this.maybeReleasePromptStream(true);
  }

  // ---- [local] Adoption bookkeeping -----------------------------------------

  private clearAdoptWatchdog(): void {
    this.adoptWatchdogActive = false;
    if (this.adoptWatchdog) {
      clearTimeout(this.adoptWatchdog);
      this.adoptWatchdog = null;
    }
    if (this.adoptBackstop) {
      clearTimeout(this.adoptBackstop);
      this.adoptBackstop = null;
    }
  }

  private clearRelayGrace(): void {
    if (this.relayGraceTimer) {
      clearTimeout(this.relayGraceTimer);
      this.relayGraceTimer = null;
    }
  }

  // Ends the adoption in flight, if any, and lets the adopting run return.
  // Idempotent. Callers send the turn's `complete` first.
  private finishAdoptedTurn(): void {
    if (this.turn.owner === 'adopted') {
      this.turn = { owner: 'run' };
    }
    this.attempt = null;
    this.clearAdoptWatchdog();
    const resolveDone = this.resolveAdoptDone;
    this.resolveAdoptDone = null;
    resolveDone?.();
  }

  // An adoption whose turn never ran puts the process back in the hold it was
  // in: a release asked for meanwhile happens now, otherwise the idle ceiling
  // the adoption suspended is armed again.
  private restoreHold(): void {
    // A run whose loop has ended holds nothing (its dispose cleared the timers).
    if (this.loopEnded) {
      return;
    }
    if (this.releaseRequestedWhileAdopting) {
      this.releaseRequestedWhileAdopting = false;
      this.maybeReleasePromptStream();
    } else if (!this.idleReleaseTimer) {
      this.scheduleRelease();
    }
  }

  // Held only for a relay the CLI owes: if no relay turn starts within the
  // grace, stop waiting for it.
  private armRelayGrace(): void {
    this.clearRelayGrace();
    this.relayGraceTimer = setTimeout(() => {
      this.relayGraceTimer = null;
      console.warn(`[Claude SDK] A background task's relay turn never started for session ${this.sessionKey()}; letting the process go.`);
      this.hold.forgiveRelays();
      this.maybeReleasePromptStream();
    }, STEER_FOLLOW_UP_GRACE_MS);
    this.relayGraceTimer.unref();
  }

  /** A Stop that lands while an adoption is still being set up: nothing is pushed, and the attempt stops waiting. */
  cancelAdoption(): void {
    this.attempt?.cancel();
  }

  // A task the turn is blocking on (a foreground agent or command of the main
  // thread) is part of the turn.
  private isTurnTask(key: string, task: BackgroundTaskSummary): boolean {
    return !task.nested && this.deps.backgroundWork.isForeground(key, task.taskId);
  }

  /**
   * [local] Whether a Stop now ends only the turn the user is waiting on (this
   * run's own turn, or one adopted into its process) because background work
   * would outlive it, as Esc does in the official client. Every other Stop
   * takes the full abort.
   */
  canInterruptTurnOnly(): boolean {
    if (!this.adoptable) {
      return false;
    }
    const key = this.sessionKey();
    // A relay turn is stopped on its own, whatever else runs: it is the CLI's
    // turn, and the process it runs in is the session's.
    if (key && this.turn.owner === 'relay' && !this.reported && !this.adoptInFlight) {
      return true;
    }
    if (!key || (!this.adoptInFlight && this.reported)) {
      return false;
    }
    return this.deps.backgroundWork.outstanding(key).some((task) => !this.isTurnTask(key, task));
  }

  // ---- Steering -------------------------------------------------------------

  /**
   * Delivers a message into this run while its turn is going. Priority `next`
   * makes the CLI read it at the next tool-call boundary, without stopping the
   * turn; a turn that ends before one runs it as a follow-up turn instead.
   * Refused once the turn has been reported complete: the client then sends
   * it as an ordinary new turn.
   *
   * [local] An `urgent` message ("Send now") is read at once. While a shell
   * command or subagent of the main thread is running, it is pushed as `next`
   * and that work is moved to the background (Ctrl+B), so the call returns
   * and Claude reads the message in the same turn, as Ctrl+Enter does in the
   * official client. If nothing could be moved, or nothing such is running,
   * it goes as `now`, which makes the CLI cut the current step short and read
   * it straight away; work already in the background keeps running.
   */
  async steer({ command, images, files, messageId, urgent = false }: SteerRequest): Promise<boolean> {
    // [local] A steer that arrives while an adoption is being set up (the
    // client already shows the adopted turn as running) waits for its push
    // rather than being refused against the previous turn's state.
    const settingUp = this.attempt;
    if (this.reported && settingUp) {
      await settingUp.decided;
    }
    if (this.reported) {
      return false;
    }
    const [steerMessage] = await buildPromptMessages(command, images, files, this.options.cwd);
    // Reading attachments takes a moment; the turn may have ended meanwhile.
    if (this.reported || !steerMessage) {
      return false;
    }
    this.pendingSteerIds.add(messageId);
    this.steeredMessageIds.add(messageId);
    // [local] `next` unless an urgent message has no work to move aside.
    const movable = urgent && [...this.foregroundToolCalls.values()].some((name) => BACKGROUNDABLE_TOOL_NAMES.has(name));
    let markTaken!: () => void;
    const taken = new Promise<void>((resolve) => { markTaken = resolve; });
    const pushed = this.pushPromptMessage({ ...steerMessage, priority: urgent && !movable ? 'now' : 'next', uuid: messageId }, markTaken);
    if (!pushed) {
      this.pendingSteerIds.delete(messageId);
      this.steeredMessageIds.delete(messageId);
      return false;
    }
    const instance = this.instance;
    // [local] The message must be in the CLI's queue before the moved call
    // returns, or the turn would go on past the boundary that reads it.
    // Bounded, so a stalled stream cannot hold the sender's answer forever.
    if (movable) {
      await Promise.race([taken, new Promise<void>((resolve) => {
        setTimeout(resolve, CONTROL_REQUEST_TIMEOUT_MS).unref();
      })]);
    }
    if (movable && !(await requestBackgroundTasks(instance))) {
      // [local] Nothing moved (background tasks disabled, or an older CLI), so
      // the message would wait for the running call. Take it back and send it
      // again as `now`; if the CLI has already taken it, it is being read.
      if (this.pendingSteerIds.has(messageId) && await cancelQueuedMessage(instance, messageId)) {
        if (!this.pushPromptMessage({ ...steerMessage, priority: 'now', uuid: messageId })) {
          this.forgetSteer(messageId);
        }
      }
    }
    return true;
  }

  // [local] Drops a steered message that will never be read. A turn that
  // ended waiting only for it is over.
  private forgetSteer(messageId: string): void {
    this.pendingSteerIds.delete(messageId);
    this.steeredMessageIds.delete(messageId);
    if (this.steerFollowUpTimer && this.pendingSteerIds.size === 0) {
      clearTimeout(this.steerFollowUpTimer);
      this.steerFollowUpTimer = null;
      this.settleTurnResult();
    }
  }

  /**
   * [local] Withdraws a steered message the CLI has not read yet (the official
   * client's Up arrow on a queued message). Only the CLI can say whether it was
   * still queued: false means it was read, or is being read, and its echo
   * follows as usual.
   */
  async cancelSteer(messageId: string): Promise<boolean> {
    if (!this.pendingSteerIds.has(messageId)) {
      return false;
    }
    if (!(await cancelQueuedMessage(this.instance, messageId))) {
      return false;
    }
    this.forgetSteer(messageId);
    return true;
  }

  // ---- Starting the process ---------------------------------------------------

  /** Builds the query on the held stdin stream and registers the process under its session. */
  start({ createQuery, sdkOptions, promptMessages, effortModels }: HeldProcessStart): void {
    this.sdkOptions = sdkOptions;
    this.effortModels = effortModels;
    this.appliedModel = sdkOptions.model;
    this.appliedEffort = resolveClaudeEffort(sdkOptions.model, this.options.effort, effortModels);
    const heldPrompt = createHeldPromptStream(promptMessages);
    this.releasePromptStream = heldPrompt.release;
    this.pushPromptMessage = heldPrompt.push;
    // [local] The child's spawn and exit, for ProcessExit.
    Object.assign(sdkOptions, this.exit.hooks());
    this.instance = createQuery({
      prompt: heldPrompt.stream as AsyncIterable<SDKUserMessage>,
      options: sdkOptions
    });
    if (this.sessionKey()) {
      this.deps.sessions.register(this.sessionKey()!, this);
    }
  }

  // ---- [local] Adoption -----------------------------------------------------

  // (Re)arms the adopted message's pickup watchdog. Its silence timer is
  // suspended while the CLI runs a turn of its own (a relay with a long silent
  // tool call is not a CLI that ignores the message); it counts only while
  // the CLI sits idle between turns.
  private armAdoptWatchdog(): void {
    if (this.adoptWatchdog) {
      clearTimeout(this.adoptWatchdog);
      this.adoptWatchdog = null;
    }
    this.adoptWatchdogActive = true;
    if (this.cliTurnActive || this.loopEnded) {
      return;
    }
    this.adoptWatchdog = setTimeout(() => this.expireAdoptWatchdog(), ADOPT_PICKUP_WATCHDOG_MS);
    this.adoptWatchdog.unref();
  }

  // Starts watching a freshly pushed adopted message: the silence watchdog
  // above, plus an absolute backstop for a wedged CLI.
  private startAdoptWatchdog(): void {
    this.clearAdoptWatchdog();
    this.armAdoptWatchdog();
    this.adoptBackstop = setTimeout(() => this.expireAdoptWatchdog(), ADOPT_PICKUP_BACKSTOP_MS);
    this.adoptBackstop.unref();
  }

  // The process went silent for ADOPT_PICKUP_WATCHDOG_MS with the adopted
  // message still unread: tell the user it was not picked up and end the
  // adopting run, rather than leave it "processing" forever. Should the CLI
  // run it after all, it is stopped the moment it starts.
  private expireAdoptWatchdog(): void {
    this.clearAdoptWatchdog();
    const unreadId = this.unreadAdoptedId;
    if (!unreadId) {
      return;
    }
    console.warn(`[Claude SDK] Adopted message ${unreadId} was never read by the held process of session ${this.sessionKey()}.`);
    this.doomedIds.add(unreadId);
    void cancelQueuedMessage(this.instance, unreadId);
    this.markAdoptedRead();
    this.writer.send(createNormalizedMessage({ kind: 'error', content: ADOPTED_MESSAGE_NOT_PICKED_UP, sessionId: this.eventSessionId(), provider: 'claude' }));
    this.settleTurnResult(ADOPTED_MESSAGE_NOT_PICKED_UP);
  }

  // Brings the held process in line with what an adopting send asks for:
  // permission mode (and the tool lists canUseTool reads), model and effort,
  // each through a live control request. Only a stricter permission mode that
  // cannot be applied makes the adoption fail (false): the turn would
  // otherwise run with more permission than chosen. A model or effort change
  // that fails is logged and the turn runs anyway; nothing here ever stops
  // background work.
  //
  // Every change made (the tool-check mirror, and each control request sent,
  // whatever it answered) leaves an undo step on the attempt, which runs
  // should the attempt end without a push. Those steps put the previous
  // values back on a best-effort basis.
  private async applyLiveOptions(request: AdoptRequest, attempt: AdoptAttempt): Promise<boolean> {
    const liveQuery = this.instance;
    // The catalog the process was started with stands in when it cannot be read.
    const { sdkOptions: next, effortModels } = await resolveRunSdkOptions(request.options, request.context, {
      sessionId: this.sessionId,
      providerSessionId: request.providerSessionId,
      fallbackModels: this.effortModels!,
    });
    if (attempt.cancelled || !(await this.applyPermissionMode(next, attempt))) {
      return false;
    }
    await this.applyLiveValue(attempt, this.appliedModel, next.model,
      (model) => liveQuery.setModel(model),
      (model) => { this.appliedModel = model; });
    if (attempt.cancelled) {
      return false;
    }
    await this.applyLiveValue(attempt, this.appliedEffort, resolveClaudeEffort(next.model, request.options.effort, effortModels),
      (effort) => liveQuery.applyFlagSettings(toEffortFlagSettings(effort)),
      (effort) => { this.appliedEffort = effort; });
    return !attempt.cancelled;
  }

  // The permission mode, and with it the tool lists canUseTool reads. False
  // when the attempt was cancelled, or a stricter mode could not be applied.
  private async applyPermissionMode(next: ClaudeSdkOptions, attempt: AdoptAttempt): Promise<boolean> {
    const liveQuery = this.instance;
    const { permissionMode } = this.sdkOptions;
    const allowedTools = [...this.sdkOptions.allowedTools];
    const disallowedTools = [...this.sdkOptions.disallowedTools];
    const currentMode = permissionMode ?? 'default';
    const nextMode = next.permissionMode ?? 'default';
    attempt.onUndo(() => this.setToolChecks(permissionMode, allowedTools, disallowedTools));
    if (currentMode !== nextMode) {
      attempt.onUndo(() => attempt.revert(() => liveQuery.setPermissionMode(currentMode)));
      const applied = await attempt.control(() => liveQuery.setPermissionMode(nextMode));
      if (attempt.cancelled) {
        return false;
      }
      if (!applied) {
        if (isStricterPermissionMode(nextMode, currentMode)) {
          console.warn(`[Claude SDK] Could not switch the held process of session ${this.sessionKey()} from ${currentMode} to ${nextMode}; not adopting it.`);
          return false;
        }
        return true;
      }
    }
    // Once the process runs in the new mode, so do the tool checks (a bypass
    // process adopted in default mode must ask again).
    this.setToolChecks(next.permissionMode, next.allowedTools, next.disallowedTools);
    return true;
  }

  // What canUseTool reads. Tools a person allowed with "remember" stay allowed.
  private setToolChecks(permissionMode: string | undefined, allowedTools: string[], disallowedTools: string[]): void {
    if (permissionMode) {
      this.sdkOptions.permissionMode = permissionMode;
    } else {
      delete this.sdkOptions.permissionMode;
    }
    this.sdkOptions.allowedTools = Array.from(new Set([...allowedTools, ...this.rememberedEntries]));
    this.sdkOptions.disallowedTools = disallowedTools.filter((entry) => !this.rememberedEntries.has(entry));
  }

  // One setting the process applies live (model, effort): sent when it
  // differs, recorded once the CLI accepts it, put back by the undo step.
  private async applyLiveValue<T>(
    attempt: AdoptAttempt,
    current: T,
    next: T,
    send: (value: T) => Promise<unknown>,
    record: (value: T) => void,
  ): Promise<void> {
    if (next === current) {
      return;
    }
    attempt.onUndo(() => {
      record(current);
      attempt.revert(() => send(current));
    });
    if (await attempt.control(() => send(next))) {
      record(next);
    }
  }

  /**
   * [local] Writes a new send into this held process as a turn of its own,
   * while the background work it holds keeps running: the official CLI's
   * behaviour, where the main thread stays free to chat. Steps: guard, apply
   * the send's options live, hand the stream over to the adopting run's
   * writer, reset the per-turn state, push the message with its uuid (no
   * priority: the CLI starts a turn for it at once when idle). The CLI's echo
   * of that uuid marks the turn as ours; its `result` ends it. Refuses
   * (`adopted: false`, nothing changed) whenever any guard fails; a Stop
   * during setup resolves `adopted: true` with nothing pushed.
   */
  async adoptTurn(request: AdoptRequest): Promise<AdoptOutcome> {
    // A relay turn that started after the gateway let this send through is
    // no reason to refuse it: the CLI runs the message after the relay, as it
    // always has (see settleRelayBeforeAdoptedEcho).
    const mayAdopt = () => (this.reported || this.turn.owner === 'relay') && this.pendingSteerIds.size === 0 && this.isLive();
    if (!this.adoptable || this.adoptInFlight || !mayAdopt()) {
      return ADOPTION_REFUSED;
    }
    // A cleared context points the session row at a new provider id (or
    // none). Answering from this process would bring the old context back,
    // and handing the stream over would map the old id onto the session.
    if (!request.providerSessionId || request.providerSessionId !== this.capturedSessionId) {
      return ADOPTION_REFUSED;
    }
    const attempt = new AdoptAttempt(request.writer, () => this.isLive());
    this.attempt = attempt;
    this.releaseRequestedWhileAdopting = false;
    try {
      const [message] = await buildPromptMessages(request.command, request.images, request.files, this.options.cwd);
      if (attempt.cancelled) {
        return ADOPTION_CANCELLED;
      }
      if (!message || !mayAdopt()) {
        return ADOPTION_REFUSED;
      }
      const applied = await this.applyLiveOptions(request, attempt);
      if (attempt.cancelled) {
        return ADOPTION_CANCELLED;
      }
      if (!applied || !mayAdopt()) {
        return ADOPTION_REFUSED;
      }
      return this.pushAdoptedMessage(attempt, message, this.adoptedMessageId(request.messageId));
    } finally {
      this.endAttempt(attempt);
    }
  }

  // The id the client asked for, unless it is no uuid or already used here.
  private adoptedMessageId(requestedId: string): string {
    return UUID_PATTERN.test(requestedId) && !this.steeredMessageIds.has(requestedId) && !this.adoptedMessageIds.has(requestedId)
      ? requestedId
      : crypto.randomUUID();
  }

  // Nothing awaits here, so a Stop sees either the attempt still being set up
  // or the message pushed.
  private pushAdoptedMessage(attempt: AdoptAttempt, message: AnyRecord, messageId: string): AdoptOutcome {
    const undoHandOver = this.handOverTurn(attempt.writer, messageId);
    const done = new Promise<void>((resolve) => { this.resolveAdoptDone = resolve; });
    if (!this.pushPromptMessage({ ...message, uuid: messageId })) {
      undoHandOver();
      this.resolveAdoptDone = null;
      return ADOPTION_REFUSED;
    }
    attempt.pushed = true;
    this.attempt = null;
    this.hold.markAdopted();
    this.adoptedMessageIds.add(messageId);
    this.startAdoptWatchdog();
    return { adopted: true, done };
  }

  // Hands the stream over to the adopting run's writer and starts the adopted
  // turn's state. Returns the step that puts back what it was: done, or a
  // relay under way.
  private handOverTurn(writer: ClaudeRuntimeWriter, messageId: string): () => void {
    const previous = {
      writer: this.writer,
      turn: this.turn,
      reported: this.reported,
      assistantBudgetSent: this.assistantBudgetSent,
      releaseDeferred: this.releaseDeferred,
      idleArmed: this.idleReleaseTimer !== null,
    };
    this.bindWriter(writer);
    if (this.capturedSessionId) {
      this.writer.setSessionId?.(this.capturedSessionId);
    }
    // A relay under way is now the relay before the adopted echo.
    this.turn = { owner: 'adopted', messageId, read: false };
    this.reported = false;
    this.assistantBudgetSent = false;
    // The adopted turn is not idle time: its own settle re-arms the ceiling.
    if (this.idleReleaseTimer) {
      clearTimeout(this.idleReleaseTimer);
      this.idleReleaseTimer = null;
    }
    // A side question's deferred release must not close stdin mid-turn.
    this.releaseDeferred = false;
    const undoHold = this.hold.beginAdoptedTurn();
    return () => {
      this.writer = previous.writer;
      this.turn = previous.turn;
      this.reported = previous.reported;
      this.assistantBudgetSent = previous.assistantBudgetSent;
      this.releaseDeferred = previous.releaseDeferred;
      undoHold();
      if (previous.idleArmed) {
        this.scheduleRelease();
      }
    };
  }

  // Every client-facing event goes to `writer` from now on, and so do the
  // sockets that were watching the previous one.
  private bindWriter(writer: ClaudeRuntimeWriter): void {
    writer.adoptConnectionsFrom?.(this.writer);
    this.writer = writer;
  }

  // However the attempt ended: a cancelled or refused one puts the process
  // back the way it was, and picks up a release asked for meanwhile.
  private endAttempt(attempt: AdoptAttempt): void {
    attempt.markDecided();
    if (attempt.pushed) {
      return;
    }
    attempt.undo();
    if (this.attempt === attempt) {
      this.attempt = null;
      if (this.releaseRequestedWhileAdopting) {
        this.releaseRequestedWhileAdopting = false;
        this.maybeReleasePromptStream();
      }
    }
  }

  // ---- [local] Retiring ------------------------------------------------------

  /**
   * [local] Ends this process for sure, for a run that replaces it (an edit, a
   * send the user agreed may stop the work, a send after a full Stop). Its
   * stream goes to the successor's writer, where only task status still
   * arrives; every tracked task is stopped and the stops are waited on; a turn
   * the CLI is in is interrupted, since the SDK keeps stdin open until a turn
   * ends; then stdin is closed and the exit watchdog takes over. Resolves once
   * the OS reported the exit, and rejects when that took longer than the
   * watchdog's whole window: the successor must not start next to it.
   * Idempotent; see "One process per session" in docs/fork/BACKGROUND_WORK.md.
   */
  retire(successor: ClaudeRuntimeWriter): Promise<void> {
    this.retirement ??= this.windDown(successor);
    return this.retirement;
  }

  private async windDown(successor: ClaudeRuntimeWriter): Promise<void> {
    this.bindWriter(successor);
    this.cancelAdoption();
    this.finishAdoptedTurn();
    this.clearTimers();
    const key = this.sessionKey();
    if (!this.inputReleased) {
      await stopTasks(this.instance, key ? this.deps.backgroundWork.outstanding(key) : []);
      if (this.cliTurnActive) {
        await sendControlRequest(() => this.instance.interrupt());
      }
      this.releaseInput();
    }
    if (!(await this.exit.within(EXIT_WINDOW_MS))) {
      throw new Error(`The previous Claude process of session ${key} did not exit, so no new one was started next to it. Please try again.`);
    }
  }

  /**
   * [local] Reports tasks whose process is gone (it exited, or a full Stop
   * dropped its registry entry) as stopped, so their cards settle.
   */
  reportTasksEnded(tasks: BackgroundTaskSummary[]): void {
    taskEndedFrames(tasks, this.eventSessionId()).forEach((frame) => this.writer.send(frame));
  }

  /**
   * [local] Stops only the running turn — this run's own, or one adopted into
   * its process — while background work keeps running. The Stop is reported
   * at once on the turn's writer, marked `backgroundContinues` so the client
   * stays in the background state. Tasks the turn is blocking on (foreground)
   * are stopped; the adopted message and unread steers are cancelled in the
   * CLI's queue when possible, and the turn itself is interrupted only once
   * it is ours to stop. Whatever could not be cancelled is interrupted the
   * moment it starts.
   */
  async interruptTurn(): Promise<boolean> {
    const liveQuery = this.instance;
    // An adoption being set up, or an adopted turn; neither: the Stop is of
    // this run's own turn (or the relay turn it is in).
    const attempt = this.attempt;
    const adopted = this.turn.owner === 'adopted' ? this.turn : null;
    const ownTurn = !this.adoptInFlight;
    const pushed = ownTurn || adopted !== null;
    const target = attempt ? attempt.writer : this.writer;
    const unreadAdoptedId = adopted && !adopted.read ? adopted.messageId : null;
    // A relay turn may report the last task: then nothing runs on once it is
    // stopped, and the client goes idle rather than background.
    const stoppingRelay = ownTurn && this.turn.owner === 'relay';
    const relayKey = this.sessionKey();
    const workContinues = !stoppingRelay || Boolean(relayKey && this.deps.backgroundWork.outstanding(relayKey).some((task) => !this.isTurnTask(relayKey, task)));
    this.reported = true;
    target.send({
      ...createCompleteMessage({ provider: 'claude', sessionId: this.eventSessionId(), exitCode: 0, aborted: true }),
      backgroundContinues: workContinues,
      pendingPermissions: this.deps.listPendingApprovals(this.appSessionId() || ''),
    });
    notifyRunStopped({
      userId: target?.userId || null,
      provider: 'claude',
      sessionId: this.appSessionId(),
      sessionName: this.sessionSummary,
      stopReason: 'aborted'
    });
    const ours = [...(unreadAdoptedId ? [unreadAdoptedId] : []), ...this.pendingSteerIds];
    this.pendingSteerIds.clear();
    if (this.steerFollowUpTimer) {
      clearTimeout(this.steerFollowUpTimer);
      this.steerFollowUpTimer = null;
    }
    this.cancelAdoption();
    this.finishAdoptedTurn();
    if (!pushed) {
      // Nothing of the user's reached the CLI, which may be running a relay
      // turn that is not the user's to stop.
      this.restoreHold();
      return true;
    }
    // The adopted turn is running: its own `result`, which may land while
    // the awaits below are still out, ends the interrupted turn and pays no
    // relay. Set before the first await so it cannot be miscounted.
    if (!unreadAdoptedId) {
      this.interruptedResultPending = true;
    }
    // Only what the turn is blocking on. Background tasks, and tasks
    // launched inside them (flagged nested), keep running.
    const turnKey = this.sessionKey()!;
    sendTaskStops(liveQuery, this.deps.backgroundWork.outstanding(turnKey).filter((task) => this.isTurnTask(turnKey, task)));
    const cancelled = new Set<string>();
    for (const id of ours) {
      if (await cancelQueuedMessage(liveQuery, id)) {
        cancelled.add(id);
      }
    }
    if (unreadAdoptedId && ours.every((id) => cancelled.has(id))) {
      // The adopted turn never started and nothing of ours is left queued.
      this.restoreHold();
      return true;
    }
    if (unreadAdoptedId) {
      this.interruptedResultPending = true;
    }
    // The interrupted turn's own result decides the hold again.
    this.releaseRequestedWhileAdopting = false;
    const receipt = await liveQuery.interrupt().catch((error: unknown) => {
      console.warn(`[Claude SDK] Interrupting the turn of session ${this.sessionKey()} failed:`, errorMessage(error));
      return undefined;
    });
    const stillQueued = readStillQueued(receipt);
    for (const id of ours) {
      if (cancelled.has(id)) {
        continue;
      }
      // A CLI without a receipt gives no word on what survived the interrupt.
      if (stillQueued === null) {
        this.doomedIds.add(id);
      } else if (stillQueued.includes(id) && !(await cancelQueuedMessage(liveQuery, id))) {
        this.doomedIds.add(id);
      }
    }
    // Backstop in case the interrupted turn's result never comes — unless
    // the process exited meanwhile and its dispose cleared every timer.
    if (!this.idleReleaseTimer && !this.loopEnded) {
      this.scheduleRelease();
    }
    return true;
  }

  /**
   * [local] Before a full Stop interrupts the process: an adopted message that
   * was pushed but not read yet would otherwise run after the Stop. Cancelled
   * in the CLI's queue when possible; whatever the CLI does not cancel is
   * interrupted the moment it starts and shows nothing. The adopting run
   * still returns when the process exits, as on any full Stop.
   */
  async cancelPendingAdopted(): Promise<void> {
    const unreadId = this.unreadAdoptedId;
    if (!unreadId) {
      return;
    }
    this.doomedIds.add(unreadId);
    this.markAdoptedRead();
    this.clearAdoptWatchdog();
    if (await cancelQueuedMessage(this.instance, unreadId)) {
      this.doomedIds.delete(unreadId);
    }
  }

  /**
   * [local] "Stop all background work": every task is stopped. With no turn of
   * the user's running, the process is let go as well, which also ends work
   * the tracker cannot see (a ScheduleWakeup, a cron); a running turn carries
   * on and its own end decides the hold again. False when there was nothing
   * to stop. A run that is not adoptable only has its tracked tasks stopped.
   */
  stopAllBackground(): boolean {
    const key = this.sessionKey();
    if (!key) {
      return false;
    }
    const tasks = this.deps.backgroundWork.outstanding(key);
    if (!this.adoptable) {
      sendTaskStops(this.instance, tasks);
      return tasks.length > 0;
    }
    const idle = this.reported && !this.adoptInFlight;
    if (tasks.length === 0 && !(idle && this.hold.held)) {
      return false;
    }
    const stopped = stopTasks(this.instance, tasks);
    if (idle) {
      void stopped.then(() => this.letGoIfIdle());
    }
    return true;
  }

  // [local] Once the stops have landed: lets the process go, unless a turn
  // started meanwhile, whose own end then decides the hold.
  private letGoIfIdle(): void {
    if (!this.reported || this.adoptInFlight) {
      return;
    }
    this.hold.release();
    this.hold.forgiveRelays();
    this.clearRelayGrace();
    this.maybeReleasePromptStream();
  }

  // ---- Settling turns -------------------------------------------------------

  // Settles a turn whose `result` has arrived: tells the client the turn is
  // over, then holds the process for background work or lets it go.
  // [local] `failure` ends an adopted turn whose message was never read.
  private settleTurnResult(failure: string | null = null): void {
    const ws = this.writer;
    // [local] The adopted turn's own end: reported on the adopting run's
    // writer, and only then is that run let go (finishAdoptedTurn below).
    const settlingAdopted = this.turn.owner === 'adopted' && this.turn.read;
    if (settlingAdopted) {
      this.turn = { owner: 'run' };
      this.releaseRequestedWhileAdopting = false;
    }
    // The turn is done as far as the client is concerned.
    const abortPending = this.aborted;
    const stillOutstanding = this.deps.backgroundWork.hasOutstanding(this.sessionKey()!);
    // [local] A relay turn ends here, reported now or (stopped) already.
    const settlingRelay = this.turn.owner === 'relay';
    if (settlingRelay) {
      this.turn = { owner: 'run' };
    }
    if (!this.reported && !abortPending) {
      this.reported = true;
      const complete = createCompleteMessage({ provider: 'claude', sessionId: this.eventSessionId(), exitCode: failure ? 1 : 0 });
      // [local] A background agent's approval may still be pending; the
      // client drops every prompt on `complete` unless it is listed here.
      ws.send(settlingAdopted || settlingRelay
        ? { ...complete, pendingPermissions: this.deps.listPendingApprovals(this.appSessionId() || '') }
        : complete);
      if (settlingRelay && !failure) {
        // [local] Not a run of the user's that stopped: the background work
        // reported in, and when it was the last of it, that is the notice the
        // user gets, as before relay turns were reported.
        if (this.hold.held && !stillOutstanding) {
          this.notifyBackgroundWorkCompleted();
        }
      } else if (failure) {
        notifyRunFailed({
          userId: ws?.userId || null,
          provider: 'claude',
          sessionId: this.appSessionId(),
          sessionName: this.sessionSummary,
          error: new Error(failure)
        });
      } else {
        notifyRunStopped({
          userId: ws?.userId || null,
          provider: 'claude',
          sessionId: this.appSessionId(),
          sessionName: this.sessionSummary,
          stopReason: 'completed'
        });
      }
    } else if (this.hold.held && !abortPending && !stillOutstanding) {
      // A result after the turn already reported complete means the work we
      // held the process open for has finished and pushed a follow-up turn —
      // the last of it, when nothing else is still running.
      this.notifyBackgroundWorkCompleted();
    }
    // Work started during this turn, or work from an earlier turn that has
    // not settled yet (a follow-up turn reports one task in while another is
    // still going), is still running. Hold the process open so it can finish
    // and report back in a follow-up turn; the ceiling is only a backstop for
    // work that never reports.
    //
    // The release when the last task settles is this same branch on the
    // follow-up turn the CLI pushes for it, not the settling event itself:
    // closing stdin at that moment would cut the turn that relays the task's
    // result.
    //
    // [local] After an adoption two more reasons hold the process: a task that
    // reported in still owes the relay turn the CLI queues for it, and work
    // held by the launch rule before the adoption is still running (see
    // HoldAccount.settle).
    const { hold, relayOnly } = this.hold.settle(stillOutstanding);
    if (hold) {
      this.scheduleRelease();
      if (relayOnly) {
        this.armRelayGrace();
      }
    } else {
      // Either nothing was backgrounded, or the background work just reported
      // in — let the CLI exit now, as it always has (unless a native side
      // question is still in flight; see `maybeReleasePromptStream`).
      this.maybeReleasePromptStream();
    }
    // [local] The complete went out above; only now may the adopting run
    // return (an aborted one returns when the process exits, as before).
    if (settlingAdopted && !abortPending) {
      this.finishAdoptedTurn();
    }
  }

  private notifyBackgroundWorkCompleted(): void {
    notifyBackgroundWorkCompleted({
      userId: this.writer?.userId || null,
      provider: 'claude',
      sessionId: this.appSessionId(),
      sessionName: this.sessionSummary
    });
  }

  // [local] A `result` that arrived before the CLI read the adopted message
  // ends a relay turn the CLI ran first. It is not the adopted turn, so no
  // complete and no release; the per-turn flags and the background completion
  // notice are settled as for any relay.
  private settleRelayBeforeAdoptedEcho(): void {
    const workDone = !this.aborted && !this.deps.backgroundWork.hasOutstanding(this.sessionKey()!);
    if (this.hold.settleRelayBeforeAdoptedEcho(workDone)) {
      this.notifyBackgroundWorkCompleted();
    }
  }

  // A turn that ended with steered messages still unread waits for the
  // follow-up turn the CLI starts for them. It starts at once (its `init`
  // arrives within milliseconds); the grace timer only covers a CLI that
  // drops them instead, so the run cannot sit "processing" until the idle
  // ceiling with nothing coming.
  private awaitSteerFollowUp(): void {
    if (this.steerFollowUpTimer) {
      clearTimeout(this.steerFollowUpTimer);
    }
    this.steerFollowUpTimer = setTimeout(() => {
      this.steerFollowUpTimer = null;
      console.warn(`[Claude SDK] Steered message(s) never started a follow-up turn for session ${this.sessionKey()}; ending the run.`);
      this.pendingSteerIds.clear();
      this.settleTurnResult();
    }, STEER_FOLLOW_UP_GRACE_MS);
    this.steerFollowUpTimer.unref();
  }

  // ---- The stream -------------------------------------------------------------

  /** Runs the process's stream to its end, then reports how the run ended. */
  async drive(): Promise<void> {
    console.log('Starting async generator loop for session:', this.capturedSessionId || 'NEW');
    for await (const rawMessage of this.instance) {
      this.handleMessage(rawMessage as AnyRecord);
    }
    this.finishRun();
  }

  private handleMessage(message: AnyRecord): void {
    const ws = this.writer;
    // Capture session ID from first message
    if (message.session_id && !this.capturedSessionId) {
      this.capturedSessionId = message.session_id;
      this.deps.sessions.register(this.sessionKey()!, this);
      ws.setSessionId?.(this.capturedSessionId!);
      // Send session-created event only once for sessions with nothing to resume
      if (!this.providerSessionId && !this.sessionCreatedSent) {
        this.sessionCreatedSent = true;
        ws.send(createNormalizedMessage({ kind: 'session_created', newSessionId: this.capturedSessionId, sessionId: this.capturedSessionId, provider: 'claude' }));
      }
    }

    if (this.retirement) {
      this.handleWhileRetiring(message);
      return;
    }

    // [local] Whether the CLI is inside a turn of its own. The adopted
    // message's pickup watchdog is suspended while it is, and otherwise
    // measures silence, so any message pushes it back.
    if (message.type === 'system' && message.subtype === 'init') {
      this.beginCliTurn();
      this.outputTokens.resetTurn();
    } else if (message.type === 'result') {
      this.cliTurnActive = false;
      this.outputTokens.resetTurn();
    }
    if (this.unreadAdoptedId && this.adoptWatchdogActive) {
      this.armAdoptWatchdog();
    }
    // [local] Keeps `foregroundToolCalls` current: a main-thread tool_use
    // starts a call, its tool_result (not an echo of stdin) ends it.
    trackForegroundToolCalls(message, this.foregroundToolCalls);

    // [local] Nothing of a stopped message's turn is counted. Stream events
    // (`includePartialMessages`) exist for the count alone: the transcript
    // rows come from the complete messages that follow them.
    if (!this.doomedTurnActive) {
      this.outputTokens.observe(message);
    }
    if (message.type === 'stream_event') {
      return;
    }

    // The CLI's echo of a message it read from stdin (see `extraArgs`).
    if (message.type === 'user' && message.isReplay === true) {
      this.handleEcho(message);
      return;
    }

    if (message.type === 'rate_limit_event') {
      this.deps.planUsage.observeRateLimit(message.rate_limit_info);
    }

    this.forward(message);
    this.reportTokenBudget(message);
    this.trackWork(message);

    if (message.type === 'result') {
      this.handleResult();
    } else if (this.idleReleaseTimer) {
      // Background activity after the turn — push the countdown back out.
      this.scheduleRelease();
    }
  }

  // [local] A retiring process keeps its task bookkeeping, so the tasks it
  // still reports settle in the tracker and on their cards; nothing of its
  // turns is shown. `cliTurnActive` tells `windDown` whether to interrupt.
  private handleWhileRetiring(message: AnyRecord): void {
    if (message.type === 'system' && message.subtype === 'init') {
      this.cliTurnActive = true;
    } else if (message.type === 'result') {
      this.cliTurnActive = false;
    }
    if (message.type === 'system' && this.isRegistered()) {
      this.deps.backgroundWork.apply(this.sessionKey()!, message);
      this.forward(message, isTaskStatus);
    }
  }

  // The CLI has started a turn (its `init`).
  private beginCliTurn(): void {
    // [local] A turn the CLI starts on its own once the last one was reported
    // complete (background work reporting in) is announced as a turn: the
    // gateway runs the session's run again until its `complete`, so a Stop, a
    // steer, the indicator and the queue treat it like any reply. Not an
    // adopted message's turn (adoptInFlight), and nothing on a process that
    // is being aborted. While a message a Stop could not cancel may still
    // start (doomedIds), a turn could be that message's, which is stopped the
    // moment it is read and must show nothing: such a turn is left
    // unannounced, as every relay turn was before.
    if (
      this.adoptable
      && this.reported
      && !this.adoptInFlight
      && this.turn.owner !== 'relay'
      && !this.interruptedResultPending
      && this.doomedIds.size === 0
      && !this.aborted
      && this.retirement === null
    ) {
      this.turn = { owner: 'relay' };
      this.reported = false;
      this.assistantBudgetSent = false;
      this.writer.send(createNormalizedMessage({ kind: 'turn_started', origin: 'background', sessionId: this.eventSessionId(), provider: 'claude' }));
    }
    // The follow-up turn for unread steered messages has started; its own
    // `result` ends the run.
    if (this.steerFollowUpTimer) {
      clearTimeout(this.steerFollowUpTimer);
      this.steerFollowUpTimer = null;
    }
    // [local] A relay turn the hold was waiting for has started.
    this.clearRelayGrace();
    this.cliTurnActive = true;
  }

  private handleEcho(message: AnyRecord): void {
    const echoedId = typeof message.uuid === 'string' ? message.uuid : '';
    // [local] A message a Stop could not cancel has started after all: stop
    // it at once, and show nothing of its turn.
    if (this.doomedIds.delete(echoedId)) {
      this.pendingSteerIds.delete(echoedId);
      this.doomedTurnActive = true;

      Promise.resolve()
        .then(() => this.instance.interrupt())
        .catch((error) => {
          console.error(`Error interrupting a stopped message for session ${this.sessionKey()}:`, errorMessage(error));
        });
      return;
    }
    // [local] The CLI has read the adopted message: its turn is under way.
    // Not shown, because the client already shows the row it sent.
    if (this.unreadAdoptedId && echoedId === this.unreadAdoptedId) {
      this.markAdoptedRead();
      this.clearAdoptWatchdog();
      return;
    }
    this.pendingSteerIds.delete(echoedId);
    if (this.steeredMessageIds.has(echoedId)) {
      if (this.steerFollowUpTimer && this.pendingSteerIds.size === 0) {
        clearTimeout(this.steerFollowUpTimer);
        this.steerFollowUpTimer = null;
      }
      // Shown now, where Claude read it, on every tab watching the run.
      for (const steered of this.context.normalizeMessage(transformMessage(message), this.eventSessionId())) {
        // A message read mid-turn is stored as an attachment of the turn,
        // not a user row of its own, so it is no anchor for editing.
        delete steered.transcriptAnchorId;
        // [local] Nothing of a stopped message's turn is shown.
        if (!this.doomedTurnActive) {
          this.writer.send(steered);
        }
      }
    }
  }

  // Transform and normalize message via adapter, and send on what `admits`.
  private forward(message: AnyRecord, admits: (normalized: NormalizedMessage) => boolean = () => true): void {
    const transformedMessage = transformMessage(message);
    const normalized = this.context.normalizeMessage(transformedMessage, this.eventSessionId()).filter(admits);
    for (const msg of normalized) {
      // Preserve parentToolUseId from SDK wrapper for subagent tool grouping
      if (transformedMessage.parentToolUseId && !msg.parentToolUseId) {
        msg.parentToolUseId = transformedMessage.parentToolUseId;
      }
      if (isSubagentPromptEcho(msg)) {
        continue;
      }
      // [local] Nothing of a stopped message's turn is shown.
      if (this.doomedTurnActive) {
        continue;
      }
      this.writer.send(msg);
    }
  }

  private reportTokenBudget(message: AnyRecord): void {
    if (
      message.type === 'assistant'
      && !message.parent_tool_use_id
      && typeof message.message?.model === 'string'
      && message.message.model !== '<synthetic>'
    ) {
      this.mainThreadModel = message.message.model;
    }

    // Only a turn's `result` states the window of the model that served it.
    // [local] What the CLI states after the turn (measureContext) outranks it.
    const turnContextWindow = readReportedContextWindow(message, this.mainThreadModel);
    const limitChanged = turnContextWindow !== null
      && this.adoptContextLimit(contextLimitOfModelWindow(turnContextWindow), message.session_id);

    // Extract and send token budget updates from assistant usage payloads,
    // falling back to the turn's cumulative bill only for SDK builds that
    // report no per-assistant usage at all.
    let tokenBudgetData = extractTokenBudget(message, this.contextLimit)
      || (this.assistantBudgetSent ? null : extractCumulativeTokenBudget(message, this.contextLimit));
    if (!tokenBudgetData && limitChanged && this.lastSentTokenBudget) {
      // The reading stands; only what it is measured against was wrong.
      tokenBudgetData = { ...this.lastSentTokenBudget, ...limitReadings(this.contextLimit) };
    }
    // [local] ...and none of a stopped message's budget readings.
    if (this.doomedTurnActive) {
      return;
    }
    if (tokenBudgetData) {
      if (message.type === 'assistant') {
        this.assistantBudgetSent = true;
      }
      this.sendTokenBudget(tokenBudgetData);
    }
    if (message.type === 'result' && !message.parent_tool_use_id) {
      void this.measureContext();
    }
  }

  /** Publishes a budget, unless the client already has that reading: every frame replaces its state. */
  private sendTokenBudget(budget: TokenBudget): void {
    if (isSameTokenBudget(this.lastSentTokenBudget, budget)) {
      return;
    }
    this.lastSentTokenBudget = budget;
    this.writer.send(createNormalizedMessage({ kind: 'status', text: 'token_budget', tokenBudget: budget, sessionId: this.eventSessionId(), provider: 'claude' }));
  }

  /**
   * Records where the session's context fills up, for this process and the
   * session's later runs and history. Returns whether what the meter measures
   * against changed; a history page cached before then carries the old total.
   */
  private adoptContextLimit(limit: ContextLimit, nativeSessionId?: string): boolean {
    const previous = limitReadings(this.contextLimit);
    this.contextLimit = rememberClaudeContextLimit(
      nativeSessionId || this.capturedSessionId || '',
      mergeContextLimit(this.contextLimit, limit),
    );
    const next = limitReadings(this.contextLimit);
    const changed = previous.total !== next.total || previous.window !== next.window || previous.compactsAt !== next.compactsAt;
    if (changed && this.sessionKey()) {
      sessionHistoryCache.invalidate(this.sessionKey()!);
    }
    return changed;
  }

  /**
   * [local] After a main-thread turn, asks the CLI what the session holds and
   * where it compacts (docs/fork/CONTEXT_METER.md), and re-sends the budget
   * measured against that: 100% on the meter is where the CLI compacts.
   */
  private async measureContext(): Promise<void> {
    const query = this.liveQuery();
    if (!query?.getContextUsage) {
      return;
    }
    let reply: unknown;
    try {
      reply = await query.getContextUsage({ detail: 'summary' });
    } catch (error) {
      warnContextUsageOnce(`the CLI did not answer: ${errorMessage(error)}`);
      return;
    }
    const reading = readCliContextUsage(reply);
    if (!reading) {
      warnContextUsageOnce('the CLI answered without a usable window');
      return;
    }
    this.adoptContextLimit(reading.limit);
    if (this.lastSentTokenBudget && !this.doomedTurnActive) {
      this.sendTokenBudget({ ...this.lastSentTokenBudget, used: reading.used, ...limitReadings(this.contextLimit) });
    }
  }

  private trackWork(message: AnyRecord): void {
    const key = this.sessionKey()!;
    // Before the tracker applies it: a task that reports in leaves it then.
    this.hold.observe(message, () => this.deps.backgroundWork.outstanding(key)
      .some((task) => task.taskId === message.task_id && !task.nested));
    // [local] An aborted process's late task events would bring back tasks
    // the abort already dropped with its session entry.
    if (!this.aborted) {
      this.deps.backgroundWork.apply(key, message);
    }

    // A task the user stopped gets no follow-up turn from the CLI — only its
    // `stopped` notification — so when that was the last outstanding task
    // nothing will ever push the `result` the release below waits for, and
    // the process would sit until the idle ceiling. Release it here. A
    // completed task is different: the CLI relays its result in a turn of
    // its own, which closing stdin now would cut short.
    if (
      this.hold.held
      && message.type === 'system'
      && message.subtype === 'task_notification'
      && message.status === 'stopped'
      && !this.deps.backgroundWork.hasOutstanding(key)
    ) {
      this.hold.release();
      this.maybeReleasePromptStream();
    }
  }

  private handleResult(): void {
    if (this.doomedTurnActive) {
      // [local] The end of a stopped message's turn: it owes no complete (the
      // Stop reported one) and no relay.
      this.doomedTurnActive = false;
      this.settleTurnResult();
      return;
    }
    if (this.unreadAdoptedId) {
      // [local] A relay turn the CLI ran before reading the adopted message;
      // the adopted turn is still to come.
      this.settleRelayBeforeAdoptedEcho();
      return;
    }
    if (this.pendingSteerIds.size > 0 && !this.aborted) {
      // The turn ended before Claude reached a tool-call boundary, so the
      // steered messages it never read are still queued in the CLI, which
      // runs them as a follow-up turn on this same process. The run is not
      // over for the client yet, and stdin must stay open for that turn.
      this.awaitSteerFollowUp();
      return;
    }
    this.settleEndedTurn();
  }

  private settleEndedTurn(): void {
    // [local] A turn ending after the last one was reported complete (other
    // than one a Stop interrupted) is a relay paying its debt, and so is a
    // relay turn that was announced, stopped or not.
    if (this.turn.owner === 'relay' || (this.reported && !this.interruptedResultPending)) {
      this.hold.payRelay();
    }
    this.interruptedResultPending = false;
    this.settleTurnResult();
  }

  // ---- How the run ends -------------------------------------------------------

  // The stream ended: leave the registry (only while the entry is still this
  // process's: a full Stop dropped it already), then send the terminal
  // completion event unless the turn already reported it.
  private finishRun(): void {
    this.loopEnded = true;
    const ws = this.writer;
    this.leaveRegistry();

    // [local] A retired process winds down silently: the client-facing
    // events belong to the run that replaced it.
    const retired = this.retirement !== null;

    // Skipped for aborted runs, whose terminal `complete` (aborted: true) was
    // already sent by abort-session, and for runs that already reported
    // completion when their `result` arrived.
    const wasAborted = !retired && this.aborted;
    // [local] The process ended with an adopted message it never read: that
    // message was not answered, so its run ends as failed, not completed.
    const unreadAdoptedId = this.unreadAdoptedId;
    this.clearAdoptWatchdog();
    if (!this.reported && !retired) {
      this.reported = true;
      if (!wasAborted && unreadAdoptedId) {
        ws.send(createNormalizedMessage({ kind: 'error', content: ADOPTED_MESSAGE_NOT_PICKED_UP, sessionId: this.eventSessionId(), provider: 'claude' }));
        ws.send(createCompleteMessage({ provider: 'claude', sessionId: this.eventSessionId(), exitCode: 1 }));
        notifyRunFailed({
          userId: ws?.userId || null,
          provider: 'claude',
          sessionId: this.appSessionId(),
          sessionName: this.sessionSummary,
          error: new Error(ADOPTED_MESSAGE_NOT_PICKED_UP)
        });
      } else {
        if (!wasAborted) {
          ws.send(createCompleteMessage({ provider: 'claude', sessionId: this.eventSessionId(), exitCode: 0 }));
        }
        notifyRunStopped({
          userId: ws?.userId || null,
          provider: 'claude',
          sessionId: this.appSessionId(),
          sessionName: this.sessionSummary,
          stopReason: wasAborted ? 'aborted' : 'completed'
        });
      }
    }
    // [local] The adopting run, if any, returns now that its end is reported.
    this.finishAdoptedTurn();
  }

  /** The run failed (before or while streaming): report it unless a Stop or a newer run owns the outcome. */
  async fail(error: unknown): Promise<void> {
    this.loopEnded = true;
    console.error('SDK query error:', error);
    const ws = this.writer;

    // Clean up session on error — only while this run still owns the map
    // entry (a full Stop dropped it already).
    this.leaveRegistry();

    if (this.retirement) {
      // [local] Retired by the run that replaced it, which owns all further
      // client-facing events.
      return;
    }

    this.clearAdoptWatchdog();
    if (this.aborted) {
      // The abort already produced the terminal complete; a generator throw
      // caused by interrupt() is expected noise, not a user-facing error. It
      // is still a cancelled run, reported the same way as when the stream
      // ends after the interrupt.
      if (!this.reported) {
        notifyRunStopped({
          userId: ws?.userId || null,
          provider: 'claude',
          sessionId: this.appSessionId(),
          sessionName: this.sessionSummary,
          stopReason: 'aborted'
        });
      }
      return;
    }

    // Check if Claude CLI is installed for a clearer error message
    const installed = await this.context.isProviderInstalled();
    const errorContent = !installed
      ? 'Claude Code is not installed. Please install it first: https://docs.anthropic.com/en/docs/claude-code'
      : (error as Error).message;

    // Send error to WebSocket, then the terminal complete. A run that already
    // reported completion and then failed during its post-turn hold still
    // surfaces the error, but must not emit a second terminal complete.
    ws.send(createNormalizedMessage({ kind: 'error', content: errorContent, sessionId: this.eventSessionId(), provider: 'claude' }));
    if (!this.reported) {
      ws.send(createCompleteMessage({ provider: 'claude', sessionId: this.eventSessionId(), exitCode: 1 }));
    }
    notifyRunFailed({
      userId: ws?.userId || null,
      provider: 'claude',
      sessionId: this.appSessionId(),
      sessionName: this.sessionSummary,
      error
    });
  }

  // [local] The registry entry goes, and the tasks still tracked under it end
  // with it: they are reported as stopped on this process's writer.
  private leaveRegistry(): void {
    if (this.isRegistered()) {
      this.reportTasksEnded(this.deps.sessions.remove(this.sessionKey()!));
    }
  }

  // No hold, follow-up, relay or pickup timer of this process fires after this.
  private clearTimers(): void {
    if (this.idleReleaseTimer) {
      clearTimeout(this.idleReleaseTimer);
      this.idleReleaseTimer = null;
    }
    if (this.steerFollowUpTimer) {
      clearTimeout(this.steerFollowUpTimer);
      this.steerFollowUpTimer = null;
    }
    this.clearAdoptWatchdog();
    this.clearRelayGrace();
  }

  /**
   * However the run ended: no timer may fire later (nor be armed again by a
   * Stop still awaiting a control request), an adopting run still waiting
   * returns, and stdin is closed — otherwise an aborted or failed run leaves
   * the CLI process (and its MCP servers) alive until the server exits.
   * [local] A spawned process that is still running once its stream ended is
   * closed after the exit grace.
   */
  dispose(): void {
    this.clearTimers();
    this.loopEnded = true;
    this.outputTokens.dispose();
    this.finishAdoptedTurn();
    this.releasePromptStream();
    this.exit.streamEnded();
    this.exit.closeAfterGrace(() => this.instance.close());
  }
}
