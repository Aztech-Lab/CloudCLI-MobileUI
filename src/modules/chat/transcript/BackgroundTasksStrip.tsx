import { memo, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';

import type { BackgroundTaskSummary, ChatMessage } from '@/shared/types';
import { cn } from '@/shared/utils';
import { useToolCardActions } from '@/modules/chat/context/ToolCardActionsContext';
import { describeRunningCount, listStripTasks } from '@/modules/chat/utils/backgroundTasksStrip';
import { BackgroundTaskRow } from '@/modules/chat/transcript/BackgroundTaskRow';
import { StopAllBackgroundButton } from '@/modules/chat/transcript/StopAllBackgroundButton';
import { ContinuousCorners } from '@/shared/ui/ContinuousCorners';

type BackgroundTasksStripProps = {
  /** Every loaded row of the session, not the visible window: a task launched pages ago is still running. */
  messages: ChatMessage[];
  /**
   * The session's running tasks as the activity map has them — from the
   * running-sessions poll after a reload, or the rows themselves once the
   * turn ended. A task whose launch row is on a page not loaded yet has no
   * row to draw from and is listed from here, so it can still be stopped.
   */
  tasks?: BackgroundTaskSummary[];
  /** The session the tasks belong to, which the list's expansion belongs to; null before one exists. */
  sessionId: string | null;
  /**
   * Brings a row into view. Owned by the pane's session state because the
   * row may sit outside the visible window or in an unmounted lazy row, so
   * it takes more than an element lookup to reach it.
   */
  onReveal: (message: ChatMessage) => void;
  /** Loads the rest of the transcript, for a task whose launch row is not loaded yet. */
  onLoadAll: () => void;
};

const FRAME = 'max-w-full rounded-md border border-border/60 bg-background/95 px-2 py-1 text-[11px] text-muted-foreground shadow-sm backdrop-blur';

/**
 * Whether the multi-task strip is open. It belongs to the session it was
 * opened in, and closes for good once fewer than two tasks remain, so a
 * second task starting later finds it collapsed.
 */
function useStripExpansion(sessionId: string | null, taskCount: number) {
  const [openIn, setOpenIn] = useState<{ sessionId: string | null } | null>(null);
  const expanded = taskCount > 1 && openIn?.sessionId === sessionId;
  if (openIn && !expanded) {
    setOpenIn(null);
  }
  return { expanded, toggle: () => setOpenIn(expanded ? null : { sessionId }) };
}

type BackgroundTasksToggleProps = {
  count: number;
  expanded: boolean;
  /** The id of the list it opens. */
  controls: string;
  onToggle: () => void;
};

/** "3 running" and a chevron, at the far right of the multi-task strip: opens and closes the list. */
function BackgroundTasksToggle({ count, expanded, controls, onToggle }: BackgroundTasksToggleProps) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-slot="bg-tasks-toggle"
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onToggle}
      title={expanded
        ? t('workflow.hideRunningTasks', 'Hide running tasks')
        : t('workflow.showAllRunningTasks', 'Show all running tasks')}
      className="touch-target ml-auto flex flex-shrink-0 items-center justify-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span data-slot="bg-tasks-count" className="tabular-nums">{describeRunningCount(count, t)}</span>
      <ChevronDown
        aria-hidden="true"
        className={cn('h-3 w-3 transition-transform duration-200 motion-reduce:transition-none', expanded && 'rotate-180')}
      />
    </button>
  );
}

/**
 * Rendered by chat's ChatMessagesPane above the transcript: the background
 * tasks — workflow, agent or command — that are still running, each scrolling
 * to its card when clicked and stoppable from its ✕. Renders nothing while
 * nothing runs, which is most of the time. Its stops go through
 * ToolCardActionsContext, like the agent and workflow cards' own.
 *
 * One task is shown as it is. Two or more collapse to the newest, with a
 * "3 running" toggle that opens a vertical list of the others below it
 * (docs/fork/background-tasks-strip.md).
 *
 * [local] Stop (the composer's) ends only the current reply and leaves this
 * work running, so the strip also offers "Stop all background work", which
 * takes a second tap to confirm; with several tasks it sits at the foot of
 * the list.
 *
 * [local] A task the provider cannot stop (`stoppable: false`, a Codex
 * subagent) is listed without a ✕, and then the button says it stops the
 * background commands only.
 */
export const BackgroundTasksStrip = memo(({ messages, tasks, sessionId, onReveal, onLoadAll }: BackgroundTasksStripProps) => {
  const { t } = useTranslation();
  const { stopAllBackground } = useToolCardActions();
  const listId = useId();
  const entries = listStripTasks(messages, tasks ?? []);
  const { expanded, toggle } = useStripExpansion(sessionId, entries.length);

  if (entries.length === 0) {
    return null;
  }
  const [lead, ...rest] = entries;
  const rowProps = { sessionId, onReveal, onLoadAll };
  // [local] Offered, at the foot of the list, when at least one task can be stopped from here.
  const stopAll = stopAllBackground && entries.some((entry) => entry.stopTaskId)
    ? { stopAllBackground, leavesWorkRunning: (tasks ?? []).some((task) => task.stoppable === false) }
    : undefined;
  const status = { role: 'status', 'aria-label': t('workflow.backgroundTasks', 'Background tasks'), 'data-slot': 'bg-tasks' };

  // One task: its own ✕ already stops everything there is, so "Stop all"
  // would only repeat it (and on a phone push the pill onto a second line).
  if (rest.length === 0) {
    return (
      <div {...status} className={cn('flex flex-wrap items-center gap-1.5', FRAME)}>
        <ContinuousCorners />
        <BackgroundTaskRow entry={lead} touchSized={false} {...rowProps} />
      </div>
    );
  }
  return (
    <div {...status} data-state={expanded ? 'open' : 'closed'} className={cn('flex flex-col', FRAME)}>
      <ContinuousCorners />
      <div className="flex min-w-0 items-center gap-1.5">
        <BackgroundTaskRow entry={lead} touchSized {...rowProps} />
        <BackgroundTasksToggle count={entries.length} expanded={expanded} controls={listId} onToggle={toggle} />
      </div>
      {/* In the flow, so opening it pushes what follows down; closed, it is out of the focus order and the accessibility tree. */}
      <div
        id={listId}
        data-slot="bg-tasks-list"
        data-state={expanded ? 'open' : 'closed'}
        aria-hidden={!expanded}
        className="grid transition-[grid-template-rows,opacity,visibility] duration-200 ease-out data-[state=closed]:invisible data-[state=closed]:grid-rows-[0fr] data-[state=open]:grid-rows-[1fr] data-[state=closed]:opacity-0 motion-reduce:transition-none"
      >
        <div className="min-h-0 overflow-hidden">
          <ul className="flex max-h-[40vh] flex-col items-start gap-1.5 overflow-y-auto overscroll-contain pt-1.5 [@media(pointer:coarse)]:gap-3">
            {rest.map((entry) => (
              <li key={entry.key} className="flex max-w-full">
                <BackgroundTaskRow entry={entry} touchSized {...rowProps} />
              </li>
            ))}
          </ul>
          {stopAll && (
            <div className="mt-1.5 flex border-t border-border/60 pt-1.5">
              <StopAllBackgroundButton {...stopAll} className="touch-target ml-auto" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
BackgroundTasksStrip.displayName = 'BackgroundTasksStrip';
