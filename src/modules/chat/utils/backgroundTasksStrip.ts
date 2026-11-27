import type { TFunction } from 'i18next';

import type { BackgroundTaskSummary, ChatMessage } from '@/shared/types';
import {
  listRunningBackgroundLaunches,
  ownBackgroundTasks,
  readBackgroundTaskId,
  readBackgroundTaskStatus,
  type BackgroundLaunchRow,
} from '@/modules/chat/utils/backgroundTasks';

/** What every task the strip lists has, wherever it was drawn from. */
type StripTaskBase = {
  key: string;
  /** Epoch ms; the strip lists the newest first. */
  startedAt: number;
  /** The id `chat.stop-task` names; undefined when nothing has named the task or it cannot be stopped from here. */
  stopTaskId: string | undefined;
};

/**
 * One running task as the strip lists it: from its launch row when the
 * transcript has one, else from the activity map — a task launched on a page
 * not loaded yet, or by one of the session's agents.
 */
export type StripTask =
  | (StripTaskBase & { source: 'row'; message: BackgroundLaunchRow })
  | (StripTaskBase & { source: 'map'; task: BackgroundTaskSummary });

const fromRow = (message: BackgroundLaunchRow): StripTask => ({
  source: 'row',
  key: message.toolId,
  // The call is the launch: the SDK's start event follows it within the same second.
  startedAt: new Date(message.timestamp).getTime(),
  stopTaskId: readBackgroundTaskId(message),
  message,
});

const fromMap = (task: BackgroundTaskSummary): StripTask => ({
  source: 'map',
  key: task.taskId,
  startedAt: task.startedAt,
  stopTaskId: task.stoppable === false ? undefined : task.taskId,
  task,
});

/**
 * Newest first. Ties keep the later entry first: transcript rows stamped in
 * the same second were launched in transcript order.
 */
export function orderNewestFirst<T extends { startedAt: number }>(entries: readonly T[]): T[] {
  return [...entries].reverse().sort((a, b) => b.startedAt - a.startedAt);
}

/**
 * Every task the strip lists, newest first; the first is the one the
 * collapsed strip shows.
 *
 * A loaded row that has a word on its task — settled or not — is the word; a
 * task whose row is not loaded, or is loaded without one (a backgrounded
 * command's launch row from history says nothing until the poll does), is
 * drawn from the map.
 */
export function listStripTasks(messages: ChatMessage[], tasks: BackgroundTaskSummary[]): StripTask[] {
  const settledToolIds = new Set(
    messages.filter((message) => readBackgroundTaskStatus(message) !== undefined).map((message) => message.toolId),
  );
  return orderNewestFirst([
    ...listRunningBackgroundLaunches(messages).map(fromRow),
    ...ownBackgroundTasks(tasks).filter((task) => !settledToolIds.has(task.toolUseId)).map(fromMap),
  ]);
}

/** The toggle's label: how many tasks are running in all, the one shown included. */
export function describeRunningCount(count: number, t: TFunction): string {
  return t('workflow.runningCount', { count, defaultValue: '{{count}} running' });
}
