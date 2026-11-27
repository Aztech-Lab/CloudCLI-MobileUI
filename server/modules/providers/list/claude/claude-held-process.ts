import crypto from 'crypto';

import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

import {
  startsBackgroundWork,
  trackForegroundToolCalls,
  type BackgroundWorkTracker,
} from '@/modules/providers/list/claude/claude-background-work.js';
import { buildPromptMessages, createHeldPromptStream } from '@/modules/providers/list/claude/claude-prompt-stream.js';
import {
  cancelQueuedMessage,
  CONTROL_REQUEST_TIMEOUT_MS,
  readStillQueued,
  requestBackgroundTasks,
  sendControlRequest,
  sendTaskStops,
  type ClaudeQuery,
  type CreateClaudeQuery,
} from '@/modules/providers/list/claude/claude-query-control.js';
import {
  BG_WAIT_CEILING_MS,
  mapCliOptionsToSDK,
  resolveBackgroundMaxHoldMs,
  resolveClaudeEffort,
  toEffortFlagSettings,
} from '@/modules/providers/list/claude/claude-sdk-options.js';
import {
  extractCumulativeTokenBudget,
  extractTokenBudget,
  readReportedContextWindow,
  type TokenBudget,
} from '@/modules/providers/list/claude/claude-token-budget.js';
import * as notifications from '@/modules/notifications/index.js';
import { sessionHistoryCache } from '@/modules/providers/services/session-history-cache.service.js';
import {
  getReportedClaudeContextWindow,
  rememberClaudeContextWindow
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
 * One live Claude CLI process and everything that happens in it: the run's
 * own turn, the hold for background work after it, steered messages, relay
 * turns the CLI starts when that work reports in, and ([local]) later sends
 * adopted into it as turns of their own. See docs/fork/BACKGROUND_WORK.md.
 */

/**
 * The run's writer: the WebSocket writer adds a socket swap for reconnects, and
 * [local] the chat gateway's writer can take over the sockets of the writer a
 * held process was streaming to when a new send adopts that process.
 */
export type ClaudeRuntimeWriter = ProviderRuntimeWriter & {
  updateWebSocket?(rawWs: unknown): void;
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
export type SteerRequest = {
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
 * [local] One attempt to adopt a held process. `cancelled` is set by a Stop
 * that lands before anything was pushed; `abandoned` settles at that moment so
 * a control request still in flight is not waited on. `decided` settles once
 * the attempt has pushed its message or given up, which is what a steer sent
 * meanwhile waits for.
 */
type AdoptAttempt = {
  cancelled: boolean;
  pushed: boolean;
  writer: ClaudeRuntimeWriter;
  decided: Promise<void>;
  markDecided: () => void;
  abandoned: Promise<void>;
  abandon: () => void;
};

function createAdoptAttempt(writer: ClaudeRuntimeWriter): AdoptAttempt {
  let markDecided!: () => void;
  let abandon!: () => void;
  const decided = new Promise<void>((resolve) => { markDecided = resolve; });
  const abandoned = new Promise<void>((resolve) => { abandon = resolve; });
  return { cancelled: false, pushed: false, writer, decided, markDecided, abandoned, abandon };
}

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
export type HeldProcessRegistry = {
  get(sessionKey: string): HeldClaudeProcess | undefined;
  register(sessionKey: string, process: HeldClaudeProcess): void;
  remove(sessionKey: string): void;
};

export type HeldProcessDeps = {
  sessions: HeldProcessRegistry;
  backgroundWork: BackgroundWorkTracker;
  /** The permission prompts still open for a session, for a `complete` to carry. */
  listPendingApprovals(sessionId: string): AnyRecord[];
};

/** What `start` needs once the SDK options are built. */
export type HeldProcessStart = {
  createQuery: CreateClaudeQuery;
  sdkOptions: AnyRecord;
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
  // Interrupted because a newer run took over the session id (see the
  // registry). The run loop must stay silent on wind-down: the map entry, the
  // abort flag, and all client-facing events belong to the new run.
  superseded = false;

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
  // Set when a turn starts background work, cleared when the next `result`
  // arrives — only turns with work still outstanding hold their process open.
  private backgroundWorkPending = false;
  // Set when the stream reports a task starting during this turn. Task events
  // are the exact word on what is still running, so when the turn produced
  // any, the tracker decides the hold; `startsBackgroundWork` is the fallback
  // for tools that emit none (Monitor, ScheduleWakeup, CronCreate, TaskCreate)
  // and for an SDK that does not report tasks at all.
  private sawTaskEventThisTurn = false;
  // True while the process is being held open for background work, so a later
  // `result` can be recognised as that work reporting back.
  private heldForBackgroundWork = false;

  // ---- Token budget ---------------------------------------------------------

  // Set once a turn publishes a budget read from an assistant message, so the
  // turn-ending `result` is only mined for usage when nothing better arrived.
  private assistantBudgetSent = false;
  // The window the SDK reported for this session's model (a resumed session
  // starts from the one its last run reported), the model the main thread's
  // assistant rows name, and the budget last published — re-sent with the
  // right total when the turn's `result` is the first to state the window.
  private reportedContextWindow: number | null;
  private mainThreadModel: string | null = null;
  private lastSentTokenBudget: TokenBudget | null = null;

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
  private everAdopted = false;
  // After the first adoption: task reports whose relay turn has not run yet.
  // Closing stdin while one is owed would cut that relay short.
  private relaysOwed = 0;
  private relayGraceTimer: ReturnType<typeof setTimeout> | null = null;
  // Whether the last hold rested on the launch rule alone (a ScheduleWakeup,
  // CronCreate, ... with no task events), and whether the adopted turn has to
  // keep that hold: the tracker knows nothing of such work.
  private lastHoldWasStatic = false;
  private carriedStaticHold = false;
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

  private sdkOptions: AnyRecord = {};
  private effortModels: ProviderModelsDefinition | null = null;
  // [local] For the live changes an adoption makes.
  private appliedModel: unknown;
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
    this.reportedContextWindow = getReportedClaudeContextWindow(this.providerSessionId) ?? null;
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
    if (Array.isArray(this.sdkOptions.disallowedTools)) {
      this.sdkOptions.disallowedTools = this.sdkOptions.disallowedTools.filter((allowed: string) => allowed !== entry);
    }
  }

  // ---- Stdin and the hold ---------------------------------------------------

  /** Closes the held stdin; the CLI winds down. */
  releaseInput(): void {
    this.inputReleased = true;
    this.releasePromptStream();
  }

  /** Whether the registry's entry for this session is this process, live with stdin open. */
  private isLive(): boolean {
    const key = this.sessionKey();
    return Boolean(key) && this.deps.sessions.get(key!) === this && this.status === 'active' && !this.inputReleased;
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
  // The registry entry under this session's key may belong to a newer run
  // that superseded this one; the registry already released this process's
  // stdin when it did. Only this process's own entry is read or written;
  // otherwise this run's own stream is closed directly.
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
      this.releasePromptStream();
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
      // [local] Tasks still running at the long bound are stopped first, while
      // stdin is open, as releaseHeldSession does: the CLI would otherwise wait
      // for its agents as long again after the release.
      const key = this.sessionKey();
      if (key && this.isRegistered() && this.deps.backgroundWork.hasOutstanding(key)) {
        console.warn(`[Claude SDK] Background work of session ${key} said nothing for the hold bound; stopping it.`);
        sendTaskStops(this.instance, this.deps.backgroundWork.outstanding(key));
      }
      this.maybeReleasePromptStream(true);
    }, tasksRunning ? resolveBackgroundMaxHoldMs() : BG_WAIT_CEILING_MS);
    // Never let the hold keep the server process alive on its own.
    this.idleReleaseTimer.unref();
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
      this.relaysOwed = 0;
      this.maybeReleasePromptStream();
    }, STEER_FOLLOW_UP_GRACE_MS);
    this.relayGraceTimer.unref();
  }

  /** A Stop that lands while an adoption is still being set up: nothing is pushed, and the attempt stops waiting. */
  cancelAdoption(): void {
    const attempt = this.attempt;
    if (attempt && !attempt.pushed && !attempt.cancelled) {
      attempt.cancelled = true;
      attempt.abandon();
    }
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
  // whatever it answered) leaves an entry in `undo`, which the caller runs
  // should the attempt end without a push. Those entries put the previous
  // values back on a best-effort basis.
  private async applyLiveOptions(request: AdoptRequest, attempt: AdoptAttempt, undo: Array<() => void>): Promise<boolean> {
    const sdkOptions = this.sdkOptions;
    const liveQuery = this.instance;
    // Sent only while the process still takes input: the SDK drops a request
    // written after its stdin ended, which then counts as refused.
    const control = (send: () => Promise<unknown>) =>
      (this.isLive() ? sendControlRequest(send, attempt.abandoned) : Promise.resolve(false));
    // Not tied to the attempt (it has been abandoned by then), and fire and
    // forget: a revert that fails only leaves what the failed adoption set.
    const revert = (send: () => Promise<unknown>) => {
      if (this.isLive()) {
        void sendControlRequest(send);
      }
    };
    const requestedModel = request.options.model;
    const resolvedModel = await request.context.resolveResumeModel(this.sessionId, requestedModel);
    if (attempt.cancelled) {
      return false;
    }
    let models = this.effortModels!;
    try {
      models = await request.context.getProviderModels();
    } catch (error) {
      console.warn('[Claude SDK] Unable to load provider models for effort validation:', error);
    }
    if (attempt.cancelled) {
      return false;
    }
    const next = mapCliOptionsToSDK({
      ...request.options,
      providerSessionId: request.providerSessionId,
      model: resolvedModel || requestedModel,
      effortModels: models,
    });

    const currentMode = typeof sdkOptions.permissionMode === 'string' ? sdkOptions.permissionMode : 'default';
    const nextMode = typeof next.permissionMode === 'string' ? next.permissionMode : 'default';
    const hadPermissionMode = Object.prototype.hasOwnProperty.call(sdkOptions, 'permissionMode');
    const previousPermissionMode = sdkOptions.permissionMode;
    const previousAllowed = Array.isArray(sdkOptions.allowedTools) ? [...sdkOptions.allowedTools] : sdkOptions.allowedTools;
    const previousDisallowed = Array.isArray(sdkOptions.disallowedTools) ? [...sdkOptions.disallowedTools] : sdkOptions.disallowedTools;
    undo.push(() => {
      if (hadPermissionMode) {
        sdkOptions.permissionMode = previousPermissionMode;
      } else {
        delete sdkOptions.permissionMode;
      }
      // Tools a person allowed with "remember" meanwhile stay allowed.
      sdkOptions.allowedTools = Array.isArray(previousAllowed)
        ? Array.from(new Set([...previousAllowed, ...this.rememberedEntries]))
        : previousAllowed;
      sdkOptions.disallowedTools = Array.isArray(previousDisallowed)
        ? previousDisallowed.filter((entry: string) => !this.rememberedEntries.has(entry))
        : previousDisallowed;
    });
    let modeApplied = currentMode === nextMode;
    if (!modeApplied) {
      undo.push(() => revert(() => liveQuery.setPermissionMode(currentMode)));
      modeApplied = await control(() => liveQuery.setPermissionMode(nextMode));
      if (attempt.cancelled) {
        return false;
      }
      if (!modeApplied && isStricterPermissionMode(nextMode, currentMode)) {
        console.warn(`[Claude SDK] Could not switch the held process of session ${this.sessionKey()} from ${currentMode} to ${nextMode}; not adopting it.`);
        return false;
      }
    }
    if (modeApplied) {
      // canUseTool reads these: once the process runs in the new mode, so do
      // the tool checks (a bypass process adopted in default mode must ask
      // again). Tools a person allowed with "remember" stay allowed.
      if (next.permissionMode) {
        sdkOptions.permissionMode = next.permissionMode;
      } else {
        delete sdkOptions.permissionMode;
      }
      sdkOptions.allowedTools = Array.from(new Set([...(next.allowedTools || []), ...this.rememberedEntries]));
      sdkOptions.disallowedTools = (next.disallowedTools || []).filter((entry: string) => !this.rememberedEntries.has(entry));
    }

    if (next.model !== this.appliedModel) {
      const previousModel = this.appliedModel;
      undo.push(() => {
        this.appliedModel = previousModel;
        revert(() => liveQuery.setModel(previousModel as string | undefined));
      });
      if (await control(() => liveQuery.setModel(next.model))) {
        this.appliedModel = next.model;
      }
      if (attempt.cancelled) {
        return false;
      }
    }

    const nextEffort = resolveClaudeEffort(next.model, request.options.effort, models);
    if (nextEffort !== this.appliedEffort) {
      const previousEffort = this.appliedEffort;
      undo.push(() => {
        this.appliedEffort = previousEffort;
        revert(() => liveQuery.applyFlagSettings(toEffortFlagSettings(previousEffort)));
      });
      if (await control(() => liveQuery.applyFlagSettings(toEffortFlagSettings(nextEffort)))) {
        this.appliedEffort = nextEffort;
      }
      if (attempt.cancelled) {
        return false;
      }
    }
    return true;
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
      return { adopted: false };
    }
    // A cleared context points the session row at a new provider id (or
    // none). Answering from this process would bring the old context back,
    // and handing the stream over would map the old id onto the session.
    if (!request.providerSessionId || request.providerSessionId !== this.capturedSessionId) {
      return { adopted: false };
    }
    const requestedId = request.messageId;
    const messageId = UUID_PATTERN.test(requestedId) && !this.steeredMessageIds.has(requestedId) && !this.adoptedMessageIds.has(requestedId)
      ? requestedId
      : crypto.randomUUID();
    const cancelledOutcome: AdoptOutcome = { adopted: true, done: Promise.resolve() };
    const attempt = createAdoptAttempt(request.writer);
    this.attempt = attempt;
    this.releaseRequestedWhileAdopting = false;
    // Undoes the live option changes should the attempt end without a push.
    const undoLiveOptions: Array<() => void> = [];
    try {
      const [message] = await buildPromptMessages(request.command, request.images, request.files, this.options.cwd);
      if (attempt.cancelled) {
        return cancelledOutcome;
      }
      if (!message || !mayAdopt()) {
        return { adopted: false };
      }
      const applied = await this.applyLiveOptions(request, attempt, undoLiveOptions);
      if (attempt.cancelled) {
        return cancelledOutcome;
      }
      if (!applied || !mayAdopt()) {
        return { adopted: false };
      }

      // From here to the push nothing awaits, so a Stop sees either the
      // attempt still being set up or the message pushed.
      const previousWriter = this.writer;
      const saved = {
        turn: this.turn,
        reported: this.reported,
        assistantBudgetSent: this.assistantBudgetSent,
        releaseDeferred: this.releaseDeferred,
        sawTaskEventThisTurn: this.sawTaskEventThisTurn,
        backgroundWorkPending: this.backgroundWorkPending,
        idleArmed: this.idleReleaseTimer !== null,
      };
      request.writer.adoptConnectionsFrom?.(previousWriter);
      this.writer = request.writer;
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
      this.carriedStaticHold = this.heldForBackgroundWork && this.lastHoldWasStatic;
      this.sawTaskEventThisTurn = false;
      this.backgroundWorkPending = false;
      const done = new Promise<void>((resolve) => { this.resolveAdoptDone = resolve; });

      if (!this.pushPromptMessage({ ...message, uuid: messageId })) {
        this.writer = previousWriter;
        // Back to what it was: done, or a relay under way.
        this.turn = saved.turn;
        this.reported = saved.reported;
        this.assistantBudgetSent = saved.assistantBudgetSent;
        this.releaseDeferred = saved.releaseDeferred;
        this.sawTaskEventThisTurn = saved.sawTaskEventThisTurn;
        this.backgroundWorkPending = saved.backgroundWorkPending;
        this.carriedStaticHold = false;
        this.resolveAdoptDone = null;
        if (saved.idleArmed) {
          this.scheduleRelease();
        }
        return { adopted: false };
      }
      attempt.pushed = true;
      this.attempt = null;
      this.everAdopted = true;
      this.adoptedMessageIds.add(messageId);
      this.startAdoptWatchdog();
      return { adopted: true, done };
    } finally {
      attempt.markDecided();
      if (!attempt.pushed) {
        // Cancelled or refused: put the process back the way it was.
        for (const undo of undoLiveOptions) {
          undo();
        }
      }
      if (!attempt.pushed && this.attempt === attempt) {
        this.attempt = null;
        if (this.releaseRequestedWhileAdopting) {
          this.releaseRequestedWhileAdopting = false;
          this.maybeReleasePromptStream();
        }
      }
    }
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
    if (tasks.length === 0 && !(idle && this.heldForBackgroundWork)) {
      return false;
    }
    sendTaskStops(this.instance, tasks);
    if (idle) {
      this.heldForBackgroundWork = false;
      this.relaysOwed = 0;
      this.clearRelayGrace();
      this.maybeReleasePromptStream();
    }
    return true;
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
        if (this.heldForBackgroundWork && !stillOutstanding) {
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
    } else if (this.heldForBackgroundWork && !abortPending && !stillOutstanding) {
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
    // When the turn reported its tasks, the tracker is the whole truth: an
    // Agent call without `run_in_background` is scored as background by
    // `startsBackgroundWork`, but the CLI runs it in the foreground and it has
    // settled before this `result` — holding for it kept a process alive for
    // the full ceiling with nothing outstanding.
    const holdForWork = this.sawTaskEventThisTurn ? stillOutstanding : this.backgroundWorkPending || stillOutstanding;
    // [local] After an adoption two more reasons hold the process: a task that
    // reported in still owes the relay turn the CLI queues for it, and work
    // held by the launch rule before the adoption (which the tracker cannot
    // see) is still running. Both are always false for a process that was
    // never adopted.
    const holdForRelay = this.everAdopted && this.relaysOwed > 0;
    const holdForTurn = holdForWork || this.carriedStaticHold || holdForRelay;
    this.lastHoldWasStatic = (holdForWork && !stillOutstanding) || this.carriedStaticHold;
    this.carriedStaticHold = false;
    this.backgroundWorkPending = false;
    this.sawTaskEventThisTurn = false;
    if (holdForTurn) {
      this.heldForBackgroundWork = true;
      this.scheduleRelease();
      if (!holdForWork && !this.lastHoldWasStatic) {
        this.armRelayGrace();
      }
    } else {
      // Either nothing was backgrounded, or the background work just reported
      // in — let the CLI exit now, as it always has (unless a native side
      // question is still in flight; see `maybeReleasePromptStream`).
      this.heldForBackgroundWork = false;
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
    if (this.everAdopted) {
      this.relaysOwed = Math.max(0, this.relaysOwed - 1);
    }
    if (this.heldForBackgroundWork && !this.aborted && !this.deps.backgroundWork.hasOutstanding(this.sessionKey()!)) {
      this.heldForBackgroundWork = false;
      this.notifyBackgroundWorkCompleted();
    }
    this.backgroundWorkPending = false;
    this.sawTaskEventThisTurn = false;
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
      && message.type === 'system'
      && message.subtype === 'init'
      && this.reported
      && !this.adoptInFlight
      && this.turn.owner !== 'relay'
      && !this.interruptedResultPending
      && this.doomedIds.size === 0
      && !this.aborted
    ) {
      this.turn = { owner: 'relay' };
      this.reported = false;
      this.assistantBudgetSent = false;
      ws.send(createNormalizedMessage({ kind: 'turn_started', origin: 'background', sessionId: this.eventSessionId(), provider: 'claude' }));
    }

    // The follow-up turn for unread steered messages has started; its own
    // `result` ends the run.
    if (this.steerFollowUpTimer && message.type === 'system' && message.subtype === 'init') {
      clearTimeout(this.steerFollowUpTimer);
      this.steerFollowUpTimer = null;
    }
    // [local] A relay turn the hold was waiting for has started.
    if (this.relayGraceTimer && message.type === 'system' && message.subtype === 'init') {
      this.clearRelayGrace();
    }
    // [local] Whether the CLI is inside a turn of its own. The adopted
    // message's pickup watchdog is suspended while it is, and otherwise
    // measures silence, so any message pushes it back.
    if (message.type === 'system' && message.subtype === 'init') {
      this.cliTurnActive = true;
    } else if (message.type === 'result') {
      this.cliTurnActive = false;
    }
    if (this.unreadAdoptedId && this.adoptWatchdogActive) {
      this.armAdoptWatchdog();
    }
    // [local] Keeps `foregroundToolCalls` current: a main-thread tool_use
    // starts a call, its tool_result (not an echo of stdin) ends it.
    trackForegroundToolCalls(message, this.foregroundToolCalls);

    // The CLI's echo of a message it read from stdin (see `extraArgs`).
    if (message.type === 'user' && message.isReplay === true) {
      this.handleEcho(message);
      return;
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

  // Transform and normalize message via adapter, and send it on.
  private forward(message: AnyRecord): void {
    const transformedMessage = transformMessage(message);
    const normalized = this.context.normalizeMessage(transformedMessage, this.eventSessionId());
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
    const turnContextWindow = readReportedContextWindow(message, this.mainThreadModel);
    const contextWindowChanged = Boolean(turnContextWindow) && turnContextWindow !== this.reportedContextWindow;
    if (turnContextWindow) {
      this.reportedContextWindow = turnContextWindow;
      rememberClaudeContextWindow(message.session_id || this.capturedSessionId, turnContextWindow);
      if (contextWindowChanged && this.sessionKey()) {
        // A history page cached before this turn ended carries the old total.
        sessionHistoryCache.invalidate(this.sessionKey()!);
      }
    }

    // Extract and send token budget updates from assistant usage payloads,
    // falling back to the turn's cumulative bill only for SDK builds that
    // report no per-assistant usage at all.
    let tokenBudgetData = extractTokenBudget(message, this.reportedContextWindow)
      || (this.assistantBudgetSent ? null : extractCumulativeTokenBudget(message, this.reportedContextWindow));
    if (
      !tokenBudgetData
      && turnContextWindow
      && this.lastSentTokenBudget
      && this.lastSentTokenBudget.total !== turnContextWindow
    ) {
      // The reading stands; only the window it is measured against was wrong.
      tokenBudgetData = { ...this.lastSentTokenBudget, total: turnContextWindow };
    }
    // [local] ...and none of a stopped message's budget readings.
    if (tokenBudgetData && !this.doomedTurnActive) {
      if (message.type === 'assistant') {
        this.assistantBudgetSent = true;
      }
      this.lastSentTokenBudget = tokenBudgetData;
      this.writer.send(createNormalizedMessage({ kind: 'status', text: 'token_budget', tokenBudget: tokenBudgetData, sessionId: this.eventSessionId(), provider: 'claude' }));
    }
  }

  private trackWork(message: AnyRecord): void {
    const key = this.sessionKey()!;
    if (startsBackgroundWork(message)) {
      this.backgroundWorkPending = true;
    }
    if (message.type === 'system' && message.subtype === 'task_started') {
      this.sawTaskEventThisTurn = true;
    }
    // [local] After an adoption, a task of the session's own that reports in
    // (anything but a stop) owes the relay turn the CLI queues for it.
    if (
      this.everAdopted
      && message.type === 'system'
      && message.subtype === 'task_notification'
      && message.status !== 'stopped'
      && this.deps.backgroundWork.outstanding(key).some((task) => task.taskId === message.task_id && !task.nested)
    ) {
      this.relaysOwed += 1;
    }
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
      this.heldForBackgroundWork
      && message.type === 'system'
      && message.subtype === 'task_notification'
      && message.status === 'stopped'
      && !this.deps.backgroundWork.hasOutstanding(key)
    ) {
      this.heldForBackgroundWork = false;
      this.maybeReleasePromptStream();
    }
  }

  private handleResult(): void {
    const abortPending = this.aborted;
    if (this.doomedTurnActive) {
      // [local] The end of a stopped message's turn: it owes no complete (the
      // Stop reported one) and no relay.
      this.doomedTurnActive = false;
      this.settleTurnResult();
    } else if (this.unreadAdoptedId) {
      // [local] A relay turn the CLI ran before reading the adopted message;
      // the adopted turn is still to come.
      this.settleRelayBeforeAdoptedEcho();
    } else if (this.pendingSteerIds.size > 0 && !abortPending) {
      // The turn ended before Claude reached a tool-call boundary, so the
      // steered messages it never read are still queued in the CLI, which
      // runs them as a follow-up turn on this same process. The run is not
      // over for the client yet, and stdin must stay open for that turn.
      this.awaitSteerFollowUp();
    } else {
      // [local] A turn ending after the last one was reported complete (other
      // than one a Stop interrupted) is a relay paying its debt, and so is a
      // relay turn that was announced, stopped or not.
      if (this.everAdopted && (this.turn.owner === 'relay' || (this.reported && !this.interruptedResultPending))) {
        this.relaysOwed = Math.max(0, this.relaysOwed - 1);
      }
      this.interruptedResultPending = false;
      this.settleTurnResult();
    }
  }

  // ---- How the run ends -------------------------------------------------------

  // The stream ended: clean up the registry entry (only while it is still
  // this process's — a superseding run may have replaced it, and deleting
  // here would strand that run), then send the terminal completion event
  // unless the turn already reported it.
  private finishRun(): void {
    this.loopEnded = true;
    const ws = this.writer;
    if (this.isRegistered()) {
      this.deps.sessions.remove(this.sessionKey()!);
    }

    // A superseded run winds down silently: the map entry, the abort flag,
    // and all client-facing events belong to the run that replaced it.
    const superseded = this.superseded;

    // Skipped for aborted runs, whose terminal `complete` (aborted: true) was
    // already sent by abort-session, and for runs that already reported
    // completion when their `result` arrived.
    const wasAborted = !superseded && this.aborted;
    // [local] The process ended with an adopted message it never read: that
    // message was not answered, so its run ends as failed, not completed.
    const unreadAdoptedId = this.unreadAdoptedId;
    this.clearAdoptWatchdog();
    if (!this.reported && !superseded) {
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
    // entry (a superseding run may have replaced it).
    if (this.isRegistered()) {
      this.deps.sessions.remove(this.sessionKey()!);
    }

    if (this.superseded) {
      // Interrupted because a newer run took over this session id; that run
      // owns the abort flag and all further client-facing events.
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

  /**
   * However the run ended: no timer may fire later (nor be armed again by a
   * Stop still awaiting a control request), an adopting run still waiting
   * returns, and stdin is closed — otherwise an aborted or failed run leaves
   * the CLI process (and its MCP servers) alive until the server exits.
   */
  dispose(): void {
    if (this.idleReleaseTimer) {
      clearTimeout(this.idleReleaseTimer);
      this.idleReleaseTimer = null;
    }
    if (this.steerFollowUpTimer) {
      clearTimeout(this.steerFollowUpTimer);
      this.steerFollowUpTimer = null;
    }
    this.loopEnded = true;
    this.clearAdoptWatchdog();
    this.clearRelayGrace();
    this.finishAdoptedTurn();
    this.releasePromptStream();
  }
}
