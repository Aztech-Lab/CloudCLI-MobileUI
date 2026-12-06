import { memo, useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';
import type { TaskChecklistView } from '@/modules/chat/utils/taskChecklist';
import { TaskStatusMark } from '@/modules/chat/tools/Queue';
import { ContinuousCorners } from '@/shared/ui/ContinuousCorners';

type TaskChecklistPanelProps = {
  view: TaskChecklistView;
};

/**
 * [local] Floats at the top right of the transcript, under the context meter and Export: the
 * session's current checklist, so a long run shows what is being done now and what is still to
 * come (docs/fork/TASK_CHECKLIST.md). Out of the top bar's flow, it never pushes the transcript.
 * Folded it is a capsule, the count and the step in progress; a tap on it unfolds every step
 * below it, over the transcript, and a second tap folds it. The parent keys it by session.
 */
export const TaskChecklistPanel = memo(({ view }: TaskChecklistPanelProps) => {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(false);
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
        'absolute right-0 top-full z-30 mt-2',
        open ? 'w-[min(20rem,calc(100vw-2rem))]' : 'w-max max-w-[min(16rem,calc(100vw-2rem))]',
      )}
    >
      <div className={cn('border border-border bg-card shadow-lg', open ? 'rounded-xl' : 'rounded-full')}>
        <ContinuousCorners />
        <button
          type="button"
          data-slot="task-checklist-header"
          aria-expanded={open}
          aria-controls={listId}
          aria-label={t('taskChecklist.label', { done: view.done, total: view.total })}
          onClick={() => setOpen(!open)}
          className="flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left text-sm"
        >
          <span data-slot="task-checklist-progress" className="shrink-0 tabular-nums text-muted-foreground">
            {view.done}/{view.total}
          </span>
          <span className="min-w-0 flex-1 truncate text-foreground">{headline}</span>
          <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden />
        </button>
        {open && (
          <ol id={listId} className="max-h-[50vh] space-y-1 overflow-y-auto overscroll-contain px-3 pb-2.5">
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
