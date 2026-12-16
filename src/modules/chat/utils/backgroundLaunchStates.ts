import type { NormalizedMessage } from '@/shared/types';

/**
 * [local] What each background launch row of a session says about its task, by the launching
 * call's tool id, as the server reads the whole transcript now (docs/fork/BACKGROUND_WORK.md).
 */
export type BackgroundLaunchStates = Record<string, Pick<NormalizedMessage, 'subagent' | 'workflow'>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** The server's launch states, checked: it is the provider's data, relayed. Null when absent. */
export function readBackgroundLaunchStates(value: unknown): BackgroundLaunchStates | null {
  if (!isRecord(value)) {
    return null;
  }
  const entries = Object.entries(value).filter(
    (entry): entry is [string, Pick<NormalizedMessage, 'subagent' | 'workflow'>] =>
      isRecord(entry[1]) && (isRecord(entry[1].subagent) || isRecord(entry[1].workflow)),
  );
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}

const sameState = (row: NormalizedMessage, state: Pick<NormalizedMessage, 'subagent' | 'workflow'>) =>
  JSON.stringify(row.subagent ?? null) === JSON.stringify(state.subagent ?? null)
  && JSON.stringify(row.workflow ?? null) === JSON.stringify(state.workflow ?? null);

/**
 * Brings every launch row the session holds up to the server's current word on its task.
 *
 * A launch row is written when the task starts, but its status settles later, when the task's
 * notification lands. History refreshes re-read only the newest page, so a row cached from an
 * earlier page kept the status it was read with, and an agent that finished while the client
 * missed the live end frame (a dropped connection, or a notification the CLI absorbed mid-turn
 * without one) stayed "running" for good. Returns the same array when nothing changed.
 */
export function applyBackgroundLaunchStates(
  rows: NormalizedMessage[],
  states: BackgroundLaunchStates | null,
): NormalizedMessage[] {
  if (!states) {
    return rows;
  }
  let changed = false;
  const next = rows.map((row) => {
    const state = row.kind === 'tool_use' && row.toolId ? states[row.toolId] : undefined;
    if (!state || sameState(row, state)) {
      return row;
    }
    changed = true;
    return { ...row, subagent: state.subagent, workflow: state.workflow };
  });
  return changed ? next : rows;
}
