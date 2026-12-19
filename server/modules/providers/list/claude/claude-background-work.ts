import type { AnyRecord, BackgroundTaskSummary } from '@/shared/types.js';

/**
 * What a Claude process still has running after a turn: which tool calls
 * launch lasting work, the background tasks the stream reports, and the
 * main-thread tool calls still in flight.
 */

// Tool calls that leave work running past the end of a turn. Bash and Agent only
// count when they are backgrounded; the rest defer or watch work by nature.
// Workflow belongs here rather than in a branch of its own: its input schema has
// no foreground option at all, so every call returns a task id immediately and
// reports back in a later turn.
const DEFERRED_WORK_TOOLS = new Set(['Monitor', 'ScheduleWakeup', 'CronCreate', 'TaskCreate', 'Workflow']);

/**
 * Detects tool calls that keep working after the turn's `result` arrives.
 *
 * Only turns that start background work need their CLI process held open; every
 * other turn can let it exit immediately, as it did before the hold existed.
 *
 * Used by the providers module's tests, which pin the tool matching directly:
 * the alternative is driving a whole SDK run to observe whether stdin was held,
 * and the cost of getting this wrong is silently killed background work.
 *
 * @param {Object} sdkMessage - SDK stream message
 * @returns {boolean} True when the message launches work that outlives the turn
 */
export function startsBackgroundWork(sdkMessage: AnyRecord | null | undefined) {
  const content = sdkMessage?.message?.content;
  if (!Array.isArray(content)) {
    return false;
  }

  return content.some((block: AnyRecord | null) => {
    if (block?.type !== 'tool_use') {
      return false;
    }
    if (block.name === 'Bash') {
      return block.input?.run_in_background === true;
    }
    // A backgrounded subagent outlives the turn exactly like a backgrounded
    // Bash does, so the process has to be held open for it to report back.
    // Agents background by default — `run_in_background` is optional and only
    // an explicit `false` opts out — hence `!== false` rather than `=== true`.
    // A foreground agent must stay out of DEFERRED_WORK_TOOLS: it never pushes
    // a follow-up turn, so it would pin the process for the full ceiling.
    if (block.name === 'Agent') {
      return block.input?.run_in_background !== false;
    }
    return DEFERRED_WORK_TOOLS.has(block.name);
  });
}

// `task_updated` patch statuses after which a task is gone for good. `pending`,
// `running` and `paused` are still outstanding; `killed` is what the CLI
// writes when it stops a task itself (the task notification spells it
// `stopped`).
const TERMINAL_TASK_STATUSES = new Set(['completed', 'failed', 'killed']);

function getOrCreate<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  const existing = map.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const created = create();
  map.set(key, created);
  return created;
}

/** [local] Whether a tool call blocks on its work; the same reading of the input as `startsBackgroundWork`. */
const launchesForegroundWork = (block: AnyRecord): boolean =>
  (block.name === 'Agent' && block.input?.run_in_background === false)
  || (block.name === 'Bash' && block.input?.run_in_background !== true);

/**
 * [local] Housekeeping tasks have no launching call and stay untracked. A
 * subagent task without one is a subagent resumed with SendMessage (the SDK
 * registers it in the background) unless the CLI marks it as housekeeping:
 * work the process is kept for.
 */
const isTrackedTaskStart = (message: AnyRecord): boolean =>
  typeof message.tool_use_id === 'string'
  || (message.task_type === 'local_agent' && message.ambient !== true && message.skip_transcript !== true);

/**
 * Tracks the background tasks each live session still has outstanding, folded
 * from the `system` task events the SDK stream already carries.
 *
 * `startsBackgroundWork` above only knows that a turn *launched* something
 * lasting; this knows what is still running and which task ids it answers to,
 * which is what the running-sessions list and a stop request need once the
 * turn's `result` has gone out and nothing else remembers the session is busy.
 *
 * Verified against a real query (SDK 0.3.165): `task_started` carries
 * `task_id`, `tool_use_id`, `task_type` and `description` for every agent,
 * workflow and backgrounded command (a foreground Bash emits nothing);
 * `task_notification` settles a task with any status; `task_updated` carries
 * only `task_id` and a patch, and is terminal when the patch's `status` is.
 * Housekeeping tasks the CLI starts on its own have no `tool_use_id` and are
 * not tracked — nothing in the transcript could show them.
 *
 * Exported so the folding can be driven with the four event shapes directly;
 * the runtime keeps one instance keyed like `activeSessions`.
 *
 * [local] A CLI that emits `system/background_tasks_changed` (the full set of
 * live background tasks after every change, REPLACE semantics) is followed by
 * that level rather than by pairing edges alone, so a missed `task_started` or
 * `task_notification` cannot leave a ghost task (or lose a live one). The edges
 * still supply the launching call and description, and remain the only source
 * for an older CLI that sends no level. The level lists background tasks only:
 * a task the turn is blocking on (foreground) is left to its edges.
 *
 */
export type BackgroundWorkTracker = ReturnType<typeof createBackgroundWorkTracker>;

export function createBackgroundWorkTracker() {
  const sessions = new Map<string, Map<string, BackgroundTaskSummary>>();
  /**
   * Tool-use ids the session's own turns issued. A task started for a call an
   * agent made inside its own transcript — a workflow agent's backgrounded
   * command, say — reaches this stream too, and nothing in the parent
   * transcript could show it; it is kept for stopping but flagged `nested`.
   */
  const ownToolUseIds = new Map<string, Set<string>>();
  /**
   * [local] Tool-use ids of calls made to block on their work (a foreground
   * Agent or Bash), for CLIs whose `task_started` does not say
   * `is_backgrounded` yet.
   */
  const foregroundLaunches = new Map<string, Set<string>>();
  /**
   * [local] Tasks the turn that started them is blocking on. A Stop of that
   * turn stops these; every other task keeps running, as Esc leaves it in
   * the official client. A task moved to the background leaves the set.
   */
  const foregroundTasks = new Map<string, Set<string>>();
  /**
   * [local] The run id each tracked task was last seen running under. A
   * subagent resumed with SendMessage keeps its task id and gets a new run
   * id, and the SDK promises run ids of one task sort in the order the runs
   * opened: an end reported for an earlier run (a late frame, or the orphan
   * report of a previous process) must not drop the run that is live now.
   */
  const runIds = new Map<string, Map<string, string>>();

  const noteRun = (sessionKey: string, taskId: string, runId: unknown) => {
    if (typeof runId !== 'string' || !runId) {
      return;
    }
    const runs = getOrCreate(runIds, sessionKey, () => new Map<string, string>());
    const known = runs.get(taskId);
    if (!known || runId > known) {
      runs.set(taskId, runId);
    }
  };

  /** [local] Whether a frame names a run older than the one tracked (see `runIds`). */
  const isLate = (sessionKey: string, taskId: string, runId: unknown) => {
    const known = runIds.get(sessionKey)?.get(taskId);
    return typeof runId === 'string' && runId !== '' && known !== undefined && runId < known;
  };

  const addTo = (map: Map<string, Set<string>>, sessionKey: string, id: string) => {
    getOrCreate(map, sessionKey, () => new Set<string>()).add(id);
  };

  const tasksOf = (sessionKey: string) =>
    getOrCreate(sessions, sessionKey, () => new Map<string, BackgroundTaskSummary>());

  const remove = (sessionKey: string, taskId: string) => {
    foregroundTasks.get(sessionKey)?.delete(taskId);
    runIds.get(sessionKey)?.delete(taskId);
    const tasks = sessions.get(sessionKey);
    if (!tasks) {
      return;
    }
    tasks.delete(taskId);
    if (tasks.size === 0) {
      sessions.delete(sessionKey);
    }
  };

  /**
   * [local] Folds one `background_tasks_changed` level into the session's set:
   * a background task missing from it has ended, and a task in it that no edge
   * announced is running. `ambient` tasks (watchers, housekeeping) are not
   * activity, so they are never added from the level; one the session itself
   * started (a Monitor) stays tracked while the level lists it.
   */
  const applyLevel = (sessionKey: string, level: unknown[]) => {
    const live = new Map<string, AnyRecord>();
    for (const entry of level) {
      const task = entry as AnyRecord | null;
      if (task && typeof task.task_id === 'string') {
        live.set(task.task_id, task);
        noteRun(sessionKey, task.task_id, task.run_id);
      }
    }
    for (const taskId of Array.from(sessions.get(sessionKey)?.keys() ?? [])) {
      if (live.has(taskId)) {
        // Listed, so it runs in the background now.
        foregroundTasks.get(sessionKey)?.delete(taskId);
      } else if (!foregroundTasks.get(sessionKey)?.has(taskId)) {
        remove(sessionKey, taskId);
      }
    }
    for (const [taskId, entry] of live) {
      if (entry.ambient === true || sessions.get(sessionKey)?.has(taskId)) {
        continue;
      }
      // No edge named its launching call (yet: a background task joins the
      // level before its `task_started`, which then fills this in). Nothing
      // in the parent transcript can show it, so it is kept as nested.
      const task: BackgroundTaskSummary = {
        taskId,
        toolUseId: '',
        taskType: typeof entry.task_type === 'string' ? entry.task_type : 'unknown',
        description: typeof entry.description === 'string' ? entry.description : '',
        startedAt: Date.now(),
        nested: true,
      };
      tasksOf(sessionKey).set(taskId, task);
    }
  };

  /** The calls a main-thread assistant message issues, and which of them block on their work. */
  const noteToolUses = (sessionKey: string, content: unknown) => {
    if (!Array.isArray(content)) {
      return;
    }
    for (const block of content.filter((item) => item?.type === 'tool_use' && typeof item.id === 'string')) {
      addTo(ownToolUseIds, sessionKey, block.id);
      if (launchesForegroundWork(block)) {
        addTo(foregroundLaunches, sessionKey, block.id);
      }
    }
  };

  const startTask = (sessionKey: string, message: AnyRecord) => {
    if (!isTrackedTaskStart(message)) {
      return;
    }
    noteRun(sessionKey, message.task_id, message.run_id);
    const toolUseId: string = typeof message.tool_use_id === 'string' ? message.tool_use_id : '';
    const task: BackgroundTaskSummary = {
      taskId: message.task_id,
      toolUseId,
      taskType: message.task_type,
      description: message.description,
      startedAt: Date.now(),
      ...(typeof message.workflow_name === 'string' ? { workflowName: message.workflow_name } : {}),
      ...(ownToolUseIds.get(sessionKey)?.has(toolUseId) ? {} : { nested: true }),
    };
    tasksOf(sessionKey).set(task.taskId, task);
    // [local] The CLI says where the task runs; an older one only
    // through the launching call's input.
    const foreground = message.is_backgrounded === false
      || (message.is_backgrounded === undefined && Boolean(foregroundLaunches.get(sessionKey)?.has(toolUseId)));
    if (foreground) {
      addTo(foregroundTasks, sessionKey, task.taskId);
    } else {
      foregroundTasks.get(sessionKey)?.delete(task.taskId);
    }
  };

  const updateTask = (sessionKey: string, message: AnyRecord) => {
    if (isLate(sessionKey, message.task_id, message.run_id)) {
      return;
    }
    if (TERMINAL_TASK_STATUSES.has(message.patch?.status)) {
      remove(sessionKey, message.task_id);
      return;
    }
    if (message.patch?.is_backgrounded === true) {
      // [local] Moved to the background: no longer the turn's to stop.
      foregroundTasks.get(sessionKey)?.delete(message.task_id);
    }
  };

  /** Task events by subtype; each carries a string `task_id`. */
  const taskEventHandlers = new Map<unknown, (sessionKey: string, message: AnyRecord) => void>([
    ['task_started', startTask],
    ['task_notification', (sessionKey, message) => {
      // [local] An end reported for an earlier run of a resumed task.
      if (!isLate(sessionKey, message.task_id, message.run_id)) {
        remove(sessionKey, message.task_id);
      }
    }],
    ['task_updated', updateTask],
  ]);

  return {
    apply(sessionKey: string, message: AnyRecord | null | undefined) {
      if (message?.type === 'system' && message.subtype === 'background_tasks_changed') {
        if (Array.isArray(message.tasks)) {
          applyLevel(sessionKey, message.tasks);
        }
        return;
      }
      if (message?.type === 'assistant' && !message.parent_tool_use_id) {
        noteToolUses(sessionKey, message.message?.content);
        return;
      }
      if (message?.type === 'system' && typeof message.task_id === 'string') {
        taskEventHandlers.get(message.subtype)?.(sessionKey, message);
      }
    },

    hasOutstanding(sessionKey: string) {
      return sessions.has(sessionKey);
    },

    has(sessionKey: string, taskId: string) {
      return Boolean(sessions.get(sessionKey)?.has(taskId));
    },

    /** [local] Whether the turn that started this outstanding task is blocking on it. */
    isForeground(sessionKey: string, taskId: string) {
      return Boolean(sessions.get(sessionKey)?.has(taskId) && foregroundTasks.get(sessionKey)?.has(taskId));
    },

    outstanding(sessionKey: string): BackgroundTaskSummary[] {
      return Array.from(sessions.get(sessionKey)?.values() ?? []);
    },

    clear(sessionKey: string) {
      sessions.delete(sessionKey);
      runIds.delete(sessionKey);
      ownToolUseIds.delete(sessionKey);
      foregroundLaunches.delete(sessionKey);
      foregroundTasks.delete(sessionKey);
    },

    list() {
      return Array.from(sessions, ([sessionId, tasks]) => ({
        sessionId,
        tasks: Array.from(tasks.values())
      }));
    }
  };
}

/**
 * [local] Updates the running main-thread tool calls from one stream message:
 * an assistant `tool_use` block starts one, a `tool_result` block in a user
 * message ends it, and a turn's `result` ends them all. Subagent messages
 * (`parent_tool_use_id` set) and stdin echoes are not the main thread's calls.
 */
export function trackForegroundToolCalls(message: AnyRecord, calls: Map<string, string>): void {
  if (message.type === 'result') {
    calls.clear();
    return;
  }
  if (message.parent_tool_use_id || message.isReplay === true) {
    return;
  }
  const content = (message.message as AnyRecord | undefined)?.content;
  if (!Array.isArray(content)) {
    return;
  }
  for (const block of content as AnyRecord[]) {
    if (message.type === 'assistant' && block?.type === 'tool_use' && typeof block.id === 'string') {
      calls.set(block.id, typeof block.name === 'string' ? block.name : '');
    } else if (message.type === 'user' && block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
      calls.delete(block.tool_use_id);
    }
  }
}
