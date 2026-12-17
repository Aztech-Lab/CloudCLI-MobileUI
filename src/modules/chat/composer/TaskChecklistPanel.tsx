import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';

import type { ChecklistEntry } from '@shared/checklist';
import type { SessionActivity } from '@/shared/types';
import { cn } from '@/shared/utils';
import { checklistPanelMode } from '@/modules/chat/utils/taskChecklist';
import type { ChecklistPanelMode, TaskChecklistView } from '@/modules/chat/utils/taskChecklist';

/**
 * The task checklist above the composer: the list the agent keeps with its checklist tools
 * (shared/checklist.ts), as it stands now.
 *
 * Design
 * - In the composer's flow, as its first row, so it pushes the transcript up instead of covering
 *   it; the activity tab floats on its top edge, as it otherwise does on the composer's.
 * - Header: `Checklist 2/5 · Next: …` (while a step is being worked on, that step's own wording)
 *   and a chevron; a tap anywhere on it folds or unfolds the steps.
 * - Steps: the done ones fold into a count row (a tap shows them), the current one spins, the
 *   next two wait and the rest are counted as "+N"; a progress bar closes the list. A step just
 *   ticked off stays FRESH_STEP_MS with its drawn tick and strike-through before it folds away.
 * - When it shows: checklistPanelMode (utils/taskChecklist.ts). Open while a turn runs, or while
 *   only background work runs and steps are left; with nothing running, folded to its one line
 *   until asked, and only while steps are left, so a finished list leaves when the turn ends.
 * - It keeps the last content it showed while it animates out.
 */

/** How long a step just ticked off stays in the list, so its tick and strike-through are seen. */
const FRESH_STEP_MS = 900;
/** Pending steps shown after the current one; the rest are counted. */
const UPCOMING_SHOWN = 2;
const EXIT_ANIMATION_MS = 220;

/**
 * Ids of the steps ticked off since the last render, kept for FRESH_STEP_MS so the row can show
 * its tick and strike-through before it folds into the done count.
 */
function useFreshlyDone(entries: readonly ChecklistEntry[]): ReadonlySet<string> {
  const previous = useRef(new Map<string, ChecklistEntry['status']>());
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const ticked = entries
      .filter((entry) => entry.status === 'completed' && previous.current.has(entry.id) && previous.current.get(entry.id) !== 'completed')
      .map((entry) => entry.id);
    previous.current = new Map(entries.map((entry) => [entry.id, entry.status]));
    if (ticked.length === 0) return undefined;
    setFresh((current) => new Set([...current, ...ticked]));
    const timer = setTimeout(() => setFresh((current) => new Set([...current].filter((id) => !ticked.includes(id)))), FRESH_STEP_MS);
    return () => clearTimeout(timer);
  }, [entries]);
  return fresh;
}

/** Which steps show: done ones on request (or just ticked), the current one, the next two pending. */
function visibleSteps(view: TaskChecklistView, showDone: boolean, fresh: ReadonlySet<string>) {
  const currentId = view.current?.id ?? null;
  const pending = view.entries.filter((entry) => entry.status !== 'completed' && entry.id !== currentId);
  const upcoming = new Set(pending.slice(0, UPCOMING_SHOWN).map((entry) => entry.id));
  const lastUpcoming = pending[Math.min(UPCOMING_SHOWN, pending.length) - 1]?.id ?? null;
  return {
    isVisible: (entry: ChecklistEntry) => (entry.status === 'completed'
      ? showDone || fresh.has(entry.id)
      : entry.id === currentId || upcoming.has(entry.id)),
    moreAfter: (entry: ChecklistEntry) => (entry.id === lastUpcoming ? pending.length - UPCOMING_SHOWN : 0),
    currentId,
  };
}

function StepMark() {
  return (
    <svg data-slot="task-checklist-mark" viewBox="0 0 16 16" aria-hidden className="h-4 w-4 shrink-0 overflow-visible">
      <circle data-part="ring" cx="8" cy="8" r="6.5" />
      <path data-part="tick" d="M5 8.3l2 2 4-4.5" />
    </svg>
  );
}

/** The steps under the header. `live` while work runs on them: the current step spins; otherwise it is only the next one. */
function ChecklistSteps({ view, live }: { view: TaskChecklistView; live: boolean }) {
  const { t } = useTranslation('chat');
  const [showDone, setShowDone] = useState(false);
  const fresh = useFreshlyDone(view.entries);
  const { isVisible, moreAfter, currentId } = visibleSteps(view, showDone, fresh);

  return (
    <div data-slot="task-checklist-steps">
      {view.done > 0 && (
        <button
          type="button"
          data-slot="task-checklist-done"
          aria-expanded={showDone}
          onClick={() => setShowDone(!showDone)}
          className="flex w-full items-center gap-2.5 px-3 py-1 text-left text-muted-foreground"
        >
          <StepMark />
          <span key={view.done} data-slot="task-checklist-done-count">{t('taskChecklist.doneCount', { count: view.done })}</span>
          {/* Beside the count: it opens the count, not the panel. */}
          <ChevronDown aria-hidden className={cn('-ml-1 h-3 w-3 transition-transform', showDone && 'rotate-180')} />
        </button>
      )}
      <ol>
        {view.entries.map((entry) => (
          <li
            key={entry.id}
            data-slot="task-checklist-step"
            data-status={entry.id === currentId ? (live ? 'current' : 'next') : entry.status}
            data-fresh={fresh.has(entry.id) || undefined}
            data-visible={isVisible(entry)}
            className="grid"
          >
            <div className="min-h-0 overflow-hidden">
              <div className="flex items-center gap-2.5 px-3 py-1">
                <StepMark />
                <span data-slot="task-checklist-step-text" className="min-w-0 truncate">{entry.content}</span>
                {moreAfter(entry) > 0 && (
                  <span data-slot="task-checklist-more" className="ml-auto shrink-0 tabular-nums text-muted-foreground">{`+${moreAfter(entry)}`}</span>
                )}
                <span className="sr-only">{t(`taskChecklist.status.${entry.status}`)}</span>
              </div>
            </div>
          </li>
        ))}
      </ol>
      <div data-slot="task-checklist-progress" aria-hidden>
        <i style={{ width: `${(view.done / view.total) * 100}%` }} />
      </div>
    </div>
  );
}

type TaskChecklistPanelProps = {
  checklist: TaskChecklistView | null;
  activity: SessionActivity | null;
  /** Whether the activity tab sits on the panel's top edge: its corner there is square. */
  underActivityTab: boolean;
};

type PanelContent = { mode: ChecklistPanelMode; checklist: TaskChecklistView };

export default function TaskChecklistPanel({ checklist, activity, underActivityTab }: TaskChecklistPanelProps) {
  const { t } = useTranslation('chat');
  const mode = checklistPanelMode(activity, checklist);
  const [last, setLast] = useState<PanelContent | null>(mode && checklist ? { mode, checklist } : null);
  if (mode && checklist && (last?.mode !== mode || last.checklist !== checklist)) {
    setLast({ mode, checklist });
  }
  const content = mode && checklist ? { mode, checklist } : last;
  const isExiting = !mode && last !== null;
  // A fold or unfold holds for the mode it was made in: a turn that starts opens the list again.
  const [foldedByUser, setFoldedByUser] = useState<{ mode: ChecklistPanelMode; folded: boolean } | null>(null);

  useEffect(() => {
    if (!isExiting) return undefined;
    const timer = setTimeout(() => setLast(null), EXIT_ANIMATION_MS);
    return () => clearTimeout(timer);
  }, [isExiting]);

  if (!content) return null;

  const { checklist: view } = content;
  const live = content.mode === 'live';
  // Open while work runs on the list; one line once nothing runs, until asked.
  const folded = foldedByUser?.mode === content.mode ? foldedByUser.folded : !live;
  const step = view.current;
  const detail = !step
    ? ''
    : live && step.status === 'in_progress'
      ? step.activeForm || step.content
      : t('taskChecklist.next', { step: step.content });

  return (
    <div
      data-slot="task-checklist"
      data-mode={content.mode}
      data-folded={folded}
      data-under-tab={underActivityTab || undefined}
      className={cn(
        'relative mx-auto mb-2 chat-content-width overflow-hidden rounded-xl border border-border/50 bg-card/80 text-xs shadow-sm',
        underActivityTab && 'rounded-tl-none',
        isExiting ? 'chat-activity-exit' : 'chat-activity-enter',
      )}
    >
      <button
        type="button"
        data-slot="task-checklist-header"
        aria-expanded={!folded}
        onClick={() => setFoldedByUser({ mode: content.mode, folded: !folded })}
        className="flex h-8 w-full min-w-0 items-center gap-2 px-3 text-left"
      >
        <span className="shrink-0 font-medium tabular-nums">{t('taskChecklist.tray', { done: view.done, total: view.total })}</span>
        {detail && (
          <>
            <span aria-hidden className="shrink-0 text-muted-foreground/60">·</span>
            <span className="min-w-0 truncate text-muted-foreground" title={detail}>{detail}</span>
          </>
        )}
        <ChevronDown aria-hidden className={cn('ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform', !folded && 'rotate-180')} />
      </button>
      <div data-slot="task-checklist-body" data-open={!folded} className="grid">
        <div className="min-h-0 overflow-hidden">
          <ChecklistSteps view={view} live={live} />
        </div>
      </div>
    </div>
  );
}
