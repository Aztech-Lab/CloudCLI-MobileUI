// The running checklist: replaying a session's checklist tool calls into the list they describe.
// Imported by both sides (docs/fork/TASK_CHECKLIST.md): the server rewrites history rows onto one
// `TodoWrite` snapshot per call (server/shared/message-unification.ts); the client rebuilds the
// current list from history snapshots plus the raw calls of the live stream, which no server pass
// rewrites, for the checklist panel above the composer.

import type { ToolUseResultSummary } from './toolUseResult.js';

//----------------- SHAPES ------------

export type ChecklistStatus = 'pending' | 'in_progress' | 'completed';

export type ChecklistEntry = {
  id: string;
  content: string;
  status: ChecklistStatus;
  activeForm?: string;
};

/**
 * The parts of a transcript row the checklist reads. Its result is what the client receives
 * (pickToolUseResult): the server passes its rows through the same pick before replaying, so
 * both sides replay the same fields.
 */
export type ChecklistMessage = {
  kind?: string;
  role?: string;
  toolName?: string;
  toolId?: string;
  toolInput?: unknown;
  toolResult?: { toolUseResult?: ToolUseResultSummary } | null;
};

/** The one tool name every provider's checklist is rewritten onto. */
export const CHECKLIST_TOOL = 'TodoWrite';

/**
 * Claude's incremental task tracker. Each call mutates one entry of a list the transcript never
 * states in full, so the list is rebuilt by replaying them.
 */
export const TASK_TOOLS: ReadonlySet<string> = new Set(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);

//----------------- READERS (untrusted provider JSON) ------------

type AnyRecord = Record<string, unknown>;

const readRecord = (value: unknown): AnyRecord | null => (
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as AnyRecord : null
);

const readNonEmptyString = (value: unknown): string => (typeof value === 'string' && value.trim() ? value : '');

/** A tool payload, stored as an object (Claude) or as the raw JSON string it arrived as (Codex). */
export function readToolPayload(value: unknown): AnyRecord | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed.startsWith('{')) {
      return null;
    }
    try {
      return readRecord(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }
  return readRecord(value);
}

/** Claude's task statuses already match the todo vocabulary; anything else is pending. */
export function readTaskStatus(value: unknown): ChecklistStatus {
  const status = readNonEmptyString(value);
  return status === 'in_progress' || status === 'completed' ? status : 'pending';
}

/** Checklist entries from a list of `{ content, status, activeForm?, id? }`; entries without text are skipped. */
function readEntries(list: unknown): ChecklistEntry[] {
  if (!Array.isArray(list)) {
    return [];
  }
  return list.flatMap((todo, index) => {
    const entry = readRecord(todo);
    const content = readNonEmptyString(entry?.content);
    if (!content) {
      return [];
    }
    const activeForm = readNonEmptyString(entry?.activeForm);
    return [{
      id: readNonEmptyString(entry?.id) || String(index),
      content,
      status: readTaskStatus(entry?.status),
      ...(activeForm ? { activeForm } : {}),
    }];
  });
}

/** The entries of a `TodoWrite` call's input (`{ todos: [...] }`). */
export function readChecklistTodos(toolInput: unknown): ChecklistEntry[] {
  return readEntries(readToolPayload(toolInput)?.todos);
}

/** Tools other than `TodoWrite` that state the whole list in every call, and how to read it. */
const WHOLE_LIST_ALIASES: ReadonlyMap<string, (toolInput: unknown) => ChecklistEntry[]> = new Map([
  // The Claude desktop app's plan tool (`{ items: [{ content, status }] }`), which a session
  // started in the desktop app keeps its list with.
  ['mcp__ccd_turn__update_plan', (toolInput: unknown) => readEntries(readToolPayload(toolInput)?.items)],
]);

/**
 * A tool call as the chat sees it: a whole-list alias becomes the `TodoWrite` snapshot it
 * describes, any other call stays as it is. A provider's reader applies it to every call it
 * parses, so the live stream and history carry the same `TodoWrite` and nothing downstream
 * knows the alias.
 */
export function asChecklistCall(toolName: string, toolInput: unknown): { toolName: string; toolInput: unknown } {
  const readWholeList = WHOLE_LIST_ALIASES.get(toolName);
  return readWholeList ? { toolName: CHECKLIST_TOOL, toolInput: { todos: readWholeList(toolInput) } } : { toolName, toolInput };
}

//----------------- REPLAY ------------

/**
 * A message of the user's own: each one starts a new round of the list (see ChecklistState).
 * The same test as the client's "since your last message" (utils/taskChecklist.ts).
 */
export const startsRound = (message: Pick<ChecklistMessage, 'kind' | 'role'>): boolean => message.kind === 'text' && message.role === 'user';

/**
 * Replays task-tracker calls into the list they describe.
 *
 * `TaskCreate` returns the id the tracker assigned, so entries are keyed by it and later
 * `TaskUpdate` calls land on the right row. A create whose result has not arrived yet is keyed by
 * its tool call id, which is unique for the same reason an assigned id would be. A whole snapshot
 * (a history row already rewritten to `TodoWrite`) replaces the list, keeping its ids, so the
 * live calls that follow land on it.
 *
 * The list is the current round's: Claude Code's tracker keeps every task of the session, so a
 * long session would carry dozens of finished ones. A message of the user's starts a round
 * (startRound) once the list is finished: its steps leave. While a step is still open, the message
 * is more work for the same list, so nothing leaves and the new steps join the old ones; you see
 * the whole of both. A task the list does not hold
 * cannot come back already finished (a listing, a lookup or an update of an old task): it belongs
 * to an earlier round. The steps that left are kept aside (`earlier`), so a later update that does
 * not restate the status (a rename) still knows the step is done and leaves it out, while one that
 * reopens it brings it back. A whole snapshot is the agent's own statement of the list and is taken
 * as it is.
 */
export class ChecklistState {
  private readonly entries = new Map<string, ChecklistEntry>();
  private readonly earlier = new Map<string, ChecklistEntry>();

  startRound(): void {
    const entries = [...this.entries.values()];
    if (entries.some((entry) => entry.status !== 'completed')) {
      return;
    }
    for (const entry of entries) {
      this.earlier.set(entry.id, entry);
    }
    this.entries.clear();
  }

  /** What is known of a task: the list's entry, or the finished step an earlier round set aside. */
  private known(id: string): ChecklistEntry | undefined {
    return this.entries.get(id) ?? this.earlier.get(id);
  }

  adoptSnapshot(entries: readonly ChecklistEntry[]): void {
    this.entries.clear();
    for (const entry of entries) {
      this.entries.set(entry.id, { ...entry });
    }
  }

  applyTaskCall(message: ChecklistMessage): void {
    const input = readToolPayload(message.toolInput) ?? {};

    // A listing restates the whole tracker, which is the most reliable source there is: adopt
    // it wholesale. It omits the present-tense wording each task was created with, so that is
    // carried over from what is already known.
    const listed = message.toolResult?.toolUseResult?.tasks;
    if (listed) {
      const known = new Map(this.entries);
      this.entries.clear();
      for (const entry of listed) {
        const task = readRecord(entry);
        const activeForm = known.get(readNonEmptyString(task?.id))?.activeForm ?? '';
        this.upsertTask(task, { content: '', activeForm }, known);
      }
      return;
    }

    const single = message.toolResult?.toolUseResult?.task;
    if (single) {
      // A create keyed by its call id until now (its result had not arrived) moves to its id.
      if (message.toolId) {
        this.entries.delete(message.toolId);
      }
      this.upsertTask(single, {
        content: readNonEmptyString(input.subject),
        activeForm: readNonEmptyString(input.activeForm),
      });
      return;
    }

    const id = readNonEmptyString(input.taskId) || readNonEmptyString(message.toolId);
    if (!id) {
      return;
    }

    const existing = this.known(id);
    const activeForm = readNonEmptyString(input.activeForm) || existing?.activeForm;
    this.put({
      id,
      content: readNonEmptyString(input.subject) || existing?.content || id,
      status: input.status === undefined ? existing?.status ?? 'pending' : readTaskStatus(input.status),
      ...(activeForm ? { activeForm } : {}),
    });
  }

  private upsertTask(task: AnyRecord | null, defaults: { content: string; activeForm: string }, held: ReadonlyMap<string, ChecklistEntry> = this.entries): void {
    const id = readNonEmptyString(task?.id);
    if (!task || !id) {
      return;
    }
    const existing = this.known(id);
    const activeForm = defaults.activeForm || existing?.activeForm;
    this.put({
      id,
      content: readNonEmptyString(task.subject) || defaults.content || existing?.content || id,
      status: task.status === undefined ? existing?.status ?? 'pending' : readTaskStatus(task.status),
      ...(activeForm ? { activeForm } : {}),
    }, held);
  }

  /**
   * Every task write lands here: a finished task the list did not hold (`held`, the list before
   * a listing replaced it) is an earlier round's.
   */
  private put(entry: ChecklistEntry, held: ReadonlyMap<string, ChecklistEntry> = this.entries): void {
    if (entry.status === 'completed' && !held.has(entry.id)) {
      // Still set aside, but up to date: a step renamed now and reopened later keeps its new name.
      if (this.earlier.has(entry.id)) {
        this.earlier.set(entry.id, entry);
      }
      return;
    }
    this.entries.set(entry.id, entry);
  }

  snapshot(): ChecklistEntry[] {
    return [...this.entries.values()].map((entry) => ({ ...entry }));
  }
}

/**
 * The session's checklist as it stands after `messages`, in order: each `TodoWrite` snapshot
 * replaces the list, each task-tracker call updates it and each message of the user's starts a
 * round. A call's result may come as a row of
 * its own (the live stream) rather than attached to the call; `resultsByToolId` supplies those.
 * Null when the session has never made a checklist.
 */
export function currentChecklist(
  messages: readonly ChecklistMessage[],
  resultsByToolId: ReadonlyMap<string, { toolUseResult?: ToolUseResultSummary }> = new Map(),
): ChecklistEntry[] | null {
  const state = new ChecklistState();
  let seen = false;
  for (const message of messages) {
    if (startsRound(message)) {
      state.startRound();
      continue;
    }
    if (message.kind !== 'tool_use' || !message.toolName) {
      continue;
    }
    if (message.toolName === CHECKLIST_TOOL) {
      state.adoptSnapshot(readChecklistTodos(message.toolInput));
      seen = true;
    } else if (TASK_TOOLS.has(message.toolName)) {
      const toolResult = message.toolResult ?? (message.toolId ? resultsByToolId.get(message.toolId) : undefined);
      state.applyTaskCall({ ...message, toolResult });
      seen = true;
    }
  }
  return seen ? state.snapshot() : null;
}
