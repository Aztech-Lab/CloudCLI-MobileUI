/**
 * Claude SDK Integration
 *
 * This module provides SDK-based integration with Claude using the @anthropic-ai/claude-agent-sdk.
 * It mirrors the interface of claude-cli.js but uses the SDK internally for better performance
 * and maintainability.
 *
 * Key features:
 * - Direct SDK integration without child processes
 * - Session management with abort capability
 * - Options mapping between CLI and SDK formats
 * - WebSocket message streaming
 *
 * [local] Each live CLI process is a HeldClaudeProcess (claude-held-process.ts),
 * which owns its turns, its hold, steering and adoption. This module keeps the
 * registry of those processes by session, builds a run's SDK options and
 * permission callbacks, and exposes the runtime's entry points.
 */

import crypto from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import type { ElicitationRequest, ElicitationResult } from '@anthropic-ai/claude-agent-sdk';

import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import { resolveRunSdkOptions, type ClaudeSdkOptions } from '@/modules/providers/list/claude/claude-sdk-options.js';
import { askClaudeSideQuestion } from '@/modules/providers/list/claude/claude-side-question.provider.js';
import { createBackgroundWorkTracker } from '@/modules/providers/list/claude/claude-background-work.js';
import { createPlanUsageService } from '@/modules/providers/list/claude/claude-plan-usage.js';
import { buildPromptMessages } from '@/modules/providers/list/claude/claude-prompt-stream.js';
import {
  requestBackgroundTasks,
  sdkCreateQuery,
  sendTaskStops,
} from '@/modules/providers/list/claude/claude-query-control.js';
import {
  HeldClaudeProcess,
  type AdoptOutcome,
  type ClaudeRuntimeWriter,
  type HeldProcessDeps,
} from '@/modules/providers/list/claude/claude-held-process.js';
import { createNotificationEvent } from '@/modules/notifications/index.js';
import { sessionHistoryCache } from '@/modules/providers/services/session-history-cache.service.js';
import {
  ADOPT_UNAVAILABLE_ERROR_CODE,
  AppError,
  createNormalizedMessage,
  errorMessage,
  UUID_PATTERN,
} from '@/shared/utils.js';
import type {
  AnyRecord,
  BackgroundTaskSummary,
  ProviderRuntimeContext,
  SideQuestionRequest,
  SideQuestionSink,
  SideQuestionOutcome,
} from '@/shared/types.js';

// The notifications module is still JavaScript, and its defaults (`dedupeKey = null`)
// infer as the only accepted types; this states the shape callers really pass.
const notificationEvent = createNotificationEvent as (event: AnyRecord) => unknown;

type ToolApprovalDecision = AnyRecord | null;

/** A pending approval's resolver, carrying the lookup fields getPendingApprovalsForSession reads. */
type ToolApprovalResolver = ((decision: ToolApprovalDecision) => void) & AnyRecord;

// The live CLI processes, by session key.
const activeSessions = new Map<string, HeldClaudeProcess>();
// Outstanding background tasks per live session, keyed like activeSessions. An
// entry lives exactly as long as the map entry it shadows: cleared when the
// session is removed, and reset when a newer run takes the key over.
const backgroundWork = createBackgroundWorkTracker();
const pendingToolApprovals = new Map<string, ToolApprovalResolver>();

const TOOL_APPROVAL_TIMEOUT_MS = parseInt(process.env.CLAUDE_TOOL_APPROVAL_TIMEOUT_MS ?? '', 10) || 55000;

const TOOLS_REQUIRING_INTERACTION = new Set(['AskUserQuestion', 'ExitPlanMode']);

// An MCP server's request for input travels as a permission request under this
// name. It is not a tool the model can call: the name routes the request to the
// client's McpElicitation panel and keys it in the pending-approval list, so a
// page refresh replays it like any other prompt.
const MCP_ELICITATION_TOOL_NAME = 'McpElicitation';

/**
 * Turns the client's answer to an McpElicitation request into the MCP result.
 * The panel accepts with `updatedInput.content` and declines with a denial. No
 * answer at all (an abort, a closed run) is `cancel`, never an invented accept.
 */
function toElicitationResult(decision: ToolApprovalDecision, mode: ElicitationRequest['mode']): ElicitationResult {
  if (!decision || decision.cancelled) {
    return { action: 'cancel' };
  }
  if (!decision.allow) {
    return { action: 'decline' };
  }
  // A URL request is accepted without content: accepting is consent to open
  // the page, and the server learns the outcome from the page itself.
  if (mode === 'url') {
    return { action: 'accept' };
  }
  const content = (decision.updatedInput as AnyRecord | undefined)?.content;
  const fields: Record<string, string | number | boolean | string[]> = {};
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    for (const [key, value] of Object.entries(content as AnyRecord)) {
      // Form fields are flat primitives, or string lists for multi-select.
      const isPrimitive = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
      const isStringList = Array.isArray(value) && value.every((item) => typeof item === 'string');
      if (isPrimitive || isStringList) {
        fields[key] = value as string | number | boolean | string[];
      }
    }
  }
  return { action: 'accept', content: fields };
}

function createRequestId() {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return crypto.randomBytes(16).toString('hex');
}

type ToolApprovalWaitOptions = {
  timeoutMs?: number;
  signal?: AbortSignal;
  onCancel?: (reason: string) => void;
  metadata?: AnyRecord;
};

function waitForToolApproval(requestId: string, options: ToolApprovalWaitOptions = {}): Promise<ToolApprovalDecision> {
  const { timeoutMs = TOOL_APPROVAL_TIMEOUT_MS, signal, onCancel, metadata } = options;

  return new Promise<ToolApprovalDecision>(resolve => {
    let settled = false;

    const finalize = (decision: ToolApprovalDecision) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(decision);
    };

    let timeout: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      pendingToolApprovals.delete(requestId);
      if (timeout) clearTimeout(timeout);
      if (signal && abortHandler) {
        signal.removeEventListener('abort', abortHandler);
      }
    };

    // timeoutMs 0 = wait indefinitely (interactive tools)
    if (timeoutMs > 0) {
      timeout = setTimeout(() => {
        onCancel?.('timeout');
        finalize(null);
      }, timeoutMs);
    }

    const abortHandler = () => {
      onCancel?.('cancelled');
      finalize({ cancelled: true });
    };

    if (signal) {
      if (signal.aborted) {
        onCancel?.('cancelled');
        finalize({ cancelled: true });
        return;
      }
      signal.addEventListener('abort', abortHandler, { once: true });
    }

    const resolver: ToolApprovalResolver = (decision) => {
      finalize(decision);
    };
    // Attach metadata for getPendingApprovalsForSession lookup
    if (metadata) {
      Object.assign(resolver, metadata);
    }
    pendingToolApprovals.set(requestId, resolver);
  });
}

function resolveToolApproval(requestId: string, decision: ToolApprovalDecision) {
  const resolver = pendingToolApprovals.get(requestId);
  if (resolver) {
    resolver(decision);
  }
}

// Match stored permission entries against a tool + input combo.
// This only supports exact tool names and the Bash(command:*) shorthand
// used by the UI; it intentionally does not implement full glob semantics,
// introduced to stay consistent with the UI's "Allow rule" format.
function matchesToolPermission(entry: string, toolName: string, input: unknown) {
  if (!entry || !toolName) {
    return false;
  }

  if (entry === toolName) {
    return true;
  }

  const bashMatch = entry.match(/^Bash\((.+):\*\)$/);
  if (toolName === 'Bash' && bashMatch) {
    const allowedPrefix = bashMatch[1];
    let command = '';

    if (typeof input === 'string') {
      command = input.trim();
    } else if (input && typeof input === 'object' && typeof (input as AnyRecord).command === 'string') {
      command = (input as AnyRecord).command.trim();
    }

    if (!command) {
      return false;
    }

    return command.startsWith(allowedPrefix);
  }

  return false;
}

/**
 * Registers a live process under its session key. Called when the process
 * starts and again once the provider session id lands.
 *
 * A different live process under the same key means an earlier run was
 * superseded without being stopped (e.g. an abort that raced run setup and
 * found nothing to interrupt). Overwriting it here would strand its
 * generator forever — this map entry is the only handle for interrupting
 * it. Stop it directly rather than via abortClaudeSDKSession, which would
 * mark the old run aborted and go through its whole Stop path.
 * @param {string} sessionId - Session key
 * @param {HeldClaudeProcess} process - The live process
 */
function addSession(sessionId: string, process: HeldClaudeProcess) {
  const existing = activeSessions.get(sessionId);
  const superseding = Boolean(existing && existing.status === 'active' && existing !== process);
  if (superseding && existing) {
    existing.superseded = true;
    Promise.resolve()
      .then(() => existing.instance.interrupt())
      .catch((error) => {
        console.error(`Error interrupting superseded run for session ${sessionId}:`, error?.message || error);
      });
    existing.releaseInput();
    // Whatever the superseded process had outstanding dies with it and will
    // never report, so the new run starts from an empty task set.
    backgroundWork.clear(sessionId);
  }
  // Registered afresh unless this is the same process registering again: its
  // start time and native side-question count carry over then.
  if (existing !== process) {
    process.startTime = Date.now();
    process.pendingNativeSideQuestions = 0;
    process.releaseDeferred = false;
  }
  process.status = 'active';
  process.inputReleased = false;
  activeSessions.set(sessionId, process);
  // The history reader reports a background agent as running or stopped by
  // whether this entry exists, and the cached history does not see this map.
  sessionHistoryCache.invalidate(sessionId);
}

/**
 * Removes a session from the active sessions map
 * @param {string} sessionId - Session identifier
 */
function removeSession(sessionId: string) {
  activeSessions.delete(sessionId);
  // No process, no background work: anything still tracked was killed with it.
  backgroundWork.clear(sessionId);
  // See addSession: a page cached while the process was up still says
  // `running` for any agent that never reported back.
  sessionHistoryCache.invalidate(sessionId);
}

/**
 * Gets a session from the active sessions map
 * @param {string} sessionId - Session identifier
 * @returns {HeldClaudeProcess|undefined} The live process, if any
 */
function getSession(sessionId: string) {
  return activeSessions.get(sessionId);
}

/**
 * Gets all active session IDs
 * @returns {Array<string>} Array of active session IDs
 */
function getAllSessions() {
  return Array.from(activeSessions.keys());
}

/** What each live process needs from this runtime. */
// [local] The plan's rate-limit windows: fed by every run's rate_limit_event,
// and refreshed through whichever process is live (never one started for it).
const planUsage = createPlanUsageService({
  liveQuery: () => Array.from(activeSessions.values(), (held) => held.liveQuery()).find(Boolean) ?? null,
});

const heldProcessDeps: HeldProcessDeps = {
  sessions: { get: getSession, register: addSession, remove: removeSession },
  backgroundWork,
  listPendingApprovals: (sessionId) => getPendingApprovalsForSession(sessionId),
  planUsage,
};

/**
 * Lets go of the process an earlier run left holding a session open, so the
 * next turn can take the session over.
 *
 * Closing stdin is not enough on its own: the CLI's wind-down waits for the
 * background agents the process still has going — for up to the ceiling it
 * was started with ([local] the hold bound, hours) — so an abandoned process with an
 * agent outstanding would run next to the process that replaced it for as
 * long as the agent does, both appending to the same session file. Stop the
 * tasks first, while stdin is still open: the SDK drops control requests
 * written after stdin has ended, which is also why the interrupt a later
 * supersede sends to this process cannot do the job.
 *
 * The stops are not awaited — each request is written to the CLI before this
 * returns, and a reply is only missing when the process has already gone.
 * @param {string} sessionId - Session identifier
 */
function releaseHeldSession(sessionId: string) {
  const held = getSession(sessionId);
  if (!held) {
    return;
  }
  sendTaskStops(held.instance, backgroundWork.outstanding(sessionId));
  held.releaseInput();
}

/**
 * [local] A `chat.send` that asked to go into the session's held process
 * (`options.adoptHeld`, set by the client only when its composer shows
 * background work and the send is not an edit). Hands it to the held
 * process's `adoptTurn` and waits for the adopted turn to be reported complete.
 *
 * Resolves true when the send was adopted (or cancelled by a Stop while being
 * set up): the caller is done. Resolves false when there is nothing to adopt,
 * so the caller goes on exactly as before (stop the held work, spawn). Throws
 * an ADOPT_UNAVAILABLE AppError when the held process could not take the send
 * while it still has background work outstanding: the client promised the
 * user that work keeps running, so it is neither stopped nor replaced.
 */
async function adoptHeldSession(
  sessionKey: string,
  command: string,
  options: AnyRecord,
  writer: ClaudeRuntimeWriter,
  context: ProviderRuntimeContext,
  providerSessionId: string | null,
): Promise<boolean> {
  const held = getSession(sessionKey);
  if (!held || held.status !== 'active' || held.inputReleased) {
    return false;
  }
  const requestedId = typeof options.messageId === 'string' ? options.messageId.trim() : '';
  let outcome: AdoptOutcome = { adopted: false };
  // Slash content is not adopted until a probe confirms the CLI echoes it
  // with our uuid: without that echo the adopted turn never starts for us.
  if (!command.trimStart().startsWith('/')) {
    try {
      outcome = await held.adoptTurn({
        command,
        images: options.images,
        files: options.files,
        messageId: requestedId,
        writer,
        options,
        providerSessionId,
        context,
      });
    } catch (error) {
      // A lookup the adoption depends on failed (the session's model, an
      // attachment): no adoption, decided below exactly as a refusal.
      console.warn(`[Claude SDK] Adopting the held process of session ${sessionKey} failed:`, errorMessage(error));
    }
  }
  if (outcome.adopted) {
    await outcome.done;
    return true;
  }
  const live = getSession(sessionKey);
  if (live && live.status === 'active' && !live.inputReleased && backgroundWork.hasOutstanding(sessionKey)) {
    throw new AppError(
      'The message could not be sent into the running Claude process, and sending it as a new turn would stop its background work.',
      {
        code: ADOPT_UNAVAILABLE_ERROR_CODE,
        statusCode: 409,
        details: { messageId: UUID_PATTERN.test(requestedId) ? requestedId : crypto.randomUUID() },
      },
    );
  }
  return false;
}

/**
 * Loads MCP server configurations from ~/.claude.json
 * @param {string} cwd - Current working directory for project-specific configs
 * @returns {Object|null} MCP servers object or null if none found
 */
async function loadMcpConfig(cwd: string | undefined): Promise<AnyRecord | null> {
  try {
    const claudeConfigPath = path.join(os.homedir(), '.claude.json');

    // Check if config file exists
    try {
      await fs.access(claudeConfigPath);
    } catch (error) {
      // File doesn't exist, return null
      // No config file
      return null;
    }

    // Read and parse config file
    let claudeConfig;
    try {
      const configContent = await fs.readFile(claudeConfigPath, 'utf8');
      claudeConfig = JSON.parse(configContent);
    } catch (error) {
      console.error('Failed to parse ~/.claude.json:', (error as Error).message);
      return null;
    }

    // Extract MCP servers (merge global and project-specific)
    let mcpServers: AnyRecord = {};

    // Add global MCP servers
    if (claudeConfig.mcpServers && typeof claudeConfig.mcpServers === 'object') {
      mcpServers = { ...claudeConfig.mcpServers };
      // Global MCP servers loaded
    }

    // Add/override with project-specific MCP servers
    if (claudeConfig.claudeProjects && cwd) {
      const projectConfig = claudeConfig.claudeProjects[cwd];
      if (projectConfig && projectConfig.mcpServers && typeof projectConfig.mcpServers === 'object') {
        mcpServers = { ...mcpServers, ...projectConfig.mcpServers };
        // Project MCP servers merged
      }
    }

    // Return null if no servers found
    if (Object.keys(mcpServers).length === 0) {
      return null;
    }
    return mcpServers;
  } catch (error) {
    console.error('Error loading MCP config:', (error as Error).message);
    return null;
  }
}

/** What the person is asked, and how the notification that says so reads. */
type PersonRequest = {
  toolName: string;
  input: unknown;
  notification: { code: string; meta: AnyRecord; dedupeKind: string };
  /** 0 waits for as long as it takes; undefined is the default approval timeout. */
  timeoutMs: number | undefined;
  signal: AbortSignal | undefined;
};

/**
 * Asks the person through the permission round trip, so the question reaches
 * every attached tab, survives a refresh and raises a notification. Once a
 * client has answered, the answer is announced on the run stream so the
 * replay buffer and every other tab drop the prompt: resolving happens over
 * the inbound socket only, so without it a mid-run refresh would replay the
 * `permission_request` with nothing to retract it. Resolves null on a
 * timeout, `{ cancelled: true }` on an abort.
 */
async function askPerson(
  held: HeldClaudeProcess,
  { toolName, input, notification, timeoutMs, signal }: PersonRequest,
): Promise<ToolApprovalDecision> {
  const requestId = createRequestId();
  held.writer.send(createNormalizedMessage({ kind: 'permission_request', requestId, toolName, input, sessionId: held.eventSessionId(), provider: 'claude' }));
  held.emitNotification(notificationEvent({
    provider: 'claude',
    sessionId: held.appSessionId(),
    kind: 'action_required',
    code: notification.code,
    meta: notification.meta,
    severity: 'warning',
    requiresUserAction: true,
    dedupeKey: `claude:${notification.dedupeKind}:${held.appSessionId() || 'none'}:${requestId}`
  }));

  const decision = await waitForToolApproval(requestId, {
    timeoutMs,
    signal,
    metadata: {
      // Keyed by the app session id so `chat.subscribe` can look pending
      // approvals up directly; provider id only for legacy callers.
      _sessionId: held.appSessionId(),
      _toolName: toolName,
      _input: input,
      _receivedAt: new Date(),
    },
    onCancel: (reason: string) => {
      held.writer.send(createNormalizedMessage({ kind: 'permission_cancelled', requestId, reason, sessionId: held.eventSessionId(), provider: 'claude' }));
    }
  });
  if (decision && !decision.cancelled) {
    held.writer.send(createNormalizedMessage({ kind: 'permission_resolved', requestId, sessionId: held.eventSessionId(), provider: 'claude' }));
  }
  return decision;
}

/** The CLI's Notification hook, raised as an app notification for the session. */
function buildNotificationHooks(held: HeldClaudeProcess, sessionSummary: unknown): AnyRecord {
  return {
    Notification: [{
      matcher: '',
      hooks: [async (input: AnyRecord) => {
        const message = typeof input?.message === 'string' ? input.message : 'Claude requires your attention.';
        // Notifications are app-facing, so they carry the app session id.
        held.emitNotification(notificationEvent({
          provider: 'claude',
          sessionId: held.appSessionId(),
          kind: 'action_required',
          code: 'agent.notification',
          meta: { message, sessionName: sessionSummary },
          severity: 'warning',
          requiresUserAction: true,
          dedupeKey: `claude:hook:notification:${held.appSessionId() || 'none'}:${message}`
        }));
        return {};
      }]
    }]
  };
}

/**
 * An MCP server asking the person for input mid-call ("elicitation"). The CLI
 * declares form and URL elicitation support to every server, and without this
 * callback the SDK answers each request with `decline` itself: the server is
 * told a person refused when nobody was shown anything. There is no timeout
 * here: the server keeps its own, and an abort arrives through the signal.
 */
function buildElicitationHandler(held: HeldClaudeProcess, sessionSummary: unknown) {
  return async (request: ElicitationRequest, elicitationOptions: { signal: AbortSignal }): Promise<ElicitationResult> => {
    const decision = await askPerson(held, {
      toolName: MCP_ELICITATION_TOOL_NAME,
      input: {
        serverName: request.serverName,
        message: request.message,
        mode: request.mode ?? 'form',
        requestedSchema: request.requestedSchema,
        url: request.url,
        elicitationId: request.elicitationId,
        title: request.title,
        displayName: request.displayName,
        description: request.description,
      },
      notification: {
        code: 'agent.notification',
        meta: { message: `${request.displayName || request.serverName} asks: ${request.message}`, sessionName: sessionSummary },
        dedupeKind: 'elicitation',
      },
      timeoutMs: 0,
      signal: elicitationOptions?.signal,
    });
    return toElicitationResult(decision, request.mode);
  };
}

/**
 * The SDK's tool check: the settings' bypass, deny and allow lists first (read
 * live, as an adoption may swap them), then the person.
 *
 * Caveat: in 'auto' and 'bypassPermissions' modes the SDK resolves approval
 * at the permission-mode step and skips this callback, so interactive tools
 * (AskUserQuestion, ExitPlanMode) won't reach the UI — the classifier/bypass
 * auto-approves them and the model acts on a generated answer. Move these
 * tools to a PreToolUse hook (runs before the mode check) if we need them
 * to work in those modes.
 */
function buildToolPermissionCheck(held: HeldClaudeProcess, sdkOptions: ClaudeSdkOptions, sessionSummary: unknown) {
  return async (toolName: string, input: unknown, context?: { signal?: AbortSignal }) => {
    const requiresInteraction = TOOLS_REQUIRING_INTERACTION.has(toolName);

    if (!requiresInteraction) {
      if (sdkOptions.permissionMode === 'bypassPermissions') {
        return { behavior: 'allow', updatedInput: input };
      }
      if (sdkOptions.disallowedTools.some((entry) => matchesToolPermission(entry, toolName, input))) {
        return { behavior: 'deny', message: 'Tool disallowed by settings' };
      }
      if (sdkOptions.allowedTools.some((entry) => matchesToolPermission(entry, toolName, input))) {
        return { behavior: 'allow', updatedInput: input };
      }
    }

    const decision = await askPerson(held, {
      toolName,
      input,
      notification: { code: 'permission.required', meta: { toolName, sessionName: sessionSummary }, dedupeKind: 'permission' },
      timeoutMs: requiresInteraction ? 0 : undefined,
      signal: context?.signal,
    });
    if (!decision) {
      return { behavior: 'deny', message: 'Permission request timed out' };
    }
    if (decision.cancelled) {
      return { behavior: 'deny', message: 'Permission request cancelled' };
    }
    if (decision.allow) {
      if (decision.rememberEntry && typeof decision.rememberEntry === 'string') {
        // [local] Kept across an adoption's swap of the tool settings.
        held.rememberAllowedTool(decision.rememberEntry);
      }
      return { behavior: 'allow', updatedInput: decision.updatedInput ?? input };
    }
    return { behavior: 'deny', message: decision.message ?? 'User denied tool use' };
  };
}

/**
 * Executes a Claude query using the SDK
 * @param {string} command - User prompt/command
 * @param {Object} options - Query options
 * @param {Object} writer - WebSocket connection
 * @param {Object} context - Provider-scoped model, session, and auth lookups
 * @returns {Promise<void>}
 */
async function queryClaudeSDK(
  command: string,
  options: AnyRecord = {},
  writer: ClaudeRuntimeWriter,
  context: ProviderRuntimeContext,
): Promise<void> {
  const held = new HeldClaudeProcess(options, writer, context, heldProcessDeps);
  const { sessionId, sessionSummary } = options;
  const providerSessionId = held.resumeSessionId;
  const sessionKey = held.sessionKey();

  // [local] A send marked `adoptHeld` goes into the session's held process
  // when it can (see adoptHeldSession). An edit never does: it must resume the
  // conversation partway, which only a new process can.
  if (options.adoptHeld === true && !options.resumeAnchorId && !options.resumeFromScratch && sessionKey) {
    if (await adoptHeldSession(sessionKey, command, options, writer, context, providerSessionId)) {
      return;
    }
  }

  // A new turn supersedes any earlier one still holding this session's process
  // open, so held runs cannot stack up across a conversation.
  if (sessionKey) {
    releaseHeldSession(sessionKey);
  }

  try {
    const { sdkOptions, effortModels } = await resolveRunSdkOptions(options, context, {
      sessionId,
      providerSessionId,
      fallbackModels: CLAUDE_PREDEFINED_MODELS,
    });

    // [local] Tells the CLI this consumer stops background tasks one by one
    // (`stopTask`), so an interrupt ends only the current turn and spares
    // them. That is what lets a Stop of the turn (`interruptTurn`) leave the
    // background work running. A full Stop (nothing would outlive the turn,
    // or a run that is not adoptable) stops the tracked tasks itself before
    // it interrupts (abortClaudeSDKSession), which keeps its old outcome.
    sdkOptions.perTaskStopAffordance = true;

    const mcpServers = await loadMcpConfig(options.cwd);
    if (mcpServers) {
      sdkOptions.mcpServers = mcpServers;
    }

    // Makes the CLI echo each message it reads from stdin, at the moment it
    // reads it. For a steered message that echo is the only word on when — and
    // whether — Claude actually took it in; the run loop drops every other
    // echo, so nothing else changes on screen.
    sdkOptions.extraArgs = { ...(sdkOptions.extraArgs || {}), 'replay-user-messages': null };

    // Every turn uses streaming input so stdin stays open past the turn's
    // `result` (see createHeldPromptStream).
    const promptMessages = await buildPromptMessages(command, options.images, options.files, options.cwd);

    sdkOptions.hooks = buildNotificationHooks(held, sessionSummary);

    // An unattended run (commit-message generation, and an agent-API run unless
    // its caller passed `unattended: false`) has nobody to show a form to, so
    // it leaves the callback unset: the SDK then declines at once, rather than
    // the run waiting on an answer that cannot come.
    if (!options.unattended) {
      sdkOptions.onElicitation = buildElicitationHandler(held, sessionSummary);
    }

    sdkOptions.canUseTool = buildToolPermissionCheck(held, sdkOptions, sessionSummary);

    // The SDK's own `query`, unless the caller supplies one (tests script the
    // stream to drive the hold logic without a CLI process).
    held.start({ createQuery: context.createQuery ?? sdkCreateQuery, sdkOptions, promptMessages, effortModels });
    await held.drive();
  } catch (error) {
    await held.fail(error);
  } finally {
    held.dispose();
  }
}

/**
 * Aborts an active SDK session
 * @param {string} sessionId - Session identifier
 * @returns {boolean} True if session was aborted, false if not found
 */
async function abortClaudeSDKSession(sessionId: string) {
  const session = getSession(sessionId);

  if (!session) {
    console.log(`Session ${sessionId} not found`);
    return false;
  }

  // [local] An adoption still being set up pushes nothing after a Stop.
  session.cancelAdoption();

  // [local] A Stop while background work would outlive the turn stops only
  // the turn: the process stays held and the work keeps running ("Stop all
  // background work" is a separate action). The turn's runtime reports the
  // Stop itself.
  if (session.canInterruptTurnOnly()) {
    console.log(`Stopping the current turn of SDK session ${sessionId}; its background work keeps running`);
    return session.interruptTurn();
  }

  try {
    console.log(`Aborting SDK session: ${sessionId}`);

    // Mark before interrupting so the run loop knows not to emit its own
    // terminal complete (the abort handler sends the aborted one).
    session.aborted = true;

    // [local] An adopted message pushed but not read yet would otherwise run
    // after the interrupt below. Withdrawn first, while stdin is open.
    await session.cancelPendingAdopted();

    // [local] Every query declares the per-task stop affordance, under which
    // an interrupt spares background tasks. A full Stop still ends them, as
    // it did before: stop each tracked task first, while stdin is open.
    sendTaskStops(session.instance, backgroundWork.outstanding(sessionId));

    // Call interrupt() on the query instance
    await session.instance.interrupt();

    // Release the held stdin stream; without this the CLI stays up for the rest
    // of the post-turn hold even though the user cancelled.
    session.releaseInput();

    // Update session status
    session.status = 'aborted';

    // Clean up session
    removeSession(sessionId);

    return true;
  } catch (error) {
    console.error(`Error aborting session ${sessionId}:`, error);
    // The run keeps going; let it emit its own terminal complete.
    session.aborted = false;
    return false;
  }
}

/**
 * [local] Stops every background task of a session's live process ("Stop all
 * background work"), and lets the process go when no turn is running. A
 * Stop of the turn spares background work, so this is how a person ends it
 * all in one go. Resolves false when the session has nothing to stop.
 * @param {string} sessionId - Session identifier
 * @returns {Promise<boolean>} True once the stops are on their way
 */
async function stopAllClaudeSDKBackgroundWork(sessionId: string): Promise<boolean> {
  const session = getSession(sessionId);
  if (!session || session.status !== 'active') {
    return false;
  }
  return session.stopAllBackground();
}

/**
 * Delivers a user message into a session's running turn ("steering"): Claude
 * reads it at its next tool-call boundary and carries on with it in mind, with
 * nothing stopped. A turn that ends before another tool call reads it in a
 * follow-up turn on the same process, and the run is not reported complete
 * until it has.
 *
 * Resolves false when the session has no live run or its turn has already been
 * reported complete — the message could only start a new turn then, which is
 * the caller's to send.
 * @param {string} sessionId - App session identifier
 * @param {string} command - The message text
 * @param {Object} options - `images`, `files` (verified descriptors) and `messageId`
 * @returns {Promise<boolean>} True once the message is on its way to the CLI
 */
async function steerClaudeSDKSession(sessionId: string, command: string, options: AnyRecord = {}) {
  const session = getSession(sessionId);
  if (!session || session.status !== 'active') {
    return false;
  }
  const messageId = typeof options.messageId === 'string' && options.messageId
    ? options.messageId
    : crypto.randomUUID();
  return session.steer({
    command,
    images: options.images,
    files: options.files,
    messageId,
    // [local] "Send now".
    urgent: options.urgent === true,
  });
}

/**
 * [local] Withdraws a message steered into a session's running turn that
 * Claude has not read yet. Resolves true only when the CLI dropped it from its
 * queue; false when there is no such message or it has already been read.
 * @param {string} sessionId - App session identifier
 * @param {string} messageId - The id the message was steered with
 * @returns {Promise<boolean>} True once the message is withdrawn
 */
async function cancelSteerClaudeSDKSession(sessionId: string, messageId: string): Promise<boolean> {
  const session = getSession(sessionId);
  if (!session || session.status !== 'active') {
    return false;
  }
  return session.cancelSteer(messageId);
}

/**
 * [local] Moves a running foreground tool call (a shell command or subagent)
 * of a session's turn to the background, as Ctrl+B does in the terminal: the
 * call returns at once, the turn goes on, and the task keeps running and is
 * tracked like any background task. Without `toolUseId`, all such calls.
 * @param {string} sessionId - App session identifier
 * @param {string} [toolUseId] - The tool_use id of the call to move
 * @returns {Promise<boolean>} False when nothing was moved
 */
async function backgroundClaudeSDKTask(sessionId: string, toolUseId?: string): Promise<boolean> {
  const session = getSession(sessionId);
  if (!session || session.status !== 'active' || session.inputReleased) {
    return false;
  }
  return requestBackgroundTasks(session.instance, toolUseId);
}

/**
 * Sessions whose background tasks are still outstanding, with the tasks.
 *
 * A session stays here after its turn's `result` for as long as the process
 * is held open for the work — which is exactly the window in which nothing
 * else (the chat run registry marks the run completed at `result`) knows the
 * session is still busy.
 */
function listClaudeSDKBackgroundWork(): Array<{ sessionId: string; tasks: BackgroundTaskSummary[] }> {
  return backgroundWork.list();
}

// A repeated ✕ joins the stop under way instead of sending stop_task again.
const pendingTaskStops = new Map<string, Promise<boolean>>();

/**
 * Stops one outstanding background task through the SDK, which then emits a
 * `task_notification` with status `stopped` — the same event that drops the
 * task from the tracker and settles its card.
 *
 * The CLI acknowledges `stop_task` even when it stops nothing (seen with a
 * Monitor task, CLI 2.1.318), so the stop only counts once the task has left
 * the tracker; otherwise this throws and the user hears the stop failed.
 * @param {string} sessionId - Session identifier
 * @param {string} taskId - The task's `task_id` as reported on `task_started`
 * @param {number} confirmMs - How long to wait for the task to settle
 * @returns {Promise<boolean>} False when no live process is tracking the task
 */
function stopClaudeSDKTask(sessionId: string, taskId: string, confirmMs = 5000): Promise<boolean> {
  const key = `${sessionId}\u0000${taskId}`;
  const pending = pendingTaskStops.get(key);
  if (pending) return pending;
  const stop = runClaudeSDKTaskStop(sessionId, taskId, confirmMs)
    .finally(() => pendingTaskStops.delete(key));
  pendingTaskStops.set(key, stop);
  return stop;
}

async function runClaudeSDKTaskStop(sessionId: string, taskId: string, confirmMs: number): Promise<boolean> {
  const session = getSession(sessionId);
  if (!session || !backgroundWork.has(sessionId, taskId)) {
    return false;
  }
  // Not awaited: the CLI may answer late or never, and the task leaving the
  // tracker is what counts, so one deadline covers both waits.
  let answered = false;
  let failed = false;
  let failure: unknown;
  session.instance.stopTask(taskId).then(
    () => { answered = true; },
    (error: unknown) => { answered = true; failed = true; failure = error; },
  );
  const deadline = Date.now() + confirmMs;
  while (backgroundWork.has(sessionId, taskId)) {
    if (failed) {
      throw failure;
    }
    if (Date.now() >= deadline) {
      throw new Error(answered
        ? `Claude Code acknowledged the stop, but background task "${taskId}" is still running.`
        : `Claude Code did not answer the stop of background task "${taskId}".`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

/**
 * Checks if an SDK session is currently active
 * @param {string} sessionId - Session identifier
 * @returns {boolean} True if session is active
 */
function isClaudeSDKSessionActive(sessionId: string) {
  const session = getSession(sessionId);
  return Boolean(session && session.status === 'active');
}

/**
 * When the run behind a session started, or null when no run is up.
 *
 * The history reader uses this to tell a background agent launched by the
 * live process (still able to report back) from one launched by an earlier
 * process that has since exited (never will): a launch row older than the
 * live run cannot belong to it.
 * @param {string} sessionId - Session identifier
 * @returns {number|null} Epoch milliseconds the live run started, or null
 */
function getClaudeSDKSessionStartTime(sessionId: string) {
  const session = getSession(sessionId);
  return session && session.status === 'active' ? session.startTime : null;
}

/**
 * Whether CloudCLI's own Claude process is up for the session, mid-turn or held
 * open after one with stdin still open. A turn the CLI runs in it (background
 * work reporting in) is the session's background activity, even once the chat
 * run it would reopen has been evicted from the run registry.
 * @param {string} sessionId - App session identifier
 * @returns {boolean} True while the session's process can still take input
 */
function holdsClaudeSDKSession(sessionId: string) {
  const session = getSession(sessionId);
  return Boolean(session && session.status === 'active' && !session.inputReleased);
}

/**
 * Gets all active SDK session IDs
 * @returns {Array<string>} Array of active session IDs
 */
function getActiveClaudeSDKSessions() {
  return getAllSessions();
}

/**
 * Get pending tool approvals for a specific session.
 * @param {string} sessionId - The session ID
 * @returns {Array} Array of pending permission request objects
 */
function getPendingApprovalsForSession(sessionId: string) {
  const pending: AnyRecord[] = [];
  for (const [requestId, resolver] of pendingToolApprovals.entries()) {
    if (resolver._sessionId === sessionId) {
      pending.push({
        requestId,
        toolName: resolver._toolName || 'UnknownTool',
        input: resolver._input,
        context: resolver._context,
        sessionId,
        receivedAt: resolver._receivedAt || new Date(),
      });
    }
  }
  return pending;
}

/**
 * Reconnect a session's WebSocketWriter to a new raw WebSocket.
 * Called when client reconnects (e.g. page refresh) while SDK is still running.
 * @param {string} sessionId - The session ID
 * @param {Object} newRawWs - The new raw WebSocket connection
 * @returns {boolean} True if writer was successfully reconnected
 */
function reconnectSessionWriter(sessionId: string, newRawWs: unknown) {
  const session = getSession(sessionId);
  if (!session?.writer?.updateWebSocket) return false;
  session.writer.updateWebSocket(newRawWs);
  console.log(`[RECONNECT] Writer swapped for session ${sessionId}`);
  return true;
}

/**
 * SDK 0.3.311 ships `Query.prototype.askSideQuestion` without it in the SDK's
 * own typings (checked in node_modules/@anthropic-ai/claude-agent-sdk) — hence
 * the local types below rather than an imported one.
 */
type NativeSideQuestionResult = {
  response: string;
  synthetic: boolean;
  refusalFallback?: AnyRecord;
};

type NativeSideQuestionCapableInstance = {
  askSideQuestion: (
    question: string,
    options?: { signal?: AbortSignal },
  ) => Promise<NativeSideQuestionResult | null>;
};

/**
 * Asks a side question on the live query of `request.appSessionId`, when one
 * is up and ships the method, or on a read-only fork otherwise.
 *
 * Measured 2026-10-27 (`claude-measurement`, SDK 0.3.311, five calls each,
 * alternating): median response time, native vs the fork —
 *   mid-turn (process mid-generation):        native 1504 ms, fork 7476 ms
 *   background (held only for background work): native 2141 ms, fork 5016 ms
 * Native wins in both busy states, so the path taken here does not depend on
 * which one the process is in: any live query with the method answers
 * natively. Caveat: the CLI refused a foreground `sleep 240` during
 * measurement, so most "mid-turn" calls likely ran after the turn ended too
 * — the gap there may be narrower than measured, not wider.
 *
 * `liveTasks` for the fork path comes from this runtime's own background
 * work tracker, keyed by the app session id, so the fork's prompt can say
 * which of the session's own tasks are still running.
 */
async function askSideQuestion(
  request: SideQuestionRequest,
  sink: SideQuestionSink,
  context: ProviderRuntimeContext,
): Promise<SideQuestionOutcome> {
  const session = getSession(request.appSessionId);
  // The SDK does not type this method (see above), so the instance is read
  // through the local type rather than `ClaudeQuery`.
  const instance = session?.instance as NativeSideQuestionCapableInstance | undefined;

  // A session whose stdin was already released (turn ended with no
  // background work, or the idle ceiling) still has `instance` around, but
  // a write into its input stream is silently dropped rather than answered.
  // The fork path below spawns its own process instead, so it is the only
  // one that can still reach this session's transcript.
  // `session &&` (not just `instance &&`) narrows `session` itself for the
  // rest of this block, since `instance` was read off it through a cast TS
  // cannot trace back.
  if (session && instance && typeof instance.askSideQuestion === 'function' && !session.inputReleased) {
    // Counted on the held process so its `maybeReleasePromptStream` defers a
    // release requested while this is still above zero, instead of closing
    // stdin under the question.
    session.pendingNativeSideQuestions += 1;
    try {
      const result = await instance.askSideQuestion(request.question, { signal: request.signal });
      const response = result?.response;
      if (typeof response === 'string' && response.length > 0) {
        sink.delta(response);
        return { status: 'done', answer: response };
      }
      return { status: 'error', error: 'Claude returned no answer.', answer: '' };
    } catch (error) {
      // `request.signal` is what `dismiss` aborts to end this ask at once —
      // a deliberate drop, never retried. A session whose stdin was
      // released while this ask was still outstanding (a new turn
      // superseding this one via `releaseHeldSession`, which lets the old
      // process go directly and does not consult the pending count above)
      // is the CLI cancelling the question for a reason that was not that
      // signal — most of all "Side question cancelled" — so it gets one
      // more try on the read-only fork instead of surfacing the CLI's own
      // error. A plain failure with the session still live is not retried.
      // `session` (not a fresh lookup) so a map entry replaced meanwhile by
      // a new turn's own registration does not hide this very query's
      // release, which `releaseHeldSession` sets on this same object.
      // Cast through `unknown`: the `if` above narrowed `session.inputReleased`
      // to the literal `false`, but that narrowing does not survive the
      // `await` above in reality — `releaseHeldSession` can flip it from
      // other code while this call is in flight — so TS's belief that this
      // comparison can never be true is the stale part, not the check.
      if (!request.signal?.aborted && (session.inputReleased as unknown) === true) {
        return askClaudeSideQuestion(request, sink, {
          createQuery: context.createQuery,
          liveTasks: backgroundWork.outstanding(request.appSessionId),
        });
      }
      return { status: 'error', error: errorMessage(error), answer: '' };
    } finally {
      // Re-fetched: only while the session's entry is still the process this
      // question was asked on. A turn that superseded this run while the
      // question was in flight replaced the map entry with the new run's own
      // process, whose count was never incremented for this question, and
      // which must not be decremented or released on its account.
      const entry = getSession(request.appSessionId);
      if (entry === session) {
        entry.pendingNativeSideQuestions = Math.max(0, entry.pendingNativeSideQuestions - 1);
        if (entry.pendingNativeSideQuestions === 0 && entry.releaseDeferred) {
          entry.releaseDeferred = false;
          // [local] Through the process's own check, which holds back while an
          // adopted turn is running.
          entry.requestRelease();
        }
      }
    }
  }

  return askClaudeSideQuestion(request, sink, {
    createQuery: context.createQuery,
    liveTasks: backgroundWork.outstanding(request.appSessionId),
  });
}

export const claudeRuntime = {
  run: queryClaudeSDK,
  abort: abortClaudeSDKSession,
  permissions: {
    resolve: resolveToolApproval,
    listPending: getPendingApprovalsForSession,
  },
  listBackgroundWork: listClaudeSDKBackgroundWork,
  holdsSession: holdsClaudeSDKSession,
  stopBackgroundTask: stopClaudeSDKTask,
  stopAllBackgroundWork: stopAllClaudeSDKBackgroundWork,
  askSideQuestion,
  steer: steerClaudeSDKSession,
  cancelSteer: cancelSteerClaudeSDKSession,
  backgroundTask: backgroundClaudeSDKTask,
};

// Export public API
export {
  queryClaudeSDK,
  abortClaudeSDKSession,
  steerClaudeSDKSession,
  cancelSteerClaudeSDKSession,
  backgroundClaudeSDKTask,
  listClaudeSDKBackgroundWork,
  stopClaudeSDKTask,
  stopAllClaudeSDKBackgroundWork,
  isClaudeSDKSessionActive,
  holdsClaudeSDKSession,
  getClaudeSDKSessionStartTime,
  getActiveClaudeSDKSessions,
  resolveToolApproval,
  getPendingApprovalsForSession,
  reconnectSessionWriter,
  planUsage as claudePlanUsage,
};
