import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { BackgroundTaskSummary, ChatMessage } from '@/shared/types';
import { listStripTasks } from '@/modules/chat/utils/backgroundTasksStrip';
import { BackgroundTaskRow } from '@/modules/chat/transcript/BackgroundTaskRow';
import { StopAllBackgroundButton } from '@/modules/chat/transcript/StopAllBackgroundButton';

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
  /** The session the tasks belong to, which `chat.stop-task` names; null before one exists. */
  sessionId: string | null;
  /** The chat websocket's send, for stopping a task. */
  sendMessage: (message: unknown) => void;
  /**
   * Brings a row into view. Owned by the pane's session state because the
   * row may sit outside the visible window or in an unmounted lazy row, so
   * it takes more than an element lookup to reach it.
   */
  onReveal: (message: ChatMessage) => void;
  /** Loads the rest of the transcript, for a task whose launch row is not loaded yet. */
  onLoadAll: () => void;
};

/**
 * Rendered by chat's ChatMessagesPane above the transcript: one chip per
 * background task — workflow, agent or command — that is still running, each
 * scrolling to its card when clicked and stoppable from its ✕. Renders
 * nothing while nothing runs, which is most of the time.
 *
 * [local] Stop (the composer's) ends only the current reply and leaves this
 * work running, so the strip also offers "Stop all background work", which
 * takes a second tap to confirm.
 *
 * [local] A task the provider cannot stop (`stoppable: false`, a Codex
 * subagent) is listed without a ✕, and then the button says it stops the
 * background commands only.
 */
export const BackgroundTasksStrip = memo(({ messages, tasks, sessionId, sendMessage, onReveal, onLoadAll }: BackgroundTasksStripProps) => {
  const { t } = useTranslation();
  const entries = listStripTasks(messages, tasks ?? []);

  if (entries.length === 0) {
    return null;
  }
  return (
    <div
      role="status"
      aria-label={t('workflow.backgroundTasks', 'Background tasks')}
      data-slot="bg-tasks"
      className="flex max-w-full flex-wrap items-center gap-1.5 rounded-md border border-border/60 bg-background/95 px-2 py-1 text-[11px] text-muted-foreground shadow-sm backdrop-blur"
    >
      {entries.map((entry) => (
        <BackgroundTaskRow key={entry.key} entry={entry} sessionId={sessionId} sendMessage={sendMessage} onReveal={onReveal} onLoadAll={onLoadAll} />
      ))}
      {/* [local] Offered when at least one task can be stopped from here. */}
      {sessionId && entries.some((entry) => entry.stopTaskId) && (
        <StopAllBackgroundButton
          sessionId={sessionId}
          leavesWorkRunning={(tasks ?? []).some((task) => task.stoppable === false)}
          sendMessage={sendMessage}
          className="ml-auto"
        />
      )}
    </div>
  );
});
BackgroundTasksStrip.displayName = 'BackgroundTasksStrip';
