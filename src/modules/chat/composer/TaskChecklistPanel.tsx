import { memo, useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';
import { useNarrowComposer } from '@/modules/chat/hooks/useNarrowComposer';
import type { TaskChecklistView } from '@/modules/chat/utils/taskChecklist';
import { TaskStatusMark } from '@/modules/chat/tools/Queue';
import { ContinuousCorners } from '@/shared/ui/ContinuousCorners';

type TaskChecklistPanelProps = {
  view: TaskChecklistView;
  /** The activity tab rides on the composer's top edge, under the panel: the panel leaves it room. */
  aboveActivity: boolean;
};

/**
 * [local] Docked between the transcript and the composer, as the Claude desktop app docks its
 * plan: the session's current checklist, so a long run shows what is being done now and what is
 * still to come (docs/fork/TASK_CHECKLIST.md). It takes its own height from the transcript rather
 * than floating over the newest lines. Folded to one line on a phone-narrow pane, unfolded on a
 * wide one; a tap on the header turns it either way. The parent keys it by session.
 */
export const TaskChecklistPanel = memo(({ view, aboveActivity }: TaskChecklistPanelProps) => {
  const { t } = useTranslation('chat');
  const narrow = useNarrowComposer();
  const [openChoice, setOpenChoice] = useState<boolean | null>(null);
  const open = openChoice ?? !narrow;
  const listId = useId();
  const { current } = view;
  const headline = current
    ? (current.status === 'in_progress' ? current.activeForm || current.content : current.content)
    : t('taskChecklist.allDone');

  return (
    <div
      data-slot="task-checklist"
      data-open={open}
      className={cn(
        'chat-content-width mx-auto w-full px-2 pt-1 sm:px-4',
        aboveActivity ? 'pb-10' : 'pb-2',
      )}
    >
      <div className="rounded-xl border border-border bg-card">
        <ContinuousCorners />
        <button
          type="button"
          data-slot="task-checklist-header"
          aria-expanded={open}
          aria-controls={listId}
          aria-label={t('taskChecklist.label', { done: view.done, total: view.total })}
          onClick={() => setOpenChoice(!open)}
          className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-sm"
        >
          <span data-slot="task-checklist-progress" className="shrink-0 tabular-nums text-muted-foreground">
            {view.done}/{view.total}
          </span>
          <span className="min-w-0 flex-1 truncate text-foreground">{headline}</span>
          <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden />
        </button>
        {open && (
          <ol id={listId} className="max-h-[40vh] space-y-1 overflow-y-auto overscroll-contain px-3 pb-2.5">
            {view.entries.map((entry) => {
              return (
                <li
                  key={entry.id}
                  data-slot="task-checklist-item"
                  data-status={entry.status}
                  className={cn(
                    'flex items-start gap-2 text-sm',
                    entry.status === 'pending' ? 'text-muted-foreground' : 'text-foreground',
                  )}
                >
                  <span data-slot="task-checklist-mark" className="mt-0.5 shrink-0"><TaskStatusMark status={entry.status} /></span>
                  <span className="min-w-0">{entry.content}</span>
                  <span className="sr-only">{t(`taskChecklist.status.${entry.status}`)}</span>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
});
TaskChecklistPanel.displayName = 'TaskChecklistPanel';
