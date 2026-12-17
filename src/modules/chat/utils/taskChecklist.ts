/**
 * The task checklist panel's view of a session: the list the agent's checklist calls describe,
 * rebuilt from history snapshots and the live stream's raw calls (shared/checklist.ts), and
 * whether it is the current one.
 */
import { CHECKLIST_TOOL, currentChecklist, TASK_TOOLS } from '@shared/checklist';
import type { ChecklistEntry, ChecklistMessage } from '@shared/checklist';
import type { NormalizedMessage, SessionActivity } from '@/shared/types';

export type TaskChecklistView = {
  entries: ChecklistEntry[];
  done: number;
  total: number;
  /** The step in progress, else the first one still to do; null when every step is done. */
  current: ChecklistEntry | null;
};

const isChecklistCall = (message: NormalizedMessage): boolean => (
  message.kind === 'tool_use' && (message.toolName === CHECKLIST_TOOL || TASK_TOOLS.has(message.toolName ?? ''))
);

const isUserMessage = (message: NormalizedMessage): boolean => message.kind === 'text' && message.role === 'user';

/** The newest snapshot in the whole transcript, from the server (useSessionStore's `checklist`). */
export type ChecklistSeed = { rowId: string; todos: ChecklistEntry[] };

/**
 * The list the session's checklist calls describe, when it is the current one: the agent touched
 * it since the user's last message, or it still has steps to do. Null otherwise (no list, or a
 * finished one a new message has moved past).
 *
 * `seed` is the newest snapshot in the whole transcript. When its row is not among the loaded
 * `messages` (on a long run the last checklist call is often older than the page), the list
 * starts from it, as from just before the loaded rows.
 */
export function readTaskChecklistView(messages: readonly NormalizedMessage[], seed: ChecklistSeed | null = null): TaskChecklistView | null {
  const seedIsOlder = seed !== null && !messages.some((message) => message.id === seed.rowId);
  // Just before the first loaded row: after a user message only if none is loaded.
  let lastChecklistCall = seedIsOlder ? -0.5 : -1;
  let lastUserMessage = -1;
  // The live stream sends a call's result as a row of its own.
  const resultsByToolId = new Map<string, { toolUseResult?: unknown }>();
  messages.forEach((message, index) => {
    if (isChecklistCall(message)) lastChecklistCall = index;
    else if (isUserMessage(message)) lastUserMessage = index;
    else if (message.kind === 'tool_result' && message.toolId) {
      resultsByToolId.set(message.toolId, { toolUseResult: message.toolUseResult });
    }
  });
  if (lastChecklistCall === -1) {
    return null;
  }

  const replayed: readonly ChecklistMessage[] = seedIsOlder
    ? [{ kind: 'tool_use', toolName: CHECKLIST_TOOL, toolInput: { todos: seed.todos } }, ...messages]
    : messages;
  const entries = currentChecklist(replayed, resultsByToolId) ?? [];
  if (entries.length === 0) {
    return null;
  }
  const done = entries.filter((entry) => entry.status === 'completed').length;
  const touchedSinceLastMessage = lastChecklistCall > lastUserMessage;
  if (done === entries.length && !touchedSinceLastMessage) {
    return null;
  }
  return {
    entries,
    done,
    total: entries.length,
    current: entries.find((entry) => entry.status === 'in_progress')
      ?? entries.find((entry) => entry.status === 'pending')
      ?? null,
  };
}

/** `live` while work runs on the list (its current step spins), `idle` with nothing running. */
export type ChecklistPanelMode = 'live' | 'idle';

/**
 * Whether, and how, the checklist panel above the composer shows (composer/TaskChecklistPanel.tsx):
 * - a turn is running: live, finished or not;
 * - only background work runs (the turn ended, its agents work on): live while steps are left,
 *   since those agents are exactly what works through them; a finished list goes;
 * - nothing runs: idle while steps are left, so a finished list leaves when the turn ends.
 */
export function checklistPanelMode(activity: SessionActivity | null, checklist: TaskChecklistView | null): ChecklistPanelMode | null {
  if (!checklist) return null;
  const unfinished = checklist.done < checklist.total;
  if (activity && !activity.background) return 'live';
  if (activity) return unfinished ? 'live' : null;
  return unfinished ? 'idle' : null;
}
