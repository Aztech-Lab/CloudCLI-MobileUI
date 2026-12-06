import { query } from '@anthropic-ai/claude-agent-sdk';

import { errorMessage } from '@/shared/utils.js';
import type { AnyRecord, BackgroundTaskSummary, ClaudeQueryHandle, ProviderRuntimeContext } from '@/shared/types.js';

/**
 * [local] The control requests the Claude runtime sends a live CLI process,
 * and what their answers mean. Every request here is bounded: the SDK drops a
 * request written after the process's stdin has ended and gives it no timeout
 * of its own, so an unbounded await could last as long as the CLI's wind-down.
 * A rejection is the CLI's answer ("no"), never an exception for the caller.
 */

export type ClaudeQuery = ClaudeQueryHandle;
export type CreateClaudeQuery = NonNullable<ProviderRuntimeContext['createQuery']>;

/**
 * The SDK's own `query`, as the runtime drives it. `cancelAsyncMessage` ships
 * in SDK 0.3.311 without being in its typings, so this is the one place the
 * SDK's type is adapted to ours.
 */
export const sdkCreateQuery = query as unknown as CreateClaudeQuery;

export const CONTROL_REQUEST_TIMEOUT_MS = 5 * 1000;

type Bound<T> = {
  fallback: T;
  /** Settling first ends the wait with `fallback`. */
  abandon?: Promise<unknown>;
  /** Whether the timer may keep the server process alive on its own. */
  keepAlive?: boolean;
};

/**
 * Settles with the request's own answer, or with `fallback` once
 * CONTROL_REQUEST_TIMEOUT_MS passes or `abandon` settles first.
 */
function bounded<T>(request: Promise<T>, { fallback, abandon, keepAlive = false }: Bound<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), CONTROL_REQUEST_TIMEOUT_MS);
    if (!keepAlive) {
      timer.unref();
    }
  });
  const abandoned = abandon?.then(() => fallback, () => fallback);
  return Promise.race([request, timeout, ...(abandoned ? [abandoned] : [])])
    .finally(() => clearTimeout(timer));
}

/**
 * Sends one control request and resolves whether the CLI accepted it. A
 * refusal, no answer in time, or `abandon` settling first (an adoption
 * cancelled meanwhile) all resolve false.
 */
export function sendControlRequest(send: () => Promise<unknown>, abandon?: Promise<unknown>): Promise<boolean> {
  const answered = send().then(() => true, (error: unknown) => {
    console.warn('[Claude SDK] Control request failed:', errorMessage(error));
    return false;
  });
  return bounded(answered, { fallback: false, abandon, keepAlive: true });
}

/**
 * Asks the CLI to drop a uuid-stamped message it has queued but not run
 * (`cancel_async_message`). Resolves true only when the CLI says it did.
 */
export function cancelQueuedMessage(instance: ClaudeQuery, uuid: string): Promise<boolean> {
  return bounded(instance.cancelAsyncMessage(uuid).then((cancelled) => cancelled === true, () => false), { fallback: false });
}

/**
 * Asks the CLI to move running foreground tasks (shell commands and
 * subagents) to the background, as Ctrl+B does in the terminal: each blocking
 * tool call returns at once and the turn goes on while the task keeps running.
 * With `toolUseId`, only the task that tool call started. A refusal
 * (background tasks disabled), a failure or a timeout resolve false; so does a
 * `toolUseId` that matched no foreground task.
 */
export function requestBackgroundTasks(instance: ClaudeQuery, toolUseId?: string): Promise<boolean> {
  const moved = instance.backgroundTasks(toolUseId).then((backgrounded) => backgrounded !== false, (error: unknown) => {
    console.warn('[Claude SDK] Moving work to the background failed:', errorMessage(error));
    return false;
  });
  return bounded(moved, { fallback: false });
}

/**
 * Writes a `stop_task` for each task to the process, without waiting for the
 * answers: each request is on stdin before this returns, which is what the
 * callers need before anything closes it. A stop that is refused changes
 * nothing about what happens next; the process is on its way out either way.
 */
export function sendTaskStops(instance: ClaudeQuery, tasks: BackgroundTaskSummary[]): void {
  for (const task of tasks) {
    instance.stopTask(task.taskId).catch(() => {});
  }
}

/**
 * [local] Sends a `stop_task` for each task and resolves once every one has
 * been answered, refused or timed out. Used before stdin is closed: a stop
 * still in flight when it closes may never reach the CLI.
 */
export async function stopTasks(instance: ClaudeQuery, tasks: BackgroundTaskSummary[]): Promise<void> {
  await Promise.all(tasks.map((task) => sendControlRequest(() => instance.stopTask(task.taskId))));
}

/** The uuids an interrupt receipt says will still run, or null for a CLI that sends no receipt. */
export function readStillQueued(receipt: unknown): string[] | null {
  const stillQueued = (receipt as AnyRecord | null | undefined)?.still_queued;
  return Array.isArray(stillQueued) ? stillQueued.filter((id): id is string => typeof id === 'string') : null;
}

/** [local] What asking a live process for its plan usage came to. */
export type PlanUsageAnswer =
  | { kind: 'unsupported' }
  | { kind: 'no-answer'; reason: string }
  | { kind: 'answer'; value: unknown };

/**
 * Asks the CLI for the plan's rate-limit windows (the experimental usage
 * control request), skipping the transcript scan the answer does not need.
 * An SDK without the method is `unsupported`; a refusal or no answer in time
 * is `no-answer`. The answer itself is unvalidated SDK output.
 */
export function requestPlanUsage(instance: ClaudeQuery): Promise<PlanUsageAnswer> {
  const ask = instance.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
  if (typeof ask !== 'function') {
    return Promise.resolve({ kind: 'unsupported' });
  }
  const answered = ask.call(instance, { skipBehaviors: true }).then(
    (value): PlanUsageAnswer => ({ kind: 'answer', value }),
    (error: unknown): PlanUsageAnswer => ({ kind: 'no-answer', reason: errorMessage(error) }),
  );
  return bounded(answered, { fallback: { kind: 'no-answer', reason: 'timed out' } });
}
