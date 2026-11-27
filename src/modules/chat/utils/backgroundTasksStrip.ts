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
  stopTaskId: readBackgroundTaskId(message),
  message,
});

const fromMap = (task: BackgroundTaskSummary): StripTask => ({
  source: 'map',
  key: task.taskId,
  stopTaskId: task.stoppable === false ? undefined : task.taskId,
  task,
});

/**
 * Every task the strip lists: the running launch rows in transcript order,
 * then the mapped tasks.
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
  return [
    ...listRunningBackgroundLaunches(messages).map(fromRow),
    ...ownBackgroundTasks(tasks).filter((task) => !settledToolIds.has(task.toolUseId)).map(fromMap),
  ];
}
