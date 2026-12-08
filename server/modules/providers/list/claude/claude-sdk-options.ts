import { resolveClaudeCodeExecutablePath } from '@/shared/claude-cli-path.js';
import {
  CLAUDE_PREDEFINED_MODELS,
  CLAUDE_ULTRACODE_EFFORT
} from '@/modules/providers/list/claude/claude-models.provider.js';
import type { AnyRecord, ProviderModelsDefinition, ProviderRuntimeContext } from '@/shared/types.js';

/**
 * What a Claude CLI process is started with: its environment, the SDK options
 * a run's options map to, the effort it runs at (also applied live to a held
 * process), and how long a held process may wait for its background work.
 */

// How long a held process may stay silent before it is let go. This drives
// two halves of the same behaviour:
//
//  1. ([local] now the hold bound below) Passed to the spawned CLI as
//     CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS, which is how long it waits for
//     still-running background *agents* before killing them.
//  2. A backstop on how long we hold the SDK's stdin open after a turn's `result`.
//     The SDK closes stdin as soon as a turn ends, and the CLI reads that EOF as
//     "print wind-down" — killing background *shells* after a short grace period,
//     which the ceiling above does not cover. Holding stdin open also lets the CLI
//     push follow-up turns (background-task completions, Monitor notifications,
//     scheduled wake-ups).
//
// The hold normally ends long before this: a turn with nothing outstanding closes
// stdin immediately, background work releases it as soon as it reports back, and a
// new turn joins the held process (or, for an edit, retires it). This ceiling only catches background work
// that never reports at all, so an abandoned session cannot leak a CLI process
// forever. The timer resets on every message, so it measures silence, not total time.
//
// [local] This short ceiling now applies only while no tracked background task is
// running (a hold for a ScheduleWakeup, a cron, a relay that never came). While one
// is, a long build or test run may say nothing for hours, and the official client
// puts no limit on it; the hold then lasts up to CLOUDCLI_BG_MAX_HOLD_MS instead.
export const BG_WAIT_CEILING_MS = 30 * 60 * 1000;

// [local] Upper bound on how long a held process with background tasks still
// running may go without a single stream message (CLOUDCLI_BG_MAX_HOLD_MS,
// default 12 hours). When it passes, the tasks are stopped and the process is let
// go, so an abandoned session cannot pin a CLI forever. Also what the CLI is told
// to wait for its agents (CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS), so the CLI never
// gives up on an agent before we do.
const DEFAULT_BG_MAX_HOLD_MS = 12 * 60 * 60 * 1000;
// setTimeout's largest delay; a larger one fires at once.
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/**
 * [local] The hold bound for background tasks that are still running, read from
 * CLOUDCLI_BG_MAX_HOLD_MS. Anything that is not a whole number of milliseconds of
 * at least the idle ceiling falls back to the default (a shorter bound would make
 * running work die sooner than idle holds do); the timer's own limit caps it.
 * @param {NodeJS.ProcessEnv} [hostEnv] - Environment to read, `process.env` by default
 * @returns {number} Milliseconds
 */
export function resolveBackgroundMaxHoldMs(hostEnv: NodeJS.ProcessEnv = process.env): number {
  const raw = hostEnv.CLOUDCLI_BG_MAX_HOLD_MS?.trim();
  const parsed = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < BG_WAIT_CEILING_MS) {
    return DEFAULT_BG_MAX_HOLD_MS;
  }
  return Math.min(parsed, MAX_TIMER_DELAY_MS);
}

// Ultracode is a session-scoped setting rather than an SDK effort level: it pairs xhigh
// effort with standing dynamic-workflow orchestration, and the CLI only honours it when
// Workflows are enabled. The catalog offers it as an effort choice for the picker, so the
// selection is translated back into the two options the SDK actually understands here.
const ULTRACODE_SDK_EFFORT = 'xhigh';

export function resolveClaudeEffort(
  model: string,
  effort: unknown,
  modelsDefinition: ProviderModelsDefinition = CLAUDE_PREDEFINED_MODELS,
): string | undefined {
  const selectedModel = modelsDefinition?.OPTIONS?.find((option) => option.value === model) || null;
  const allowedEfforts = selectedModel?.effort?.values
    ?.map((value) => value.value) || [];
  return typeof effort === 'string' && effort !== 'default' && allowedEfforts.includes(effort)
    ? effort
    : undefined;
}

/**
 * Writes the resolved effort choice onto the SDK options, expanding `ultracode` into the
 * xhigh effort level plus the session-scoped settings it requires.
 * @param {Object} sdkOptions - SDK options being built
 * @param {string|undefined} resolvedEffort - Catalog-validated effort selection
 */
function applyClaudeEffort(sdkOptions: AnyRecord, resolvedEffort: string | undefined) {
  if (!resolvedEffort) {
    return;
  }

  if (resolvedEffort !== CLAUDE_ULTRACODE_EFFORT) {
    sdkOptions.effort = resolvedEffort;
    return;
  }

  sdkOptions.effort = ULTRACODE_SDK_EFFORT;
  sdkOptions.settings = {
    ...(sdkOptions.settings || {}),
    ultracode: true,
    enableWorkflows: true
  };
}

/**
 * [local] The same choice as `applyClaudeEffort`, for a live process
 * (`applyFlagSettings`). Both keys are always sent: an `effortLevel` change
 * without an `ultracode` key turns ultracode off, and going back to the
 * model's default needs `effortLevel: null` rather than no key at all.
 */
export function toEffortFlagSettings(resolvedEffort: string | undefined): AnyRecord {
  if (resolvedEffort === CLAUDE_ULTRACODE_EFFORT) {
    return { effortLevel: ULTRACODE_SDK_EFFORT, ultracode: true, enableWorkflows: true };
  }
  if (resolvedEffort) {
    return { effortLevel: resolvedEffort, ultracode: false };
  }
  return { effortLevel: null, ultracode: false };
}

/**
 * Environment for the spawned CLI. Forwards all host env vars (e.g. ANTHROPIC_BASE_URL);
 * since SDK 0.2.113, options.env replaces process.env instead of overlaying it.
 *
 * Claude Code turns the Artifact tools off for SDK-driven sessions unless
 * CLAUDE_CODE_ARTIFACT is set, so a session continued from this UI would lose them.
 * Default it on; a host value (e.g. CLAUDE_CODE_ARTIFACT=0) still wins.
 *
 * [local] Likewise the CLI's own checklist tools (TaskCreate, TaskUpdate, TaskList, TaskGet):
 * off by default in a non-interactive run, so an agent driven from here never kept a list and
 * the checklist panel stayed empty, while the desktop app gives its agents a plan tool of its
 * own (docs/fork/TASK_CHECKLIST.md). CLAUDE_CODE_ENABLE_TODO_TOOLS turns them on; a host value
 * still wins.
 *
 * @param {NodeJS.ProcessEnv} [hostEnv] - Environment to forward, `process.env` by default
 * @returns {NodeJS.ProcessEnv} Environment for the spawned CLI
 */
export function buildClaudeSdkEnv(hostEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    CLAUDE_CODE_ARTIFACT: '1',
    CLAUDE_CODE_ENABLE_TODO_TOOLS: 'true',
    CLAUDE_CODE_ENTRYPOINT: 'claudecodeui',
    ...hostEnv,
    // [local] The long bound, not the idle ceiling: see resolveBackgroundMaxHoldMs.
    CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: String(resolveBackgroundMaxHoldMs(hostEnv)),
  };
}

/**
 * [local] Appended to Claude Code's own system prompt on every run from this UI, so the agent
 * keeps the task list the checklist panel draws (docs/fork/TASK_CHECKLIST.md), as the desktop
 * app has its agents keep a plan. Without it the agent all but never loaded the task tools:
 * they are deferred, and the CLI only nudges. Measured against the real CLI on small multi-step
 * tasks and plain questions: lists on every multi-step task, closed out as the work finished,
 * and none for questions or one-line edits. The close-out sentence is what made the agent tick
 * its last tasks off; it left them open before.
 */
export const TASK_LIST_PROMPT = `# Task list\n${[
  'The user watches your progress in a checklist panel that this app draws from your task tools, so keep one whenever a request has two or more distinct parts or will take more than a few tool calls (a fix plus tests, a feature, a change across files, an investigation then a fix, a run of experiments).',
  'Before your first other tool call, load the tools with ToolSearch (query "select:TaskCreate,TaskUpdate") and create one task per part.',
  'Mark each task in_progress when you start it and completed the moment it is done, and add tasks you discover.',
  'Before your final reply, every task you finished must be marked completed: a list left unfinished tells the user work is still pending.',
  'Only skip the list for a pure question or a single one-line edit.',
].join(' ')}`;

/**
 * The SDK options of a Claude run. The fields the runtime reads back (the tool
 * checks, a live adoption) are always set; the runtime adds more (hooks, the
 * permission callback, MCP servers) before it starts the query.
 */
export type ClaudeSdkOptions = AnyRecord & {
  model: string;
  allowedTools: string[];
  disallowedTools: string[];
  /** Unset means the user's settings decide (permissions.defaultMode). */
  permissionMode?: string;
};

export function mapCliOptionsToSDK(options: AnyRecord = {}): ClaudeSdkOptions {
  const {
    providerSessionId, cwd, toolsSettings, permissionMode, effort, resumeAnchorId, resumeFromScratch, enforcePermissionMode,
  } = options;

  const sdkOptions: AnyRecord = {};

  sdkOptions.env = buildClaudeSdkEnv();

  // Resolve the executable eagerly on Windows because the SDK uses raw child_process.spawn,
  // which does not reliably follow npm's shell wrappers like cross-spawn does.
  // When nothing resolves the option stays unset on purpose: the SDK then falls back to the
  // binary it ships, which beats handing it a bare `claude` that raw spawn can never launch.
  const claudeExecutablePath = resolveClaudeCodeExecutablePath(process.env.CLAUDE_CLI_PATH);
  if (claudeExecutablePath) {
    sdkOptions.pathToClaudeCodeExecutable = claudeExecutablePath;
  }

  if (cwd) {
    sdkOptions.cwd = cwd;
  }

  // A chat turn's 'default' means "whatever the user's settings say", so it is left unset and the SDK applies
  // permissions.defaultMode. A caller that explicitly asked for a mode (the Agent API) gets exactly that mode,
  // including 'default', so a user-level bypass setting cannot silently skip the approvals it asked for.
  if (permissionMode && (permissionMode !== 'default' || enforcePermissionMode === true)) {
    sdkOptions.permissionMode = permissionMode;
  }

  const settings = toolsSettings || {
    allowedTools: [],
    disallowedTools: [],
    skipPermissions: false
  };

  if (settings.skipPermissions && permissionMode !== 'plan') {
    sdkOptions.permissionMode = 'bypassPermissions';
  }

  let allowedTools = [...(settings.allowedTools || [])];

  if (permissionMode === 'plan') {
    const planModeTools = ['Read', 'Task', 'exit_plan_mode', 'TodoRead', 'TodoWrite', 'WebFetch', 'WebSearch'];
    for (const tool of planModeTools) {
      if (!allowedTools.includes(tool)) {
        allowedTools.push(tool);
      }
    }
  }

  sdkOptions.allowedTools = allowedTools;

  // Use the tools preset to make all default built-in tools available (including AskUserQuestion).
  // This was introduced in SDK 0.1.57. Omitting this preserves existing behavior (all tools available),
  // but being explicit ensures forward compatibility and clarity.
  sdkOptions.tools = { type: 'preset', preset: 'claude_code' };

  sdkOptions.disallowedTools = settings.disallowedTools || [];

  sdkOptions.model = options.model || CLAUDE_PREDEFINED_MODELS.DEFAULT;

  applyClaudeEffort(sdkOptions, resolveClaudeEffort(
    sdkOptions.model,
    effort,
    options.effortModels || CLAUDE_PREDEFINED_MODELS,
  ));

  sdkOptions.systemPrompt = {
    type: 'preset',
    preset: 'claude_code',
    append: TASK_LIST_PROMPT,
  };

  sdkOptions.settingSources = ['project', 'user', 'local'];

  // [local] Only the stream events say how many tokens a request produced: an
  // assistant message carries its request's usage as it stood at the start.
  // They feed the live output-token count and are never forwarded
  // (claude-output-tokens.ts, docs/fork/LIVE_TOKENS.md).
  sdkOptions.includePartialMessages = true;

  // The SDK resumes with the provider-native session id, never the app id.
  // `resumeFromScratch` is set when the very first prompt of a conversation was
  // edited: there is nothing before it to resume through, so the turn has to
  // start the conversation over instead.
  if (providerSessionId && !resumeFromScratch) {
    sdkOptions.resume = providerSessionId;

    // Editing an already-sent message re-runs the conversation truncated just
    // before it. `resumeSessionAt` is inclusive of the uuid it names, so the
    // caller resolves the last row to KEEP and passes that — never the edited
    // turn itself, which would leave the original prompt in context.
    if (resumeAnchorId) {
      sdkOptions.resumeSessionAt = resumeAnchorId;
    }
  }

  return sdkOptions as ClaudeSdkOptions;
}

/**
 * The SDK options a run's options map to, with the model it resumes on and the
 * model catalog its effort is checked against. The catalog is read from the
 * provider; when that read fails, `fallbackModels` stands in.
 */
export async function resolveRunSdkOptions(
  options: AnyRecord,
  context: Pick<ProviderRuntimeContext, 'resolveResumeModel' | 'getProviderModels'>,
  { sessionId, providerSessionId, fallbackModels }: {
    sessionId: string | undefined;
    providerSessionId: string | null;
    fallbackModels: ProviderModelsDefinition;
  },
): Promise<{ sdkOptions: ClaudeSdkOptions; effortModels: ProviderModelsDefinition }> {
  const resolvedModel = await context.resolveResumeModel(sessionId, options.model);
  const effortModels = await context.getProviderModels().catch((error: unknown) => {
    console.warn('[Claude SDK] Unable to load provider models for effort validation:', error);
    return fallbackModels;
  });
  const sdkOptions = mapCliOptionsToSDK({
    ...options,
    providerSessionId,
    model: resolvedModel || options.model,
    effortModels,
  });
  return { sdkOptions, effortModels };
}
