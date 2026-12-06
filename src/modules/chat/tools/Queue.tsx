import * as React from 'react';
import { CircleCheck, CircleDashed, CircleDot } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import { cn } from '@/shared/utils';
import type { QueueItemStatus } from '@/shared/types';
import { ContinuousCorners } from '@/shared/ui/ContinuousCorners';

/* ─── Context ────────────────────────────────────────────────────── */

type QueueItemContextValue = {
  status: QueueItemStatus;
};

const QueueItemContext = React.createContext<QueueItemContextValue | null>(null);

function useQueueItem() {
  const ctx = React.useContext(QueueItemContext);
  if (!ctx) throw new Error('QueueItem sub-components must be used within <QueueItem>');
  return ctx;
}

/* ─── Queue ──────────────────────────────────────────────────────── */

/** Renders a tool's todo list as a progress queue; used by TodoList. */
export const Queue = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, children, ...props }, ref) => (
    <div
      ref={ref}
      data-slot="queue"
      role="list"
      className={cn('space-y-0.5', className)}
      {...props}
    >
      <ContinuousCorners />
      {children}
    </div>
  ),
);
Queue.displayName = 'Queue';

/* ─── QueueItem ──────────────────────────────────────────────────── */

export type QueueItemProps = {
  status?: QueueItemStatus;
} & React.HTMLAttributes<HTMLDivElement>;

/** One row of Queue, used by TodoList. */
export const QueueItem = React.forwardRef<HTMLDivElement, QueueItemProps>(
  ({ status = 'pending', className, children, ...props }, ref) => {
    const value = React.useMemo(() => ({ status }), [status]);

    return (
      <QueueItemContext.Provider value={value}>
        <div
          ref={ref}
          data-slot="queue-item"
          data-status={status}
          role="listitem"
          className={cn('flex items-start gap-2 py-0.5', className)}
          {...props}
        >
          {children}
        </div>
      </QueueItemContext.Provider>
    );
  },
);
QueueItem.displayName = 'QueueItem';

/* ─── TaskStatusMark ─────────────────────────────────────────────── */

/** [local] The desktop app's marks: ticked when done, a filled ring while in progress, dashed while pending. */
const STATUS_MARKS: Record<QueueItemStatus, LucideIcon> = {
  completed: CircleCheck,
  in_progress: CircleDot,
  pending: CircleDashed,
};

/**
 * [local] How a task's status is drawn wherever a task list shows: the transcript's steps card and
 * the pinned task checklist share it, so one status never has two drawings. Themes colour it by
 * the item's `data-status`.
 */
export function TaskStatusMark({ status, className }: { status: QueueItemStatus; className?: string }) {
  const Mark = STATUS_MARKS[status];
  return <Mark className={cn('h-4 w-4', className)} aria-hidden />;
}

/* ─── QueueItemIndicator ─────────────────────────────────────────── */

/** Status dot of a QueueItem, used by TodoList. */
export const QueueItemIndicator = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => {
    const { status } = useQueueItem();

    return (
      <div
        ref={ref}
        data-slot="queue-item-indicator"
        aria-hidden="true"
        className={cn('mt-0.5 flex h-4 w-4 flex-shrink-0 items-center justify-center', className)}
        {...props}
      >
        <TaskStatusMark status={status} />
      </div>
    );
  },
);
QueueItemIndicator.displayName = 'QueueItemIndicator';

/* ─── QueueItemContent ───────────────────────────────────────────── */

/** Label of a QueueItem, used by TodoList. */
export const QueueItemContent = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, children, ...props }, ref) => {
    const { status } = useQueueItem();

    return (
      <div
        ref={ref}
        data-slot="queue-item-content"
        className={cn(
          'min-w-0 flex-1 text-xs',
          status === 'completed' && 'text-muted-foreground line-through',
          status === 'in_progress' && 'font-medium text-foreground',
          status === 'pending' && 'text-foreground',
          className,
        )}
        {...props}
      >
        {children}
      </div>
    );
  },
);
QueueItemContent.displayName = 'QueueItemContent';
